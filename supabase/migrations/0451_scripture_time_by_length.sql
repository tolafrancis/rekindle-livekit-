-- Live Scripture: longer passages stay on screen longer (2026-12-23, Tola).
--
-- Every verse got the ministry's flat display time (30 seconds by default),
-- so a passage like Isaiah 61:1-3 (122 words) vanished before anyone could
-- finish reading it. Now that setting is the time for a short verse, and a
-- longer passage gets one more second for each word past the first 25 (about
-- one verse). Isaiah 61:1-3 stays up a little over 2 minutes.
--
-- It lives in the database so that every way of putting a verse up gets it:
-- typed, auto-detected, the dashboard, the speaker link and older app
-- versions. It is a minimum worked out from the ministry's setting, not an
-- amount added on, so "+1 min" and Edit (which re-insert the verse) don't
-- stack it up. 0 (keep on screen) is left alone.
create or replace function public.translation_scripture_events_set_reading_time()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_base  integer;
  v_words integer;
begin
  if new.status <> 'shown' or new.display_seconds = 0 or coalesce(trim(new.text), '') = '' then
    return new;
  end if;
  select nullif(display_seconds, 0) into v_base
    from public.ministry_scripture_settings
   where ministry_id = new.ministry_id;
  -- Chinese, Japanese and Thai have no spaces to count words by, so fall
  -- back on the text's size; for spaced Latin text the word count wins.
  v_words := greatest(
    array_length(regexp_split_to_array(trim(new.text), '\s+'), 1),
    octet_length(new.text) / 8
  );
  new.display_seconds := least(3600, greatest(
    new.display_seconds,
    coalesce(v_base, 30) + greatest(0, v_words - 25)
  ));
  return new;
end;
$$;

-- BEFORE INSERT triggers run in name order: after ..._set_ministry (which
-- fills in ministry_id) and before ..._skip_repeat (which compares end times).
drop trigger if exists trg_translation_scripture_events_set_reading_time on public.translation_scripture_events;
create trigger trg_translation_scripture_events_set_reading_time
  before insert on public.translation_scripture_events
  for each row execute function public.translation_scripture_events_set_reading_time();
