// supabase/livekit-token/index.ts
//
// Phase 1 control plane for the LiveKit migration. Replaces the two-call Daily
// flow (get-or-create-room + generate-token in `daily-room`) with a single
// locally-signed JWT. This is the LINCHPIN of the migration — the grant it mints
// IS the permission model (see plan §7).
//
// 🔒 Closes the auth hole: the old flow trusted a browser boolean
//    (`isOwner: options.isHost`) and minted an owner token from it, so any user
//    could request host powers. This function IGNORES any client-supplied role
//    and derives host/speaker status SERVER-SIDE from the DB.
//
// ── Deploy (Supabase dashboard) ──────────────────────────────────────────────
//   1. Edge Functions → "Deploy a new function" → name it exactly: livekit-token
//   2. Paste this whole file as its index.ts and deploy.
//   3. Add project secrets (Edge Functions → Secrets):
//        LIVEKIT_URL      ws(s):// URL the browser connects to (e.g. wss://livekit.you.com)
//        LIVEKIT_API_KEY  same key as livekit.yaml / egress.yaml / ingress.yaml
//        LIVEKIT_API_SECRET  (>= 32 chars)
//      SUPABASE_URL / SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are project-wide.
//   4. Run migration 0145_meeting_waiting_room.sql in the SQL editor (waiting-room gate).
//
// ── Actions (POST JSON body) ─────────────────────────────────────────────────
//   { action: 'token', roomName, userName, viewerOnly?, enableWaitingRoom?, context? }
//       → { url, token, role }  |  { waiting: true }  |  403 { error:'locked' }
//   { action: 'grant-publish', roomName, identity? }        // speaker-promote (§1D)
//       → { success: true }
//   { action: 'delete-room',  roomName, context? }          // endMeetingForAll (§1E)
//   { action: 'create-room',  roomName, maxParticipants?, emptyTimeout?, context? }  // presets (§1E)
//   { action: 'room-occupancy', roomName }                 // how many OTHER real people are in the room
//
//   context = { kind?: 'meeting'|'ministry_meeting'|'channel_meeting'|'channel',
//               meetingId?, channelId? }  — used ONLY for server-side role derivation.
// ─────────────────────────────────────────────────────────────────────────────

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { AccessToken, RoomServiceClient, TokenVerifier } from 'https://esm.sh/livekit-server-sdk@2';
import { bindRoomContext } from '../_shared/roomBinding.ts';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

type Role = 'host' | 'co-host' | 'speaker' | 'attendee' | 'viewer';

// Raised 100 → 150 on 2026-12-11.
// Meeting participant cap (2026-09-21): a flat, platform-wide ceiling on real
// LiveKit participants any single ministry meeting may ever have. A meeting
// expecting more than this must be created as a Webinar instead — enforced
// at creation time in the UI (CreateMeetingForm) and, authoritatively, here
// at token-issuance. No fallback of any kind past this cap: the 151st join
// is simply denied with 'meeting_full', not redirected anywhere. (An earlier
// version of this reactively redirected overflow joiners to an HLS stream of
// the meeting — removed 2026-09-21: too fragile in practice or a real broadcast
// event, and the product decision is now "Webinar is the only path for 150+
// attendance," not a fallback a plain meeting degrades into.)
const MEETING_PARTICIPANT_CAP = 150;
// Ministries without an active paid plan get free meetings of up to 10
// people (Tola, 2026-12-16). Mirrors FREE_TIER_MEETING_LIMITS.maxParticipants
// in packages/auth/src/subscriptionEnforcement.ts.
const FREE_MEETING_PARTICIPANT_CAP = 10;

// Per-plan audience limits (2026-12-11, migration 0440). Read from the
// ministry's active plan (ministry_partner_plans.webinar_live_seats /
// webinar_audience_cap) plus two add-ons: Large Meetings (meetings 300) and
// Large Webinars, addon_type 'large_audience' (meetings 300, webinars
// 300 live / 500 total). Defaults (no plan
// row found) are the old flat values, so a lookup failure never blocks.
// Live seats 100 (Tola, 2026-12-16): webinar add-on attendees past the plan's
// own live seats watch the stream, which keeps a full hour around $12. Not
// shown to users; the billing page only shows the total.
const LARGE_AUDIENCE = { meetingCap: 300, liveSeats: 100, audienceCap: 500 };
interface AudienceLimits { meetingCap: number; liveSeats: number; audienceCap: number; largeAudience: boolean; freePlan: boolean; largeMeetings: boolean }

