// supabase/livekit-egress/index.ts
//
// Phase 5 (§12) — meeting recording via LiveKit Egress, replacing Daily/Mux cloud
// recording. Records the room composite to S3 as HLS segments (VOD-playable) and
// tracks every output in the livekit_recordings table (self-hosted = we own the
// bookkeeping; nothing auto-stops or auto-lists — see plan §6F / risk register).
//
// Phase 6 extends this same function with HLS-broadcast egress (start-hls) and
// per-destination RTMP egress (simulcast).
//
// ── Deploy (Supabase dashboard) ──────────────────────────────────────────────
//   1. Edge Functions → "Deploy a new function" → name it exactly: livekit-egress
//   2. Paste this whole file as its index.ts and deploy.
//   3. Secrets (in addition to LIVEKIT_URL/API_KEY/API_SECRET + SUPABASE_*):
//        S3_ACCESS_KEY, S3_SECRET, S3_BUCKET, S3_REGION, S3_ENDPOINT
//        S3_PUBLIC_BASE  (public base URL for playback; defaults to S3_ENDPOINT/S3_BUCKET)
//   4. Run migration 0146_livekit_recordings.sql.
//
// ── Actions (POST JSON body) ─────────────────────────────────────────────────
//   { action:'start-recording', roomName, meetingId?, context?, recordingLayout? }   → { egressId, recordingId, playbackUrl }
//       recordingLayout: 'gallery' (default, LiveKit's built-in grid) | 'speaker' | 'dual' |
//       'screen-speaker' | 'screen-dual' — the last four render the app's recording
//       template (RECORDING_TEMPLATE_URL, default https://app.rekindlebc.com/recording-template),
//       which follows the host's spotlight order from the room metadata.
//   { action:'stop-recording',  roomName, egressId?, context? }
//   { action:'list-recordings', channelId? , meetingId?, roomName? } → { recordings: [...] }
//   { action:'delete-webinar', webinarId } → { success: true }  (webinar manager/ministry admin only —
//                                              deletes S3 recording files + every dependent row)
//   { action:'track-participant', event:'join'|'leave', meetingId, participantId,
//     participantName?, isGuest?, context? } → { success: true }
//   { action:'list-participants', meetingId, context } → { participants: [...], totalCount }  (host only)
//   6A broadcast: { action:'start-hls', roomName, channelId, context } → { egressId, playbackUrl }
//                 { action:'stop-hls',  channelId, context }
//   6C simulcast: { action:'add-simulcast',    roomName, channelId, platform, serverUrl, streamKey, context }
//                   (saves the destination; starts it now only if already live, else on start-hls)
//                 { action:'remove-simulcast', channelId, platform, context }
//                 { action:'list-simulcast',   channelId }
// ─────────────────────────────────────────────────────────────────────────────

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { EgressClient, RoomServiceClient, SegmentedFileOutput, EncodedFileOutput, S3Upload, TrackSource } from 'https://esm.sh/livekit-server-sdk@2';
import { AwsClient } from 'https://esm.sh/aws4fetch@1';
import { bindRoomContext } from '../_shared/roomBinding.ts';
import { liveCompositeOpts, simulcastTable, simulcastIdCol, isRoomNotFound, startSimulcastEgresses, stopSimulcastEgresses } from '../_shared/simulcast.ts';

// The host's recording layout choices (packages/live/src/layout/meetingLayout.ts).
// Every one but 'gallery' renders packages/live/src/components/RecordingTemplatePage.tsx.
const RECORDING_LAYOUTS = ['gallery', 'speaker', 'dual', 'screen-speaker', 'screen-dual'];

// Plain S3 REST delete helpers (2026-09-23, delete-webinar action) — S3Upload
// above is livekit-server-sdk's egress-output config, not a general client;
// deleting arbitrary keys needs real REST calls. Mirrored from
// ministry-retention-sweep/index.ts rather than imported — each edge
// function here is deployed independently, no shared module between them in
// this repo (see that function's own resolveMinistryId comment for the same
// convention).
interface S3DeleteConfig {
  accessKey: string;
  secret: string;
  bucket: string;
  region: string;
  endpoint: string;
}
function bucketRootUrl(cfg: S3DeleteConfig): string {
  const trimmed = cfg.endpoint.replace(/\/+$/, '');
  return trimmed.endsWith(`/${cfg.bucket}`) ? trimmed : `${trimmed}/${cfg.bucket}`;
}
async function listKeys(client: AwsClient, cfg: S3DeleteConfig, prefix: string): Promise<string[]> {
  const url = `${bucketRootUrl(cfg)}?list-type=2&prefix=${encodeURIComponent(prefix)}`;
  const res = await client.fetch(url);
  if (!res.ok) {
    console.error('[livekit-egress] delete-webinar: S3 list failed:', res.status, await res.text());
    return [];
  }
  const xml = await res.text();
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
}
async function deleteKey(client: AwsClient, cfg: S3DeleteConfig, key: string): Promise<void> {
  const res = await client.fetch(`${bucketRootUrl(cfg)}/${key}`, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) console.error(`[livekit-egress] delete-webinar: S3 delete failed for ${key}:`, res.status);
}
async function deletePrefix(client: AwsClient, cfg: S3DeleteConfig, prefix: string): Promise<void> {
  const keys = await listKeys(client, cfg, prefix);
  // Real bug found live (2026-09-23): a segmented HLS recording can easily
  // have dozens of small files (one every 4s — see start-recording's
  // SegmentedFileOutput), and this used to delete them one at a time,
  // sequentially awaiting each round-trip — bulk-deleting several webinars
  // at once (each with its own recording(s)) took long enough with zero
  // progress feedback that it looked hung, even though it was actually
  // working. Each key delete is independent, safe to run concurrently.
  await Promise.all(keys.map((key) => deleteKey(client, cfg, key)));
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const HOST_TABLE: Record<string, string> = {
  meeting: 'meetings',
  ministry_meeting: 'ministry_video_meetings',
  channel_meeting: 'live_channel_video_meetings',
  ministry_webinar: 'ministry_webinars',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...corsHeaders } });

const httpUrl = (wsUrl: string) => wsUrl.replace(/^ws/, 'http');

// Resolves the ministry that owns a would-be recording, from the same
// context shape isDbHost checks. A plain 'meeting' kind is an individual
// user's meeting — no ministry, no enforcement applies.
async function resolveMinistryIdFromContext(
  admin: ReturnType<typeof createClient>,
  ctxKind: string,
  meetingId: string | undefined,
  channelId: string | null | undefined,
): Promise<string | null> {
  if (ctxKind === 'channel') {
    if (!channelId) return null;
    const { data } = await admin.from('live_channels').select('ministry_id').eq('id', channelId).maybeSingle();
    return (data as { ministry_id?: string } | null)?.ministry_id ?? null;
  }
  if (ctxKind === 'ministry_meeting' && meetingId) {
    const { data } = await admin.from('ministry_video_meetings').select('ministry_id').eq('id', meetingId).maybeSingle();
    return (data as { ministry_id?: string } | null)?.ministry_id ?? null;
  }
  if (ctxKind === 'channel_meeting' && meetingId) {
    const { data: m } = await admin.from('live_channel_video_meetings').select('channel_id').eq('id', meetingId).maybeSingle();
    const cId = (m as { channel_id?: string } | null)?.channel_id;
    if (!cId) return null;
    const { data: c } = await admin.from('live_channels').select('ministry_id').eq('id', cId).maybeSingle();
    return (c as { ministry_id?: string } | null)?.ministry_id ?? null;
  }
  if (ctxKind === 'ministry_webinar' && meetingId) {
    const { data } = await admin.from('ministry_webinars').select('ministry_id').eq('id', meetingId).maybeSingle();
    return (data as { ministry_id?: string } | null)?.ministry_id ?? null;
  }
  return null;
}

