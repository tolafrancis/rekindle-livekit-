-- 0443_webinar_attendance_close_on_end.sql
-- Webinar attendance report: fill in "time left" for anyone still marked as
-- present when the webinar ends.
--
-- Attendees self-report join/leave (WebinarAttendeeViewer ->
-- livekit-egress track-participant). If the browser is closed or killed
-- before the leave call goes out, the row stays open (left_at null), and the
-- report shows a wrong time spent. The LiveKit webhook backstop can't close
-- these: live watchers connect as `<id>-watch` and stream (HLS) viewers never
-- join LiveKit at all.
--
-- Fix: when a webinar leaves 'live'/'ending' for a past status, close every
-- open attendance row at the webinar's end time.

begin;

create or replace function public.close_webinar_attendance_on_end()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.status in ('ended', 'recording_processing', 'completed', 'cancelled')
     and old.status is distinct from new.status
     and old.status not in ('ended', 'recording_processing', 'completed', 'cancelled') then
    update public.meeting_attendance
       set left_at = greatest(joined_at, coalesce(new.ended_at, now())),
           is_active = false
     where meeting_table = 'ministry_webinars'
       and meeting_id = new.id::text
       and (is_active or left_at is null);
  end if;
  return new;
end;
$$;

drop trigger if exists trg_ministry_webinars_close_attendance on public.ministry_webinars;
create trigger trg_ministry_webinars_close_attendance
  after update of status on public.ministry_webinars
  for each row execute function public.close_webinar_attendance_on_end();

-- Backfill: webinars that already ended with rows left open.
update public.meeting_attendance a
   set left_at = greatest(a.joined_at, coalesce(w.ended_at, w.updated_at, a.joined_at)),
       is_active = false
  from public.ministry_webinars w
 where a.meeting_table = 'ministry_webinars'
   and a.meeting_id = w.id::text
   and w.status in ('ended', 'recording_processing', 'completed', 'cancelled')
   and (a.is_active or a.left_at is null);

commit;