async function audienceLimitsFor(
  admin: ReturnType<typeof createClient>,
  kind: string | undefined,
  meetingId: string | undefined,
): Promise<AudienceLimits> {
  const limits: AudienceLimits = { meetingCap: MEETING_PARTICIPANT_CAP, liveSeats: WEBINAR_LIVE_WATCH_CAP, audienceCap: 0, largeAudience: false, freePlan: false, largeMeetings: false };
  try {
    const table = kind === 'ministry_webinar' ? 'ministry_webinars' : kind === 'ministry_meeting' ? 'ministry_video_meetings' : null;
    if (!table || !meetingId) return limits;
    const { data: row } = await admin.from(table).select('ministry_id').eq('id', meetingId).maybeSingle();
    const ministryId = (row as { ministry_id?: string } | null)?.ministry_id;
    if (!ministryId) return limits;
    const [{ data: sub, error: subError }, { data: addon }] = await Promise.all([
      admin.from('ministry_subscriptions').select('plan_type')
        .eq('ministry_id', ministryId).eq('status', 'active')
        .order('created_at', { ascending: false }).limit(1).maybeSingle(),
      admin.from('ministry_addons').select('addon_type, unit_participants')
        .eq('ministry_id', ministryId).in('addon_type', ['large_audience', 'large_meetings']).eq('status', 'active'),
    ]);
    const planSlug = (sub as { plan_type?: string } | null)?.plan_type;
    // No active plan = the free tier: meetings are capped at 10. A failed
    // lookup (subError) keeps the paid default, so a blip never shrinks a
    // paying ministry's meeting.
    if (kind === 'ministry_meeting' && !sub && !subError) {
      limits.meetingCap = FREE_MEETING_PARTICIPANT_CAP;
      limits.freePlan = true;
    }
    if (planSlug) {
      const { data: plan } = await admin.from('ministry_partner_plans')
        .select('meeting_participant_cap, webinar_live_seats, webinar_audience_cap')
        .eq('slug', planSlug).maybeSingle();
      const p = plan as { meeting_participant_cap?: number | null; webinar_live_seats?: number | null; webinar_audience_cap?: number | null } | null;
      if (p?.meeting_participant_cap) limits.meetingCap = p.meeting_participant_cap;
      if (p?.webinar_live_seats) limits.liveSeats = p.webinar_live_seats;
      if (p?.webinar_audience_cap) limits.audienceCap = p.webinar_audience_cap;
    }
    const addonRows = (addon as { addon_type: string; unit_participants: number | null }[] | null) ?? [];
    const types = addonRows.map((a) => a.addon_type);
    // Large Meetings ($7) or Large Webinars ($14) both raise meetings to 300.
    if (types.length > 0) {
      limits.meetingCap = Math.max(limits.meetingCap, LARGE_AUDIENCE.meetingCap);
      limits.largeMeetings = true;
    }
    if (types.includes('large_audience')) {
      limits.largeAudience = true;
      limits.liveSeats = Math.max(limits.liveSeats, LARGE_AUDIENCE.liveSeats);
      // Webinar size is the add-on row's unit_participants: 500, or 1,000
      // for the 1,000-attendee add-on (0445). Live seats: plan's own or 100.
      const size = Math.max(...addonRows.filter((a) => a.addon_type === 'large_audience')
        .map((a) => a.unit_participants ?? LARGE_AUDIENCE.audienceCap));
      limits.audienceCap = Math.max(limits.audienceCap, size);
    }
  } catch (e) {
    console.error('[livekit-token] audience limits lookup failed, using defaults:', e);
  }
  if (limits.audienceCap && limits.audienceCap < limits.liveSeats) limits.audienceCap = limits.liveSeats;
  return limits;
}

// What a host can do to make a meeting bigger, shown in the in-meeting
// "almost full" warning (2026-12-16): free plan -> Starter (150), a plan
// without a meeting add-on -> Large Meetings (300), otherwise a webinar.
function meetingUpgradeFor(l: AudienceLimits): 'starter' | 'large_meetings' | 'webinar' {
  if (l.freePlan) return 'starter';
  if (!l.largeMeetings && l.meetingCap < LARGE_AUDIENCE.meetingCap) return 'large_meetings';
  return 'webinar';
}

