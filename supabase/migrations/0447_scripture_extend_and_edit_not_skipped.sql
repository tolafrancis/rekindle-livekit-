-- Live Scripture "+1 min", "Keep on screen" and Edit did nothing (2026-12-16, Tola).
--
-- All three re-insert the verse that's on screen (same reference + version)
-- with a new display_seconds or new text, and every screen picks up the new
-- row. But the skip-repeat trigger from 0374 dropped any insert whose
-- reference + version matched the verse still on screen, silently (the
-- BEFORE trigger returns null, so the client sees no error and no row).
--
-- Now a repeat of the same text is skipped only when it would not keep the
-- verse up any longer than it already is: a verse kept on screen (0) stays
-- kept, and auto-detect hearing the verse again can't cut a pinned or
-- extended verse short. Extend (later end, or 0) and edit (new text) go
-- through, and every screen picks up the new row.
create or replace function public.translation_scripture_events_skip_repeat()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_last public.translation_scripture_events%rowtype;
begin
  if new.status <> 'shown' then
    return new;
  end if;
  select * into v_last
    from public.translation_scripture_events
   where session_id = new.session_id
   order by created_at desc
   limit 1;
  if v_last.id is not null
     and v_last.status = 'shown'
     and v_last.reference = new.reference
     and v_last.version = new.version
     and v_last.text is not distinct from new.text
     and (v_last.display_seconds = 0
          or v_last.created_at + make_interval(secs => v_last.display_seconds) > now())
     and (v_last.display_seconds = 0
          or (new.display_seconds <> 0
              and now() + make_interval(secs => new.display_seconds)
                  <= v_last.created_at + make_interval(secs => v_last.display_seconds))) then
    return null;
  end if;
  return new;
end;
$$;
