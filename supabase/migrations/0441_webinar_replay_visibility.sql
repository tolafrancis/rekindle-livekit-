-- 0441_webinar_replay_visibility.sql
-- Host-controlled webinar replay (Tola, 2026-12-11).
--
-- Before: recording_visibility was public/private, but the attendee
-- "webinar ended" screen showed "Watch the recording" to everyone, and the
-- replay URL sat on ministry_webinars where anyone who could read the row
-- could pick it up.
--
-- Now:
--   * recording_visibility is one of
--       hosts     - host, co-hosts and ministry admins only (default)
--       attendees - plus people who registered or joined
--       members   - plus ministry members (shows in the Recordings tab)
--       public    - anyone with the webinar link, guests included
--     (old 'private' -> hosts, old 'public' -> members, which is what
--     "Public" used to mean: the ministry's Recordings tab).
--   * The replay URL is no longer kept on ministry_webinars. It stays in
--     livekit_recordings (service role only) and is handed out by the
--     webinar-registration function's 'replay' action after
--     can_view_webinar_replay() says yes. Ended webinars also drop their
--     hls_playback_url (the live manifest sits next to the replay one).
--   * replay_notified_at: set once the "replay is ready" email went out.

begin;

alter table public.ministry_webinars
  drop constraint if exists ministry_webinars_recording_visibility_check;

update public.ministry_webinars set recording_visibility = case recording_visibility
  when 'public' then 'members'
  when 'private' then 'hosts'
  else recording_visibility end
where recording_visibility in ('public', 'private');

alter table public.ministry_webinars
  alter column recording_visibility set default 'hosts',
  add constraint ministry_webinars_recording_visibility_check
    check (recording_visibility in ('hosts', 'attendees', 'members', 'public'));

alter table public.ministry_webinars
  add column if not exists replay_notified_at timestamptz;

-- Apps still open on an older version may send 'private' until they reload:
-- map it instead of failing the save. ('public' is a valid new value, so it
-- is left alone.)
create or replace function public.ministry_webinars_map_replay_visibility()
returns trigger language plpgsql as $$
begin
  if new.recording_visibility = 'private' then new.recording_visibility := 'hosts'; end if;
  return new;
end;
$$;

drop trigger if exists ministry_webinars_map_replay_visibility on public.ministry_webinars;
create trigger ministry_webinars_map_replay_visibility
  before insert or update of recording_visibility on public.ministry_webinars
  for each row execute function public.ministry_webinars_map_replay_visibility();

-- The replay lives in livekit_recordings; take the copies off the
-- client-readable row for webinars that are over.
update public.ministry_webinars
  set recording_url = null, hls_playback_url = null
where status in ('ended', 'recording_processing', 'completed', 'cancelled')
  and (recording_url is not null or hls_playback_url is not null);

-- Who may watch a webinar's replay. p_user_id is the signed-in caller (or
-- null); p_token is a registration's personal ?tk= link (guests).
create or replace function public.can_view_webinar_replay(
  p_webinar_id uuid, p_user_id uuid, p_token uuid default null
) returns boolean
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  w record;
begin
  select id, ministry_id, recording_visibility into w
  from public.ministry_webinars where id = p_webinar_id;
  if not found then return false; end if;

  -- Host, co-hosts and ministry admins always can.
  if p_user_id is not null and (
    public.is_webinar_manager(p_webinar_id, p_user_id)
    or public.is_group_admin(w.ministry_id, p_user_id)
  ) then
    return true;
  end if;

  if w.recording_visibility = 'public' then return true; end if;
  if w.recording_visibility = 'hosts' then return false; end if;

  -- attendees and members: anyone who registered or joined.
  if p_token is not null and exists (
    select 1 from public.meeting_registrations
    where join_token = p_token and meeting_id = p_webinar_id
      and meeting_kind = 'webinar' and status = 'registered'
  ) then
    return true;
  end if;

  if p_user_id is not null then
    if exists (
      select 1 from public.meeting_registrations
      where meeting_id = p_webinar_id and meeting_kind = 'webinar'
        and user_id = p_user_id and status = 'registered'
    ) or exists (
      select 1 from public.meeting_attendance
      where meeting_id = p_webinar_id::text and meeting_table = 'ministry_webinars'
        and user_id = p_user_id::text
    ) then
      return true;
    end if;

    if w.recording_visibility = 'members'
       and public.is_group_member(w.ministry_id, p_user_id) then
      return true;
    end if;
  end if;

  return false;
end;
$$;

revoke all on function public.can_view_webinar_replay(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.can_view_webinar_replay(uuid, uuid, uuid) to service_role;

commit;