// Storage-full (add-on ministries only) and hours-quota (all ministries)
// gates, checked right before starting a new egress — a recording is the
// thing that consumes both. `kind` is 'meeting' or 'broadcast' (channel).
async function checkMinistryCanRecord(
  admin: ReturnType<typeof createClient>,
  ministryId: string,
  kind: 'meeting' | 'broadcast',
): Promise<{ allowed: boolean; reason?: string }> {
  const [{ data: storageRows }, { data: hoursRows }] = await Promise.all([
    admin.rpc('get_ministry_storage_status', { p_ministry_id: ministryId }),
    admin.rpc('get_ministry_hours_status', { p_ministry_id: ministryId }),
  ]);
  const storage = (storageRows as { is_full?: boolean }[] | null)?.[0];
  if (storage?.is_full) {
    return { allowed: false, reason: 'Storage full — this ministry has used its full storage allotment. Buy more storage or delete old content before recording.' };
  }
  const hours = (hoursRows as {
    meeting_hours_exhausted?: boolean; broadcast_hours_exhausted?: boolean;
  }[] | null)?.[0];
  if (kind === 'meeting' && hours?.meeting_hours_exhausted) {
    return { allowed: false, reason: 'This ministry has used all its meeting hours for this month. Upgrade or wait until next month to record more.' };
  }
  if (kind === 'broadcast' && hours?.broadcast_hours_exhausted) {
    return { allowed: false, reason: 'This ministry has used all its live-broadcast hours for this month. Upgrade or wait until next month to record more.' };
  }
  return { allowed: true };
}

// Meeting recording per plan (0448, 2026-12-17): free ministries can't
// record; paid plans get recording_hours_included per month plus any
// '+10 recording hours' add-ons. Only the record button in a meeting is
// metered here; webinar/channel recordings use broadcast hours above.
async function checkMeetingRecordingAllowance(
  admin: ReturnType<typeof createClient>,
  ministryId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const { data, error } = await admin.rpc('get_ministry_recording_status', { p_ministry_id: ministryId });
  // A failed lookup never blocks a paying ministry's recording.
  if (error) {
    console.error('[livekit-egress] recording status lookup failed, allowing:', error);
    return { allowed: true };
  }
  const s = (data as { on_paid_plan?: boolean; recording_hours_left?: number | string | null }[] | null)?.[0];
  if (!s) return { allowed: true };
  if (!s.on_paid_plan) {
    return { allowed: false, reason: 'Meeting recording is on paid plans, from Starter up. Upgrade in Settings > Billing to record.' };
  }
  if (Number(s.recording_hours_left ?? 0) <= 0) {
    return { allowed: false, reason: "This ministry has used this month's recording hours. Add +10 recording hours in Settings > Billing, or wait until next month." };
  }
  return { allowed: true };
}

// Track Composite Egress (channel broadcasts, see start-hls below) needs the
// host's track SIDs to already exist server-side at the moment it's called —
// unlike Room Composite it never picks up a track published after it starts.
// The host joins muted and taps mic/camera client-side; even after the client
// sees isMicOn/isCameraOn flip, the publish still has to round-trip to the
// LiveKit server before listParticipants() reflects it. A single lookup right
// after the client's own fixed delay was racing that — most commonly losing
// the video track, which is exactly the "host video never shows up" bug: a
// Track Composite job started audio-only stays audio-only forever, it never
// gets a second chance at the video track. Retry a few times, and don't
// hand back a call the caller can start on if a REQUIRED track never showed.
async function resolveHostTracks(
  roomService: RoomServiceClient,
  roomName: string,
  hostIdentity: string,
  needsVideo: boolean,
): Promise<{ audioTrackId?: string; videoTrackId?: string }> {
  const attempts = 6;
  let last: { audioTrackId?: string; videoTrackId?: string } = {};
  for (let i = 0; i < attempts; i++) {
    try {
      const participants = await roomService.listParticipants(roomName);
      const hostP = participants.find((p) => p.identity === hostIdentity);
      let audioTrackId: string | undefined;
      let videoTrackId: string | undefined;
      for (const t of hostP?.tracks ?? []) {
        if (t.source === TrackSource.MICROPHONE) audioTrackId = t.sid;
        if (t.source === TrackSource.CAMERA) videoTrackId = t.sid;
      }
      last = { audioTrackId, videoTrackId };
      // Audio is always required: the client only starts a channel broadcast
      // once the host's mic is on, so a lookup that sees only the camera means
      // the mic publish hasn't landed yet. Starting on video alone locked the
      // stream silent for the whole broadcast (real report 2026-10-04: "voice
      // is not transferred to the livestream").
      const haveEnough = !!audioTrackId && (!needsVideo || !!videoTrackId);
      if (haveEnough) return last;
    } catch (lookupErr) {
      console.warn(`[livekit-egress] host track lookup attempt ${i + 1}/${attempts} failed:`, lookupErr);
    }
    if (i < attempts - 1) await new Promise((resolve) => setTimeout(resolve, 700));
  }
  return last;
}

async function isDbHost(admin: ReturnType<typeof createClient>, userId: string, ctx: any): Promise<boolean> {
  const c = ctx ?? {};
  const table = HOST_TABLE[c.kind ?? 'meeting'];
  if (c.meetingId && table) {
    // Webinars need the broader "who can manage this webinar" definition,
    // not just an exact host_id match (2026-09-23, added alongside webinar
    // participant lists) — a ministry commonly has several leaders/co-hosts
    // who aren't literally the one row's host_id, same is_webinar_manager/
    // is_group_admin dual check already used for the private-recording gate
    // and delete-webinar above. A strict host_id-only check here would 403
    // for every other leader, which — same failure mode just fixed for
    // meeting attendance — silently looks like "no data" client-side rather
    // than an authorization error.
    if (c.kind === 'ministry_webinar') {
      const { data } = await admin.from(table).select('host_id, ministry_id').eq('id', c.meetingId).maybeSingle();
      const row = data as { host_id?: string; ministry_id?: string } | null;
      if (row?.host_id === userId) return true;
      if (row?.ministry_id) {
        const [{ data: isManager }, { data: isAdmin }] = await Promise.all([
          admin.rpc('is_webinar_manager', { p_webinar_id: c.meetingId, p_user_id: userId }),
          admin.rpc('is_group_admin', { p_ministry_id: row.ministry_id, p_user_id: userId }),
        ]);
        if (isManager || isAdmin) return true;
      }
      return false;
    }
    const { data } = await admin.from(table).select('host_id').eq('id', c.meetingId).maybeSingle();
    if (data && (data as { host_id?: string }).host_id === userId) return true;
  }
  if (c.channelId) {
    const { data } = await admin.from('live_channels').select('owner_id').eq('id', c.channelId).maybeSingle();
    if (data && (data as { owner_id?: string }).owner_id === userId) return true;
  }
  return false;
}

