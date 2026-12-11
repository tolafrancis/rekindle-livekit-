-- 0442_webinar_guest_participation.sql
-- Registered webinar guests (no account) can chat, ask questions and vote
-- (Tola, 2026-12-11). They prove who they are with their personal ?tk= link
-- (meeting_registrations.join_token, status 'registered'). Guests who joined a
-- no-registration webinar by name only stay watch-only.
--
-- Guests have no auth user, so:
--   * webinar_questions / webinar_poll_votes get guest_registration_id and
--     user_id becomes nullable (one of the two must be set).
--   * Every guest write goes through a SECURITY DEFINER function below that
--     checks the token, the webinar's own enable_chat/qa/polls switch and that
--     the webinar hasn't ended. No new client insert policies.
-- Chat rows use user_id 'guest-reg-<registration id>' (meeting_chat.user_id
-- is text).

begin;

alter table public.webinar_questions
  alter column user_id drop not null,
  add column if not exists guest_registration_id uuid
    references public.meeting_registrations (id) on delete cascade;
alter table public.webinar_questions drop constraint if exists webinar_questions_asker_check;
alter table public.webinar_questions add constraint webinar_questions_asker_check
  check (user_id is not null or guest_registration_id is not null);

alter table public.webinar_poll_votes
  alter column user_id drop not null,
  add column if not exists guest_registration_id uuid
    references public.meeting_registrations (id) on delete cascade;
alter table public.webinar_poll_votes drop constraint if exists webinar_poll_votes_voter_check;
alter table public.webinar_poll_votes add constraint webinar_poll_votes_voter_check
  check (user_id is not null or guest_registration_id is not null);
create unique index if not exists webinar_poll_votes_guest_unique
  on public.webinar_poll_votes (poll_id, guest_registration_id, option_id)
  where guest_registration_id is not null;

-- Resolve a token to a registered guest on a webinar that is still running.
create or replace function public.webinar_guest_for_token(p_token uuid)
returns table (registration_id uuid, webinar_id uuid, display_name text,
               enable_chat boolean, enable_qa boolean, enable_polls boolean)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  return query
  select r.id, w.id, coalesce(nullif(trim(r.guest_name), ''), 'Guest'),
         w.enable_chat, w.enable_qa, w.enable_polls
  from public.meeting_registrations r
  join public.ministry_webinars w on w.id = r.meeting_id
  where r.join_token = p_token and r.meeting_kind = 'webinar'
    and r.status = 'registered' and r.user_id is null
    and w.status not in ('ended', 'recording_processing', 'completed', 'cancelled');
end;
$$;
revoke all on function public.webinar_guest_for_token(uuid) from public, anon, authenticated;

create or replace function public.guest_webinar_chat(p_token uuid, p_content text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  g record;
  v_text text := left(trim(coalesce(p_content, '')), 2000);
begin
  select * into g from public.webinar_guest_for_token(p_token);
  if not found then raise exception 'not_registered'; end if;
  if not g.enable_chat then raise exception 'chat_disabled'; end if;
  if v_text = '' then return; end if;
  -- Light flood guard: 20 messages a minute per guest.
  if (select count(*) from public.meeting_chat
      where meeting_id = g.webinar_id and user_id = 'guest-reg-' || g.registration_id
        and created_at > now() - interval '1 minute') >= 20 then
    raise exception 'slow_down';
  end if;
  insert into public.meeting_chat (meeting_id, meeting_table, user_id, user_name, content)
  values (g.webinar_id, 'ministry_webinars', 'guest-reg-' || g.registration_id, g.display_name, v_text);
end;
$$;

create or replace function public.guest_webinar_ask(p_token uuid, p_question text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  g record;
  v_text text := left(trim(coalesce(p_question, '')), 500);
  v_id uuid;
begin
  select * into g from public.webinar_guest_for_token(p_token);
  if not found then raise exception 'not_registered'; end if;
  if not g.enable_qa then raise exception 'qa_disabled'; end if;
  if v_text = '' then raise exception 'empty_question'; end if;
  if (select count(*) from public.webinar_questions
      where guest_registration_id = g.registration_id and created_at > now() - interval '1 minute') >= 5 then
    raise exception 'slow_down';
  end if;
  insert into public.webinar_questions (webinar_id, user_id, guest_registration_id, user_name, question)
  values (g.webinar_id, null, g.registration_id, g.display_name, v_text)
  returning id into v_id;
  return v_id;
end;
$$;

create or replace function public.guest_webinar_withdraw(p_token uuid, p_question_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  g record;
begin
  select * into g from public.webinar_guest_for_token(p_token);
  if not found then raise exception 'not_registered'; end if;
  delete from public.webinar_questions
  where id = p_question_id and guest_registration_id = g.registration_id and status = 'pending';
end;
$$;

create or replace function public.guest_webinar_vote(p_token uuid, p_poll_id uuid, p_option_ids uuid[])
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  g record;
  v_status text;
  v_multi boolean;
  v_webinar uuid;
begin
  select * into g from public.webinar_guest_for_token(p_token);
  if not found then raise exception 'not_registered'; end if;
  if not g.enable_polls then raise exception 'polls_disabled'; end if;

  select status, allow_multiple_choice, webinar_id into v_status, v_multi, v_webinar
  from public.webinar_polls where id = p_poll_id;
  if v_status is null or v_webinar <> g.webinar_id then raise exception 'poll not found'; end if;
  if v_status <> 'open' then raise exception 'poll is not open for voting'; end if;
  if p_option_ids is null or array_length(p_option_ids, 1) is null then
    raise exception 'at least one option is required';
  end if;
  if not v_multi and array_length(p_option_ids, 1) > 1 then
    raise exception 'this poll only allows a single choice';
  end if;
  if exists (
    select 1 from unnest(p_option_ids) oid
    where not exists (select 1 from public.webinar_poll_options o where o.id = oid and o.poll_id = p_poll_id)
  ) then
    raise exception 'invalid option for this poll';
  end if;

  delete from public.webinar_poll_votes where poll_id = p_poll_id and guest_registration_id = g.registration_id;
  insert into public.webinar_poll_votes (poll_id, option_id, user_id, guest_registration_id)
  select p_poll_id, oid, null, g.registration_id from unnest(p_option_ids) oid;
end;
$$;

-- The guest's own questions (pending ones aren't readable through RLS) and
-- poll votes, so their screen can show them.
create or replace function public.guest_webinar_my_state(p_token uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  g record;
begin
  select * into g from public.webinar_guest_for_token(p_token);
  if not found then return null; end if;
  return jsonb_build_object(
    'questions', coalesce((
      select jsonb_agg(to_jsonb(q) order by q.created_at)
      from public.webinar_questions q
      where q.guest_registration_id = g.registration_id), '[]'::jsonb),
    'votes', coalesce((
      select jsonb_agg(jsonb_build_object('poll_id', v.poll_id, 'option_id', v.option_id))
      from public.webinar_poll_votes v
      where v.guest_registration_id = g.registration_id), '[]'::jsonb)
  );
end;
$$;

grant execute on function public.guest_webinar_chat(uuid, text) to anon, authenticated;
grant execute on function public.guest_webinar_ask(uuid, text) to anon, authenticated;
grant execute on function public.guest_webinar_withdraw(uuid, uuid) to anon, authenticated;
grant execute on function public.guest_webinar_vote(uuid, uuid, uuid[]) to anon, authenticated;
grant execute on function public.guest_webinar_my_state(uuid) to anon, authenticated;

commit;
