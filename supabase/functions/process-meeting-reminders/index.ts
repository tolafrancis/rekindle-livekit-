// Supabase Edge Function: process-meeting-reminders
// ---------------------------------------------------------------------------
// Delivers the per-meeting reminders a host configured on a SCHEDULED meeting
// (reminder_offsets = minutes-before-start), for THREE meeting kinds:
//   • ministry meetings  (public.ministry_video_meetings)
//   • live-channel meetings (public.live_channel_video_meetings)
//   • webinars (public.ministry_webinars) — a separate block below the two-
//     kind loop, since webinars have no meeting_type/is_active/ended_at
//     columns to filter "still upcoming" on (uses status='scheduled' instead).
//
// Each recipient gets an IN-APP notification (row in public.notifications, read
// live by the bell) and an EMAIL (via Resend).
//
// Recipients = the host + eligible members/followers (access-level aware) + anyone
// who REGISTERED (public.meeting_registrations), including guests (email only).
//
// Runs on a cron every 5 minutes (see schedule.sql). Idempotent via
// public.meeting_reminder_sends, keyed on (meeting_id, recipient_key, offset) —
// recipient_key = a user's uuid, or 'guest:'+lower(email).
//
// Deploy: Supabase Dashboard → Edge Functions → function named exactly
//         "process-meeting-reminders". Requires migrations 0247 + 0248.
// Secrets: RESEND_API_KEY, FROM_EMAIL, MEETING_APP_ORIGIN (channel links),
//          MINISTRY_APP_ORIGIN (ministry links; defaults to MEETING_APP_ORIGIN),
//          plus auto-injected SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.
// ---------------------------------------------------------------------------

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const GRACE_MINUTES = 10; // 2× the 5-min cadence, so one missed tick still delivers.

type Kind = "ministry" | "channel" | "webinar";

interface Recipient {
  key: string;            // ledger dedupe key: user uuid, or 'guest:'+email
  userId: string | null;  // for the in-app notification
  email: string | null;   // for the email
  name: string | null;
  optedOut?: boolean;     // profile consent_reminders === false → skip email
  joinToken?: string | null; // webinar guests: personal ?tk= join link (0427)
}

type SupabaseClientLike = ReturnType<typeof createClient>;
type AddUser = (uid: string) => void;

function fmtWhen(iso: string, tz: string | null): string {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: tz || "UTC", dateStyle: "medium", timeStyle: "short", timeZoneName: "short",
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toUTCString();
  }
}