// The signed-in caller's user id, or null (anon key / no token).
async function callerId(req: Request, sbUrl: string, sbAnon: string): Promise<string | null> {
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth) return null;
  try {
    const userClient = createClient(sbUrl, sbAnon, { global: { headers: { Authorization: auth } } });
    const { data: { user } } = await userClient.auth.getUser();
    return user?.id ?? null;
  } catch {
    return null;
  }
}

// MP3 audio of a recording (0449). recording_audio_access() is the rule:
// 'leader' (host, ministry managers, webinar managers, channel owner),
// 'yes' (signed-in viewer, host switched "Let attendees download the audio"
// on), 'signin' (switch on, not signed in) or 'no'.
type AudioAccess = 'leader' | 'yes' | 'signin' | 'no';
interface AudioAccessRow {
  access: AudioAccess;
  title: string;
  source_table: string | null;
  source_id: string | null;
  allow_download: boolean;
}
async function audioAccessFor(
  admin: ReturnType<typeof createClient>,
  recordingId: string,
  userId: string | null,
): Promise<AudioAccessRow | null> {
  const { data, error } = await admin.rpc('recording_audio_access', { p_recording_id: recordingId, p_user_id: userId });
  if (error) {
    console.error('[livekit-egress] recording_audio_access failed:', error);
    return null;
  }
  const row = (data as AudioAccessRow[] | null)?.[0];
  return row ?? null;
}

