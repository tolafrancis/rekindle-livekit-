-- 2026-12-23 (Tola): MP3 audio download for every recording (meetings,
-- webinars, live channel broadcasts). Scope doc: "Audio (MP3) download for
-- meeting recordings: scope".
--
--  * livekit_recordings gets audio_* columns. A trigger marks every
--    recording that finishes ('completed') as audio_status = 'pending' and
--    sends pg_notify('audio_dispatch', id). The VPS worker (agents/audio)
--    converts it with ffmpeg (128 kbps) to recording.mp3 in the same folder,
--    so the retention sweep and manual deletes remove it with the video.
--  * allow_audio_download (default off) on meetings, channel meetings,
--    webinars and channels: leaders only by default; when on, any signed-in
--    viewer of the recording may download the audio, and signed-out viewers
--    are asked to sign up.
--  * recording_audio_access() is the one rule, used by livekit-egress.

begin;

alter table public.livekit_recordings
  add column if not exists audio_url text,
  add column if not exists audio_status text,
  add column if not exists audio_size_bytes bigint,
  add column if not exists audio_error text,
  add column if not exists audio_attempts integer not null default 0,
  add column if not exists audio_claimed_at timestamptz;

do $c$ begin
  if not exists (select 1 from pg_constraint where conname = 'livekit_recordings_audio_status_check') then
    alter table public.livekit_recordings add constraint livekit_recordings_audio_status_check
      check (audio_status is null or audio_status in ('pending', 'processing', 'ready', 'failed'));
  end if;
end $c$;

create index if not exists livekit_recordings_audio_pending_idx
  on public.livekit_recordings (ended_at) where audio_status = 'pending';

alter table public.ministry_video_meetings     add column if not exists allow_audio_download boolean not null default false;
alter table public.live_channel_video_meetings add column if not exists allow_audio_download boolean not null default false;
alter table public.ministry_webinars           add column if not exists allow_audio_download boolean not null default false;
alter table public.live_channels               add column if not exists allow_audio_download boolean not null default false;

-- Finished recording -> queue its audio.
create or replace function public.livekit_recordings_queue_audio()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.status = 'completed'
     and (tg_op = 'INSERT' or old.status is distinct from 'completed')
     and new.filepath is not null
     and new.audio_status is null then
    new.audio_status := 'pending';
  end if;
  return new;
end;
$$;

create or replace function public.livekit_recordings_notify_audio()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.audio_status = 'pending'
     and (tg_op = 'INSERT' or old.audio_status is distinct from 'pending') then
    perform pg_notify('audio_dispatch', new.id::text);
  end if;
  return null;
end;
$$;

create or replace trigger livekit_recordings_queue_audio
  before insert or update on public.livekit_recordings
  for each row execute function public.livekit_recordings_queue_audio();

create or replace trigger livekit_recordings_notify_audio
  after insert or update of audio_status on public.livekit_recordings
  for each row execute function public.livekit_recordings_notify_audio();

-- Recordings made before this: give them an MP3 too.
update public.livekit_recordings
   set audio_status = 'pending'
 where status = 'completed' and filepath is not null and audio_status is null;

-- Who may download a recording's audio:
--   'leader' host, ministry managers/admins, webinar managers, channel owner
--   'yes'    any signed-in viewer, when the switch is on
--   'signin' switch on, caller not signed in
--   'no'     anyone else
-- Also returns the title shown on the listen page, and the row that holds
-- the switch (source_table/source_id/allow_download) for the leaders' toggle.
create or replace function public.recording_audio_access(p_recording_id uuid, p_user_id uuid)
returns table (access text, title text, source_table text, source_id text, allow_download boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  r public.livekit_recordings%rowtype;
  v_ministry uuid;
  v_host uuid;
  v_owner uuid;
  v_title text;
  v_allow boolean := false;
  v_leader boolean := false;
  v_can_view boolean := true;
begin
  select * into r from public.livekit_recordings where id = p_recording_id;
  if not found then
    return;
  end if;

  if r.meeting_table in ('ministry_video_meetings', 'live_channel_video_meetings', 'ministry_webinars') then
    source_table := r.meeting_table;
    source_id := r.meeting_id;
  elsif r.meeting_table is null and r.channel_id is not null then
    source_table := 'live_channels';
    source_id := r.channel_id::text;
  end if;

  if r.meeting_table = 'ministry_video_meetings' then
    select m.ministry_id, m.host_id, m.title, m.allow_audio_download
      into v_ministry, v_host, v_title, v_allow
    from public.ministry_video_meetings m where m.id::text = r.meeting_id;
  elsif r.meeting_table = 'live_channel_video_meetings' then
    select c.ministry_id, m.host_id, c.owner_id, m.title, m.allow_audio_download
      into v_ministry, v_host, v_owner, v_title, v_allow
    from public.live_channel_video_meetings m
    join public.live_channels c on c.id = m.channel_id
    where m.id::text = r.meeting_id;
  elsif r.meeting_table = 'ministry_webinars' then
    select w.ministry_id, w.host_id, w.title, w.allow_audio_download
      into v_ministry, v_host, v_title, v_allow
    from public.ministry_webinars w where w.id::text = r.meeting_id;
    if p_user_id is not null then
      v_leader := coalesce(public.is_webinar_manager(r.meeting_id::uuid, p_user_id), false);
      v_can_view := coalesce(public.can_view_webinar_replay(r.meeting_id::uuid, p_user_id, null), false);
    else
      select coalesce(w.recording_visibility, '') = 'public' into v_can_view
      from public.ministry_webinars w where w.id::text = r.meeting_id;
    end if;
  elsif r.meeting_table = 'meetings' then
    select m.host_id, m.title into v_host, v_title
    from public.meetings m where m.id::text = r.meeting_id;
  elsif r.channel_id is not null then
    select c.ministry_id, c.owner_id, c.name, c.allow_audio_download
      into v_ministry, v_owner, v_title, v_allow
    from public.live_channels c where c.id = r.channel_id;
  end if;

  title := coalesce(v_title, 'Recording');
  allow_download := coalesce(v_allow, false);

  if p_user_id is not null then
    v_leader := v_leader
      or p_user_id = v_host
      or p_user_id = v_owner
      or (v_ministry is not null and (
            coalesce(public.is_ministry_manager(v_ministry, p_user_id), false)
         or coalesce(public.is_group_admin(v_ministry, p_user_id), false)))
      or coalesce(public.is_platform_staff(p_user_id), false);
  end if;

  if v_leader then
    access := 'leader';
  elsif coalesce(v_allow, false) and v_can_view then
    access := case when p_user_id is null then 'signin' else 'yes' end;
  else
    access := 'no';
  end if;
  return next;
end;
$$;

revoke all on function public.recording_audio_access(uuid, uuid) from public;
grant execute on function public.recording_audio_access(uuid, uuid) to service_role;

commit;
