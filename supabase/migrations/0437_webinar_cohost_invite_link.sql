-- 0437_webinar_cohost_invite_link.sql
-- Shareable co-host link for webinars (2026-12-11). Until now a co-host
-- could only be invited by email (webinar_speakers row + emailed
-- /webinar-invite/:token). Hosts want a link they can paste into WhatsApp.
--
-- One link per webinar, kept in its own table rather than on
-- ministry_webinars: that row is readable by attendees (and anon for public
-- webinars), and a co-host link grants host powers, so only managers may
-- see it. The host can reset the link (new token, old one stops working) or
-- turn it off (row deleted) at any time.
--
-- Whoever opens the link and signs in gets a confirmed 'co-host'
-- webinar_speakers row, which is all is_webinar_manager, resolveWebinarRole
-- and livekit-token look at, so it works before or during the webinar.

begin;

create table if not exists public.webinar_cohost_links (
  webinar_id  uuid primary key references public.ministry_webinars(id) on delete cascade,
  token       uuid not null unique default gen_random_uuid(),
  created_by  uuid references auth.users(id) on delete set null,
  created_at  timestamptz not null default now()
);

alter table public.webinar_cohost_links enable row level security;

drop policy if exists "webinar managers manage cohost link" on public.webinar_cohost_links;
create policy "webinar managers manage cohost link"
  on public.webinar_cohost_links for all using (
    public.is_webinar_manager(webinar_id, auth.uid())
    or exists (select 1 from public.ministry_webinars w
               where w.id = webinar_cohost_links.webinar_id
                 and public.is_group_admin(w.ministry_id, auth.uid()))
  ) with check (
    public.is_webinar_manager(webinar_id, auth.uid())
    or exists (select 1 from public.ministry_webinars w
               where w.id = webinar_cohost_links.webinar_id
                 and public.is_group_admin(w.ministry_id, auth.uid()))
  );

grant select, insert, update, delete on public.webinar_cohost_links to authenticated;

-- Public-safe lookup for the landing page (opened before sign-in).
create or replace function public.get_webinar_cohost_link(p_token uuid)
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
  where l.token = p_token;
$$;

grant execute on function public.get_webinar_cohost_link(uuid) to anon, authenticated;

-- Makes the signed-in caller a confirmed co-host of the link's webinar.
create or replace function public.accept_webinar_cohost_link(p_token uuid)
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
begin
  if v_uid is null then
    raise exception 'Must be signed in to accept an invite';
  end if;

  select w.* into v_webinar
  from public.webinar_cohost_links l
  join public.ministry_webinars w on w.id = l.webinar_id
  where l.token = p_token;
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

  -- Already backstage or live: put them on stage straight away, the way
  -- openWebinarBackstage seats pre-confirmed speakers.
  if v_webinar.status in ('backstage', 'live') then
    insert into public.meeting_presenters (meeting_id, user_id, user_name, role)
    values (v_webinar.id, v_uid, v_name, 'co-host')
    on conflict (meeting_id, user_id) do update set role = 'co-host';
  end if;

  return query select v_webinar.id, v_webinar.ministry_id;
end;
$$;

grant execute on function public.accept_webinar_cohost_link(uuid) to authenticated;

commit;
