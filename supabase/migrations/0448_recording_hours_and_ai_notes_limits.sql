-- 2026-12-17 (Tola picked "Proposal as written"): meeting recording and the
-- AI note taker per plan.
--
--   Plan              AI notes        Recording / month   Recordings kept
--   Free              2 meetings/mo   none                -
--   Starter           included        3 hours             7 days
--   Growth Partner    included        10 hours            30 days
--   Ministry Partner  included        20 hours            90 days
--   Ministry Plus     included        40 hours            until deleted
--
-- Add-on: +10 recording hours / month, $12 (NGN 10,000), addon_type
-- 'recording_hours' (unit_hours = 10, quantity stacks).
-- Recording hours = meeting recordings (livekit_recordings kind 'meeting',
-- the record button). Webinar/channel recordings keep counting against the
-- plan's broadcast hours as before.
-- A storage pack still overrides how long recordings are kept (the
-- ministry's own recording_retention_days setting).

begin;

alter table public.ministry_partner_plans
  add column if not exists recording_hours_included integer,
  add column if not exists recording_retention_days integer; -- null = keep until deleted

update public.ministry_partner_plans set recording_hours_included = 3,  recording_retention_days = 7    where slug = 'starter';
update public.ministry_partner_plans set recording_hours_included = 10, recording_retention_days = 30   where slug = 'growth_partner';
update public.ministry_partner_plans set recording_hours_included = 20, recording_retention_days = 90   where slug = 'ministry_partner';
update public.ministry_partner_plans set recording_hours_included = 40, recording_retention_days = null where slug = 'ministry_plus';

-- Plan card copy.
update public.ministry_partner_plans
   set features = (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(features) f
                   where f #>> '{}' not ilike '%AI note taker%' and f #>> '{}' not ilike '%recording%')
                  || jsonb_build_array('AI note taker', '3 recording hours / mo, kept 7 days')
 where slug = 'starter';
update public.ministry_partner_plans
   set features = (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(features) f
                   where f #>> '{}' not ilike '%AI note taker%' and f #>> '{}' not ilike '%recording%')
                  || jsonb_build_array('AI note taker', '10 recording hours / mo, kept 30 days')
 where slug = 'growth_partner';
update public.ministry_partner_plans
   set features = (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(features) f
                   where f #>> '{}' not ilike '%recording%')
                  || jsonb_build_array('20 recording hours / mo, kept 90 days')
 where slug = 'ministry_partner';
update public.ministry_partner_plans
   set features = (select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(features) f
                   where f #>> '{}' not ilike '%recording%')
                  || jsonb_build_array('40 recording hours / mo, kept until you delete them')
 where slug = 'ministry_plus';

-- The add-on.
alter table public.ministry_addon_catalog drop constraint if exists ministry_addon_catalog_addon_type_check;
alter table public.ministry_addon_catalog add constraint ministry_addon_catalog_addon_type_check
  check (addon_type in ('storage_pack', 'member_block', 'gift_aid', 'live_translation', 'participant_block', 'large_audience', 'large_meetings', 'recording_hours'));
alter table public.ministry_addons drop constraint if exists ministry_addons_addon_type_check;
alter table public.ministry_addons add constraint ministry_addons_addon_type_check
  check (addon_type in ('storage_pack', 'member_block', 'gift_aid', 'live_translation', 'participant_block', 'large_audience', 'large_meetings', 'recording_hours'));

insert into public.ministry_addon_catalog (addon_type, label, unit_hours, price_usd, price_ngn, display_order, is_active)
select 'recording_hours', '+10 recording hours / month', 10, 12, 10000, 47, true
where not exists (select 1 from public.ministry_addon_catalog where addon_type = 'recording_hours');

-- One status read for the server (livekit-egress) and the app.
create or replace function public.get_ministry_recording_status(p_ministry_id uuid)
returns table (
  on_paid_plan boolean,
  plan_slug text,
  recording_hours_included numeric,
  recording_hours_addon numeric,
  recording_hours_used numeric,
  recording_hours_left numeric,
  recording_retention_days integer, -- null = kept until deleted
  ai_notes_used integer,            -- this month
  ai_notes_limit integer            -- null = unlimited (paid plans)
)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_slug text;
  v_month timestamptz := date_trunc('month', now());
  v_seconds numeric;
begin
  -- Service role (edge functions) or the ministry's own leaders/staff.
  if auth.role() is distinct from 'service_role'
     and not public.is_ministry_leader(p_ministry_id, auth.uid())
     and not public.is_platform_staff(auth.uid()) then
    raise exception 'not allowed';
  end if;

  select sub.plan_type into v_slug
  from public.ministry_subscriptions sub
  where sub.ministry_id = p_ministry_id and sub.status = 'active'
  order by sub.created_at desc limit 1;

  on_paid_plan := v_slug is not null;
  plan_slug := v_slug;

  select coalesce(p.recording_hours_included, 0), p.recording_retention_days
    into recording_hours_included, recording_retention_days
  from public.ministry_partner_plans p where p.slug = v_slug;
  recording_hours_included := coalesce(recording_hours_included, 0);

  select coalesce(sum(a.quantity * coalesce(a.unit_hours, 10)), 0) into recording_hours_addon
  from public.ministry_addons a
  where a.ministry_id = p_ministry_id and a.addon_type = 'recording_hours' and a.status = 'active';

  select coalesce(sum(coalesce(r.duration_seconds,
           extract(epoch from (coalesce(r.ended_at, now()) - r.started_at)))), 0)
    into v_seconds
  from public.livekit_recordings r
  where r.kind = 'meeting'
    and r.filepath like 'recordings/%'
    and r.started_at >= v_month
    and (
      (r.meeting_table = 'ministry_video_meetings' and exists (
         select 1 from public.ministry_video_meetings m
         where m.id::text = r.meeting_id and m.ministry_id = p_ministry_id))
      or (r.meeting_table = 'live_channel_video_meetings' and exists (
         select 1 from public.live_channel_video_meetings m
         join public.live_channels c on c.id = m.channel_id
         where m.id::text = r.meeting_id and c.ministry_id = p_ministry_id))
    );
  recording_hours_used := round(v_seconds / 3600.0, 2);
  recording_hours_left := greatest(0, recording_hours_included + recording_hours_addon - recording_hours_used);

  select count(*) into ai_notes_used
  from public.meeting_ai_notes n
  where n.created_at >= v_month
    and (
      (n.source_table = 'ministry_video_meetings' and exists (
         select 1 from public.ministry_video_meetings m
         where m.id::text = n.meeting_id::text and m.ministry_id = p_ministry_id))
      or (n.source_table = 'live_channel_video_meetings' and exists (
         select 1 from public.live_channel_video_meetings m
         join public.live_channels c on c.id = m.channel_id
         where m.id::text = n.meeting_id::text and c.ministry_id = p_ministry_id))
    );
  ai_notes_limit := case when on_paid_plan then null else 2 end;

  return next;
end;
$$;

revoke all on function public.get_ministry_recording_status(uuid) from public;
grant execute on function public.get_ministry_recording_status(uuid) to authenticated, service_role;

commit;