interface RequestBody {
  action?: 'token' | 'grant-publish' | 'delete-room' | 'create-room' | 'room-occupancy';
  roomName: string;
  userName?: string;
  viewerOnly?: boolean;
  enableWaitingRoom?: boolean;
  context?: {
    kind?: 'meeting' | 'ministry_meeting' | 'channel_meeting' | 'channel' | 'counselling' | 'ministry_webinar';
    meetingId?: string;
    channelId?: string;
  };
  identity?: string;        // grant-publish target (defaults to caller)
  maxParticipants?: number; // create-room preset
  emptyTimeout?: number;    // create-room preset (seconds)
  // Native Android screen share (MediaProjection): the WebView's getDisplayMedia
  // is a non-functional stub on Android (exists, always rejects — see
  // LiveKitRoomWrapper.ts's isLikelyMobileDevice), so the native layer joins the
  // SAME room as a second, publish-only connection under a derived identity and
  // publishes the screen capture with LiveKit's native Android SDK. Mirrors the
  // RLT translation bot's existing "second real participant, filtered out of the
  // normal list, track merged back in" pattern (see LiveKitRoomWrapper.ts's
  // rlt-bot- handling) — never a client-chosen identity, always `<caller's own
  // resolved identity>-screenshare`, so this can't be used to spoof anyone else.
  asScreenShareShadow?: boolean;
  /** With asScreenShareShadow: the token the caller joined the room with.
   *  Required for guests, whose identity is random per token: the shadow
   *  must be named after the identity they're actually connected as. */
  joinToken?: string;
  /** Webinar attendee watching live over WebRTC (WebinarLiveView) instead of
   *  the HLS stream: a hidden, subscribe-only seat, capped at
   *  WEBINAR_LIVE_WATCH_CAP per webinar. */
  webinarWatch?: boolean;
}

// Webinar live-watch cap (2026-12-11, Tola picked 120). The HLS stream runs
// 15–25s behind the stage, so attendees now watch over WebRTC as hidden,
// subscribe-only participants (~1s behind). Each of those costs LiveKit
// minutes + bandwidth, so only the first WEBINAR_LIVE_WATCH_CAP get one;
// past that the token is refused with 'webinar_live_full' and the client
// falls back to the HLS stream (whose cost doesn't grow with the audience).
const WEBINAR_LIVE_WATCH_CAP = 120;

// meetings tables that carry host_id, keyed by context.kind.
// NOTE: 'ministry_video_meetings' and 'live_channel_video_meetings' are confirmed
// to have host_id (verified at their insert sites). The plain 'meetings' table's
// host column is UNCONFIRMED — rows are created outside the client. If it isn't
// 'host_id', change it here. Failure is safe: an unknown column yields no host
// match, so a caller is never wrongly granted host. Confirm with:
//   select column_name from information_schema.columns where table_name='meetings';
const HOST_TABLE: Record<string, string> = {
  meeting: 'meetings',
  ministry_meeting: 'ministry_video_meetings',
  channel_meeting: 'live_channel_video_meetings',
  ministry_webinar: 'ministry_webinars',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...corsHeaders },
  });

// ws(s):// (browser signaling URL) → http(s):// (server API URL for RoomServiceClient).
const httpUrl = (wsUrl: string) => wsUrl.replace(/^ws/, 'http');

// Deno's fetch (which the LiveKit server SDK calls under the hood) has no
// default timeout. If LIVEKIT_URL points at a host that accepts the TCP
// connection but never responds (a stale IP, a firewalled port), an awaited
// SDK call hangs forever, the whole function invocation hangs with it, and
// the client's own invoke() never gets a response to catch — the "Connecting…"
// spinner spins forever with nothing logged anywhere. Race every such call
// against a timer so a misbehaving LiveKit server always surfaces as an error.
function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    }),
  ]);
}

/**
 * Derive the caller's role from the DB. NEVER trusts the client. Absent any
 * server-verifiable proof of host/speaker, the caller is an attendee (or viewer
 * when viewerOnly is requested) — the hole stays closed by default.
 */
