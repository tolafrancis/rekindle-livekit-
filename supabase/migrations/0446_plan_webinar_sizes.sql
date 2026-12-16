-- 2026-12-16 (Tola): bigger webinars on the higher plans so Growth+ never
-- has less than Starter + the webinar add-on. Live seats are backend only
-- (the rest watch the stream); users see just the total.
update public.ministry_partner_plans p
   set webinar_audience_cap = v.cap, webinar_live_seats = v.live
  from (values ('growth_partner', 300, 100), ('ministry_partner', 500, 150), ('ministry_plus', 1000, 300)) as v(slug, cap, live)
 where p.slug = v.slug;
