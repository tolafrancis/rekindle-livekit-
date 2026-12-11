-- 0440_large_audience_addon.sql
-- Large Audience add-on + real per-plan audience limits (Tola, 2026-12-11).
--
--   * Starter price $10 -> $12 / month ($120 / year).
--   * New plan column webinar_live_seats: how many webinar attendees watch
--     live over WebRTC; the rest (up to webinar_audience_cap) get the stream.
--       Starter 100 live / 100 total, Growth 120/150, Ministry 150/300,
--       Ministry Plus 300/500. Meetings stay 150 on every plan.
--   * Two new add-ons, enforced in livekit-token:
--       'large_meetings' ($7/mo; Starter + add-on = $19): meetings up to 300.
--       'large_audience' = "Large Webinars" ($14/mo; Starter + add-on = $26):
--         webinars 300 live / 500 total, and meetings up to 300.
--   * The +50/+100/+200 participant_block add-ons are retired (never
--     enforced; none were ever bought).
-- The launch offer was switched off separately (ministry_launch_offer.is_active).

begin;

alter table public.ministry_partner_plans
  add column if not exists webinar_live_seats integer;

update public.ministry_partner_plans set usd_price_monthly = 12, usd_price_annual = 120,
  webinar_live_seats = 100, webinar_audience_cap = 100, meeting_participant_cap = 150, updated_at = now()
  where slug = 'starter';
update public.ministry_partner_plans set webinar_live_seats = 120, webinar_audience_cap = 150, meeting_participant_cap = 150, updated_at = now()
  where slug = 'growth_partner';
update public.ministry_partner_plans set webinar_live_seats = 150, webinar_audience_cap = 300, meeting_participant_cap = 150, updated_at = now()
  where slug = 'ministry_partner';
update public.ministry_partner_plans set webinar_live_seats = 300, webinar_audience_cap = 500, meeting_participant_cap = 150, updated_at = now()
  where slug = 'ministry_plus';

alter table public.ministry_addon_catalog drop constraint if exists ministry_addon_catalog_addon_type_check;
alter table public.ministry_addon_catalog add constraint ministry_addon_catalog_addon_type_check
  check (addon_type in ('storage_pack', 'member_block', 'gift_aid', 'live_translation', 'participant_block', 'large_audience', 'large_meetings'));
alter table public.ministry_addons drop constraint if exists ministry_addons_addon_type_check;
alter table public.ministry_addons add constraint ministry_addons_addon_type_check
  check (addon_type in ('storage_pack', 'member_block', 'gift_aid', 'live_translation', 'participant_block', 'large_audience', 'large_meetings'));

update public.ministry_addon_catalog set is_active = false where addon_type = 'participant_block';

-- stripe_price_id left null: ministry-checkout creates an ad-hoc price until
-- one is set (same as other add-ons before Tola created theirs).
insert into public.ministry_addon_catalog (addon_type, label, unit_participants, price_usd, price_ngn, display_order, is_active)
select 'large_meetings', 'Large Meetings: meetings up to 300', 300, 7, 6000, 48, true
where not exists (select 1 from public.ministry_addon_catalog where addon_type = 'large_meetings');
insert into public.ministry_addon_catalog (addon_type, label, unit_participants, price_usd, price_ngn, display_order, is_active)
select 'large_audience', 'Large Webinars: webinars 500 (300 live), meetings 300', 500, 14, 11500, 49, true
where not exists (select 1 from public.ministry_addon_catalog where addon_type = 'large_audience');

commit;
