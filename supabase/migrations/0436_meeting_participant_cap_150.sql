-- 0436_meeting_participant_cap_150.sql
-- 2026-12-11: the flat meeting participant cap is raised from 100 to 150
-- (enforced by MEETING_PARTICIPANT_CAP in livekit-token/index.ts and the
-- ministry meeting form). This only keeps the stored, informational column
-- in step with that, as 0361 did for 100. Nothing reads it for enforcement.

begin;

update public.ministry_partner_plans set meeting_participant_cap = 150;

commit;
