-- 2026-12-16 (Tola): Growth Partner and up include 300-person meetings
-- without an add-on; only Starter needs Large Meetings. livekit-token reads
-- meeting_participant_cap per plan.
update public.ministry_partner_plans
   set meeting_participant_cap = 300
 where slug in ('growth_partner', 'ministry_partner', 'ministry_plus');

-- Webinars of 1,000: a second large_audience row sized by unit_participants
-- (livekit-token uses the add-on's unit_participants as the webinar total).
-- Live seats: the plan's own, or 100 (livekit-token), the rest watch the stream. Also 300-person meetings.
update public.ministry_addon_catalog
   set label = 'Webinars up to 500, meetings up to 300'
 where addon_type = 'large_audience' and unit_participants = 500;
insert into public.ministry_addon_catalog (addon_type, label, unit_participants, price_usd, price_ngn, display_order, is_active)
select 'large_audience', 'Webinars up to 1,000, meetings up to 300', 1000, 24, 20000, 50, true
where not exists (
  select 1 from public.ministry_addon_catalog where addon_type = 'large_audience' and unit_participants = 1000
);