async function resolveRole(
  admin: ReturnType<typeof createClient>,
  userId: string,
  body: RequestBody,
): Promise<Role> {
  const ctx = body.context ?? {};

  // Counselling: counselling_sessions.counsellor_id → counsellors.id → counsellors.user_id.
  // Two hops because counsellor_id references the counsellors row, not auth.users.
  // Fail-safe: any miss/error leaves the caller as attendee (never wrongly host).
  if (ctx.kind === 'counselling' && ctx.meetingId) {
    const { data: s } = await admin
      .from('counselling_sessions').select('counsellor_id').eq('id', ctx.meetingId).maybeSingle();
    const counsellorId = (s as { counsellor_id?: string } | null)?.counsellor_id;
    if (counsellorId) {
      const { data: c } = await admin
        .from('counsellors').select('user_id').eq('id', counsellorId).maybeSingle();
      if ((c as { user_id?: string } | null)?.user_id === userId) return 'host';
    }
  }

  // Host: meetings.host_id / ministry_video_meetings.host_id /
  // live_channel_video_meetings.host_id, or live_channels.owner_id for broadcast.
  const table = HOST_TABLE[ctx.kind ?? 'meeting'];
  if (ctx.meetingId && table) {
    const { data } = await admin.from(table).select('host_id').eq('id', ctx.meetingId).maybeSingle();
    if (data && (data as { host_id?: string }).host_id === userId) return 'host';
  }
  if (ctx.channelId) {
    const { data } = await admin.from('live_channels').select('owner_id').eq('id', ctx.channelId).maybeSingle();
    if (data && (data as { owner_id?: string }).owner_id === userId) return 'host';
  }

  // Speaker: a row in live_channel_speakers for this channel + user (promoted).
  if (ctx.channelId) {
    const { data } = await admin
      .from('live_channel_speakers')
      .select('user_id')
      .eq('channel_id', ctx.channelId)
      .eq('user_id', userId)
      .maybeSingle();
    if (data) return 'speaker';
  }

  // Webinar speaker: either pre-assigned and confirmed (webinar_speakers,
  // set before the event) or live-promoted (webinar_speaker_requests, the
  // request-to-speak handshake — see packages/live/src/webinar). Attendees
  // never resolve past this to anything but 'attendee'/'viewer' — Phase 1
  // never mints them a room-join token at all (they're HLS-only), but this
  // still guards the case a client calls livekit-token directly anyway.
  if (ctx.kind === 'ministry_webinar' && ctx.meetingId) {
    const { data: confirmed } = await admin
      .from('webinar_speakers')
      .select('role')
      .eq('webinar_id', ctx.meetingId)
      .eq('user_id', userId)
      .eq('status', 'confirmed')
      .maybeSingle();
    // A co-host carries 'co-host' in their LiveKit metadata so the room
    // gives them the host's in-call controls (useDailyRoom's isModerator).
    if (confirmed) return (confirmed as { role?: string }).role === 'co-host' ? 'co-host' : 'speaker';

    const { data: accepted } = await admin
      .from('webinar_speaker_requests')
      .select('user_id')
      .eq('webinar_id', ctx.meetingId)
      .eq('user_id', userId)
      .eq('status', 'accepted')
      .maybeSingle();
    if (accepted) return 'speaker';
  }

  return body.viewerOnly ? 'viewer' : 'attendee';
}

/**
 * Tenant/entitlement gate (§3b): may this caller join this room AT ALL? resolveRole
 * only decides host vs viewer — without this, any authenticated user could mint a
 * viewer token for ANOTHER church's meeting. Fail closed for the tenant cases.
 *
 * NOTE (robust hardening, tracked in docs phase4-rls-audit §3b): entitlement here is
 * derived from client-supplied context.{kind,meetingId}. A fully robust design binds
 * the tenant to the ROOM NAME (e.g. `ministry:<ministryId>:<meetingId>`) so a client
 * cannot spoof `kind` to dodge the membership check. That naming convention spans room
 * creation + join sites (client) and is a follow-up.
 */
async function isEntitled(
  admin: ReturnType<typeof createClient>,
  userId: string,
  body: RequestBody,
): Promise<boolean> {
  const ctx = body.context ?? {};

  // Ministry meeting — the meeting's share link is the invite (Tola's
  // decision, 2026-10-04). Guests holding it already join without any
  // membership check, so a signed-in non-member holding the same link joins
  // too: before this, joining as a guest worked while signing in got 403
  // not_entitled. The meeting still has to exist; access_level only decides
  // who sees it listed in the app.
  if (ctx.kind === 'ministry_meeting' && ctx.meetingId) {
    const { data: m } = await admin
      .from('ministry_video_meetings').select('ministry_id').eq('id', ctx.meetingId).maybeSingle();
    return !!(m as { ministry_id?: string } | null)?.ministry_id;
  }

  // Ministry webinar — public webinars bypass membership (anyone can watch/
  // join per its own is_public flag); private ones require membership like
  // a ministry meeting. Only host/co-host/speakers ever reach this function
  // in Phase 1 (attendees are HLS-only), but the same gate applies to them.
  if (ctx.kind === 'ministry_webinar' && ctx.meetingId) {
    const { data: w } = await admin
      .from('ministry_webinars').select('ministry_id, is_public').eq('id', ctx.meetingId).maybeSingle();
    const webinar = w as { ministry_id?: string; is_public?: boolean } | null;
    if (webinar?.is_public) return true;
    const mid = webinar?.ministry_id;
    if (!mid) return false;
    const { data: mem } = await admin
      .from('ministry_group_members').select('user_id')
      .eq('ministry_id', mid).eq('user_id', userId).maybeSingle();
    if (mem) return true;
    const { data: g } = await admin
      .from('ministry_groups').select('id')
      .eq('id', mid).or(`owner_id.eq.${userId},leader_id.eq.${userId}`).maybeSingle();
    return !!g;
  }

  // Counselling — the session's client (the counsellor already resolves to host).
  if (ctx.kind === 'counselling' && ctx.meetingId) {
    const { data: s } = await admin
      .from('counselling_sessions').select('user_id').eq('id', ctx.meetingId).maybeSingle();
    return (s as { user_id?: string } | null)?.user_id === userId;
  }

  // Channels are audience-facing broadcasts (no is_public flag on live_channels) and
  // plain meetings have no reliable roster — left permissive; see the §3b note above.
  return true;
}

