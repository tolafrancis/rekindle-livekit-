-- 0438_webinar_cohost_short_code.sql
-- Short co-host links (2026-12-11): /c/abc-defg-hij, same 3-4-3 format as
-- meeting links (/m/..., 0408), instead of /webinar-cohost/<uuid>.
-- Old uuid links keep working: the lookup/accept functions take text and
-- match either the short code or the uuid token.

begin;

alter table public.webinar_cohost_links add column if not exists code text;
update public.webinar_cohost_links set code = public.gen_meeting_short_code() where code is null;
alter table public.webinar_cohost_links alter column code set default public.gen_meeting_short_code();
alter table public.webinar_cohost_links alter column code set not null;
create unique index if not exists webinar_cohost_links_code_key on public.webinar_cohost_links (code);

drop function if exists public.get_webinar_cohost_link(uuid);
drop function if exists public.accept_webinar_cohost_link(uuid);

create or replace function public.get_webinar_cohost_link(p_token text)
returns table (
  webinar_id     uuid,
  ministry_id    uuid,
  webinar_title  text,
  ministry_name  text,
  webinar_status text
)
language sql
stable
security definer
set search_path = public
as $$
  select w.id, w.ministry_id, w.title,
         public.public_ministry_name(w.ministry_id),
         w.status
  from public.webinar_cohost_links l
  join public.ministry_webinars w on w.id = l.webinar_id
  where l.code = lower(trim(p_token)) or l.token::text = lower(trim(p_token));
$$;

grant execute on function public.get_webinar_cohost_link(text) to anon, authenticated;

create or replace function public.accept_webinar_cohost_link(p_token text)
returns table (webinar_id uuid, ministry_id uuid)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid      uuid := auth.uid();
  v_webinar  public.ministry_webinars;
  v_existing public.webinar_speakers;
  v_name     text;
  v_key      text := lower(trim(p_token));
begin
  if v_uid is null then
    raise exception 'Must be signed in to accept an invite';
  end if;

  select w.* into v_webinar
  from public.webinar_cohost_links l
  join public.ministry_webinars w on w.id = l.webinar_id
  where l.code = v_key or l.token::text = v_key;
  if v_webinar.id is null then
    raise exception 'This co-host link is invalid or has been reset';
  end if;

  if v_webinar.status in ('ended', 'cancelled') then
    raise exception 'This webinar has already ended';
  end if;

  if v_webinar.host_id = v_uid then
    return query select v_webinar.id, v_webinar.ministry_id;
    return;
  end if;

  select * into v_existing from public.webinar_speakers s
  where s.webinar_id = v_webinar.id and s.user_id = v_uid;

  if v_existing.id is not null and v_existing.status = 'removed' then
    raise exception 'The host has removed you from this webinar';
  end if;

  select coalesce(nullif(trim(p.full_name), ''), nullif(trim(p.display_name), ''))
    into v_name
  from public.profiles p where p.id = v_uid;

  if v_existing.id is not null then
    update public.webinar_speakers
      set role = 'co-host', status = 'confirmed',
          invited_name = coalesce(invited_name, v_name),
          responded_at = coalesce(responded_at, now())
      where id = v_existing.id;
  else
    insert into public.webinar_speakers (webinar_id, user_id, invited_name, role, status, responded_at)
    values (v_webinar.id, v_uid, v_name, 'co-host', 'confirmed', now());
  end if;

  if v_webinar.status in ('backstage', 'live') then
    insert into public.meeting_presenters (meeting_id, user_id, user_name, role)
    values (v_webinar.id, v_uid, v_name, 'co-host')
    on conflict (meeting_id, user_id) do update set role = 'co-host';
  end if;

  return query select v_webinar.id, v_webinar.ministry_id;
end;
$$;

grant execute on function public.accept_webinar_cohost_link(text) to authenticated;

commit;
