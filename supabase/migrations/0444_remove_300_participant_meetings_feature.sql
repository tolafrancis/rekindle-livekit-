-- Ministry Partner's feature list said "300-participant meetings", but every
-- plan's meetings are capped at 150 (livekit-token MEETING_PARTICIPANT_CAP);
-- 300 needs the Large Meetings or Large Webinars add-on (0440). Drop the line.
update public.ministry_partner_plans
   set features = features - '300-participant meetings'
 where features ? '300-participant meetings';