/** The grant matrix (plan §7) as code. */
function grantFor(role: Role, room: string) {
  const base = { room, roomJoin: true, canSubscribe: true, canPublishData: true };
  switch (role) {
    case 'host':
      return { ...base, canPublish: true, roomAdmin: true };
    case 'co-host':
    case 'speaker':
    case 'attendee':
      return { ...base, canPublish: true };
    case 'viewer':
      return { ...base, canPublish: false };
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed. Use POST.' }, 405);

  try {
    const LIVEKIT_URL = Deno.env.get('LIVEKIT_URL');
    const LIVEKIT_API_KEY = Deno.env.get('LIVEKIT_API_KEY');
    const LIVEKIT_API_SECRET = Deno.env.get('LIVEKIT_API_SECRET');
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY');
    const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

    if (!LIVEKIT_URL || !LIVEKIT_API_KEY || !LIVEKIT_API_SECRET) {
      return json({ error: 'LiveKit secrets not configured (LIVEKIT_URL/API_KEY/API_SECRET).' }, 500);
    }

    const body = (await req.json()) as RequestBody;
    if (!body.roomName) return json({ error: 'roomName is required' }, 400);

    // 1) Authenticate the caller via their Supabase JWT.
    const userClient = createClient(SUPABASE_URL!, SUPABASE_ANON_KEY!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    });
    const { data: { user } } = await userClient.auth.getUser();

    // Service-role client for role lookups (bypasses RLS so host detection is reliable).
    const admin = createClient(SUPABASE_URL!, SUPABASE_SERVICE_ROLE_KEY!);
    const svc = new RoomServiceClient(httpUrl(LIVEKIT_URL), LIVEKIT_API_KEY, LIVEKIT_API_SECRET);

    const action = body.action ?? 'token';

    // GUEST ACCESS (§ public share links): a caller with no Supabase session may
    // request a JOIN token only, and can NEVER be host/speaker — the auth hole
    // stays closed because guest role is derived here, not from the client. The
    // admin actions (delete/create room, grant-publish) still require a real user.
    const isGuest = !user;
    if (isGuest && action !== 'token' && action !== 'room-occupancy') {
      return json({ error: 'Unauthorized' }, 401);
    }
    // Stable per-connection identity: real users key on their uid; guests get a
    // random one so LiveKit never collapses two guests into one participant.
    const identity = user?.id ?? `guest-${crypto.randomUUID()}`;

    // Room binding (2026-10-10): roles below come from body.context, but every
    // action runs against body.roomName. Keep only the part of the context that
    // genuinely owns this room, so being host of one meeting/channel can't be
    // replayed against someone else's room. room-occupancy only reveals a
    // head count, so it stays unbound.
    if (action !== 'room-occupancy') {
      const bound = await bindRoomContext(admin, body.roomName, body.context);
      if (!bound.ok) return json({ error: 'room_mismatch' }, 403);
      // A join token (and anything a non-host does) needs a room we can
      // identify; an unbound room has no owner, so nobody may manage it either.
      if (!bound.bound) return json({ error: 'context_required' }, 400);
      body.context = bound.ctx as RequestBody['context'];
    }
    const kind = body.context?.kind;

    // Guests: public share links exist for meetings, channels and webinars only.
    // Never counselling (a private 1:1 session). Channel broadcasts and webinars
    // are watch-only for guests; meetings honour the viewerOnly request.
    if (isGuest && action === 'token' && kind === 'counselling') {
      return json({ error: 'Unauthorized' }, 401);
    }
    const guestRole: Role = body.viewerOnly || kind === 'channel' || kind === 'ministry_webinar' ? 'viewer' : 'attendee';

    const role: Role = isGuest ? guestRole : await resolveRole(admin, user!.id, body);
    const isHost = role === 'host';

    // ── Room occupancy (read-only) ─────────────────────────────────────────
    // The meetings tables' participant_count / is_active are maintained by
    // clients and drift (stale read-modify-write). Clients ask LiveKit itself
    // — the source of truth for who is actually connected — before marking a
    // meeting ended on leave, and before telling someone "the host ended
    // this meeting". Counts real people other than the caller: excludes the
    // caller's own identity and screen-share shadow, translation bots
    // (rlt-bot-*), hidden participants and recording/egress participants.
    // A room that doesn't exist (deleted by "End for all", or never created)
    // is simply 0. Deliberately needs no role: it only reveals a head count.
    if (action === 'room-occupancy') {
      let participants: Array<{ identity: string; kind?: number; permission?: { hidden?: boolean } }> = [];
      try {
        participants = (await svc.listParticipants(body.roomName)) as typeof participants;
      } catch {
        participants = []; // room not found = nobody there
      }
      const EGRESS_KIND = 2; // livekit ParticipantInfo.Kind.EGRESS
      const others = participants.filter((p) =>
        !p.permission?.hidden &&
        p.kind !== EGRESS_KIND &&
        !p.identity.startsWith('rlt-bot-') &&
        !p.identity.endsWith('-screenshare') &&
        (isGuest || p.identity !== user!.id),
      );
      return json({ occupants: others.length });
    }

    // ── Non-token admin actions ────────────────────────────────────────────
    if (action === 'delete-room') {
      if (!isHost) return json({ error: 'Only the host can end the meeting' }, 403);
      await svc.deleteRoom(body.roomName).catch(() => {}); // idempotent
      return json({ success: true });
    }

    if (action === 'create-room') {
      if (!isHost) return json({ error: 'Only the host can preset the room' }, 403);
      await svc.createRoom({
        name: body.roomName,
        emptyTimeout: body.emptyTimeout ?? 300,
        maxParticipants: body.maxParticipants ?? 0,
      }).catch(() => {}); // already exists = fine
      return json({ success: true });
    }

    if (action === 'grant-publish') {
      // Speaker-promote (§1D): viewer-only tokens have canPublish:false, so the
      // SFU rejects publishing until permissions are widened server-side.
      const target = body.identity ?? user!.id;
      // Promoting someone else requires host; promoting yourself requires a
      // verified speaker row (you were accepted as a speaker).
      const allowed = target === user!.id ? role === 'speaker' || role === 'co-host' || isHost : isHost;
      if (!allowed) return json({ error: 'Not permitted to grant publish' }, 403);
      await svc.updateParticipant(body.roomName, target, undefined, {
        canPublish: true,
        canSubscribe: true,
        canPublishData: true,
      });
      return json({ success: true });
    }

    // ── action === 'token' ───────────────────────────────────────────────────

    // Gate: tenant entitlement (§3b) — a token must never let the caller into a
    // room they aren't entitled to. Host/speaker already proven; everyone else
    // (attendee/viewer) must pass isEntitled for the tenant-scoped kinds.
    // Guests arrive via a public share link, so they skip the tenant-membership
    // entitlement check (it is keyed on a user id they don't have). They are
    // still capped at viewer/attendee and remain subject to the locked-room gate.
    if (!isGuest && role !== 'host' && role !== 'co-host' && role !== 'speaker') {
      if (!(await isEntitled(admin, user!.id, body))) {
        return json({ error: 'not_entitled' }, 403);
      }
    }

    // Gate: locked room (§1C) — enforced at issuance, replacing the advisory
    // client-side lock. Read the room's metadata; if it doesn't exist yet
    // (auto-create), it isn't locked.
    if (!isHost) {
      try {
        const rooms = await withTimeout(svc.listRooms([body.roomName]), 8000, 'listRooms');
        const meta = rooms[0]?.metadata ? JSON.parse(rooms[0].metadata) : {};
        if (meta.locked) return json({ error: 'locked' }, 403);
      } catch { /* room not present / API blip / timeout → treat as unlocked */ }
    }

    // Screen-share shadow connection (native Android only — see RequestBody's
    // asScreenShareShadow doc comment): mint immediately with a derived identity
    // and a minimal publish-only grant, skipping the waiting-room re-enqueue below
    // entirely — the caller is already IN the room under their real identity by
    // the time they'd ever request this, so queueing a second time would be wrong,
    // not just redundant. A viewer can't publish at all (grantFor already denies
    // canPublish for that role), so screen share is denied here the same way.
    if (body.asScreenShareShadow) {
      // A guest's identity is minted fresh for every token, so the shadow used
      // to get a different random guest id from the one actually in the room:
      // nobody's tile matched it and the share was invisible (2026-10-10).
      // Take the identity and role from the guest's own join token instead,
      // after checking it's one we signed for this room. Expiry doesn't
      // matter (LiveKit refreshes tokens of connected clients).
      let baseIdentity = identity;
      let shadowRole: Role = role;
      if (isGuest) {
        if (!body.joinToken) return json({ error: 'join_token_required' }, 400);
        try {
          const g = await new TokenVerifier(LIVEKIT_API_KEY, LIVEKIT_API_SECRET).verify(body.joinToken, 12 * 60 * 60);
          if (!g.sub?.startsWith('guest-') || g.video?.room !== body.roomName || !g.video?.roomJoin) {
            return json({ error: 'Not a participant of this room' }, 403);
          }
          baseIdentity = g.sub;
          const meta = g.metadata ? JSON.parse(g.metadata) : {};
          shadowRole = meta.role === 'attendee' ? 'attendee' : 'viewer';
        } catch {
          return json({ error: 'Invalid room token' }, 401);
        }
      }
      if (shadowRole === 'viewer') return json({ error: 'Viewers cannot share their screen' }, 403);
      const shadowIdentity = `${baseIdentity}-screenshare`;
      const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
        identity: shadowIdentity,
        name: `${body.userName ?? user?.email ?? 'Guest'} (screen share)`,
        metadata: JSON.stringify({ role: shadowRole, guest: isGuest, screenShareShadow: true }),
        ttl: '2h',
      });
      at.addGrant({ room: body.roomName, roomJoin: true, canPublish: true, canSubscribe: false, canPublishData: false });
      return json({ url: LIVEKIT_URL, token: await at.toJwt(), role: shadowRole });
    }

    // Gate: waiting room (§1C/§3D) — non-hosts get queued instead of a token,
    // UNLESS a host has already admitted them (status='admitted' → fall through
    // and mint the token; that's how admitFromWaitingRoom lets the client back in).
    if (body.enableWaitingRoom && !isHost && isGuest) {
      // The queue is keyed on a user id a guest doesn't have, so a guest could
      // never be admitted; before 2026-10-10 they simply skipped it instead.
      return json({ error: 'sign_in_required' }, 403);
    }
    if (body.enableWaitingRoom && !isHost && !isGuest) {
      const meetingKey = body.context?.meetingId ?? body.roomName;
      const { data: existing } = await admin
        .from('meeting_waiting_room')
        .select('status')
        .eq('meeting_id', meetingKey)
        .eq('user_id', user!.id)
        .maybeSingle();

      if ((existing as { status?: string } | null)?.status === 'rejected') {
        return json({ error: 'rejected' }, 403);
      }
      if ((existing as { status?: string } | null)?.status !== 'admitted') {
        await admin.from('meeting_waiting_room').upsert(
          {
            meeting_id: meetingKey,
            user_id: user!.id,
            name: body.userName ?? user!.email ?? 'Guest',
            status: 'waiting',
          },
          { onConflict: 'meeting_id,user_id' },
        );
        return json({ waiting: true });
      }
      // admitted → continue to mint the token below.
    }

    // Gate: meeting participant cap — a meeting may never exceed
    // MEETING_PARTICIPANT_CAP real participants. Host always gets a real seat
    // regardless of headcount (so the meeting can always be ended/managed).
    // Scoped to ministry_meeting only — channels/counselling/webinars have
    // their own, different capacity models (webinars are HLS-only for
    // attendees from the start; see packages/live/src/webinar). No fallback:
    // the join is simply denied.
    if (!isHost && body.context?.kind === 'ministry_meeting') {
      let realCount = 0;
      try {
        const participants = await withTimeout(svc.listParticipants(body.roomName), 8000, 'listParticipants');
        // Only real people take a seat: not the hidden caption agent or
        // translation listeners, the translation bot, screen-share shadows or
        // recording/stream egress (2026-10-10, those used to count).
        const EGRESS_KIND = 2; // livekit ParticipantInfo.Kind.EGRESS
        realCount = participants.filter((p) =>
          !p.permission?.hidden && p.kind !== EGRESS_KIND &&
          !p.identity.startsWith('caption-agent-') && !p.identity.startsWith('rlt-') &&
          !p.identity.endsWith('-screenshare'),
        ).length;
      } catch { /* room not up yet → 0 real participants */ }

      const { meetingCap } = await audienceLimitsFor(admin, body.context?.kind, body.context?.meetingId);
      if (realCount >= meetingCap) {
        // Tell the hosts in the room someone was turned away (2026-12-16), so
        // they can upgrade mid-meeting. Sent by the server, so it has no
        // sender identity and no participant can fake it. 0 = RELIABLE.
        try {
          await withTimeout(svc.sendData(
            body.roomName,
            new TextEncoder().encode(JSON.stringify({ type: 'meeting-capacity-full', cap: meetingCap })),
            0 as never,
            {},
          ), 3000, 'sendData');
        } catch (e) { console.warn('[livekit-token] capacity notice not sent:', e); }
        return json({ error: 'meeting_full', cap: meetingCap }, 403);
      }
    }

    // Webinar live watching — see WEBINAR_LIVE_WATCH_CAP. Always watch-only,
    // whatever the caller's role, and always hidden so the stage, the
    // participant lists and the head counts never see attendees. Its own
    // "-watch" identity, so a host/speaker who also opens the attendee view
    // can't kick their real stage connection out as a duplicate identity.
    if (body.webinarWatch) {
      if (kind !== 'ministry_webinar') return json({ error: 'webinar_only' }, 400);
      let watching = 0;
      try {
        const participants = await withTimeout(svc.listParticipants(body.roomName), 8000, 'listParticipants');
        watching = participants.filter((p) => {
          try { return !!JSON.parse(p.metadata || '{}').webinarWatch; } catch { return false; }
        }).length;
      } catch { /* room not up yet → nobody watching */ }
      // Live seats + total audience come from the ministry's plan and the
      // Large Audience add-on. Past the live seats the client falls back to
      // the stream; it uses audienceCap to show "This webinar is full" once
      // the stream is full too (counted from realtime presence, client-side:
      // stream viewers never touch LiveKit, so there is no server gate).
      const lim = await audienceLimitsFor(admin, kind, body.context?.meetingId);
      if (watching >= lim.liveSeats) {
        return json({ error: 'webinar_live_full', liveSeats: lim.liveSeats, audienceCap: lim.audienceCap }, 403);
      }

      const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
        identity: `${identity}-watch`,
        name: body.userName ?? user?.email ?? 'Guest',
        metadata: JSON.stringify({ role: 'viewer', guest: isGuest, webinarWatch: true }),
        ttl: '4h',
      });
      at.addGrant({
        room: body.roomName, roomJoin: true, canSubscribe: true,
        canPublish: false, canPublishData: false, hidden: true,
      });
      return json({ url: LIVEKIT_URL, token: await at.toJwt(), role: 'viewer' });
    }

    // Display picture (shown in place of the initial-letter avatar when a
    // participant's camera is off) — looked up once here at join time and
    // carried in LiveKit metadata (same channel role/guest already ride), so
    // every other participant's tile reads it off p.metadata for free instead
    // of each tile doing its own profile lookup. Guests have no profile row.
    let avatarUrl: string | undefined;
    if (!isGuest) {
      const { data: prof } = await admin
        .from('user_profiles')
        .select('avatar_url')
        .eq('user_id', user!.id)
        .maybeSingle();
      avatarUrl = (prof as { avatar_url?: string } | null)?.avatar_url || undefined;
    }

    // Mint the JWT.
    const at = new AccessToken(LIVEKIT_API_KEY, LIVEKIT_API_SECRET, {
      identity,
      name: body.userName ?? user?.email ?? 'Guest',
      metadata: JSON.stringify({ role, guest: isGuest, avatarUrl }),
      ttl: '2h',
    });
    at.addGrant(grantFor(role, body.roomName));

    // Hosts and co-hosts of a ministry meeting get the meeting's participant
    // limit, so the meeting can warn them before it fills up (2026-12-16).
    let capacity: { cap: number; upgrade: string } | undefined;
    if (kind === 'ministry_meeting' && (role === 'host' || role === 'co-host')) {
      const lim = await audienceLimitsFor(admin, kind, body.context?.meetingId);
      capacity = { cap: lim.meetingCap, upgrade: meetingUpgradeFor(lim) };
    }

    return json({ url: LIVEKIT_URL, token: await at.toJwt(), role, capacity });
  } catch (error) {
    console.error('livekit-token error:', error);
    return json({ error: error instanceof Error ? error.message : 'Unknown error' }, 500);
  }
});