function offsetLabel(min: number): string {
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? "" : "s"}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? "" : "s"}`;
  return `${min} minutes`;
}

async function resolveMinistryRecipients(supabase: SupabaseClientLike, meeting: any, addUser: AddUser) {
  const leadersOnly = meeting.access_level === "leaders";
  const { data: members } = await supabase
    .from("ministry_members").select("user_id, role")
    .eq("ministry_id", meeting.ministry_id).eq("status", "active");
  for (const m of members ?? []) {
    if (leadersOnly && !["admin", "leader"].includes((m as any).role)) continue;
    if ((m as any).user_id) addUser((m as any).user_id);
  }
}

async function resolveChannelRecipients(supabase: SupabaseClientLike, meeting: any, addUser: AddUser) {
  if (meeting.access_level === "cohosts") {
    const { data: cohosts } = await supabase
      .from("channel_co_hosts").select("user_id").eq("channel_id", meeting.channel_id);
    for (const c of cohosts ?? []) if ((c as any).user_id) addUser((c as any).user_id);
  } else {
    const { data: followers } = await supabase
      .from("channel_followers").select("user_id, notifications_enabled").eq("channel_id", meeting.channel_id);
    for (const f of followers ?? []) {
      if ((f as any).notifications_enabled === false) continue;
      if ((f as any).user_id) addUser((f as any).user_id);
    }
  }
}

// Webinars have no "members" broadcast like ministry meetings — just the
// pre-assigned, confirmed panel (registrants are picked up generically below,
// same as every other kind).
async function resolveWebinarRecipients(supabase: SupabaseClientLike, meeting: any, addUser: AddUser) {
  const { data: cohosts } = await supabase
    .from("webinar_speakers").select("user_id")
    .eq("webinar_id", meeting.id).eq("status", "confirmed").not("user_id", "is", null);
  for (const c of cohosts ?? []) if ((c as any).user_id) addUser((c as any).user_id);
}

// Shared per-meeting body: resolve recipients (host + kind-specific +
// registrants), hydrate emails/names, then deliver every due offset's
// notification + email. Factored out so the webinar block below can reuse it
// without duplicating ~100 lines of delivery logic.
async function sendRemindersForMeeting(
  supabase: SupabaseClientLike,
  resendKey: string | undefined,
  fromEmail: string,
  kind: Kind,
  meeting: any,
  path: string,
  origin: string,
  addKindRecipients: (supabase: SupabaseClientLike, meeting: any, addUser: AddUser) => Promise<void>,
  nowMs: number,
): Promise<{ delivered: number; skipped: number }> {
  let delivered = 0;
  let skipped = 0;

  const offsets: number[] = Array.isArray(meeting.reminder_offsets) ? meeting.reminder_offsets : [];
  if (offsets.length === 0) return { delivered, skipped };
  const startMs = new Date(meeting.scheduled_time).getTime();
  const dueOffsets = offsets.filter((off) => {
    const delta = nowMs - (startMs - off * 60_000);
    return delta >= 0 && delta <= GRACE_MINUTES * 60_000;
  });
  if (dueOffsets.length === 0) return { delivered, skipped };

  // ── Resolve recipients ────────────────────────────────────────────────
  const byKey = new Map<string, Recipient>();
  const addUser: AddUser = (uid) => { if (uid && !byKey.has(uid)) byKey.set(uid, { key: uid, userId: uid, email: null, name: null }); };

  addUser(meeting.host_id);
  await addKindRecipients(supabase, meeting, addUser);

  // Registrants (every kind). Users merge by uid; guests keyed by email.
  const { data: regs } = await supabase
    .from("meeting_registrations")
    .select("user_id, guest_name, guest_email, join_token")
    .eq("meeting_id", meeting.id).eq("status", "registered");
  for (const r of regs ?? []) {
    const uid = (r as any).user_id as string | null;
    if (uid) { addUser(uid); continue; }
    const email = ((r as any).guest_email as string | null)?.toLowerCase();
    if (!email) continue;
    const gkey = `guest:${email}`;
    if (!byKey.has(gkey)) byKey.set(gkey, {
      key: gkey, userId: null, email, name: (r as any).guest_name ?? null,
      // Webinar guests have no account, so their reminder carries the same
      // personal link as their confirmation email.
      joinToken: kind === "webinar" ? ((r as any).join_token ?? null) : null,
    });
  }

  // Hydrate member/host emails, names and email opt-out from profiles.
  const userIds = [...byKey.values()].filter((r) => r.userId).map((r) => r.userId!) as string[];
  if (userIds.length) {
    const { data: profiles } = await supabase
      .from("user_profiles").select("user_id, full_name, email, consent_reminders").in("user_id", userIds);
    for (const p of profiles ?? []) {
      const rec = byKey.get((p as any).user_id);
      if (rec) { rec.email = (p as any).email ?? null; rec.name = (p as any).full_name ?? null; rec.optedOut = (p as any).consent_reminders === false; }
    }
  }

  const when = fmtWhen(meeting.scheduled_time, meeting.timezone);
  const baseEmailUrl = `${origin}${path}`;

  for (const off of dueOffsets) {
    const lead = offsetLabel(off);
    const title = `⏰ Reminder: ${meeting.title}`;
    const message = `Starts in ${lead} — ${when}.`;

    for (const rec of byKey.values()) {
      // Claim (meeting, recipient, offset). No row back → already sent.
      const { data: claim, error: claimErr } = await supabase
        .from("meeting_reminder_sends")
        .upsert(
          { meeting_id: meeting.id, meeting_kind: kind, recipient_key: rec.key, offset_minutes: off },
          { onConflict: "meeting_id,recipient_key,offset_minutes", ignoreDuplicates: true },
        ).select();
      if (claimErr) { console.error(`[meeting-reminders] claim ${meeting.id}/${rec.key}/${off}:`, claimErr.message); continue; }
      if (!claim || claim.length === 0) { skipped++; continue; }

      // In-app (only for real users).
      if (rec.userId) {
        const { error: nErr } = await supabase.from("notifications").insert({
          user_id: rec.userId, type: "meeting_reminder", title, message, link: path, is_read: false,
        });
        if (nErr) console.error(`[meeting-reminders] notify ${meeting.id}/${rec.userId}:`, nErr.message);
        else delivered++;
      }

      // Email (best-effort; needs key + address + not opted out).
      if (resendKey && rec.email && !rec.optedOut) {
        const emailUrl = rec.joinToken ? `${baseEmailUrl}?tk=${rec.joinToken}` : baseEmailUrl;
        const html = `
          <div style="font-family:system-ui,Segoe UI,Roboto,Arial,sans-serif;max-width:520px;margin:0 auto">
            <h2 style="color:#6d28d9;margin:0 0 8px">${meeting.title}</h2>
            <p style="font-size:15px;color:#111">Hi ${rec.name || "there"}, this is a reminder that your meeting starts in <b>${lead}</b>.</p>
            <p style="font-size:15px;color:#111;margin:4px 0"><b>When:</b> ${when}</p>
            ${meeting.description ? `<p style="font-size:14px;color:#444">${meeting.description}</p>` : ""}
            <p style="margin:20px 0"><a href="${emailUrl}" style="background:#6d28d9;color:#fff;padding:11px 20px;border-radius:8px;text-decoration:none;font-weight:600">Join the meeting</a></p>
            <p style="font-size:12px;color:#888">If the button doesn't work, paste this link into your browser:<br>${emailUrl}</p>
          </div>`;
        try {
          // Resend allows 10 requests/second: pace sends and retry on 429, or a
          // 30+ person webinar loses some of its reminder emails.
          let resp: Response | null = null;
          for (let attempt = 0; attempt < 4; attempt++) {
            await sleep(attempt === 0 ? 150 : 1000 * attempt);
            resp = await fetch("https://api.resend.com/emails", {
              method: "POST",
              headers: { Authorization: `Bearer ${resendKey}`, "Content-Type": "application/json" },
              body: JSON.stringify({ from: fromEmail, to: [rec.email], subject: title, html }),
            });
            if (resp.status !== 429) break;
          }
          if (resp && !resp.ok) console.error(`[meeting-reminders] email ${rec.email}:`, await resp.text());
        } catch (e) {
          console.error(`[meeting-reminders] email err ${rec.email}:`, (e as Error).message);
        }
      }
    }
  }

  return { delivered, skipped };
}

// ── Recurring ministry meetings (2026-11-01) ────────────────────────────────
// Copy of nextMeetingOccurrence() in packages/features/src/meetingTime.ts (edge
// functions can't import from the web packages) — keep the two in sync.
// A recurring meeting is one row with one room/link; once an occurrence is
// over we roll scheduled_time forward to the next one, reopen it (ended_at =
// null) and clear its reminder ledger so the next round of reminders fires.
type RecurFreq = "daily" | "weekdays" | "weekly" | "biweekly" | "monthly";
const RECUR_FREQS = new Set(["daily", "weekdays", "weekly", "biweekly", "monthly"]);

function parseRecurrence(raw: unknown): { frequency: RecurFreq; until: string | null } | null {
  if (!raw) return null;
  let v: any = raw;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = { frequency: v }; } }
  if (typeof v !== "object" || !v || !RECUR_FREQS.has(v.frequency)) return null;
  const until = typeof v.until === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.until) ? v.until : null;
  return { frequency: v.frequency, until };
}

function tzOffsetMs(timeZone: string, at: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(at);
  const m: Record<string, string> = {};
  for (const p of parts) m[p.type] = p.value;
  const hour = m.hour === "24" ? "00" : m.hour;
  return Date.UTC(+m.year, +m.month - 1, +m.day, +hour, +m.minute, +m.second) - at.getTime();
}

function wallToUtcMs(y: number, mo: number, d: number, h: number, mi: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  return guess - tzOffsetMs(tz, new Date(guess));
}

function utcToWall(ms: number, tz: string): [number, number, number, number, number] {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
  }).formatToParts(new Date(ms));
  const m: Record<string, string> = {};
  for (const p of parts) m[p.type] = p.value;
  return [+m.year, +m.month, +m.day, m.hour === "24" ? 0 : +m.hour, +m.minute];
}

function nextOccurrence(scheduledISO: string, tz: string | null, pattern: unknown, durationMin: number | null, nowMs: number): string | null {
  const rule = parseRecurrence(pattern);
  const durMs = Math.max(1, durationMin || 60) * 60000;
  const startMs = new Date(scheduledISO).getTime();
  if (isNaN(startMs)) return null;
  if (!rule || startMs + durMs > nowMs) return scheduledISO;
  const zone = tz || "UTC";
  let [y, mo, d, h, mi] = utcToWall(startMs, zone);
  const anchorDay = d;
  const pad = (n: number) => String(n).padStart(2, "0");
  for (let i = 0; i < 4000; i++) {
    let next: Date;
    if (rule.frequency === "monthly") {
      const lastDay = new Date(Date.UTC(y, mo + 1, 0)).getUTCDate(); // days in the next month
      next = new Date(Date.UTC(y, mo, Math.min(anchorDay, lastDay), h, mi));
    } else {
      const days = rule.frequency === "weekly" ? 7 : rule.frequency === "biweekly" ? 14 : 1;
      next = new Date(Date.UTC(y, mo - 1, d + days, h, mi));
      if (rule.frequency === "weekdays") {
        while (next.getUTCDay() === 0 || next.getUTCDay() === 6) next = new Date(next.getTime() + 86400000);
      }
    }
    [y, mo, d] = [next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate()];
    if (rule.until && `${y}-${pad(mo)}-${pad(d)}` > rule.until) return null;
    const ms = wallToUtcMs(y, mo, d, h, mi, zone);
    if (ms + durMs > nowMs) return new Date(ms).toISOString();
  }
  return null;
}

async function rollRecurringMeetings(supabase: SupabaseClientLike, nowMs: number): Promise<number> {
  const { data, error } = await supabase
    .from("ministry_video_meetings")
    .select("id, scheduled_time, timezone, duration_minutes, recurrence_pattern, ended_at")
    .eq("is_recurring", true)
    .eq("meeting_type", "scheduled")
    .eq("is_active", false)
    .not("scheduled_time", "is", null)
    .or(`scheduled_time.lt."${new Date(nowMs).toISOString()}",ended_at.not.is.null`);
  if (error) { console.error("[meeting-reminders] recurring query:", error.message); return 0; }
  let rolled = 0;
  for (const m of (data ?? []) as any[]) {
    // An upcoming occurrence still carrying an older session's ended_at (the
    // host ended an overtime session after this cron had already rolled the
    // series forward, or ended an early start): clear it, or the reminder
    // query below (ended_at is null) skips the whole next occurrence.
    if (new Date(m.scheduled_time).getTime() >= nowMs) {
      if (m.ended_at && new Date(m.ended_at).getTime() < new Date(m.scheduled_time).getTime()) {
        await supabase.from("ministry_video_meetings").update({ ended_at: null }).eq("id", m.id).eq("is_active", false);
      }
      continue;
    }
    const next = nextOccurrence(m.scheduled_time, m.timezone, m.recurrence_pattern, m.duration_minutes, nowMs);
    if (!next || new Date(next).getTime() === new Date(m.scheduled_time).getTime()) continue;
    const { error: upErr } = await supabase
      .from("ministry_video_meetings")
      .update({ scheduled_time: next, ended_at: null, participant_count: 0 })
      .eq("id", m.id)
      .eq("is_active", false);
    if (upErr) { console.error(`[meeting-reminders] roll ${m.id}:`, upErr.message); continue; }
    await supabase.from("meeting_reminder_sends").delete().eq("meeting_id", m.id);
    rolled++;
  }
  return rolled;
}

serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  const cronSecret = req.headers.get("x-cron-secret");
  if (!cronSecret || cronSecret !== Deno.env.get("CRON_SHARED_SECRET")) {
    return new Response(
      JSON.stringify({ error: "Unauthorized" }),
      { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL") ?? "",
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
      { auth: { autoRefreshToken: false, persistSession: false } },
    );

    const resendKey = Deno.env.get("RESEND_API_KEY");
    const fromEmail = Deno.env.get("FROM_EMAIL") || "notifications@rekindlebc.com";
    const channelOrigin = (Deno.env.get("MEETING_APP_ORIGIN") || "https://app.rekindlebc.com").replace(/\/$/, "");
    const ministryOrigin = (Deno.env.get("MINISTRY_APP_ORIGIN") || Deno.env.get("MEETING_APP_ORIGIN") || "https://rekindlebc.com").replace(/\/$/, "");

    const now = Date.now();
    const horizonISO = new Date(now + 25 * 60 * 60 * 1000).toISOString();
    const nowISO = new Date(now).toISOString();

    let delivered = 0;
    let skipped = 0;

    // Move finished recurring meetings on to their next occurrence first, so
    // the reminder query below picks that occurrence up in the same run.
    const rolled = await rollRecurringMeetings(supabase, now);

    const KINDS: {
      kind: Kind;
      table: string;
      ownerCol: "ministry_id" | "channel_id";
      path: (m: any) => string;
      origin: string;
      addRecipients: (supabase: SupabaseClientLike, meeting: any, addUser: AddUser) => Promise<void>;
    }[] = [
      { kind: "ministry", table: "ministry_video_meetings", ownerCol: "ministry_id",
        path: (m) => `/ministry/${m.ministry_id}/meeting/${m.id}`, origin: ministryOrigin,
        addRecipients: resolveMinistryRecipients },
      { kind: "channel", table: "live_channel_video_meetings", ownerCol: "channel_id",
        path: (m) => `/channel/${m.channel_id}/meeting/${m.id}`, origin: channelOrigin,
        addRecipients: resolveChannelRecipients },
    ];

    for (const K of KINDS) {
      const { data: meetings, error } = await supabase
        .from(K.table)
        .select(`id, ${K.ownerCol}, host_id, title, description, scheduled_time, timezone, reminder_offsets, access_level, is_active, ended_at`)
        .eq("meeting_type", "scheduled")
        .not("reminder_offsets", "is", null)
        .not("scheduled_time", "is", null)
        .is("ended_at", null)
        .eq("is_active", false)
        .gt("scheduled_time", nowISO)
        .lt("scheduled_time", horizonISO);
      if (error) { console.error(`[meeting-reminders] ${K.kind} query:`, error.message); continue; }

      for (const meeting of meetings ?? []) {
        const r = await sendRemindersForMeeting(
          supabase, resendKey, fromEmail, K.kind, meeting, K.path(meeting), K.origin, K.addRecipients, now,
        );
        delivered += r.delivered;
        skipped += r.skipped;
      }
    }

    // Webinars: separate block (not a KINDS entry) since the "still upcoming"
    // filter is shaped differently — ministry_webinars has status, not
    // meeting_type/is_active/ended_at like the other two tables.
    {
      const { data: webinars, error } = await supabase
        .from("ministry_webinars")
        .select("id, ministry_id, host_id, title, description, scheduled_start_at, timezone, reminder_offsets")
        .eq("status", "scheduled")
        .not("reminder_offsets", "is", null)
        .not("scheduled_start_at", "is", null)
        .gt("scheduled_start_at", nowISO)
        .lt("scheduled_start_at", horizonISO);
      if (error) {
        console.error("[meeting-reminders] webinar query:", error.message);
      } else {
        for (const w of webinars ?? []) {
          // Normalize the field name so sendRemindersForMeeting's shared body
          // (written against scheduled_time) needs no webinar-specific branch.
          const meeting = { ...w, scheduled_time: (w as any).scheduled_start_at };
          const path = `/ministry/${(w as any).ministry_id}/webinar/${(w as any).id}`;
          const r = await sendRemindersForMeeting(
            supabase, resendKey, fromEmail, "webinar", meeting, path, ministryOrigin, resolveWebinarRecipients, now,
          );
          delivered += r.delivered;
          skipped += r.skipped;
        }
      }
    }

    console.log(`[meeting-reminders] delivered=${delivered} skipped=${skipped} rolled=${rolled}`);
    return new Response(
      JSON.stringify({ success: true, delivered, skipped, rolled, timestamp: nowISO }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  } catch (error) {
    console.error("[meeting-reminders] critical error:", error);
    return new Response(
      JSON.stringify({ error: (error as Error).message ?? "Unexpected error" }),
      { status: 500, headers: { ...corsHeaders, "Content-Type": "application/json" } },
    );
  }
});
