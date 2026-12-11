-- 0439_webinar_short_codes.sql
-- Short webinar join links (2026-12-11): /w/abc-defg-hij, same 3-4-3 format
-- as meeting links (/m/..., 0408) and co-host links (/c/..., 0438). The long
-- /ministry/:m/webinar/:w links keep working; /w/:code just redirects there.

begin;

alter table public.ministry_webinars add column if not exists short_code text;
update public.ministry_webinars set short_code = public.gen_meeting_short_code() where short_code is null;
alter table public.ministry_webinars alter column short_code set default public.gen_meeting_short_code();
create unique index if not exists ministry_webinars_short_code_key on public.ministry_webinars (short_code);

-- Members-only webinars aren't readable signed out, so the redirect resolves
-- the code through this. It returns only the two ids the long link already
-- carries; the join page does its own access checks.
create or replace function public.webinar_by_short_code(p_code text)
returns table (webinar_id uuid, ministry_id uuid)
language sql
stable
security definer
set search_path = public
as $$
  select w.id, w.ministry_id from public.ministry_webinars w
  where w.short_code = lower(trim(p_code));
$$;

grant execute on function public.webinar_by_short_code(text) to anon, authenticated;

commit;
