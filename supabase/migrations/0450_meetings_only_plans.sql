-- =====================================================================
-- 0450: ReKindle Meetings — meetings-only plans (2026-12-23)
--
-- A "ReKindle Meetings" workspace is an ordinary ministry_groups row with
-- settings.workspace_type = 'meetings' (no column needed: the app reads it
-- from settings, like modules/content_mode). It signs up at /meetings and
-- only sees Meetings + Settings.
--
-- This migration adds the two plans those workspaces buy:
--   * Meetings       $12 / NGN 8,000   — 100 people, 40 meeting h, 10 recording h kept 30 days
--   * Meetings Pro   $19 / NGN 14,000  — 300 people, 60 meeting h, 20 recording h kept 90 days
-- Prices decided by Tola 2026-12-23 (same as Starter / Starter + Large
-- Meetings). The limits are plain columns: change them here or in Platform
-- Admin > Partner Plans, no code change needed.
--
--   plan_family   'ministry' | 'meetings'. The billing page lists only the
--                 family that matches the workspace.
--   capabilities  jsonb of MinistryCaps flags copied onto
--                 ministry_subscriptions.features at subscribe time
--                 (ministry-billing-webhook / ministry-checkout). Needed
--                 because the webhook sets broadcast/video limits to -1 for
--                 every plan, which would otherwise switch on the live
--                 channel and webinars.
-- =====================================================================

begin;

-- Same class of bug 0270 fixed: a stale CHECK silently drops paid
-- subscriptions. Add the new slugs before any row can use them.
alter table public.ministry_subscriptions
  drop constraint if exists ministry_subscriptions_plan_type_check;
alter table public.ministry_subscriptions
  add constraint ministry_subscriptions_plan_type_check
  check (plan_type = any (array['starter', 'growth_partner', 'ministry_partner', 'ministry_plus', 'meetings', 'meetings_pro']));

alter table public.ministry_partner_plans
  add column if not exists plan_family text not null default 'ministry',
  add column if not exists capabilities jsonb;

alter table public.ministry_partner_plans
  drop constraint if exists ministry_partner_plans_plan_family_check;
alter table public.ministry_partner_plans
  add constraint ministry_partner_plans_plan_family_check
  check (plan_family in ('ministry', 'meetings'));

insert into public.ministry_partner_plans (
  slug, name, plan_family, min_members, max_members,
  usd_price_monthly, usd_price_annual, ngn_price_monthly, ngn_price_annual,
  storage_gb, meeting_hours_included, broadcast_hours_included, translation_hours_included,
  meeting_participant_cap, webinar_audience_cap, webinar_live_seats,
  recording_hours_included, recording_retention_days,
  features, capabilities, is_active, display_order
) values
(
  'meetings', 'Meetings', 'meetings', 0, 25,
  12, 120, 8000, 80000,
  5, 40, 0, 3,
  100, null, null,
  10, 30,
  '["Meetings of up to 100 people","40 meeting hours / mo","10 recording hours / mo, kept 30 days","AI meeting notes","Live Scripture on screen","Recurring meetings with one link","Attendance reports (CSV and PDF)"]'::jsonb,
  '{"interactiveMeetings":true,"recordMeetings":true,"liveChannels":false,"webinars":false,"crmChannels":false,"broadcastMessaging":false,"branding":false,"manageTeam":false}'::jsonb,
  true, 10
),
(
  'meetings_pro', 'Meetings Pro', 'meetings', 0, 25,
  19, 190, 14000, 140000,
  10, 60, 0, 10,
  300, null, null,
  20, 90,
  '["Meetings of up to 300 people","60 meeting hours / mo","20 recording hours / mo, kept 90 days","AI meeting notes","Live Scripture on screen","10 hours of live captions / mo","Recurring meetings with one link","Attendance reports (CSV and PDF)"]'::jsonb,
  '{"interactiveMeetings":true,"recordMeetings":true,"liveChannels":false,"webinars":false,"crmChannels":false,"broadcastMessaging":false,"branding":false,"manageTeam":false}'::jsonb,
  true, 11
)
on conflict (slug) do nothing;

commit;