// The audio fields a caller may see on one recording row.
function audioFields(r: any, row: AudioAccessRow | null) {
  const access = row?.access ?? null;
  const allowed = access === 'leader' || access === 'yes';
  return {
    // Leaders see and flip "Let attendees download the audio" (null = no switch).
    audioAllowAttendees: access === 'leader' && row?.source_table ? !!row.allow_download : null,
    audio: allowed && r.audio_status === 'ready' ? r.audio_url ?? null : null,
    // pending/processing show "Preparing audio"; failed shows Try again to leaders.
    audioStatus: allowed ? (r.audio_status === 'processing' ? 'pending' : r.audio_status ?? null) : null,
    audioAccess: access ?? 'no',
  };
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);

  try {
    const LIVEKIT_URL = Deno.env.get('LIVEKIT_URL');
    const KEY = Deno.env.get('LIVEKIT_API_KEY');
    const SECRET = Deno.env.get('LIVEKIT_API_SECRET');
    const SB_URL = Deno.env.get('SUPABASE_URL');
    const SB_ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const SB_SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    if (!LIVEKIT_URL || !KEY || !SECRET) return json({ error: 'LiveKit secrets not configured' }, 500);

    const s3cfg = {
      accessKey: Deno.env.get('S3_ACCESS_KEY') ?? '',
      secret: Deno.env.get('S3_SECRET') ?? '',
      bucket: Deno.env.get('S3_BUCKET') ?? 'livekit-egress',
      region: Deno.env.get('S3_REGION') ?? 'us-east-1',
      endpoint: Deno.env.get('S3_ENDPOINT') ?? '',
    };
    const publicBase = Deno.env.get('S3_PUBLIC_BASE') ?? `${s3cfg.endpoint}/${s3cfg.bucket}`;

    const body = await req.json();
    const action = body.action as string;

    const admin = createClient(SB_URL!, SB_SERVICE!);

    // list-recordings is a read — no host check for meetings/channels (VOD
    // list, unchanged, see the config.toml note this was intentional there).
    // Webinar rows get real enforcement below (2026-09-22) — a webinar's
    // recording can be marked private, and the URL itself must not be handed
    // back to anyone who merely knows the webinar's id. Returns the shared
    // ChannelRecording/MeetingRecording shape.
    if (action === 'list-recordings') {
      let q = admin.from('livekit_recordings').select('*').order('started_at', { ascending: false });
      // meetingId is the stable identifier callers actually have (a meeting's DB
      // id); room_name is the generated LiveKit room string, which the caller
      // rarely knows and must not be confused with meetingId (they used to be
      // passed interchangeably, which meant this query never matched anything).
      if (body.channelId) q = q.eq('channel_id', body.channelId);
      else if (body.meetingId) q = q.eq('meeting_id', body.meetingId);
      else if (body.roomName) q = q.eq('room_name', body.roomName);
      const { data } = await q;
      let rows = (data ?? []).filter((r: any) => r.status !== 'failed');

      const webinarRows = rows.filter((r: any) => r.kind === 'webinar' && r.meeting_id);
      if (webinarRows.length > 0) {
        const webinarIds = [...new Set(webinarRows.map((r: any) => r.meeting_id))];
        const { data: webinars } = await admin
          .from('ministry_webinars')
          .select('id, ministry_id, recording_visibility')
          .in('id', webinarIds);
        const byId = new Map((webinars ?? []).map((w: any) => [w.id, w]));
        // 0441: hosts / attendees / members / public. Public replays go to
        // anyone; the rest only to callers can_view_webinar_replay allows
        // (so 'members' replays show in the Recordings tab for members).
        const privateIds = webinarIds.filter((id) => byId.get(id)?.recording_visibility !== 'public');

        if (privateIds.length > 0) {
          const userClient = createClient(SB_URL!, SB_ANON!, {
            global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
          });
          const { data: { user: caller } } = await userClient.auth.getUser();
          const authorized = new Set<string>();
          if (caller) {
            for (const webinarId of privateIds) {
              const { data: ok } = await admin.rpc('can_view_webinar_replay', {
                p_webinar_id: webinarId, p_user_id: caller.id, p_token: null,
              });
              if (ok) authorized.add(webinarId);
            }
          }
          rows = rows.filter((r: any) => r.kind !== 'webinar' || !privateIds.includes(r.meeting_id) || authorized.has(r.meeting_id));
        }
      }

      // Audio (0449): who may download it depends on the caller.
      const audioCaller = await callerId(req, SB_URL!, SB_ANON!);
      const accessById = new Map<string, AudioAccessRow | null>();
      await Promise.all(rows.map(async (r: any) => {
        accessById.set(r.id, await audioAccessFor(admin, r.id, audioCaller));
      }));

      const recordings = rows.map((r: any) => ({
        uid: r.id,
        created: r.started_at,
        duration: r.duration_seconds ?? 0,
        hls: r.playback_url,
        thumbnail: '',
        // Real MP4 file, when this recording was made with the file output
        // (see start-recording). Older rows have no download_url — omit the
        // button rather than hand back the .m3u8 playlist, which isn't a
        // downloadable file and just opens the browser's raw HLS handling.
        download: r.download_url ?? null,
        ...audioFields(r, accessById.get(r.id) ?? null),
      }));
      return json({ recordings });
    }

    // Listen page (/listen/<recording id>, 0449): one recording's audio, by
    // the same rule. Signed-out callers get audioAccess 'signin' when the
    // host allows attendees, so the page can ask them to sign up.
    if (action === 'get-audio') {
      if (!body.recordingId) return json({ error: 'recordingId required' }, 400);
      const caller = await callerId(req, SB_URL!, SB_ANON!);
      const result = await audioAccessFor(admin, body.recordingId, caller);
      if (!result) return json({ error: 'Recording not found' }, 404);
      const { data: r } = await admin.from('livekit_recordings')
        .select('id, started_at, duration_seconds, audio_url, audio_status, status')
        .eq('id', body.recordingId).maybeSingle();
      if (!r || (r as any).status === 'failed') return json({ error: 'Recording not found' }, 404);
      return json({
        recording: {
          uid: (r as any).id,
          title: result.title,
          created: (r as any).started_at,
          duration: (r as any).duration_seconds ?? 0,
          ...audioFields(r, result),
        },
      });
    }

    // Leaders: "Let attendees download the audio" on the meeting, webinar or
    // channel this recording belongs to (covers all its recordings).
    if (action === 'set-audio-download') {
      if (!body.recordingId) return json({ error: 'recordingId required' }, 400);
      const caller = await callerId(req, SB_URL!, SB_ANON!);
      if (!caller) return json({ error: 'Unauthorized' }, 401);
      const result = await audioAccessFor(admin, body.recordingId, caller);
      if (result?.access !== 'leader') return json({ error: 'Only the host or a ministry leader can do this' }, 403);
      const table = result.source_table;
      if (!table || !['ministry_video_meetings', 'live_channel_video_meetings', 'ministry_webinars', 'live_channels'].includes(table) || !result.source_id) {
        return json({ error: 'This recording has no audio download setting' }, 400);
      }
      const { error: updErr } = await admin.from(table).update({ allow_audio_download: !!body.allow }).eq('id', result.source_id);
      if (updErr) return json({ error: updErr.message }, 500);
      return json({ ok: true, allow: !!body.allow });
    }

    // Leaders: queue a failed MP3 again (the VPS audio worker picks it up).
    if (action === 'retry-audio') {
      if (!body.recordingId) return json({ error: 'recordingId required' }, 400);
      const caller = await callerId(req, SB_URL!, SB_ANON!);
      if (!caller) return json({ error: 'Unauthorized' }, 401);
      const result = await audioAccessFor(admin, body.recordingId, caller);
      if (result?.access !== 'leader') return json({ error: 'Only the host or a ministry leader can do this' }, 403);
      await admin.from('livekit_recordings')
        .update({ audio_status: 'pending', audio_attempts: 0, audio_error: null, audio_claimed_at: null })
        .eq('id', body.recordingId).eq('audio_status', 'failed');
      return json({ ok: true });
    }

    // Host/admin self-service webinar deletion (2026-09-23, real request —
    // webinar rows had no delete path at all, and their recordings were
    // separately found to never be covered by ministry-retention-sweep's
    // auto-cleanup, so junk/test webinars just accumulated with no way to
    // clear them short of a manual DB operation). Same webinar-manager-or-
    // group-admin check as the private-recording gate above. Deletes the S3
    // recording files FIRST, then every row that references this webinar —
    // most of that is by a meeting_id/meeting_table (or meeting_kind, or
    // room_name) discriminator rather than a real foreign key, since one
    // column can't FK several tables, so it has to be done explicitly here.
    // webinar_speaker_requests/webinar_speakers/webinar_questions/webinar_polls
    // all cascade-delete via a real FK — no explicit cleanup needed for those.
    if (action === 'delete-webinar') {
      const webinarId = body.webinarId as string | undefined;
      if (!webinarId) return json({ error: 'webinarId is required' }, 400);

      const { data: webinar } = await admin
        .from('ministry_webinars')
        .select('id, ministry_id, room_name')
        .eq('id', webinarId)
        .maybeSingle();
      if (!webinar) return json({ error: 'not_found' }, 404);

      const userClient = createClient(SB_URL!, SB_ANON!, {
        global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
      });
      const { data: { user: caller } } = await userClient.auth.getUser();
      if (!caller) return json({ error: 'Not authenticated' }, 401);
      const [{ data: isManager }, { data: isAdmin }] = await Promise.all([
        admin.rpc('is_webinar_manager', { p_webinar_id: webinarId, p_user_id: caller.id }),
        admin.rpc('is_group_admin', { p_ministry_id: (webinar as any).ministry_id, p_user_id: caller.id }),
      ]);
      if (!isManager && !isAdmin) return json({ error: 'Not authorized to delete this webinar' }, 403);

      const { data: recordings } = await admin
        .from('livekit_recordings')
        .select('id, filepath')
        .eq('meeting_table', 'ministry_webinars')
        .eq('meeting_id', webinarId)
        .not('filepath', 'is', null);

      if (recordings && recordings.length > 0) {
        const s3 = new AwsClient({ accessKeyId: s3cfg.accessKey, secretAccessKey: s3cfg.secret, region: s3cfg.region, service: 's3' });
        // Also across a webinar's own multiple recordings, not just within
        // one — same reasoning as deletePrefix's own comment.
        await Promise.all((recordings as { id: string; filepath: string }[]).map((rec) =>
          deletePrefix(s3, s3cfg, rec.filepath).catch((err) =>
            console.error(`[livekit-egress] delete-webinar: S3 cleanup failed for recording ${rec.id}:`, err))));
      }

      await admin.from('livekit_recordings').delete().eq('meeting_table', 'ministry_webinars').eq('meeting_id', webinarId);
      await admin.from('meeting_attendance').delete().eq('meeting_table', 'ministry_webinars').eq('meeting_id', webinarId);
      await admin.from('meeting_chat').delete().eq('meeting_table', 'ministry_webinars').eq('meeting_id', webinarId);
      await admin.from('meeting_registrations').delete().eq('meeting_kind', 'webinar').eq('meeting_id', webinarId);

      const roomName = (webinar as any).room_name as string | null;
      if (roomName) {
        const { data: sessions } = await admin
          .from('translation_sessions')
          .select('id')
          .eq('livekit_room_name', roomName);
        const sessionIds = ((sessions ?? []) as { id: string }[]).map((s) => s.id);
        if (sessionIds.length > 0) {
          await admin.from('translation_logs').delete().in('session_id', sessionIds);
          await admin.from('translation_bot_instances').delete().in('session_id', sessionIds);
          await admin.from('translation_sessions').delete().in('id', sessionIds);
        }
      }

      const { error: delErr } = await admin.from('ministry_webinars').delete().eq('id', webinarId);
      if (delErr) return json({ error: delErr.message }, 500);

      return json({ success: true });
    }

    // track-participant is a self-report (any current participant, including
    // guests with no Supabase auth session — see meeting_attendance's header
    // comment) — no host check, and no egress/roomService needed.
    if (action === 'track-participant') {
      const { meetingId, participantId, participantName, isGuest, event } = body;
      if (!meetingId || !participantId || !event) return json({ error: 'meetingId, participantId and event required' }, 400);
      const meetingTable = HOST_TABLE[body.context?.kind ?? 'ministry_meeting'] ?? 'ministry_video_meetings';

      if (event === 'join') {
        const { data: existing } = await admin
          .from('meeting_attendance')
          .select('id')
          .eq('meeting_id', meetingId)
          .eq('user_id', participantId)
          .eq('is_active', true)
          .maybeSingle();
        if (existing) {
          await admin.from('meeting_attendance').update({ is_active: true, left_at: null }).eq('id', existing.id);
        } else {
          await admin.from('meeting_attendance').insert({
            meeting_id: meetingId,
            meeting_table: meetingTable,
            user_id: participantId,
            user_name: participantName || 'Guest',
            is_guest: !!isGuest,
            joined_at: new Date().toISOString(),
            is_active: true,
          });
        }
      } else {
        await admin
          .from('meeting_attendance')
          .update({ is_active: false, left_at: new Date().toISOString() })
          .eq('meeting_id', meetingId)
          .eq('user_id', participantId)
          .eq('is_active', true);
      }
      return json({ success: true });
    }

    // start/stop require an authenticated host.
    const userClient = createClient(SB_URL!, SB_ANON!, {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'Unauthorized' }, 401);

    // Room binding (2026-10-10). Host status comes from body.context, but the
    // egress actions run against body.roomName and the top-level ids. Keep only
    // the part of the context that owns roomName, and make the top-level ids
    // follow it, so hosting one meeting/channel can't record, stream or stop
    // someone else's room.
    let roomBound = false;
    if (body.roomName) {
      const bound = await bindRoomContext(admin, body.roomName, body.context);
      if (!bound.ok) return json({ error: 'room_mismatch' }, 403);
      roomBound = bound.bound;
      body.context = bound.ctx;
    } else {
      // No room: the action is keyed on one resource id. Keep exactly one, so
      // host of a channel can't pair it with somebody else's meeting id.
      const c = body.context ?? {};
      body.context = c.kind === 'channel' ? { kind: 'channel', channelId: c.channelId } : { kind: c.kind, meetingId: c.meetingId };
    }
    body.meetingId = body.context?.meetingId;
    body.channelId = body.context?.channelId;
    if (!(await isDbHost(admin, user.id, body.context))) return json({ error: 'Only the host can record' }, 403);
    const ROOM_ACTIONS = ['start-recording', 'stop-recording', 'start-hls', 'add-simulcast'];
    if (ROOM_ACTIONS.includes(action) && !roomBound) return json({ error: 'context_required' }, 400);

    const egressClient = new EgressClient(httpUrl(LIVEKIT_URL), KEY, SECRET);
    const roomService = new RoomServiceClient(httpUrl(LIVEKIT_URL), KEY, SECRET);

    // A room can have a manual recording (filepath recordings/...) and the
    // audience HLS (broadcasts/...) running at once, and both rows say
    // kind 'meeting'/'channel'/'webinar'. Stops used to take "the newest
    // recording row in the room" and could stop the wrong one, leaving the
    // other billing (2026-10-10). Returns this room's rows of one purpose
    // that LiveKit says are still running (all of them if LiveKit can't be
    // asked).
    const activeEgresses = async (room: string, purpose: 'recordings' | 'broadcasts') => {
      const { data } = await admin.from('livekit_recordings')
        .select('id, egress_id, playback_url')
        .eq('room_name', room).eq('status', 'recording').like('filepath', `${purpose}/%`)
        .order('started_at', { ascending: false });
      const rows = (data ?? []) as { id: string; egress_id: string; playback_url: string | null }[];
      if (rows.length === 0) return rows;
      try {
        const live = new Set((await egressClient.listEgress({ roomName: room, active: true })).map((e: any) => e.egressId));
        return rows.filter((r) => live.has(r.egress_id));
      } catch {
        return rows;
      }
    };

    // list-simulcast — host only (2026-10-10; it used to sit above the auth
    // check and returned every column, stream_key included).
    if (action === 'list-simulcast') {
      const isMeeting = body.context?.kind !== 'channel';
      const table = isMeeting ? 'meeting_simulcast_targets' : 'live_channel_simulcast_targets';
      const idCol = isMeeting ? 'meeting_id' : 'channel_id';
      const { data } = await admin
        .from(table)
        .select('*')
        .eq(idCol, isMeeting ? body.meetingId : body.channelId);
      // Same shape as channel-simulcast (stream keys omitted; hasKey substitute).
      return json({
        success: true,
        targets: (data ?? []).map(({ stream_key, ...t }: any) => ({ ...t, hasKey: !!stream_key, mux_target_id: t.mux_target_id ?? null })),
      });
    }

    // list-participants — per-meeting attendance analytics. Host-only (auth
    // already checked above): names + join times are participant PII.
    if (action === 'list-participants') {
      const { data } = await admin
        .from('meeting_attendance')
        .select('user_id, user_name, is_guest, joined_at, left_at, is_active')
        .eq('meeting_id', body.meetingId)
        .order('joined_at', { ascending: true });
      const rows = data ?? [];
      // A guest who reconnects gets a second row (their id is per-tab, not a
      // stable identity) — a signed-in member's id is stable, so collapse
      // theirs to first-joined/last-left for an accurate head count.
      const byUser = new Map<string, { userId: string; userName: string; isGuest: boolean; joinedAt: string; leftAt: string | null; isActive: boolean }>();
      for (const r of rows as any[]) {
        const key = r.is_guest ? `${r.user_id}:${r.joined_at}` : r.user_id;
        const cur = byUser.get(key);
        if (!cur || new Date(r.joined_at) < new Date(cur.joinedAt)) {
          byUser.set(key, {
            userId: r.user_id, userName: r.user_name, isGuest: r.is_guest,
            joinedAt: r.joined_at, leftAt: r.left_at, isActive: r.is_active,
          });
        }
      }
      const participants = Array.from(byUser.values()).sort(
        (a, b) => new Date(a.joinedAt).getTime() - new Date(b.joinedAt).getTime(),
      );
      return json({ participants, totalCount: participants.length });
    }

    if (action === 'start-recording') {
      if (!body.roomName) return json({ error: 'roomName required' }, 400);

      // Determine where this recording lives from the meeting kind:
      //  - a meeting kind → write back to that meetings table's recording_* columns
      //    (so RecordingManager / meeting VOD viewers show it), kind='meeting'
      //  - 'channel' (broadcast) → channel VOD (livekit_recordings.channel_id), kind='channel'
      const ctxKind = body.context?.kind ?? 'meeting';
      const meetingTable = HOST_TABLE[ctxKind]; // undefined for 'channel'
      const isChannelBroadcast = ctxKind === 'channel';
      const isWebinar = ctxKind === 'ministry_webinar';
      // A webinar is one-to-many like a channel broadcast, not a two-way
      // meeting — meters against broadcast hours, same as a channel.
      const recordingKind: 'meeting' | 'channel' | 'webinar' =
        isChannelBroadcast ? 'channel' : isWebinar ? 'webinar' : 'meeting';

      const startMeetingId = body.context?.meetingId ?? body.meetingId ?? body.roomName;
      const startChannelId = isChannelBroadcast ? (body.context?.channelId ?? body.channelId ?? null) : null;
      const startMinistryId = await resolveMinistryIdFromContext(admin, ctxKind, startMeetingId, startChannelId);
      if (startMinistryId) {
        const gate = await checkMinistryCanRecord(admin, startMinistryId, isChannelBroadcast || isWebinar ? 'broadcast' : 'meeting');
        if (!gate.allowed) return json({ error: gate.reason }, 403);
        if (recordingKind === 'meeting') {
          const allowance = await checkMeetingRecordingAllowance(admin, startMinistryId);
          if (!allowance.allowed) return json({ error: allowance.reason, code: 'recording_not_allowed' }, 403);
        }
      }

      // Idempotent: a double-click or a retry after a lost response must not
      // start a second recording of the same room.
      const [running] = await activeEgresses(body.roomName, 'recordings');
      if (running) return json({ egressId: running.egress_id, recordingId: running.id, playbackUrl: running.playback_url, alreadyRunning: true });

      const ts = Date.now();
      const prefix = `recordings/${body.roomName}/${ts}`;
      const s3 = new S3Upload({ ...s3cfg, forcePathStyle: true });
      const output = new SegmentedFileOutput({
        filenamePrefix: `${prefix}/seg`,
        playlistName: `${prefix}/index.m3u8`,
        segmentDuration: 4,
        output: { case: 's3', value: s3 },
      });
      // A single MP4 alongside the HLS segments, purely so "Download" has a real
      // file to hand the browser — the .m3u8 playlist alone can't be downloaded
      // (it's a manifest pointing at dozens of .ts segments, not one file).
      // Same encode, no extra render pass — Egress just multiplexes both outputs.
      const fileOutput = new EncodedFileOutput({
        filepath: `${prefix}/recording.mp4`,
        output: { case: 's3', value: s3 },
      });
      // The recording's own layout, set by the host (Layout → Recording layout).
      // Gallery keeps LiveKit's built-in grid; the rest use our template page.
      const recordingLayout = RECORDING_LAYOUTS.includes(body.recordingLayout) ? body.recordingLayout as string : 'gallery';
      const compositeOpts = recordingLayout === 'gallery'
        ? { layout: 'grid' }
        : {
            layout: recordingLayout,
            customBaseUrl: Deno.env.get('RECORDING_TEMPLATE_URL') || 'https://app.rekindlebc.com/recording-template',
          };
      const info = await egressClient.startRoomCompositeEgress(body.roomName, { segments: output, file: fileOutput }, compositeOpts);
      const playbackUrl = `${publicBase}/${prefix}/index.m3u8`;
      const downloadUrl = `${publicBase}/${prefix}/recording.mp4`;

      const { data: row, error: insertError } = await admin.from('livekit_recordings').insert({
        egress_id: info.egressId,
        room_name: body.roomName,
        kind: recordingKind,
        channel_id: isChannelBroadcast ? (body.context?.channelId ?? body.channelId ?? null) : null,
        meeting_id: body.context?.meetingId ?? body.meetingId ?? body.roomName,
        meeting_table: meetingTable ?? null,
        status: 'recording',
        filepath: prefix,
        playback_url: playbackUrl,
        download_url: downloadUrl,
      }).select('id').maybeSingle();
      // The Egress has already started billing on LiveKit's side even if this insert
      // fails — surface it loudly rather than silently losing the tracking row (as
      // happened for every recording before the meeting_table column existed).
      if (insertError) console.error('[livekit-egress] failed to insert livekit_recordings row:', insertError);

      // Mark the meeting row as recording (best-effort — column set may vary by table).
      if (meetingTable && body.context?.meetingId) {
        await admin.from(meetingTable).update({
          recording_status: 'recording',
          recording_started_at: new Date().toISOString(),
        }).eq('id', body.context.meetingId);
      }

      return json({ egressId: info.egressId, recordingId: (row as { id?: string } | null)?.id, playbackUrl });
    }

    // ── 6A · Live HLS Egress ─────────────────────────────────────────────────
    // Two scopes:
    //   channel broadcast (context.kind='channel') → writes live_channels.hls_playback_url
    //   meeting webinar   (context.kind=<meeting kind>) → writes <meetings table>.hls_playback_url
    // Either way the audience's HlsPlayer picks the URL up via Supabase realtime.
    if (action === 'start-hls') {
      if (!body.roomName) return json({ error: 'roomName required' }, 400);
      const ctxKind = body.context?.kind;
      const isChannel = ctxKind === 'channel';
      const isWebinarHls = ctxKind === 'ministry_webinar';
      const meetingTable = HOST_TABLE[ctxKind ?? ''];
      const meetingId = body.context?.meetingId;
      const channelId = body.channelId ?? body.context?.channelId;
      if (isChannel && !channelId) return json({ error: 'channelId required for channel broadcast' }, 400);
      if (!isChannel && !(meetingTable && meetingId)) return json({ error: 'meeting context required' }, 400);

      const hlsMinistryId = await resolveMinistryIdFromContext(admin, ctxKind ?? '', meetingId, channelId);
      if (hlsMinistryId) {
        const gate = await checkMinistryCanRecord(admin, hlsMinistryId, isChannel || isWebinarHls ? 'broadcast' : 'meeting');
        if (!gate.allowed) return json({ error: gate.reason }, 403);
      }

      // Never leave an earlier audience egress of this room running (a host
      // reload or a retry used to orphan it, billing until the room closed).
      for (const old of await activeEgresses(body.roomName, 'broadcasts')) {
        await egressClient.stopEgress(old.egress_id).catch(() => {});
        await admin.from('livekit_recordings').update({ status: 'processing', ended_at: new Date().toISOString() }).eq('egress_id', old.egress_id);
      }

      const ts = Date.now();
      const prefix = `broadcasts/${isChannel ? channelId : meetingId}/${ts}`;
      const s3 = new S3Upload({ ...s3cfg, forcePathStyle: true });
      // segmentDuration reverted 2s -> 4s (2026-09-22, same day as the 2s
      // change, live-watched path only). The 2s experiment (for lower
      // latency) turned out to directly cause a WORSE bug once combined with
      // livePlaylistName below: LiveKit's live playlist keeps a FIXED
      // SEGMENT COUNT, not a fixed time window (confirmed: "generate a
      // playlist containing only the last few segments" — LiveKit's own
      // egress output docs; observed directly as exactly 5 segments in
      // production) — so shorter segments meant a much SMALLER total time
      // window (5 x 2s = 10s), leaving barely any margin before hls.js's
      // live-sync logic asked for a segment that had already rolled out of
      // the playlist. Real report: a broadcast that ran cleanly for a few
      // minutes then started breaking "at interval" — periodic, not random,
      // consistent with routinely bumping against that tight 10s ceiling
      // rather than occasional network jitter. 4s segments double the
      // window to ~20s (same segment count), which is what channel OBS
      // broadcasts (livekit-webhook's autoStartHlsBroadcast) already use
      // without this complaint. Reliability over shaving a couple more
      // seconds of latency.
      // livePlaylistName added (2026-09-22, real bug: audience reported
      // repeated "disconnecting and reconnecting" — ?hlsdebug=1 showed
      // status genuinely cycling playing -> recovering -> playing several
      // times over a session, while the underlying recording (checked
      // directly via HEAD requests across the whole file) was perfectly
      // healthy throughout, and CORS checked out too). Root cause: without
      // this field, LiveKit's SegmentedFileOutput only produces `playlistName`
      // — an EVENT-type manifest that NEVER trims old segments, growing
      // unboundedly for the entire life of the broadcast. hls.js still
      // treats it as "live" (no ENDLIST) and correctly targets the live
      // edge, but every periodic playlist refresh re-downloads and re-parses
      // the ENTIRE ever-growing file — for a long-running session this
      // eventually made refreshes slow/heavy enough to intermittently blow
      // past hls.js's own load-time budgets, escalating into fatal errors
      // and full rebuilds (exactly what showed up as "disconnecting and
      // reconnecting"). `livePlaylistName` is LiveKit's own purpose-built
      // second output for this: a proper bounded sliding-window manifest
      // that only lists recent segments, the same shape as any normal live
      // HLS stream. `playlistName` (the full, ever-growing EVENT manifest)
      // is kept unchanged — it's what eventually becomes the VOD/recording
      // once the broadcast ends, which legitimately needs every segment.
      const output = new SegmentedFileOutput({
        filenamePrefix: `${prefix}/seg`,
        playlistName: `${prefix}/index.m3u8`,
        livePlaylistName: `${prefix}/live.m3u8`,
        // Webinars: 2s segments again (2026-12-11, Tola asked to trim the
        // overflow stream's delay; most attendees now watch live over WebRTC,
        // see WebinarLiveView). The 2026-09-22 breaks at 2s happened while
        // HlsPlayer still tolerated sitting up to 12s behind the edge, past
        // the 5-segment (10s) live window. It now resyncs at target+3 = 5s,
        // well inside 10s. Channel broadcasts stay at 4s.
        segmentDuration: isWebinarHls ? 2 : 4,
        output: { case: 's3', value: s3 },
      });

      // Cold-start fix (2026-08-19, channel broadcasts; extended 2026-09-21 to
      // webinars): Room Composite Egress spins up a full compositor (a
      // headless browser rendering a grid layout) — real, measured cost on
      // top of an already-slow first segment, and the direct cause of a
      // production 404 an attendee hit joining a webinar right as it went
      // live (the .m3u8 didn't exist yet). A channel broadcast or webinar is
      // realistically one active speaker (the host) at a time, so Track
      // Composite Egress — encoding their raw published tracks directly, no
      // layout render step — cold-starts faster. `user.id` IS the host here
      // (isDbHost already confirmed it for this exact request), so their
      // track SIDs are resolved directly rather than trusting any
      // client-supplied ID. Interactive Meetings' own webinar mode
      // (ctxKind='ministry_meeting') keeps Room Composite (unchanged below) —
      // co-hosted/multi-speaker is a more central case there, and Track
      // Composite can't automatically pick up whoever's on screen the way
      // Room Composite does; a webinar with real co-hosts still gets the
      // Room Composite fallback below whenever a video track isn't resolved.
      //
      // Regression fix (2026-08-19, same day): the caller's `expectVideo` flag
      // (client's own video-mode toggle) says whether a video track is
      // actually expected. If it is, and resolveHostTracks never finds one
      // (host tapped camera late, or its publish hadn't round-tripped yet),
      // Track Composite would otherwise lock onto audio-only forever — Track
      // Composite never picks up a track published after it starts, unlike
      // Room Composite. That was the "participant can no longer see host
      // video" bug: audio played, video never appeared. Fall back to Room
      // Composite in that case so video isn't silently lost.
      const expectVideo = !!body.expectVideo;
      let info: Awaited<ReturnType<typeof egressClient.startRoomCompositeEgress>>;
      if (isWebinarHls) {
        // Webinars render through the recording template in Speaker layout
        // (2026-09-28). Track Composite locked the audience stream onto the
        // host's own tracks, so a speaker the host brought up, or anyone they
        // spotlighted, never reached the audience. The template follows the
        // spotlight and layout the host sets in the room (room metadata).
        // Its slower cold start now lands at Go live, after the host has
        // already checked everything backstage, and the attendee view shows
        // "Stream is starting…" until the first segment exists.
        info = await egressClient.startRoomCompositeEgress(body.roomName, { segments: output }, liveCompositeOpts());
      } else if (isChannel) {
        const { audioTrackId, videoTrackId } = await resolveHostTracks(roomService, body.roomName, user!.id, expectVideo);
        const canUseTrackComposite = !!audioTrackId && (!expectVideo || !!videoTrackId);

        if (canUseTrackComposite) {
          info = await egressClient.startTrackCompositeEgress(
            body.roomName,
            { segments: output },
            { audioTrackId, videoTrackId },
          );
        } else {
          // Safety net: either no track was published at all, or this is a
          // video broadcast and the video track specifically never showed up
          // after retrying — Room Composite doesn't need one upfront and will
          // pick up tracks as they appear, so video is never silently lost.
          console.warn(
            `[livekit-egress] channel broadcast falling back to Room Composite (expectVideo=${expectVideo}, audio=${!!audioTrackId}, video=${!!videoTrackId})`,
          );
          info = await egressClient.startRoomCompositeEgress(body.roomName, { segments: output }, { layout: 'grid' });
        }
      } else {
        info = await egressClient.startRoomCompositeEgress(body.roomName, { segments: output }, { layout: 'grid' });
      }
      // `playbackUrl` is the full, ever-growing EVENT manifest — kept as the
      // livekit_recordings tracking row's URL since that's what becomes the
      // VOD/recording link once the broadcast ends (needs every segment).
      // `livePlaybackUrl` is the new bounded sliding-window manifest — this
      // is what actually gets handed to the audience while the stream is
      // ongoing (see the SegmentedFileOutput comment above for why).
      const playbackUrl = `${publicBase}/${prefix}/index.m3u8`;
      const livePlaybackUrl = `${publicBase}/${prefix}/live.m3u8`;

      // The live HLS doubles as the VOD (§12) — track it as a recording too.
      const { error: hlsInsertError } = await admin.from('livekit_recordings').insert({
        egress_id: info.egressId,
        room_name: body.roomName,
        kind: isChannel ? 'channel' : isWebinarHls ? 'webinar' : 'meeting',
        channel_id: isChannel ? channelId : null,
        meeting_id: meetingId ?? body.roomName,
        meeting_table: isChannel ? null : meetingTable,
        status: 'recording',
        filepath: prefix,
        playback_url: playbackUrl,
      });
      if (hlsInsertError) console.error('[livekit-egress] failed to insert livekit_recordings row (start-hls):', hlsInsertError);

      if (isChannel) {
        await admin.from('channel_streams').upsert(
          { channel_id: channelId, hls_egress_id: info.egressId, updated_at: new Date().toISOString() },
          { onConflict: 'channel_id' },
        );
        await admin.from('live_channels').update({ hls_playback_url: livePlaybackUrl, is_hls_live: true }).eq('id', channelId);
      } else {
        await admin.from(meetingTable).update({ hls_playback_url: livePlaybackUrl }).eq('id', meetingId);
      }
      // Saved YouTube/Facebook destinations go live with the broadcast.
      await startSimulcastEgresses(admin, egressClient, { isMeeting: !isChannel, targetId: isChannel ? channelId : meetingId }, body.roomName);
      return json({ egressId: info.egressId, playbackUrl: livePlaybackUrl });
    }

    if (action === 'stop-hls') {
      const ctxKind = body.context?.kind;
      const isChannel = ctxKind === 'channel';
      const meetingTable = HOST_TABLE[ctxKind ?? ''];
      const meetingId = body.context?.meetingId;
      const channelId = body.channelId ?? body.context?.channelId;

      let egressId: string | undefined;
      if (isChannel && channelId) {
        const { data: cs } = await admin.from('channel_streams').select('hls_egress_id').eq('channel_id', channelId).maybeSingle();
        egressId = (cs as { hls_egress_id?: string } | null)?.hls_egress_id;
      } else if (body.roomName && roomBound) {
        // The audience HLS only, never the manual recording.
        const { data } = await admin.from('livekit_recordings')
          .select('egress_id').eq('room_name', body.roomName).eq('status', 'recording')
          .like('filepath', 'broadcasts/%')
          .order('started_at', { ascending: false }).limit(1).maybeSingle();
        egressId = (data as { egress_id?: string } | null)?.egress_id;
      }

      if (egressId) {
        await egressClient.stopEgress(egressId).catch(() => {});
        await admin.from('livekit_recordings').update({ status: 'processing', ended_at: new Date().toISOString() }).eq('egress_id', egressId);
      }
      if (isChannel && channelId) {
        await admin.from('channel_streams').update({ hls_egress_id: null, updated_at: new Date().toISOString() }).eq('channel_id', channelId);
        await admin.from('live_channels').update({ is_hls_live: false }).eq('id', channelId);
      } else if (meetingTable && meetingId) {
        // Leave hls_playback_url in place — it becomes the VOD link once Egress finalises.
      }
      // The YouTube/Facebook restreams end with the broadcast.
      if (isChannel && channelId) await stopSimulcastEgresses(admin, egressClient, { isMeeting: false, targetId: channelId });
      else if (meetingTable && meetingId) await stopSimulcastEgresses(admin, egressClient, { isMeeting: true, targetId: meetingId });
      return json({ success: true });
    }

    // ── 6C · Simulcast-out → one RTMP Egress per destination ──────────────────
    if (action === 'add-simulcast') {
      const targetId = body.meetingId ?? body.channelId ?? body.context?.meetingId ?? body.context?.channelId;
      // serverUrl + streamKey separately; older clients send only the joined rtmpUrl.
      let serverUrl = typeof body.serverUrl === 'string' ? body.serverUrl.trim() : '';
      let streamKey = typeof body.streamKey === 'string' ? body.streamKey.trim() : '';
      if ((!serverUrl || !streamKey) && typeof body.rtmpUrl === 'string') {
        const cut = body.rtmpUrl.trim().lastIndexOf('/');
        if (cut > 0) { serverUrl = body.rtmpUrl.trim().slice(0, cut); streamKey = body.rtmpUrl.trim().slice(cut + 1); }
      }
      serverUrl = serverUrl.replace(/\/+$/, '');
      if (!body.roomName || !targetId || !serverUrl || !streamKey || !body.platform) {
        return json({ error: 'roomName, targetId (channelId/meetingId), platform, serverUrl and streamKey required' }, 400);
      }
      if (!/^rtmps?:\/\//i.test(serverUrl)) {
        return json({ error: 'invalid_server_url', message: 'The server URL should start with rtmp:// or rtmps://' }, 400);
      }
      const isMeeting = !!body.context?.kind && body.context.kind !== 'channel';
      const table = simulcastTable(isMeeting);
      const idCol = simulcastIdCol(isMeeting);

      // Save the destination first. It used to start an egress straight away and
      // upsert without server_url/stream_key (both NOT NULL), so before going
      // live LiveKit failed with "room does not exist", and even a live save
      // never stored a row (2026-10-10, "can't connect to YouTube").
      const { error: saveErr } = await admin.from(table).upsert(
        { [idCol]: targetId, platform: body.platform, server_url: serverUrl, stream_key: streamKey, enabled: true, status: 'idle', last_error: null, updated_at: new Date().toISOString() },
        { onConflict: `${idCol},platform` },
      );
      if (saveErr) {
        console.error('[livekit-egress] add-simulcast save failed:', saveErr);
        return json({ error: 'save_failed', message: saveErr.message }, 500);
      }

      // Already live: start this destination now. Otherwise the go-live path
      // (start-hls, or the OBS ingress webhook) starts it.
      let live = true;
      if (!isMeeting) {
        const { data: ch } = await admin.from('live_channels').select('is_live, is_hls_live').eq('id', targetId).maybeSingle();
        const row = ch as { is_live?: boolean; is_hls_live?: boolean } | null;
        live = !!row?.is_live || !!row?.is_hls_live;
      }
      if (!live) return json({ success: true, started: false });

      const [result] = await startSimulcastEgresses(admin, egressClient, { isMeeting, targetId }, body.roomName, body.platform);
      if (result && !result.ok) {
        if (isRoomNotFound(result.error)) {
          // Nobody is in the room yet; it starts when the broadcast does.
          await admin.from(table).update({ status: 'idle', last_error: null }).eq(idCol, targetId).eq('platform', body.platform);
          return json({ success: true, started: false });
        }
        return json({ success: false, error: 'start_failed', message: `Saved, but the restream could not start: ${result.error}` });
      }
      return json({ success: true, started: !!result?.ok });
    }

    if (action === 'remove-simulcast') {
      const targetId = body.meetingId ?? body.channelId ?? body.context?.meetingId ?? body.context?.channelId;
      if (!targetId || !body.platform) return json({ error: 'targetId + platform required' }, 400);
      const isMeeting = !!body.context?.kind && body.context.kind !== 'channel';
      const table = simulcastTable(isMeeting);
      const idCol = simulcastIdCol(isMeeting);
      const { data: tgt } = await admin
        .from(table)
        .select('egress_id')
        .eq(idCol, targetId).eq('platform', body.platform).maybeSingle();
      const egressId = (tgt as { egress_id?: string } | null)?.egress_id;
      if (egressId) await egressClient.stopEgress(egressId).catch(() => {});
      // Delete the row, stream key included (the client treats a removed
      // destination as gone, and a kept key would show it as still connected).
      await admin.from(table).delete().eq(idCol, targetId).eq('platform', body.platform);
      return json({ success: true });
    }

    if (action === 'stop-recording') {
      let egressId = body.egressId as string | undefined;
      if (egressId) {
        const { data: rec } = await admin.from('livekit_recordings').select('room_name').eq('egress_id', egressId).maybeSingle();
        if ((rec as { room_name?: string } | null)?.room_name !== body.roomName) return json({ error: 'room_mismatch' }, 403);
      } else {
        const { data } = await admin
          .from('livekit_recordings')
          .select('egress_id')
          .eq('room_name', body.roomName)
          .eq('status', 'recording')
          // The manual recording only, never the audience HLS.
          .like('filepath', 'recordings/%')
          .order('started_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        egressId = (data as { egress_id?: string } | null)?.egress_id;
      }
      if (egressId) {
        await egressClient.stopEgress(egressId).catch(() => {});
        await admin.from('livekit_recordings')
          .update({ status: 'processing', ended_at: new Date().toISOString() })
          .eq('egress_id', egressId);
      }
      return json({ success: true });
    }

    return json({ error: `Unknown action: ${action}` }, 400);
  } catch (error) {
    console.error('livekit-egress error:', error);
    return json({ error: error instanceof Error ? error.message : 'Unknown error' }, 500);
  }
});
