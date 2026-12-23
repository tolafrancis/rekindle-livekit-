import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@rekindle/ui/card';
import { Button } from '@rekindle/ui/button';
import { Badge } from '@rekindle/ui/badge';
import { Alert, AlertDescription } from '@rekindle/ui/alert';
import { shareMeeting, meetingJoinLink } from '@rekindle/features/liveShare';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@rekindle/ui/dialog';
import { Input } from '@rekindle/ui/input';
import { Label } from '@rekindle/ui/label';
import { Textarea } from '@rekindle/ui/textarea';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@rekindle/ui/select';
import { Switch } from '@rekindle/ui/switch';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@rekindle/ui/alert-dialog';
import {
  Video, Users, Calendar, Clock, Plus, Play, Circle,
  Copy, AlertCircle, Loader2,
  Lock, Globe,
  PhoneOff,
  MonitorUp, MessageSquare, Trash2, Radio,
  Crown, Zap, Sparkles, FileText,
  Hand, X, GripVertical, Repeat
} from 'lucide-react';
import { supabase } from '@rekindle/supabase';
import { useUserEntitlements } from '@rekindle/auth/useUserEntitlements';
import { useAuth } from '@rekindle/features/AuthContext';
import { useLanguage } from '@rekindle/features/LanguageContext';
import {
  zonedWallTimeToUtcISO,
  utcISOToZonedInputValue,
  formatMeetingTime,
  guessUserTimeZone,
  commonTimeZones,
  REMINDER_OFFSET_OPTIONS,
  MEETING_RECURRENCE_OPTIONS,
  parseMeetingRecurrence,
  nextMeetingOccurrence,
  describeMeetingRecurrence,
  type MeetingRecurrenceFrequency,
} from '@rekindle/features/meetingTime';
import { toast } from '@rekindle/ui/toast-compat';
import RegisterMeetingButton from '@rekindle/live/components/RegisterMeetingButton';
import { LinkQrButton } from '@rekindle/live/components/LinkQrButton';
import { useActiveCall, useActiveCallOptional } from '@rekindle/live/ActiveCallContext';
import MeetingRecordingPanel from '@rekindle/live/components/MeetingRecordingPanel';
import SavedMeetingInsights from '@rekindle/live/components/SavedMeetingInsights';
import { ChannelStreamConfig } from '@rekindle/live/components/ChannelStreamConfig';

// Import the DailyVideoCall component - this is the SOLE controller of all media
import DailyVideoCall from '@rekindle/live/components/DailyVideoCall';
import { HlsPlayer } from '@rekindle/live/components/HlsPlayer';
import { createMeetingStream, getMeetingIngest, deleteMeetingStream, stopMeetingStream, reprovisionMeetingStream, startMeetingBroadcast, stopMeetingBroadcast } from '@rekindle/live/meetingStreamControl';
import { isLiveKitBackend } from '@rekindle/live/videoBackend';
import { getRoomOccupancy, leavePatch } from '@rekindle/live/roomOccupancy';
import { useMeetingStage } from '@rekindle/live/useMeetingStage';
import { useMeetingReactions } from '@rekindle/live/useMeetingReactions';
import { MeetingReactionsLayer, ReactionButton } from '@rekindle/live/components/MeetingReactions';
import { FloatingSpeakerButton } from '@rekindle/live/components/FloatingSpeakerButton';
import { FloatingTranslationButton, type TranslationControls, type ScriptureControlState } from '@rekindle/live/components/FloatingTranslationButton';
import { MeetingNotesBanner } from '@rekindle/live/components/MeetingNotesBanner';
import { CaptionOverlay } from '@rekindle/live/components/CaptionOverlay';
import { CaptionsButton } from '@rekindle/live/components/CaptionsButton';
import { useLiveCaptions, type LiveCaptionsBridge } from '@rekindle/live/useLiveCaptions';
import { CAPTION_LANGUAGES } from '@rekindle/live/captionLanguages';
import { useMeetingPresence } from '@rekindle/live/useMeetingPresence';
import { MeetingChatPanel } from '@rekindle/live/components/MeetingChatPanel';
import { MeetingRecordings } from '@rekindle/live/components/MeetingRecordings';
import { MeetingParticipantsPanel } from '@rekindle/live/components/MeetingParticipantsPanel';
import { MinistryRecordingsTab } from './MinistryRecordingsTab';
import { getEffectiveRecordingRetentionDays, fetchMinistryMeetingCap, BASE_MEETING_CAP } from '@rekindle/features/ministryBilling';

// Import subscription enforcement functions
import {
  getMaxMeetingDuration,
  logUsage,
  FREE_TIER_MEETING_LIMITS,
  AccessCheckResult
} from '@rekindle/auth/subscriptionEnforcement';
// Interactive-meeting access is a ministry-level capability
// (ministry_subscriptions -> MinistryCaps.interactiveMeetings/.recordMeetings),
// not an individual user's own subscription — getUserActiveSubscription/
// canHostInteractiveMeeting used to gate this off the wrong (legacy,
// individual-donor) system. See ministry-billing-tier-enforcement-audit.md.
import { getMinistryEntitlements, checkMinistryMeetingQuota } from '@rekindle/auth/ministryEntitlements';
import { confirmAction } from '@rekindle/ui/confirm-dialog';

// Ceiling on real participants a single Interactive Meeting may have — the
// same value livekit-token enforces authoritatively: 150 on every plan, 300
// with the Large Audience add-on (2026-12-11, 0440). Resolved per ministry
// inside CreateMeetingModal (meetingCap). A host expecting more must create a
// Webinar instead.

// Minutes -> a trimmed hours string for the free-tier notice (e.g. 90 -> "1.5", 600 -> "10").
const formatHours = (minutes: number): string => {
  const hours = minutes / 60;
  return Number.isInteger(hours) ? String(hours) : hours.toFixed(1);
};

/* ======================================================
   TYPES
====================================================== */
interface MinistryVideoMeeting {
  id: string;
  ministry_id: string;
  host_id: string;
  title: string;
  description?: string;
  room_name: string;
  room_url?: string;
  scheduled_time?: string;
  duration_minutes: number;
  meeting_type: 'instant' | 'scheduled';
  is_recurring: boolean;
  /** jsonb: { frequency, until? } — see MeetingRecurrencePattern in meetingTime.ts. */
  recurrence_pattern?: unknown;
  max_participants: number;
  access_level: 'public' | 'members' | 'leaders';
  enable_recording: boolean;
  enable_chat: boolean;
  enable_screenshare: boolean;
  is_active: boolean;
  participant_count: number;
  mode?: 'meeting' | 'webinar';
  timezone?: string | null;
  reminder_offsets?: number[] | null;
  registration_enabled?: boolean;
  /** Caption (speech-to-text) language for on-demand captions — migration 0372. */
  source_language?: string;
  hls_playback_url?: string;
  cf_live_input_uid?: string;
  created_at: string;
  updated_at: string;
  started_at?: string;
  ended_at?: string;
}

/** Start time to show/share: the next occurrence for a recurring meeting. */
const meetingNextStart = (m: Pick<MinistryVideoMeeting, 'is_recurring' | 'scheduled_time' | 'timezone' | 'recurrence_pattern' | 'duration_minutes'>): string | null =>
  m.is_recurring
    ? nextMeetingOccurrence(m.scheduled_time, m.timezone, m.recurrence_pattern, m.duration_minutes) ?? m.scheduled_time ?? null
    : m.scheduled_time ?? null;

interface CreateMeetingFormData {
  title: string;
  description: string;
  meeting_type: 'instant' | 'scheduled';
  scheduled_time: string;
  timezone: string;
  reminder_offsets: number[];
  registration_enabled: boolean;
  /** 'none' = one-off; otherwise how a scheduled meeting repeats (same link every time). */
  recurrence: 'none' | MeetingRecurrenceFrequency;
  /** Optional last date (YYYY-MM-DD) for the series. Empty = repeats until deleted. */
  recurrence_until: string;
  duration_minutes: number;
  max_participants: number;
  access_level: 'public' | 'members' | 'leaders';
  enable_recording: boolean;
  enable_chat: boolean;
  enable_screenshare: boolean;
  mode: 'meeting' | 'webinar';
  source_language: string;
}

/* ======================================================
   ENHANCED VIDEO CALL WRAPPER FOR MINISTRY
   
   IMPORTANT: This wrapper does NOT manage any media state.
   All audio, video, and participant media is exclusively
   controlled by the DailyVideoCall component (Daily.co).
====================================================== */
const EnhancedVideoCallWrapper = ({ 
  meeting, 
  userName, 
  userId, 
  isHost, 
  onLeave,
  onEndMeeting 
}: { 
  meeting: MinistryVideoMeeting; 
  userName: string;
  userId: string;
  isHost: boolean;
  onLeave: () => void;
  onEndMeeting?: () => void;
}) => {
  // Webinar mode: attendees watch the LiveKit HLS Egress stream; only the
  // host (presenter) actually joins the LiveKit room.
  const { t } = useLanguage();
  const isWebinar = meeting.mode === 'webinar';
  const hlsUrl = meeting.hls_playback_url;
  const [rtmpUrl, setRtmpUrl] = useState<string | undefined>(undefined);
  // Minimized mini-player: hide reaction bar + overlays for a clean small frame.
  const isPiP = useActiveCallOptional()?.minimized ?? false;
  // True while a DailyVideoCall side panel (chat / host controls) is open — hides
  // the Copy Link / End chrome so it doesn't collide with the panel.
  const [panelOpen, setPanelOpen] = useState(false);
  // Host's top-right "End for All" asks first — it ends the call for everyone.
  const [confirmEndOpen, setConfirmEndOpen] = useState(false);
  // In-call raise-hand (distinct from the webinar `stage.raiseHand` request-to-speak
  // below) — DailyVideoCall reports it here so the button can sit beside
  // ReactionButton instead of taking a slot in the control bar.
  const [callHandRaise, setCallHandRaise] = useState<{ handRaised: boolean; raiseHand: () => void; lowerHand: () => void; toggleHand: () => void } | null>(null);
  // Same idea for the Background/Effects picker — reported by DailyVideoCall so
  // it can sit beside ReactionButton + Raise Hand instead of the control bar.
  const [callBackground, setCallBackground] = useState<{ videoBackground: string; setVideoBackground: (mode: string) => void; isNative: boolean } | null>(null);
  // ReKindle Live Translation — same lift-to-parent pattern as callBackground.
  const [callTranslation, setCallTranslation] = useState<TranslationControls | null>(null);
  // On-demand captions (agents/captions) — any participant can turn CC on,
  // no host action needed. Same lift-to-parent pattern as callTranslation.
  const [callCaptionsBridge, setCallCaptionsBridge] = useState<LiveCaptionsBridge | null>(null);
  const captions = useLiveCaptions(callCaptionsBridge, { roomName: meeting.room_name, kind: 'ministry_meeting' });
  // Live Scripture control state (2026-09-29) — same lift-to-parent pattern,
  // so DailyVideoCall can render its own toggle button + side panel instead
  // of it living in FloatingTranslationButton's popover.
  const [callScripture, setCallScripture] = useState<ScriptureControlState | null>(null);
  // Host or co-host (2026-11-21): co-hosts get Live Scripture (and the
  // translation host controls) too. Showing a verse is still gated to
  // ministry admins by RLS (migration 0373).
  const [callIsModerator, setCallIsModerator] = useState(false);

  // Presenters + raised hands (webinar invite-up). Host is always a presenter.
  const stage = useMeetingStage(meeting.id, userId, userName, isHost);
  const isPresenter = stage.isPresenter;
  // Live floating reactions (love, amen, clap…) for webinars
  // Enabled for every meeting (not just webinars) — reactions ride Supabase realtime.
  const { floating: reactions, sendReaction } = useMeetingReactions(meeting.id, true);
  // Host OR any ministry-tier member may take AI notes from their own browser.
  const { hasMinistryAccess } = useUserEntitlements();
  // True while AI notes run anywhere in the meeting — drives the consent banner.
  const [notesActive, setNotesActive] = useState(false);
  // Guests (not signed in) can watch + read chat, but must sign in to interact.
  const isGuest = !userId || userId.startsWith('guest-');
  const [showAiPanel, setShowAiPanel] = useState(false);
  const [streamConfigOpen, setStreamConfigOpen] = useState(false);
  // Live audience roster (everyone announces presence; host invites people up).
  const presenceMembers = useMeetingPresence(meeting.id, userId, userName, isGuest, isWebinar);
  const [meetingEnded, setMeetingEnded] = useState(false);
  const [notStartedYet, setNotStartedYet] = useState(false);

  // Draggable position for the host's "raised hands / audience" panel.
  // Stored as an offset from its default bottom-left anchor so it starts
  // exactly where it always has, but can be dragged anywhere afterward.
  const [stagePanelPos, setStagePanelPos] = useState({ x: 0, y: 0 });
  const stagePanelDrag = useRef<{ startX: number; startY: number; originX: number; originY: number } | null>(null);
  const [isDraggingStagePanel, setIsDraggingStagePanel] = useState(false);

  const handleStagePanelPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    stagePanelDrag.current = {
      startX: e.clientX,
      startY: e.clientY,
      originX: stagePanelPos.x,
      originY: stagePanelPos.y,
    };
    setIsDraggingStagePanel(true);
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  }, [stagePanelPos]);

  const handleStagePanelPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!stagePanelDrag.current) return;
    const { startX, startY, originX, originY } = stagePanelDrag.current;
    setStagePanelPos({
      x: originX + (e.clientX - startX),
      y: originY + (e.clientY - startY),
    });
  }, []);

  const handleStagePanelPointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    stagePanelDrag.current = null;
    setIsDraggingStagePanel(false);
    (e.target as HTMLElement).releasePointerCapture?.(e.pointerId);
  }, []);

  // Audience: detect when the host ends the webinar so we can say so plainly
  // (instead of an endless "connecting" spinner).
  useEffect(() => {
    if (isHost) return;
    let cancelled = false;
    // A false is_active isn't proof the host ended it: the flag is client-
    // maintained, and a participant dropping off could flip it while the
    // host was still live (then everyone else was told "the host has ended
    // this meeting"). For regular meetings, confirm with LiveKit that the
    // room is actually empty — "End for all" deletes the room, so a real end
    // reads 0. If occupancy can't be checked (e.g. our own network is what
    // dropped), don't end — the 4s poll re-checks once we're back.
    // Webinar audiences are HLS-only viewers, never in the room, so they
    // keep trusting the flag.
    // Only a meeting we've seen running can have been "ended by the host".
    // Someone let in before the host started it (a recurring link inside its
    // time slot, a member's Join button) used to land here with is_active
    // false and an empty room, and was told "The host has ended this
    // meeting" (2026-12-17). They're sent back to the link's waiting room
    // with "hasn't started yet" instead.
    let seenLive = false;
    const onInactive = async () => {
      if (isWebinar) { if (!cancelled) setMeetingEnded(true); return; }
      const others = await getRoomOccupancy(meeting.room_name);
      if (cancelled) return;
      if (others !== null && others > 0) { seenLive = true; return; }
      if (others !== 0) return;
      if (seenLive) setMeetingEnded(true);
      else setNotStartedYet(true);
    };
    const check = async () => {
      const { data } = await supabase
        .from('ministry_video_meetings')
        .select('is_active')
        .eq('id', meeting.id)
        .maybeSingle();
      if (cancelled || !data) return;
      if (data.is_active === true) { seenLive = true; return; }
      if (data.is_active === false) await onInactive();
    };
    check();
    const poll = setInterval(check, 4000);

    let statusChannel: ReturnType<typeof supabase.channel> | null = null;
    try {
      statusChannel = supabase
        .channel(`meeting-status-${meeting.id}`)
        .on('postgres_changes',
          { event: 'UPDATE', schema: 'public', table: 'ministry_video_meetings', filter: `id=eq.${meeting.id}` },
          (payload) => { if ((payload.new as any)?.is_active === false) onInactive(); })
        .subscribe();
    } catch { statusChannel = null; }

    return () => {
      cancelled = true;
      clearInterval(poll);
      try { if (statusChannel) supabase.removeChannel(statusChannel); } catch { /* noop */ }
    };
  }, [isWebinar, isHost, meeting.id, meeting.room_name]);

  // When the host ends the meeting, notify the audience and close automatically
  // instead of leaving them stuck on a dead screen.
  useEffect(() => {
    if (!meetingEnded || isHost) return;
    toast(t('ministryInteractiveMeetings', 'hostEndedMeeting', 'The host has ended this meeting'));
    const timer = setTimeout(() => { onLeave(); }, 2500);
    return () => clearTimeout(timer);
  }, [meetingEnded, isHost, onLeave]);

  // Joined before the host started it: say so and go back to the meeting
  // link's waiting room, which joins them by itself once the host is in.
  useEffect(() => {
    if (!notStartedYet || isHost || meetingEnded) return;
    toast(t('ministryInteractiveMeetings', 'meetingNotStartedYet', "This meeting hasn't started yet. We'll let you in when the host starts it."));
    const timer = setTimeout(() => {
      onLeave();
      if (meeting.ministry_id) window.location.assign(`/ministry/${meeting.ministry_id}/meeting/${meeting.id}`);
    }, 2500);
    return () => clearTimeout(timer);
  }, [notStartedYet, isHost, meetingEnded, onLeave, meeting.ministry_id, meeting.id]);

  useEffect(() => {
    if (!isHost) return;

    // LiveKit: no Mux, no RTMP push. A webinar needs an HLS Egress so the audience
    // has something to watch (the edge fn writes hls_playback_url onto the meeting
    // row, which the audience picks up via realtime). A plain meeting's recording is
    // handled by the record button (room-composite Egress), so nothing to provision.
    if (isLiveKitBackend()) {
      if (!isWebinar) return;
      startMeetingBroadcast(meeting.id, meeting.room_name, 'ministry_meeting').then(p => {
        if (!p) console.warn('[Ministry] HLS Egress did not start — audience has no stream.');
      });
      return () => { stopMeetingBroadcast(meeting.id, meeting.room_name, 'ministry_meeting'); };
    }

    // createMeetingStream reuses the existing input, or re-provisions one if a
    // previous session was torn down. A webinar needs it for the HLS audience
    // feed; a recording-enabled meeting needs it so the call gets recorded.
    const needsStream = isWebinar || meeting.enable_recording !== false;
    if (!needsStream) return;
    createMeetingStream(meeting.id, meeting.enable_recording !== false).then(p => {
      if (p) setRtmpUrl(p.rtmpUrl);
    });
  }, [isWebinar, isHost, meeting.id, meeting.room_name, meeting.enable_recording]);

  // ── Hybrid seats ──
  // The first N non-host participants to join take the live seats; everyone
  // after that watches via HLS. Try to grab a seat once on join; if they're
  // full, claimSeat returns false and this attendee stays in the audience.
  const seatClaimAttempted = useRef(false);
  useEffect(() => {
    if (!isWebinar || isHost || isGuest) return;
    if (seatClaimAttempted.current) return;
    seatClaimAttempted.current = true;
    stage.claimSeat();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isWebinar, isHost, isGuest]);

  // Host is the single authority for promotions (no races): whenever a seat is
  // free and someone has a hand up, auto-promote the oldest raised hand.
  useEffect(() => {
    if (!isHost || !isWebinar) return;
    if (stage.seatsFull) return;
    if (stage.raisedHands.length === 0) return;
    const next = stage.raisedHands[0]; // oldest first (ordered by created_at)
    stage.claimSeat(next.user_id, next.user_name);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost, isWebinar, stage.seatsFull, stage.raisedHands, stage.seatsTaken]);

  // Free my seat when I leave so the next raised hand can take it.
  useEffect(() => {
    if (isHost || !isWebinar) return;
    return () => {
      supabase.from('meeting_presenters').delete()
        .eq('meeting_id', meeting.id).eq('user_id', userId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost, isWebinar, meeting.id, userId]);

  // Real bug found live (2026-08-18): ending a meeting never stopped its
  // translation bot(s) — they just stayed connected to the now-dead room
  // indefinitely, and a later "+ Add language" for the SAME room (e.g. a
  // recurring meeting reusing the room name) would reuse that stale
  // session instead of starting a fresh one (migration 0277's dedupe
  // guard, working as designed against a session that should have ended).
  // The bot itself now also self-stops once the room empties out (see
  // LiveKitAgent.ts's ParticipantDisconnected handler), but that's a
  // reaction to participants leaving — ending the meeting explicitly here
  // is a more deliberate, immediate signal, so both matter.
  const stopTranslationForRoom = useCallback(async (roomName: string) => {
    try {
      const { data } = await supabase
        .from('translation_sessions')
        .select('id')
        .eq('livekit_room_name', roomName)
        .in('status', ['initialising', 'joining', 'active', 'paused']);
      if (!data || data.length === 0) return;
      await Promise.all(data.map((s) => supabase.rpc('stop_bot_session', { p_session_id: s.id })));
    } catch (err) {
      console.error('[stopTranslationForRoom] failed to stop translation session(s):', err);
    }
  }, []);

  // Wrap leave so a seated participant releases their seat on the way out.
  const handleLeave = useCallback(async () => {
    if (!isHost && isWebinar) {
      stage.removePresenter(userId);
    }
    // A webinar's host IS the sole broadcaster (the HLS Egress composites
    // their published tracks), so if they hang up — via the call's leave
    // button, not just "End for All" — the stream dies and the audience
    // would otherwise sit on a frozen/blank feed with no notice. End it for
    // everyone: stop the stream + flip is_active so the audience's
    // ended-detection fires and auto-closes them out.
    if (isHost && isWebinar) {
      try {
        stopMeetingStream(meeting.id);
        await supabase
          .from('ministry_video_meetings')
          .update({ is_active: false, ended_at: new Date().toISOString(), participant_count: 0 })
          .eq('id', meeting.id);
        await stopTranslationForRoom(meeting.room_name);
      } catch (e) {
        console.error('[handleLeave] failed to end webinar on host leave:', e);
      }
    }
    onLeave();
  }, [isHost, isWebinar, stage, userId, onLeave, meeting.id, meeting.room_name, stopTranslationForRoom]);

  // Handle host ending meeting for all participants
  const handleHostEndMeeting = async () => {
    if (!isHost || !onEndMeeting) return;

    try {
      // Pause the webinar stream (keep the input + URL so a restart works)
      if (isWebinar) {
        stopMeetingStream(meeting.id);
      }

      // Update meeting status in database
      await supabase
        .from('ministry_video_meetings')
        .update({
          is_active: false,
          ended_at: new Date().toISOString(),
          participant_count: 0
        })
        .eq('id', meeting.id);

      await stopTranslationForRoom(meeting.room_name);

      // Real bug found live (2026-09-23, meeting architecture review): this
      // only ever flipped the DB flag above — the LiveKit room itself was
      // never actually closed, so anyone whose client couldn't self-evict
      // on the flag change (frozen tab, momentary disconnect) stayed
      // connected to a live, host-less room. Best-effort — the meeting is
      // already correctly marked ended above regardless, and delete-room is
      // itself idempotent.
      const { error: closeErr } = await supabase.functions.invoke('livekit-token', {
        body: {
          action: 'delete-room',
          roomName: meeting.room_name,
          context: { kind: 'ministry_meeting', meetingId: meeting.id },
        },
      });
      if (closeErr) console.error('[handleHostEndMeeting] Failed to close LiveKit room:', closeErr);

      toast.success(t('ministryInteractiveMeetings', 'meetingEndedForAll', 'Meeting ended for all participants'));

      // Call the onEndMeeting callback
      onEndMeeting();
    } catch (error) {
      console.error('Error ending meeting:', error);
      toast.error(t('ministryInteractiveMeetings', 'failedToEndMeeting', 'Failed to end meeting'));
    }
  };

  // Handle session completion to update database
  const handleSessionComplete = async (duration: number) => {
    try {
      console.log('Meeting completed. Duration:', duration, 'seconds');
      
      // Log analytics if needed
      await logUsage(userId, 'ministry_meeting_ended', {
        meeting_id: meeting.id,
        duration_seconds: duration,
        ministry_id: meeting.ministry_id
      });
    } catch (error) {
      console.error('Error logging session completion:', error);
    }
  };

  // Handle admitting participant from waiting room
  const handleAdmitParticipant = async (participantId: string) => {
    try {
      console.log('Admitting participant:', participantId);
      toast.success(t('ministryInteractiveMeetings', 'participantAdmitted', 'Participant admitted to meeting'));
    } catch (error) {
      console.error('Error admitting participant:', error);
      toast.error(t('ministryInteractiveMeetings', 'failedToAdmit', 'Failed to admit participant'));
    }
  };

  // Handle removing participant from meeting
  const handleRemoveParticipant = async (participantId: string) => {
    try {
      // participantId is the sessionId from Daily.co
      const { error } = await supabase
        .from('meeting_participants')
        .update({
          is_active: false,
          left_at: new Date().toISOString()
        })
        .eq('meeting_id', meeting.id)
        .eq('session_id', participantId);

      if (error) {
        console.error('Database error removing participant:', error);
      }

      console.log('Removing participant:', participantId);
      toast.success(t('ministryInteractiveMeetings', 'participantRemoved', 'Participant removed from meeting'));
    } catch (error) {
      console.error('Error removing participant:', error);
      toast.error(t('ministryInteractiveMeetings', 'failedToRemove', 'Failed to remove participant'));
    }
  };

  // Webinar attendees (not yet a presenter) watch the HLS stream, chat, and can raise a hand
  if (isWebinar && !isPresenter) {
    return (
      <div className="min-h-screen h-full bg-black flex flex-col sm:flex-row">
        {/* Video area */}
        <div className="relative sm:flex-1 min-h-0 flex flex-col">
          <div className="w-full aspect-video sm:flex-1 sm:aspect-auto sm:min-h-0">
            {meetingEnded ? (
              <div className="flex flex-col items-center justify-center h-full text-gray-300 p-6 text-center gap-3">
                <PhoneOff className="h-8 w-8 text-gray-400" />
                <div>
                  <p className="font-medium">{t('ministryInteractiveMeetings', 'presentationEnded', 'The broadcast has ended')}</p>
                  <p className="text-sm text-gray-500">{t('ministryInteractiveMeetings', 'thanksForJoining', 'Thanks for joining.')}</p>
                </div>
              </div>
            ) : hlsUrl ? (
              <HlsPlayer src={hlsUrl} onEnded={() => setMeetingEnded(true)} className="w-full h-full" />
            ) : (
              <div className="flex items-center justify-center h-full text-gray-300 p-6 text-center">
                {t('ministryInteractiveMeetings', 'waitingForHostPresentation', 'Waiting for the host to start the broadcast…')}
              </div>
            )}
          </div>

          {/* Floating reactions over the stream */}
          <MeetingReactionsLayer reactions={reactions} />
          <div className="absolute top-3 left-3 z-50"><MeetingNotesBanner active={notesActive} /></div>

          <div className="z-50 flex flex-col items-center gap-2 py-3 sm:py-0 sm:absolute sm:bottom-4 sm:left-1/2 sm:-translate-x-1/2">
            {/* Reactions — open to everyone, including guests */}
            <ReactionButton onReact={sendReaction} />
            {/* Raise hand stays as a small secondary action (it's how you ask for a live seat) */}
            {isGuest ? (
              <div className="bg-gray-800/80 backdrop-blur-sm text-gray-300 text-xs rounded-md px-2.5 py-1">
                {t('ministryInteractiveMeetings', 'signInToChatOrSeat', 'Sign in to chat or request a seat')}
              </div>
            ) : (
              <button
                onClick={stage.hasRaisedHand ? stage.lowerHand : stage.raiseHand}
                className={`flex items-center text-xs rounded-full px-3 py-1.5 transition-colors ${
                  stage.hasRaisedHand
                    ? 'bg-gray-700 text-white hover:bg-gray-600'
                    : 'bg-purple-600/90 text-white hover:bg-purple-700'
                }`}
              >
                <Hand className="h-3.5 w-3.5 mr-1" />
                {stage.hasRaisedHand ? t('ministryInteractiveMeetings', 'waitingForSeat', 'Waiting for a seat…') : t('ministryInteractiveMeetings', 'raiseHandToSpeak', 'Raise hand to speak')}
              </button>
            )}
          </div>

          <div className="absolute top-3 right-3 z-50">
            <Button
              onClick={handleLeave}
              size="sm"
              className="bg-red-600 hover:bg-red-700 text-white shadow-lg"
            >
              <PhoneOff className="h-4 w-4 mr-2" />
              {t('ministryInteractiveMeetings', 'leave', 'Leave')}
            </Button>
          </div>
        </div>

        {/* Chat sidebar (below the video on mobile, beside it on larger screens) */}
        <div className="w-full sm:w-80 flex-1 sm:flex-none min-h-0 sm:h-auto shrink-0">
          <MeetingChatPanel meetingId={meeting.id} userId={userId} userName={userName} isGuest={isGuest} />
        </div>
      </div>
    );
  }

  return (
    // In the mini-player, fill the host's small frame (h-full) instead of forcing
    // viewport height — otherwise the video renders full-height and object-contain
    // letterboxes it, so the clipped mini-player shows only the black bar (blank).
    <div className={isPiP ? 'h-full w-full flex flex-col lg:flex-row' : 'min-h-[100dvh] h-full flex flex-col lg:flex-row'}>
      {/* min-w-0 (2026-12-04): without it this flex-1 child of a lg:flex-row
          grew to the participant strip's full width (all tiles side by side),
          so the stage and control bar centred in a box wider than the screen
          and appeared pushed to the right. */}
      <div className="relative flex-1 min-h-0 min-w-0">
      {/* 
        DailyVideoCall Component - SOLE CONTROLLER OF ALL MEDIA
        
        All audio, video, microphone, and camera controls are managed
        exclusively by this component through the Daily.co SDK.
        
        DO NOT add any local media state management in this wrapper.
      */}
      <DailyVideoCall
        roomName={meeting.room_name}
        userName={userName}
        userId={userId}
        isHost={isHost}
        meetingId={meeting.id}
        meetingKind="ministry_meeting"
        onCallEnd={handleLeave}
        onSessionComplete={handleSessionComplete}
        onEndForAll={isHost && onEndMeeting ? handleHostEndMeeting : undefined}
        showControls={true}
        autoJoin={true}
        showParticipantList={isHost}
        onAdmitParticipant={handleAdmitParticipant}
        onRemoveParticipant={handleRemoveParticipant}
        enableRecording={!isWebinar && isHost && meeting.enable_recording}
        liveStreamRtmpUrl={isHost ? rtmpUrl : undefined}
        onSidePanelToggle={setPanelOpen}
        onReact={sendReaction}
        onRaiseHandStateChange={setCallHandRaise}
        onBackgroundStateChange={setCallBackground}
        onTranslationControlsChange={setCallTranslation}
        onCaptionsBridgeChange={setCallCaptionsBridge}
        scriptureControl={callScripture}
        onModeratorChange={setCallIsModerator}
        secondaryControls={!isPiP ? (
          <>
            {/* Opens the AI notes panel. In the bar (2026-12-23) instead of
                floating over the video, where it covered participants. */}
            {isHost && (
              <button
                type="button"
                onClick={() => setShowAiPanel((v) => !v)}
                aria-pressed={showAiPanel}
                title={t('ministryInteractiveMeetings', 'aiFeatures', 'AI features')}
                aria-label={t('ministryInteractiveMeetings', 'aiFeatures', 'AI features')}
                className={`flex h-11 items-center gap-1.5 rounded-full px-3 text-sm shadow-lg transition-colors ${showAiPanel ? 'bg-purple-600 text-white' : 'bg-gray-900/70 text-white hover:bg-gray-800/80'}`}
              >
                <Sparkles className="h-5 w-5" /> {t('ministryInteractiveMeetings', 'ai', 'AI')}
              </button>
            )}
            {/* Background moved into DailyVideoCall's own Meeting Controls menu
                (2026-09-29, top-right toolbar) — no longer a floating pill here. */}
            {callBackground && !callBackground.isNative && <FloatingSpeakerButton />}
            {callTranslation && (
              <FloatingTranslationButton
                translation={callTranslation}
                ministryId={meeting.ministry_id}
                roomName={meeting.room_name}
                isHost={isHost || callIsModerator}
                userId={userId}
                onScriptureStateChange={setCallScripture}
                showCaptionsOption={false}
                captionsBridge={callCaptionsBridge}
                ccEnabled={captions.enabled}
              />
            )}
            {callCaptionsBridge && (
              <CaptionsButton
                enabled={captions.enabled}
                status={captions.status}
                size={captions.size}
                onToggle={captions.toggle}
                onSizeChange={captions.setSize}
              />
            )}
            <ReactionButton onReact={sendReaction} />
            {callHandRaise && (
              <button
                type="button"
                onClick={callHandRaise.toggleHand}
                aria-pressed={callHandRaise.handRaised}
                title={callHandRaise.handRaised ? t('dailyVideoCall', 'lowerHand', 'Lower Hand') : t('dailyVideoCall', 'raiseHand', 'Raise Hand')}
                aria-label={callHandRaise.handRaised ? t('dailyVideoCall', 'lowerHand', 'Lower Hand') : t('dailyVideoCall', 'raiseHand', 'Raise Hand')}
                className={`flex h-11 w-11 items-center justify-center rounded-full shadow-lg backdrop-blur-sm transition-colors ${
                  callHandRaise.handRaised ? 'bg-amber-600 text-white' : 'bg-gray-900/70 text-white hover:bg-gray-800/80'
                }`}
              >
                <Hand className="h-5 w-5" />
              </button>
            )}
          </>
        ) : undefined}
      />

      {/* Floating reactions over the call + a single reaction button that opens a
          popover just above the control bar — available in every meeting, not just
          webinars. Hidden in the mini-player. Raise Hand, the Background/Effects
          picker, and Speaker all sit right beside it (all moved out of the control
          bar, which was overflowing the screen on mobile with too many buttons in
          one row). */}
      {!isPiP && <MeetingReactionsLayer reactions={reactions} />}
      {!isPiP && captions.enabled && (
        <CaptionOverlay
          // Just above the control bar (2026-12-04).
          bottomOffsetClassName="bottom-[calc(var(--call-bar-h,5.25rem)+0.75rem)]"
          lines={captions.lines}
          size={captions.size}
          placeholder={
            captions.status === 'starting' || captions.status === 'waiting'
              ? t('ministryInteractiveMeetings', 'captionsWaiting', 'Captions are on — they’ll appear when someone speaks.')
              : null
          }
        />
      )}
      {!isPiP && <div className="absolute top-14 left-2 sm:top-3 sm:left-3 z-50"><MeetingNotesBanner active={notesActive} /></div>}
      {/* Secondary call controls (Speaker, Live Translation, Captions,
          Reactions, Raise Hand) are passed to DailyVideoCall as
          secondaryControls above: it floats them just over the control bar
          from tablet width up and puts them in the bar's "More" tray on
          phones. */}

      {/* Additional Features Overlay - UI only, no media control. Hidden in the
          mini-player, and while a side panel (chat / host controls) is open. */}
      {!isPiP && !panelOpen && (
      <div className="absolute top-2 right-2 sm:top-2.5 sm:right-4 flex gap-1 sm:gap-2 z-50">
        {/* Copy Meeting Link */}
        <Button
          onClick={async () => {
            const link = meetingJoinLink(meeting);
            const r = await shareMeeting({ title: meeting.title, scheduledTime: meetingNextStart(meeting), recurrenceLabel: meeting.is_recurring ? describeMeetingRecurrence(meeting.recurrence_pattern) : null, timezone: meeting.timezone, registrationEnabled: meeting.registration_enabled, url: link });
            if (r.method !== 'native') toast.success(t('ministryInteractiveMeetings', 'inviteCopied', 'Meeting invite copied — paste it anywhere to invite people!'));
          }}
          variant="secondary"
          size="sm"
          aria-label={t('ministryInteractiveMeetings', 'copyLink', 'Copy Link')}
          className="h-11 min-w-11 sm:h-9 sm:min-w-0 bg-white/90 text-gray-900 hover:bg-white backdrop-blur-sm border border-gray-200 shadow-sm"
        >
          <Copy className="h-4 w-4 sm:mr-2" />
          <span className="hidden sm:inline">{t('ministryInteractiveMeetings', 'copyLink', 'Copy Link')}</span>
        </Button>

        {/* Host: OBS / Restream config — all meeting modes. OBS ingest publishes a
            professional camera feed into the room; restream sends the composite to
            YouTube & Facebook. No isWebinar gate — both use cases apply to all meetings. */}
        {isHost && (
          <Button
            onClick={() => setStreamConfigOpen(true)}
            variant="secondary"
            size="sm"
            className="h-11 min-w-11 sm:h-9 sm:min-w-0 bg-white/90 text-gray-900 hover:bg-white backdrop-blur-sm border border-gray-200 shadow-sm"
            title={t('ministryInteractiveMeetings', 'streamSetupAria', 'OBS / restream setup')}
            aria-label={t('ministryInteractiveMeetings', 'streamSetupAria', 'OBS / restream setup')}
          >
            <Radio className="h-4 w-4 sm:mr-2" />
            <span className="hidden sm:inline">{t('ministryInteractiveMeetings', 'streamSetup', 'Stream')}</span>
          </Button>
        )}

        {/* Host End Meeting Button */}
        {isHost && onEndMeeting && (
          <Button
            onClick={() => setConfirmEndOpen(true)}
            variant="destructive"
            size="sm"
            aria-label={t('ministryInteractiveMeetings', 'endForAll', 'End for All')}
            className="h-11 min-w-11 sm:h-9 sm:min-w-0 bg-orange-600/90 backdrop-blur-sm hover:bg-orange-700"
          >
            <PhoneOff className="h-4 w-4 sm:mr-2" />
            <span className="hidden sm:inline">{t('ministryInteractiveMeetings', 'endForAll', 'End for All')}</span>
          </Button>
        )}
      </div>
      )}

      {/* Confirm before the host's top-right End for All ends the call for
          everyone (the control bar's own Leave/End popover is already a
          two-step choice). */}
      {isHost && onEndMeeting && (
        <AlertDialog open={confirmEndOpen} onOpenChange={setConfirmEndOpen}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('ministryInteractiveMeetings', 'confirmEndForAllTitle', 'End the meeting for everyone?')}</AlertDialogTitle>
              <AlertDialogDescription>
                {t('ministryInteractiveMeetings', 'confirmEndForAllBody', 'Everyone will be disconnected and the meeting will close. This can’t be undone.')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('ministryInteractiveMeetings', 'keepMeeting', 'Keep meeting')}</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => { void handleHostEndMeeting(); }}
                className="bg-red-600 text-white hover:bg-red-700"
              >
                {t('ministryInteractiveMeetings', 'endForAll', 'End for All')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      {/* ── AI Recording & Transcription — tucked behind a compact button ── */}
      {/* Kept MOUNTED for the whole call and only hidden (panel closed or
          mini-player) — unmounting it would drop the in-memory transcript and
          stop note-taking, like LiveChannelBroadcast's AI panel. */}
      {isHost && (
        <div className={`absolute top-20 left-4 z-50 max-w-xs ${isPiP ? 'hidden' : ''}`}>
            <div className={showAiPanel ? 'space-y-2' : 'hidden'}>
              <div className="flex justify-end">
                <button
                  onClick={() => setShowAiPanel(false)}
                  className="bg-gray-900/80 backdrop-blur-sm text-white/80 hover:text-white rounded-full p-1.5"
                  title={t('ministryInteractiveMeetings', 'hideAiFeatures', 'Hide AI features')}
                  aria-label={t('ministryInteractiveMeetings', 'hideAiFeatures', 'Hide AI features')}
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <MeetingRecordingPanel
                meetingId={meeting.id}
                meetingTitle={meeting.title}
                speakerName={userName}
                userId={userId}
                isHost={isHost}
                tableName="ministry_video_meetings"
                enableRecording={meeting.enable_recording}
                inCallOverlay={true}
                canTakeNotes={hasMinistryAccess}
                roomName={meeting.room_name}
                ministryId={meeting.ministry_id}
                onStateChange={(s) => setNotesActive(s === 'recording')}
              />
            </div>
        </div>
      )}

      {/* Host: invite raised hands up to the stage, manage presenters (webinar) */}
      {isHost && isWebinar && !isPiP && (
        <div
          className="absolute bottom-36 left-4 z-50 w-64 max-w-[80vw] bg-gray-900/90 backdrop-blur-sm rounded-lg text-white max-h-[50vh] flex flex-col overflow-hidden"
          style={{
            transform: `translate(${stagePanelPos.x}px, ${stagePanelPos.y}px)`,
            touchAction: 'none',
          }}
        >
          <div
            onPointerDown={handleStagePanelPointerDown}
            onPointerMove={handleStagePanelPointerMove}
            onPointerUp={handleStagePanelPointerUp}
            onPointerCancel={handleStagePanelPointerUp}
            className={`flex items-center gap-1.5 px-3 py-2 border-b border-white/10 select-none ${isDraggingStagePanel ? 'cursor-grabbing' : 'cursor-grab'}`}
            title={t('ministryInteractiveMeetings', 'dragToMove', 'Drag to move')}
          >
            <GripVertical className="h-3.5 w-3.5 text-gray-500" />
            <span className="text-xs font-medium text-gray-400">
              {t('ministryInteractiveMeetings', 'stageSeats', 'Stage · {taken}/{max} seats').replace('{taken}', String(stage.seatsTaken)).replace('{max}', String(stage.maxSeats))}
            </span>
          </div>
          <div className="p-3 space-y-3 overflow-y-auto">
          <div>
            <p className="text-xs font-medium text-gray-300 mb-1">{t('ministryInteractiveMeetings', 'raisedHands', 'Raised hands')}</p>
            {stage.raisedHands.length === 0 ? (
              <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'noOneWaiting', 'No one waiting.')}</p>
            ) : (
              <div className="space-y-1">
                {stage.raisedHands.map(h => (
                  <div key={h.user_id} className="flex items-center justify-between gap-2">
                    <span className="text-sm truncate">{h.user_name || t('ministryInteractiveMeetings', 'guest', 'Guest')}</span>
                    <Button
                      size="sm"
                      className="h-7 px-2 bg-purple-600 hover:bg-purple-700"
                      onClick={() => stage.invitePresenter(h.user_id, h.user_name)}
                    >
                      {t('ministryInteractiveMeetings', 'inviteUp', 'Invite up')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {stage.presenters.length > 0 && (
            <div>
              <p className="text-xs font-medium text-gray-300 mb-1">{t('ministryInteractiveMeetings', 'onStage', 'On stage')}</p>
              <div className="space-y-1">
                {stage.presenters.map(p => (
                  <div key={p.user_id} className="flex items-center justify-between gap-2">
                    <span className="text-sm truncate">{p.user_name || t('ministryInteractiveMeetings', 'guest', 'Guest')}{p.role === 'cohost' ? t('ministryInteractiveMeetings', 'cohostSuffix', ' (co-host)') : ''}</span>
                    <Button
                      size="icon"
                      variant="ghost"
                      className="h-7 w-7 text-gray-400 hover:text-white"
                      title={t('ministryInteractiveMeetings', 'sendBackToAudience', 'Send back to audience')}
                      onClick={() => stage.removePresenter(p.user_id)}
                    >
                      <X className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Live audience — host can invite any signed-in viewer up directly */}
          <div>
            <p className="text-xs font-medium text-gray-300 mb-1">
              {t('ministryInteractiveMeetings', 'audienceCount', 'Audience ({count})').replace('{count}', String(presenceMembers.filter(m => m.userId !== userId).length))}
            </p>
            {presenceMembers.filter(m => m.userId !== userId).length === 0 ? (
              <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'noOneWatching', 'No one watching yet.')}</p>
            ) : (
              <div className="space-y-1">
                {presenceMembers
                  .filter(m => m.userId !== userId && !stage.presenters.some(p => p.user_id === m.userId))
                  .map(m => {
                    const raised = stage.raisedHands.some(h => h.user_id === m.userId);
                    return (
                      <div key={m.userId} className="flex items-center justify-between gap-2">
                        <span className="text-sm truncate">
                          {raised && <Hand className="inline h-3 w-3 text-purple-300 mr-1" />}
                          {m.userName}{m.isGuest ? t('ministryInteractiveMeetings', 'guestSuffix', ' (guest)') : ''}
                        </span>
                        {m.isGuest ? (
                          <span className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'viewing', 'viewing')}</span>
                        ) : (
                          <Button
                            size="sm"
                            className="h-7 px-2 bg-purple-600 hover:bg-purple-700"
                            onClick={() => stage.invitePresenter(m.userId, m.userName)}
                          >
                            {t('ministryInteractiveMeetings', 'inviteUp', 'Invite up')}
                          </Button>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
          </div>
        </div>
      )}
      </div>

      {/* Chat sidebar for webinars (host/presenter side) */}
      {isWebinar && (
        <div className="w-full lg:w-80 h-64 lg:h-auto shrink-0">
          <MeetingChatPanel meetingId={meeting.id} userId={userId} userName={userName} isGuest={isGuest} />
        </div>
      )}

      {/* OBS / Restream config dialog — contextKind='ministry_meeting' routes the
          edge function to ministry_video_meetings for auth checks and meeting_streams
          for credential storage. Rendered for all meeting modes (see button above). */}
      <ChannelStreamConfig
        meeting={meeting}
        contextKind="ministry_meeting"
        open={streamConfigOpen}
        onClose={() => setStreamConfigOpen(false)}
      />
    </div>
  );
};

/* ======================================================
   CREATE MEETING MODAL
====================================================== */
export const CreateMeetingModal = ({ isOpen, onClose, onSuccess, ministryId, meeting }: {
  isOpen: boolean;
  onClose: () => void;
  onSuccess: (meeting: MinistryVideoMeeting) => void;
  ministryId: string;
  /** When set, the modal edits this meeting instead of creating a new one. */
  meeting?: MinistryVideoMeeting | null;
}) => {
  const { user } = useAuth();
  const { t } = useLanguage();
  const isEditing = !!meeting;
  const [isLoading, setIsLoading] = useState(false);
  const [meetingCap, setMeetingCap] = useState<number>(BASE_MEETING_CAP);
  useEffect(() => {
    if (!isOpen || !ministryId) return;
    let alive = true;
    fetchMinistryMeetingCap(ministryId).then((cap) => {
      if (alive) setMeetingCap(cap);
    });
    return () => { alive = false; };
  }, [isOpen, ministryId]);
  // Widened with optional usage numbers (current_usage/limit) so the free-tier
  // notice banner can read back what checkMinistryMeetingQuota reported.
  const [accessCheck, setAccessCheck] = useState<(AccessCheckResult & { current_usage?: number; limit?: number | null }) | null>(null);
  const [maxDuration, setMaxDuration] = useState<number | null>(null);
  // True when this ministry has no paid plan and is on the free "Free
  // Ministry Meetings" allowance instead — drives clamping and copy.
  const [isFreeTier, setIsFreeTier] = useState(false);
  // Meeting recording: paid plans, Starter up (caps.recordMeetings); hours per plan (0448).
  const [canRecord, setCanRecord] = useState(false);

  const [formData, setFormData] = useState<CreateMeetingFormData>({
    title: '',
    description: '',
    meeting_type: 'instant',
    scheduled_time: '',
    timezone: guessUserTimeZone(),
    reminder_offsets: [],
    registration_enabled: false,
    recurrence: 'none',
    recurrence_until: '',
    duration_minutes: 60,
    max_participants: 50,
    access_level: 'members',
    enable_recording: false,
    enable_chat: true,
    enable_screenshare: true,
    mode: 'meeting',
    source_language: 'en',
  });
  const tzOptions = React.useMemo(() => commonTimeZones(), []);

  // Prefill when opening in edit mode; reset to defaults for create.
  useEffect(() => {
    if (!isOpen) return;
    if (meeting) {
      const tz = meeting.timezone || guessUserTimeZone();
      const rule = meeting.is_recurring ? parseMeetingRecurrence(meeting.recurrence_pattern) : null;
      // Prefill a recurring meeting with its NEXT occurrence, so editing
      // doesn't drag the series back to a date that's already passed.
      const shownStart = rule
        ? nextMeetingOccurrence(meeting.scheduled_time, tz, meeting.recurrence_pattern, meeting.duration_minutes) ?? meeting.scheduled_time
        : meeting.scheduled_time;
      setFormData({
        title: meeting.title,
        description: meeting.description || '',
        meeting_type: meeting.meeting_type,
        scheduled_time: shownStart ? utcISOToZonedInputValue(shownStart, tz) : '',
        timezone: tz,
        reminder_offsets: meeting.reminder_offsets || [],
        registration_enabled: meeting.registration_enabled ?? false,
        recurrence: rule?.frequency ?? 'none',
        recurrence_until: rule?.until ?? '',
        duration_minutes: meeting.duration_minutes,
        max_participants: meeting.max_participants,
        access_level: meeting.access_level,
        enable_recording: meeting.enable_recording,
        enable_chat: meeting.enable_chat,
        enable_screenshare: meeting.enable_screenshare,
        mode: meeting.mode || 'meeting',
        source_language: meeting.source_language || 'en',
      });
    }
  }, [isOpen, meeting]);

  // New meetings always start as Meeting (everyone can talk and use their
  // camera). This used to auto-switch to Broadcast at 15+ expected
  // participants, and with the default of 50 nearly every new meeting landed
  // in Broadcast. Hosts now pick Broadcast themselves when they want it.

  // The free plan caps meetings at FREE_TIER_MEETING_LIMITS.maxParticipants,
  // and the input's max stops the browser submitting anything above it. The
  // default of 50 (or an older meeting saved with more) left the form stuck
  // until the host lowered the number, so bring it down to the cap here.
  useEffect(() => {
    if (!isFreeTier) return;
    setFormData(f => (f.max_participants > FREE_TIER_MEETING_LIMITS.maxParticipants
      ? { ...f, max_participants: FREE_TIER_MEETING_LIMITS.maxParticipants }
      : f));
  }, [isFreeTier, isOpen, formData.max_participants]);

  useEffect(() => {
    const loadAccess = async () => {
      if (!user?.id) return;

      try {
        const entitlements = await getMinistryEntitlements(ministryId);
        const isFreePlan = entitlements.tierSlug === 'free';
        const quota = isFreePlan && !isEditing
          ? await checkMinistryMeetingQuota(ministryId, 'ministry_video_meetings')
          : null;

        setAccessCheck({
          allowed: entitlements.caps.interactiveMeetings && (quota?.allowed ?? true),
          reason: !entitlements.caps.interactiveMeetings
            ? "This ministry's plan doesn't include interactive meetings — upgrade to enable this."
            : quota && !quota.allowed
            ? `This ministry has used all ${quota.limit} free meetings this month. Upgrade for more, or wait until next month.`
            : undefined,
          current_usage: quota?.used,
          limit: quota?.limit,
        });
        setIsFreeTier(isFreePlan);
        setCanRecord(entitlements.caps.recordMeetings);

        // Out of scope for the ministry-tier fix: no 1:1 field in
        // MinistryCaps for "max minutes per single meeting" (limits are
        // monthly budgets, not per-meeting caps) — left on the individual
        // path for now. That path itself now falls back to the free-tier
        // 60-minute cap (instead of 0) when the host has no paid plan.
        const maxDur = isFreePlan ? FREE_TIER_MEETING_LIMITS.maxDurationMinutes : await getMaxMeetingDuration(user.id);
        setMaxDuration(maxDur);
      } catch (error) {
        console.error('Error loading ministry meeting access:', error);
      }
    };

    if (isOpen && user?.id) {
      loadAccess();
    }
  }, [isOpen, user?.id, ministryId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    
    if (!user) {
      toast.error(t('ministryInteractiveMeetings', 'mustBeLoggedIn', 'You must be logged in to create a meeting'));
      return;
    }

    if (!accessCheck?.allowed) {
      toast.error(accessCheck?.reason || t('ministryInteractiveMeetings', 'subscriptionRequired', 'Subscription required'));
      return;
    }

    // Meetings cannot exceed meetingCap real participants under
    // any circumstance (2026-09-21) — no overflow/livestream fallback exists
    // for this anymore. Block creation here, before the room ever exists,
    // rather than let a host discover it live.
    if (formData.max_participants > meetingCap) {
      toast.error(t(
        'ministryInteractiveMeetings',
        'meetingCapExceeded',
        "Meetings are limited to {cap} participants. For a larger audience, create a Webinar instead — it's built for that.",
      ).replace('{cap}', String(meetingCap)));
      return;
    }

    // A scheduled meeting stores a real UTC instant computed from the host's
    // wall-clock time in the chosen zone. Instant meetings carry no schedule.
    const isScheduled = formData.meeting_type === 'scheduled';
    const scheduledUtc = isScheduled && formData.scheduled_time
      ? zonedWallTimeToUtcISO(formData.scheduled_time, formData.timezone)
      : null;
    if (isScheduled && !scheduledUtc) {
      toast.error(t('ministryInteractiveMeetings', 'invalidScheduledTime', 'Please pick a valid scheduled time.'));
      return;
    }
    const isRecurring = isScheduled && formData.recurrence !== 'none';
    if (isRecurring && formData.recurrence_until && formData.recurrence_until < formData.scheduled_time.slice(0, 10)) {
      toast.error(t('ministryInteractiveMeetings', 'recurrenceEndBeforeStart', 'The repeat end date must be on or after the first meeting.'));
      return;
    }

    setIsLoading(true);

    try {
      // Belt-and-suspenders clamp to the free plan's caps — the duration
      // input's max attribute already steers free-tier hosts here, but this
      // guards direct form manipulation and the max_participants field too.
      const durationMinutes = isFreeTier
        ? Math.min(formData.duration_minutes, FREE_TIER_MEETING_LIMITS.maxDurationMinutes)
        : formData.duration_minutes;
      const maxParticipants = isFreeTier
        ? Math.min(formData.max_participants, FREE_TIER_MEETING_LIMITS.maxParticipants)
        : formData.max_participants;

      const sharedFields = {
        title: formData.title,
        description: formData.description,
        meeting_type: formData.meeting_type,
        scheduled_time: scheduledUtc,
        timezone: isScheduled ? formData.timezone : null,
        reminder_offsets: isScheduled ? formData.reminder_offsets : [],
        registration_enabled: isScheduled ? formData.registration_enabled : false,
        is_recurring: isRecurring,
        recurrence_pattern: isRecurring
          ? { frequency: formData.recurrence, ...(formData.recurrence_until ? { until: formData.recurrence_until } : {}) }
          : null,
        duration_minutes: durationMinutes,
        max_participants: maxParticipants,
        access_level: formData.access_level,
        enable_recording: canRecord ? formData.enable_recording : false,
        enable_chat: formData.enable_chat,
        enable_screenshare: formData.enable_screenshare,
        // Only written when the host picks a non-default caption language, so
        // saving still works on a database that hasn't run migration 0372 yet.
        ...(formData.source_language !== (meeting?.source_language ?? 'en')
          ? { source_language: formData.source_language }
          : {}),
      };

      if (isEditing && meeting) {
        // Editing an existing meeting: don't touch room_name/mode/provisioning.
        // Changing the schedule clears the reminder ledger so the new times fire.
        const { data, error } = await supabase
          .from('ministry_video_meetings')
          // A recurring meeting that ended last time is reopened for its next
          // occurrence when the host saves a schedule for it.
          .update(isRecurring && !meeting.is_active ? { ...sharedFields, ended_at: null } : sharedFields)
          .eq('id', meeting.id)
          .select()
          .single();
        if (error) throw error;

        await supabase.from('meeting_reminder_sends').delete().eq('meeting_id', meeting.id);

        toast.success(t('ministryInteractiveMeetings', 'meetingUpdatedSuccess', 'Meeting updated'));
        onSuccess(data);
        onClose();
        return;
      }

      const roomName = `ministry-${ministryId}-${Date.now()}`;
      const { data, error } = await supabase
        .from('ministry_video_meetings')
        .insert({
          ministry_id: ministryId,
          host_id: user.id,
          room_name: roomName,
          mode: formData.mode,
          is_active: false,
          participant_count: 0,
          ...sharedFields,
        })
        .select()
        .single();

      if (error) throw error;

      // Webinar mode: auto-provision the LiveKit HLS Egress (platform-managed,
      // no host setup). This stores the HLS playback URL on the meeting.
      if (formData.mode === 'webinar') {
        const provisioned = await createMeetingStream(data.id, formData.enable_recording);
        if (!provisioned) {
          toast.error(t('ministryInteractiveMeetings', 'streamSetupFailed', 'Meeting created, but the live stream could not be set up. Check streaming configuration.'));
        }
      }

      await logUsage(user.id, 'ministry_meeting_created', {
        meeting_id: data.id,
        ministry_id: ministryId
      });

      toast.success(t('ministryInteractiveMeetings', 'meetingCreatedSuccess', 'Meeting created successfully!'));
      onSuccess(data);
      onClose();
    } catch (error: any) {
      console.error('Error saving meeting:', error);
      toast.error(error.message || t('ministryInteractiveMeetings', 'failedToCreate', 'Failed to create meeting'));
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <Dialog open={isOpen} onOpenChange={onClose}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            {isEditing
              ? t('ministryInteractiveMeetings', 'editMinistryMeeting', 'Edit Meeting')
              : t('ministryInteractiveMeetings', 'createMinistryMeeting', 'Create Ministry Meeting')}
          </DialogTitle>
          <DialogDescription>
            {isEditing
              ? t('ministryInteractiveMeetings', 'editMeetingDesc', 'Update this meeting’s details, schedule, and reminders')
              : t('ministryInteractiveMeetings', 'createMeetingDesc', 'Set up a new video meeting for your ministry')}
          </DialogDescription>
        </DialogHeader>

        {!accessCheck?.allowed && (
          <Alert variant="destructive">
            <AlertCircle className="h-4 w-4" />
            <AlertDescription>
              {accessCheck?.reason || t('ministryInteractiveMeetings', 'subscriptionRequired', 'Subscription required')}
            </AlertDescription>
          </Alert>
        )}

        {accessCheck?.allowed && isFreeTier && !isEditing && (
          <Alert className="border-purple-200 bg-purple-50 text-purple-900">
            <Sparkles className="h-4 w-4" />
            <AlertDescription>
              {t(
                'ministryInteractiveMeetings',
                'freeTierNotice',
                'Free Ministry Meetings: {used} of {limit} hours used this month · as many meetings as you like · up to {participants} participants · {minutes} min each · no credit card required.'
              )
                .replace('{used}', formatHours(accessCheck?.current_usage ?? 0))
                .replace('{limit}', formatHours(accessCheck?.limit ?? FREE_TIER_MEETING_LIMITS.monthlyHours * 60))
                .replace('{participants}', String(FREE_TIER_MEETING_LIMITS.maxParticipants))
                .replace('{minutes}', String(FREE_TIER_MEETING_LIMITS.maxDurationMinutes))}
            </AlertDescription>
          </Alert>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="title">{t('ministryInteractiveMeetings', 'meetingTitleLabel', 'Meeting Title *')}</Label>
            <Input
              id="title"
              value={formData.title}
              onChange={(e) => setFormData({ ...formData, title: e.target.value })}
              placeholder={t('ministryInteractiveMeetings', 'meetingTitlePlaceholder', 'e.g., Leadership Meeting')}
              required
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="description">{t('ministryInteractiveMeetings', 'descriptionLabel', 'Description')}</Label>
            <Textarea
              id="description"
              value={formData.description}
              onChange={(e) => setFormData({ ...formData, description: e.target.value })}
              placeholder={t('ministryInteractiveMeetings', 'descriptionPlaceholder', 'Optional meeting description...')}
              rows={3}
            />
          </div>

          <div className="space-y-2">
            <Label>{t('ministryInteractiveMeetings', 'meetingTypeLabel', 'Meeting Type')}</Label>
            <Select
              value={formData.meeting_type}
              onValueChange={(value: 'instant' | 'scheduled') =>
                setFormData({ ...formData, meeting_type: value })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="instant">{t('ministryInteractiveMeetings', 'instantMeeting', 'Instant Meeting')}</SelectItem>
                <SelectItem value="scheduled">{t('ministryInteractiveMeetings', 'scheduledMeeting', 'Scheduled Meeting')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {formData.meeting_type === 'scheduled' && (
            <div className="space-y-4 rounded-lg border border-purple-100 bg-purple-50/40 p-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="scheduled_time">{t('ministryInteractiveMeetings', 'scheduledTimeLabel', 'Scheduled Time')}</Label>
                  <Input
                    id="scheduled_time"
                    type="datetime-local"
                    value={formData.scheduled_time}
                    onChange={(e) => setFormData({ ...formData, scheduled_time: e.target.value })}
                    required
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="timezone">{t('ministryInteractiveMeetings', 'timezoneLabel', 'Time Zone')}</Label>
                  <Select
                    value={formData.timezone}
                    onValueChange={(value) => setFormData({ ...formData, timezone: value })}
                  >
                    <SelectTrigger id="timezone">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="max-h-64">
                      {tzOptions.map((tz) => (
                        <SelectItem key={tz.value} value={tz.value}>{tz.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              {formData.scheduled_time && (
                <p className="text-xs text-gray-600">
                  {t('ministryInteractiveMeetings', 'scheduledForNote', 'Scheduled for')}{' '}
                  <span className="font-medium">
                    {formatMeetingTime(zonedWallTimeToUtcISO(formData.scheduled_time, formData.timezone), formData.timezone)}
                  </span>
                </p>
              )}

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="recurrence">{t('ministryInteractiveMeetings', 'recurrenceLabel', 'Repeat')}</Label>
                  <Select
                    value={formData.recurrence}
                    onValueChange={(value) => setFormData({ ...formData, recurrence: value as CreateMeetingFormData['recurrence'] })}
                  >
                    <SelectTrigger id="recurrence">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">{t('ministryInteractiveMeetings', 'recurrenceNone', 'Does not repeat')}</SelectItem>
                      {MEETING_RECURRENCE_OPTIONS.map((opt) => (
                        <SelectItem key={opt.value} value={opt.value}>
                          {t('ministryInteractiveMeetings', `recurrence_${opt.value}`, opt.label)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {formData.recurrence !== 'none' && (
                  <div className="space-y-2">
                    <Label htmlFor="recurrence_until">{t('ministryInteractiveMeetings', 'recurrenceUntilLabel', 'Ends on (optional)')}</Label>
                    <Input
                      id="recurrence_until"
                      type="date"
                      value={formData.recurrence_until}
                      min={formData.scheduled_time ? formData.scheduled_time.slice(0, 10) : undefined}
                      onChange={(e) => setFormData({ ...formData, recurrence_until: e.target.value })}
                    />
                  </div>
                )}
              </div>
              {formData.recurrence !== 'none' && (
                <p className="text-xs text-gray-500">
                  {t('ministryInteractiveMeetings', 'recurrenceTip', 'Same meeting link every time. Reminders go out before each one, and every recording is kept separately under Recordings.')}
                </p>
              )}

              <div className="space-y-2">
                <Label>{t('ministryInteractiveMeetings', 'remindersLabel', 'Send reminders (in-app + email)')}</Label>
                <div className="grid grid-cols-2 gap-2">
                  {REMINDER_OFFSET_OPTIONS.map((opt) => {
                    const checked = formData.reminder_offsets.includes(opt.minutes);
                    return (
                      <label
                        key={opt.minutes}
                        className={`flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm transition ${
                          checked ? 'border-purple-500 bg-purple-100/60' : 'border-gray-200 hover:border-gray-300'
                        }`}
                      >
                        <input
                          type="checkbox"
                          className="accent-purple-600"
                          checked={checked}
                          onChange={(e) =>
                            setFormData((prev) => ({
                              ...prev,
                              reminder_offsets: e.target.checked
                                ? [...prev.reminder_offsets, opt.minutes]
                                : prev.reminder_offsets.filter((m) => m !== opt.minutes),
                            }))
                          }
                        />
                        {t('ministryInteractiveMeetings', `reminderOffset_${opt.minutes}`, opt.label)}
                      </label>
                    );
                  })}
                </div>
                <p className="text-xs text-gray-500">
                  {t('ministryInteractiveMeetings', 'remindersTip', 'Eligible members (and you) get a notification and email at each selected time before the meeting.')}
                </p>
              </div>

              <div className="flex items-center justify-between rounded-md border border-gray-200 bg-white px-3 py-2">
                <div>
                  <Label className="text-sm">{t('ministryInteractiveMeetings', 'enableRegistrationLabel', 'Enable registration')}</Label>
                  <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'enableRegistrationTip', 'Let people RSVP from the meeting link (guests can register with name + email on public meetings).')}</p>
                </div>
                <Switch
                  checked={formData.registration_enabled}
                  onCheckedChange={(checked) => setFormData({ ...formData, registration_enabled: checked })}
                />
              </div>
            </div>
          )}

          <div className="space-y-2">
            <Label htmlFor="duration">{t('ministryInteractiveMeetings', 'durationLabel', 'Duration (minutes)')}</Label>
            <Input
              id="duration"
              type="number"
              min={15}
              max={maxDuration || 180}
              value={formData.duration_minutes}
              onChange={(e) => setFormData({ ...formData, duration_minutes: parseInt(e.target.value) })}
            />
          </div>

          <div className="space-y-2">
            <Label>{t('ministryInteractiveMeetings', 'accessLevelLabel', 'Access Level')}</Label>
            <Select
              value={formData.access_level}
              onValueChange={(value: 'public' | 'members' | 'leaders') =>
                setFormData({ ...formData, access_level: value })
              }
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="public">{t('ministryInteractiveMeetings', 'accessPublic', 'Public - Anyone can join')}</SelectItem>
                <SelectItem value="members">{t('ministryInteractiveMeetings', 'accessMembers', 'Members Only')}</SelectItem>
                <SelectItem value="leaders">{t('ministryInteractiveMeetings', 'accessLeaders', 'Leaders Only')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label>{t('ministryInteractiveMeetings', 'captionLanguageLabel', 'Caption language')}</Label>
            <Select
              value={formData.source_language}
              onValueChange={(value) => setFormData({ ...formData, source_language: value })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CAPTION_LANGUAGES.map((lang) => (
                  <SelectItem key={lang.value} value={lang.value}>{lang.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-gray-500">
              {t('ministryInteractiveMeetings', 'captionLanguageTip', 'The language people speak in this meeting. Anyone can turn captions (CC) on during the call.')}
            </p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="max-participants">{t('ministryInteractiveMeetings', 'maxParticipantsLabel', 'Expected number of participants')}</Label>
            <Input
              id="max-participants"
              type="number"
              min={1}
              max={isFreeTier ? FREE_TIER_MEETING_LIMITS.maxParticipants : undefined}
              value={formData.max_participants}
              onChange={(e) => setFormData({ ...formData, max_participants: Math.max(1, parseInt(e.target.value) || 1) })}
            />
            <p className="text-xs text-gray-500">
              {t('ministryInteractiveMeetings', 'maxParticipantsTip', 'Used for the participant limit. New meetings start in Meeting mode; choose Broadcast below if only the host should be on camera.')}
            </p>
            {formData.max_participants > meetingCap && (
              <div className="rounded-lg bg-red-50 border border-red-200 p-3">
                <p className="text-xs text-red-800">
                  {t(
                    'ministryInteractiveMeetings',
                    'meetingCapBlockTip',
                    "Meetings are limited to {cap} participants — this can't be created as a meeting. For a larger audience, use the ministry's Webinars tab instead: it's built for that, with registration, reminders, Q&A, polls, and analytics this meeting mode doesn't have.",
                  ).replace('{cap}', String(meetingCap))}
                </p>
              </div>
            )}
          </div>

          {/* Mode: Meeting vs Broadcast (an Interactive-Meetings-native large-group
              sub-mode — distinct from the separate, dedicated Webinar meeting type
              under the Webinars tab, which has its own roster, Q&A, polls, registration
              and analytics. Labelled "Broadcast" (was "Presentation") so hosts don't
              confuse the two; the underlying mode value stays 'webinar' unchanged
              (ministry_video_meetings.mode — renaming the stored value would be a much
              bigger, unnecessary schema-wide change for a label-only distinction). */}
          <div className="space-y-2 border-t pt-4">
            <Label>{t('ministryInteractiveMeetings', 'modeLabel', 'Mode')}</Label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => { setFormData({ ...formData, mode: 'meeting' }); }}
                className={`rounded-lg border p-3 text-left transition ${formData.mode === 'meeting' ? 'border-purple-500 bg-purple-50' : 'border-gray-200 hover:border-gray-300'}`}
              >
                <p className="font-medium text-sm">{t('ministryInteractiveMeetings', 'modeMeeting', 'Meeting')}</p>
                <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'modeMeetingDesc', 'Everyone on camera. Best for small groups.')}</p>
              </button>
              <button
                type="button"
                onClick={() => { setFormData({ ...formData, mode: 'webinar' }); }}
                className={`rounded-lg border p-3 text-left transition ${formData.mode === 'webinar' ? 'border-purple-500 bg-purple-50' : 'border-gray-200 hover:border-gray-300'}`}
              >
                <p className="font-medium text-sm">{t('ministryInteractiveMeetings', 'modePresentation', 'Broadcast')}</p>
                <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'modePresentationDesc', 'Host presents, audience watches.')}</p>
              </button>
            </div>

            {formData.mode === 'webinar' && (
              <div className="rounded-lg bg-purple-50 border border-purple-100 p-3 mt-2">
                <p className="text-xs text-purple-700">
                  {t('ministryInteractiveMeetings', 'liveStreamingAuto', 'Live streaming is handled automatically. When you go live, the audience watches the stream and can raise a hand to be invited up. No setup needed.')}
                </p>
              </div>
            )}
          </div>

          <div className="space-y-3 border-t pt-4">
            <Label>{t('ministryInteractiveMeetings', 'meetingFeatures', 'Meeting Features')}</Label>

            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor="enable_recording">{t('ministryInteractiveMeetings', 'enableRecording', 'Enable Recording')}</Label>
                <p className="text-xs text-gray-500">
                  {canRecord
                    ? t('ministryInteractiveMeetings', 'enableRecordingDesc', 'Record meeting for later playback')
                    : t('ministryInteractiveMeetings', 'recordingNeedsGrowth', 'Recording is on paid plans, from Starter up. The AI note taker gives free plans 2 meetings a month.')}
                </p>
              </div>
              <Switch
                id="enable_recording"
                disabled={!canRecord}
                checked={canRecord && formData.enable_recording}
                onCheckedChange={(checked) => setFormData({ ...formData, enable_recording: checked })}
              />
            </div>

            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor="enable_chat">{t('ministryInteractiveMeetings', 'enableChat', 'Enable Chat')}</Label>
                <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'enableChatDesc', 'Allow participants to chat')}</p>
              </div>
              <Switch
                id="enable_chat"
                checked={formData.enable_chat}
                onCheckedChange={(checked) => setFormData({ ...formData, enable_chat: checked })}
              />
            </div>

            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <Label htmlFor="enable_screenshare">{t('ministryInteractiveMeetings', 'enableScreenShare', 'Enable Screen Share')}</Label>
                <p className="text-xs text-gray-500">{t('ministryInteractiveMeetings', 'enableScreenShareDesc', 'Allow screen sharing')}</p>
              </div>
              <Switch
                id="enable_screenshare"
                checked={formData.enable_screenshare}
                onCheckedChange={(checked) => setFormData({ ...formData, enable_screenshare: checked })}
              />
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={onClose}
              disabled={isLoading}
            >
              {t('ministryInteractiveMeetings', 'cancel', 'Cancel')}
            </Button>
            <Button
              type="submit"
              disabled={isLoading || !accessCheck?.allowed}
            >
              {isLoading && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
              {isEditing
                ? t('ministryInteractiveMeetings', 'saveChanges', 'Save Changes')
                : t('ministryInteractiveMeetings', 'createMeeting', 'Create Meeting')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/* ======================================================
   GUEST NAME DIALOG
====================================================== */
const GuestNameDialog = ({ isOpen, onConfirm, onCancel }: {
  isOpen: boolean;
  onConfirm: (name: string) => void;
  onCancel: () => void;
}) => {
  const { t } = useLanguage();
  const [name, setName] = useState('');

  const handleConfirm = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      toast.error(t('ministryInteractiveMeetings', 'enterNameToJoin', 'Please enter your name to join'));
      return;
    }
    onConfirm(trimmed);
    setName('');
  };

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) { onCancel(); setName(''); } }}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('ministryInteractiveMeetings', 'joinMeeting', 'Join Meeting')}</DialogTitle>
          <DialogDescription>
            {t('ministryInteractiveMeetings', 'joinMeetingDesc', 'Enter your name to join the meeting. No sign-in required.')}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 py-2">
          <Label htmlFor="guest-name">{t('ministryInteractiveMeetings', 'yourName', 'Your Name')}</Label>
          <Input
            id="guest-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('ministryInteractiveMeetings', 'yourNamePlaceholder', 'e.g. John Smith')}
            onKeyDown={(e) => { if (e.key === 'Enter') handleConfirm(); }}
            autoFocus
          />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => { onCancel(); setName(''); }}>
            {t('ministryInteractiveMeetings', 'cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={handleConfirm} disabled={!name.trim()}>
            {t('ministryInteractiveMeetings', 'joinMeeting', 'Join Meeting')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

/* ======================================================
   MAIN COMPONENT
====================================================== */
export const MinistryInteractiveMeetings = ({ ministryId }: { ministryId: string }) => {
  const { user, profile } = useAuth();
  const { t } = useLanguage();
  const [meetings, setMeetings] = useState<MinistryVideoMeeting[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The live call is hosted by the app-level ActiveCallHost (survives navigation),
  // not rendered here. We only start it and reflect "you're in this meeting".
  const { call, startCall, endCall, maximize } = useActiveCall();
  const activeCallId = call?.id ?? null;
  const [recordingsMeeting, setRecordingsMeeting] = useState<MinistryVideoMeeting | null>(null);
  const [participantsMeeting, setParticipantsMeeting] = useState<MinistryVideoMeeting | null>(null);
  const [subTab, setSubTab] = useState<'meetings' | 'recordings'>('meetings');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState<MinistryVideoMeeting | null>(null);
  const [isLeader, setIsLeader] = useState(false);
  const [ministryName, setMinistryName] = useState<string | null>(null);
  const [canCreateMeeting, setCanCreateMeeting] = useState(false);
  const [canRecord, setCanRecord] = useState(false);
  const [subscriptionError, setSubscriptionError] = useState<string | null>(null);
  // Guest join support
  const [pendingJoinMeeting, setPendingJoinMeeting] = useState<MinistryVideoMeeting | null>(null);
  const [guestName, setGuestName] = useState<string | null>(null);
  // AI Insights state
  const [insightsMeeting, setInsightsMeeting] = useState<MinistryVideoMeeting | null>(null);
  const [showInsightsDialog, setShowInsightsDialog] = useState(false);
  // undefined = no storage_pack override, use the fixed default; null = "never".
  const [retentionDaysOverride, setRetentionDaysOverride] = useState<number | null | undefined>(undefined);

  useEffect(() => {
    if (!ministryId) return;
    getEffectiveRecordingRetentionDays(ministryId).then(setRetentionDaysOverride);
  }, [ministryId]);

  // Check if user is ministry leader or owner
  useEffect(() => {
    const checkLeadership = async () => {
      if (!user || !ministryId) return;

      // First check if user is the ministry owner — this catches newly created
      // ministries where a ministry_members row may not exist yet
      const { data: ministryData } = await supabase
        .from('ministries')
        .select('owner_id, leader_id, name')
        .eq('id', ministryId)
        .single();

      setMinistryName(ministryData?.name || null);

      const isOwnerOrLeader =
        ministryData?.owner_id === user.id ||
        ministryData?.leader_id === user.id;

      if (isOwnerOrLeader) {
        setIsLeader(true);
        return;
      }

      // Fall back to ministry_group_members role check — the canonical
      // membership table (see MinistryMembersManager.tsx/is_group_admin SQL
      // helper). ministry_members is a best-effort MIRROR of it that can
      // silently fail to write (see MinistryMembersManager's own comment on
      // that insert/update) — checking it directly here meant a promoted
      // admin/leader whose mirror row never landed could never see this
      // ministry's "Create Meeting" button, with no visible error anywhere.
      const { data, error } = await supabase
        .from('ministry_group_members')
        .select('role, is_leader')
        .eq('ministry_id', ministryId)
        .eq('user_id', user.id)
        .maybeSingle();

      if (error) {
        console.warn('Leadership check failed:', error);
        setIsLeader(meetings.some(m => m.host_id === user.id));
        return;
      }

      setIsLeader(
        data?.role === 'leader' ||
        data?.role === 'admin' ||
        data?.is_leader === true ||
        meetings.some(m => m.host_id === user.id)
      );
    };

    checkLeadership();
  }, [user, ministryId, meetings]);

  // Interactive-meeting access is a ministry-level capability
  // (ministry_subscriptions -> MinistryCaps.interactiveMeetings), not the
  // individual user's own subscription.
  useEffect(() => {
    const loadAccess = async () => {
      if (!user?.id || !ministryId) return;

      try {
        const entitlements = await getMinistryEntitlements(ministryId);
        setCanCreateMeeting(entitlements.caps.interactiveMeetings);
        setCanRecord(entitlements.caps.recordMeetings);
        if (!entitlements.caps.interactiveMeetings) {
          setSubscriptionError("This ministry's plan doesn't include interactive meetings");
        }
      } catch (error) {
        console.error('Error loading ministry meeting access:', error);
      }
    };

    loadAccess();
  }, [user?.id, ministryId]);

  // Fetch meetings
  useEffect(() => {
    if (!ministryId) return;
    fetchMeetings();
  }, [ministryId]);

  // Realtime subscription for meetings list status updates
  useEffect(() => {
    if (!ministryId) return;
    const ch = supabase
      .channel(`ministry-meetings-list-${ministryId}`)
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'ministry_video_meetings', filter: `ministry_id=eq.${ministryId}` },
        (payload) => {
          setMeetings(prev => prev.map(m =>
            m.id === (payload.new as any).id ? { ...m, ...(payload.new as any) } : m
          ));
        })
      .subscribe();
    return () => { try { supabase.removeChannel(ch); } catch { /* noop */ } };
  }, [ministryId]);

  // Auto-open meeting from Skeleton redirect
  useEffect(() => {
    const autoOpenMeetingId = sessionStorage.getItem('autoOpenMeetingId');
    
    if (autoOpenMeetingId && meetings.length > 0 && !activeCallId) {
      console.log('[MinistryInteractiveMeetings] Auto-opening meeting:', autoOpenMeetingId);
      
      // Pick up guest name set by Skeleton.tsx for unauthenticated users
      const storedGuestName = sessionStorage.getItem('guestDisplayName');
      if (storedGuestName && !user) {
        setGuestName(storedGuestName);
        sessionStorage.removeItem('guestDisplayName');
      }

      // Clear the storage
      sessionStorage.removeItem('autoOpenMeetingId');
      
      // Find the meeting
      const meeting = meetings.find(m => m.id === autoOpenMeetingId);

      if (meeting) {
        // Auto-join the meeting (pass the guest name explicitly — state isn't set yet)
        doJoinMeeting(meeting, storedGuestName || undefined);

        toast.success(t('ministryInteractiveMeetings', 'openingMeeting', 'Opening meeting...'));
      } else {
        toast.error(t('ministryInteractiveMeetings', 'meetingLinkExpired', "This meeting link has expired or doesn't exist."));
        console.error('[MinistryInteractiveMeetings] Meeting not found:', autoOpenMeetingId);
      }
    }
  }, [meetings, activeCallId]);

  const fetchMeetings = async () => {
    setIsLoading(true);
    setError(null);

    try {
      const { data, error } = await supabase
        .from('ministry_video_meetings')
        .select('*')
        .eq('ministry_id', ministryId)
        .order('created_at', { ascending: false });

      if (error) throw error;
      setMeetings(data || []);
    } catch (err) {
      console.error('Error fetching meetings:', err);
      setError(t('ministryInteractiveMeetings', 'failedToLoad', 'Failed to load meetings'));
      toast.error(t('ministryInteractiveMeetings', 'failedToLoad', 'Failed to load meetings'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleJoinMeeting = async (meeting: MinistryVideoMeeting) => {
    // If user is not signed in, prompt for their name first
    if (!user) {
      setPendingJoinMeeting(meeting);
      return;
    }
    await doJoinMeeting(meeting);
  };

  const doJoinMeeting = async (meeting: MinistryVideoMeeting, guestNameOverride?: string) => {
    try {
      const { data: freshMeeting } = await supabase
        .from('ministry_video_meetings')
        .select('is_active, participant_count')
        .eq('id', meeting.id)
        .single();
      
      const wasInactive = freshMeeting ? !freshMeeting.is_active : !meeting.is_active;

      if (wasInactive) {
        const { error } = await supabase
          .from('ministry_video_meetings')
          .update({ 
            is_active: true,
            started_at: new Date().toISOString(),
            // Started again: clear the last session's end so the link, the
            // cards and the reminder cron don't keep reading it as ended.
            ended_at: null,
          })
          .eq('id', meeting.id);

        if (error) throw error;

        // "Meeting Started" goes out only when the HOST starts it. A
        // participant (re)joining a meeting that merely looked inactive —
        // e.g. after their connection dropped — used to broadcast it too,
        // which read to everyone as that participant starting/hosting it.
        if (ministryId && meeting.host_id === user?.id) {
          supabase.functions.invoke('send-push-notification', {
            body: {
              targetAudience: 'ministry_members',
              ministryId,
              title: `👥 Meeting Started`,
              body: `"${meeting.title}" has started. Tap to join now!`,
              link: `/ministry/${ministryId}/meeting/${meeting.id}`,
              senderName: ministryName || 'Ministry',
              notificationType: 'meeting_started',
              push: true,
              inApp: true,
            }
          }).catch(e => console.warn('[Meeting] Start notification failed:', e?.message));
        }
      }

      const { error: countError } = await supabase
        .from('ministry_video_meetings')
        .update({ 
          // From the fresh row, not the list's snapshot — a stale snapshot
          // is how the count drifted low enough for a leave to end a live meeting.
          participant_count: (freshMeeting?.participant_count ?? meeting.participant_count) + 1 
        })
        .eq('id', meeting.id);

      if (countError) console.error('Error updating participant count:', countError);

      beginCall(meeting, guestNameOverride);
    } catch (error) {
      console.error('Error joining meeting:', error);
      toast.error(t('ministryInteractiveMeetings', 'failedToJoin', 'Failed to join meeting'));
    }
  };

  // DB side of leaving/ending — self-contained (takes the meeting) so it still works
  // if this list component has since unmounted (e.g. left from the mini-player).
  //
  // Real bug found live (2026-09-23): this only ever decremented
  // participant_count — nothing here (or anywhere else, for a non-webinar
  // meeting) ever flipped is_active back to false once the count reached
  // zero. The webinar case just above (handleLeave) explicitly ends the
  // meeting when its sole broadcaster leaves, but a plain meeting has no
  // equivalent — the overwhelmingly common way people actually leave a call
  // is closing the tab, not clicking "End Meeting for All", so a meeting
  // whose last participant left that way stayed is_active:true forever.
  // Confirmed live: a ministry had 3 meetings stuck "active" for anywhere
  // from days to a month, silently pinned at the free tier's 3-concurrent-
  // active-meeting cap and blocking every new meeting from being created.
  const leaveMeetingDb = async (meeting: MinistryVideoMeeting) => {
    try {
      await supabase
        .from('ministry_video_meetings')
        .update(await leavePatch('ministry_video_meetings', meeting))
        .eq('id', meeting.id);
    } catch (error) {
      console.error('Error leaving meeting:', error);
    }
  };

  const endMeetingDb = async (meeting: MinistryVideoMeeting) => {
    try {
      await supabase
        .from('ministry_video_meetings')
        .update({ is_active: false, ended_at: new Date().toISOString(), participant_count: 0 })
        .eq('id', meeting.id);

      // Real bug found live (2026-09-23, meeting architecture review):
      // "End Meeting for All" only ever flipped this DB flag — the LiveKit
      // room itself was never actually closed. Well-behaved clients notice
      // the flag change (realtime/poll) and self-evict within a few
      // seconds, but anyone whose client can't run that — a frozen tab, a
      // momentary disconnect, a client that never mounted the meeting UI —
      // stayed connected to a live, host-less room indefinitely, and any
      // active recording kept running. Closing the room server-side evicts
      // everyone immediately regardless of client state. Best-effort: the
      // meeting is already correctly marked ended above either way, and
      // livekit-token's delete-room call is itself idempotent.
      const { error } = await supabase.functions.invoke('livekit-token', {
        body: {
          action: 'delete-room',
          roomName: meeting.room_name,
          context: { kind: 'ministry_meeting', meetingId: meeting.id },
        },
      });
      if (error) console.error('[endMeetingDb] Failed to close LiveKit room:', error);
    } catch (error) {
      console.error('Error ending meeting:', error);
    }
  };

  // Hand the fully-configured meeting element to the app-level ActiveCallHost, which
  // renders it above the router so it survives navigation.
  const beginCall = (meeting: MinistryVideoMeeting, guestNameOverride?: string) => {
    // Use the explicitly-passed guest name — the `guestName` state is set in the
    // same tick we join, so relying on it here is racy and yields "Guest".
    const displayName = profile?.full_name || user?.email?.split('@')[0] || guestNameOverride || guestName || 'Guest';
    const participantId = user?.id || `guest-${guestName?.replace(/\s+/g, '-').toLowerCase()}-${Date.now()}`;
    const isHost = meeting.host_id === user?.id;
    const doLeave = async () => { await leaveMeetingDb(meeting); endCall(); };
    const doEnd = async () => { await endMeetingDb(meeting); endCall(); };
    startCall({
      id: meeting.id,
      title: meeting.title,
      onLeave: doLeave,
      node: (
        <EnhancedVideoCallWrapper
          meeting={meeting}
          userName={displayName}
          userId={participantId}
          isHost={isHost}
          onLeave={doLeave}
          onEndMeeting={isHost ? doEnd : undefined}
        />
      ),
    });
  };

  const handleGuestNameConfirm = async (name: string) => {
    if (!pendingJoinMeeting) return;
    setGuestName(name);
    const meeting = pendingJoinMeeting;
    setPendingJoinMeeting(null);
    await doJoinMeeting(meeting, name);
  };

  const handleGuestNameCancel = () => {
    setPendingJoinMeeting(null);
  };

  const [deletingMeetingId, setDeletingMeetingId] = useState<string | null>(null);
  const [recordingBusyId, setRecordingBusyId] = useState<string | null>(null);

  // Flip a meeting's recording on/off before it exists. reprovisionMeetingStream
  // is a confirmed no-op on the LiveKit path (kept only so this call site keeps
  // compiling — see meetingStreamControl.ts); the enable_recording DB write
  // below is what this setting actually persists. (Not independently verified
  // here: exactly how enable_recording is consulted when the meeting later
  // goes live.)
  const toggleMeetingRecording = async (meeting: MinistryVideoMeeting, enabled: boolean) => {
    if (meeting.is_active) {
      toast.error(t('ministryInteractiveMeetings', 'cantChangeRecordingLive', "Can't change recording while the meeting is live — end it first."));
      return;
    }
    if (enabled && !canRecord) {
      toast.error(t('ministryInteractiveMeetings', 'recordingNeedsGrowth', 'Recording is on paid plans, from Starter up. The AI note taker gives free plans 2 meetings a month.'));
      return;
    }
    setRecordingBusyId(meeting.id);
    try {
      await supabase.from('ministry_video_meetings').update({ enable_recording: enabled }).eq('id', meeting.id);
      await reprovisionMeetingStream(meeting.id, enabled);
      toast.success(enabled ? t('ministryInteractiveMeetings', 'recordingOnNextBroadcast', 'Recording on for the next broadcast') : t('ministryInteractiveMeetings', 'recordingOff', 'Recording off'));
      fetchMeetings();
    } catch {
      toast.error(t('ministryInteractiveMeetings', 'couldNotChangeRecording', 'Could not change recording setting'));
    } finally {
      setRecordingBusyId(null);
    }
  };

  const handleDeleteMeeting = async (meetingId: string) => {
    if (!await confirmAction({ title: t('ministryInteractiveMeetings', 'confirmDeleteMeetingTitle', 'Delete this meeting?'), confirmLabel: t('ministryInteractiveMeetings', 'delete', 'Delete'), destructive: true })) return;
    
    setDeletingMeetingId(meetingId);
    try {
      // deleteMeetingStream is a confirmed no-op on the LiveKit path (kept
      // only so this call site keeps compiling — see meetingStreamControl.ts)
      await deleteMeetingStream(meetingId);

      const { error } = await supabase
        .from('ministry_video_meetings')
        .delete()
        .eq('id', meetingId);

      if (error) throw error;

      // Log usage deletion
      if (user?.id) {
        const meeting = meetings.find(m => m.id === meetingId);
        await logUsage(user.id, 'meeting_delete', 'ministry_video_meeting', meetingId, 1, 0, {
          meeting_title: meeting?.title
        });
      }

      toast.success(t('ministryInteractiveMeetings', 'meetingDeleted', 'Meeting deleted'));
      fetchMeetings();
    } catch (error) {
      console.error('Error deleting meeting:', error);
      toast.error(t('ministryInteractiveMeetings', 'failedToDelete', 'Failed to delete meeting'));
    } finally {
      setDeletingMeetingId(null);
    }
  };

  // Meeting list view
  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <div className="flex items-center gap-3 mb-2">
            <h2 className="text-2xl font-bold">{t('ministryInteractiveMeetings', 'videoMeetings', 'Video Meetings')}</h2>
            <Badge variant="default" className="bg-gradient-to-r from-purple-600 to-indigo-600">
              <Crown className="h-3 w-3 mr-1" />
              {t('ministryInteractiveMeetings', 'ministryPlus', 'Ministry Plus')}
            </Badge>
          </div>
          <p className="text-gray-500">{t('ministryInteractiveMeetings', 'connectThroughVideo', 'Connect with your ministry through video calls')}</p>
        </div>
        {isLeader && (
          <Button
            onClick={() => setShowCreateModal(true)}
            disabled={!canCreateMeeting}
          >
            <Plus className="h-4 w-4 mr-2" />
            {t('ministryInteractiveMeetings', 'createMeeting', 'Create Meeting')}
          </Button>
        )}
      </div>

      {subscriptionError && !canCreateMeeting && (
        <Alert>
          <Zap className="h-4 w-4" />
          <AlertDescription>{subscriptionError}</AlertDescription>
        </Alert>
      )}

      {/* Sub-tabs: live Meetings vs the standalone Recordings library */}
      <div className="flex items-center gap-1 border-b border-gray-200">
        <button
          onClick={() => setSubTab('meetings')}
          className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 transition ${subTab === 'meetings' ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
        >
          {t('ministryInteractiveMeetings', 'tabMeetings', 'Meetings')}
        </button>
        <button
          onClick={() => setSubTab('recordings')}
          className={`px-4 py-2 text-sm font-medium -mb-px border-b-2 transition ${subTab === 'recordings' ? 'border-purple-600 text-purple-700' : 'border-transparent text-gray-500 hover:text-gray-700'}`}
        >
          {t('ministryInteractiveMeetings', 'tabRecordings', 'Recordings')}
        </button>
      </div>

      {subTab === 'recordings' ? (
        <MinistryRecordingsTab meetings={meetings} retentionDaysOverride={retentionDaysOverride} />
      ) : isLoading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-8 w-8 animate-spin text-gray-400" />
        </div>
      ) : error ? (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : meetings.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-12">
            <Video className="h-12 w-12 text-gray-400 mb-4" />
            <h3 className="text-lg font-semibold mb-2">{t('ministryInteractiveMeetings', 'noMeetingsYet', 'No meetings yet')}</h3>
            <p className="text-gray-500 text-center mb-4">
              {t('ministryInteractiveMeetings', 'createFirstMeeting', 'Create your first ministry meeting to get started')}
            </p>
            {isLeader && (
              <Button onClick={() => setShowCreateModal(true)} disabled={!canCreateMeeting}>
                <Plus className="h-4 w-4 mr-2" />
                {t('ministryInteractiveMeetings', 'createMeeting', 'Create Meeting')}
              </Button>
            )}
          </CardContent>
        </Card>
      ) : (
        <>
          {/* Active Meetings Section */}
          {meetings.some(m => m.is_active) && (
            <div className="space-y-4">
              <div className="flex items-center gap-2">
                <div className="w-2 h-2 bg-green-500 rounded-full" />
                <h3 className="text-xl font-bold">{t('ministryInteractiveMeetings', 'activeMeetings', 'Active Meetings')}</h3>
              </div>

              <div className="space-y-3">
                {meetings.filter(m => m.is_active).map((meeting) => (
                  <div key={meeting.id} className="bg-white border border-gray-200 rounded-lg p-4">
                    <div className="flex flex-col gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-3">
                          <h4 className="text-lg font-semibold">{meeting.title}</h4>
                          {meeting.mode === 'webinar' && (
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">{t('ministryInteractiveMeetings', 'presentationBadge', 'Broadcast')}</Badge>
                          )}
                          <Badge className="bg-green-500 text-white border-0">
                            <span className="w-2 h-2 bg-white rounded-full mr-1 animate-pulse" />
                            {t('ministryInteractiveMeetings', 'liveBadge', 'Live')}
                          </Badge>
                          <Badge variant="outline" className="border-gray-300">
                            <Globe className="h-3 w-3 mr-1" />
                            {t('ministryInteractiveMeetings', 'publicBadge', 'Public')}
                          </Badge>
                          <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                            <Crown className="h-3 w-3 mr-1" />
                            {t('ministryInteractiveMeetings', 'ministryPlus', 'Ministry Plus')}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-gray-600">
                          {meeting.meeting_type === 'scheduled' && meeting.scheduled_time && (() => {
                            const next = meeting.is_recurring
                              ? nextMeetingOccurrence(meeting.scheduled_time, meeting.timezone, meeting.recurrence_pattern, meeting.duration_minutes)
                              : meeting.scheduled_time;
                            return (
                              <div className="flex items-center gap-1 font-medium text-gray-800">
                                <Calendar className="h-4 w-4 text-purple-600" />
                                <span>
                                  {next
                                    ? formatMeetingTime(next, meeting.timezone)
                                    : t('ministryInteractiveMeetings', 'seriesEnded', 'Series ended')}
                                </span>
                              </div>
                            );
                          })()}
                          {meeting.meeting_type === 'scheduled' && meeting.is_recurring && describeMeetingRecurrence(meeting.recurrence_pattern) && (
                            <div className="flex items-center gap-1 text-purple-700">
                              <Repeat className="h-4 w-4" />
                              <span>{describeMeetingRecurrence(meeting.recurrence_pattern)}</span>
                            </div>
                          )}
                          <div className="flex items-center gap-1">
                            <Clock className="h-4 w-4" />
                            <span>{t('ministryInteractiveMeetings', 'durationMinutes', '{count} minutes').replace('{count}', String(meeting.duration_minutes))}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <Users className="h-4 w-4" />
                            <span>{meeting.participant_count} / {meeting.max_participants}</span>
                          </div>
                          {meeting.meeting_type === 'scheduled' && (meeting.reminder_offsets?.length ?? 0) > 0 && (
                            <div className="flex items-center gap-1 text-purple-700" title={t('ministryInteractiveMeetings', 'remindersOn', 'Reminders on')}>
                              <MessageSquare className="h-4 w-4" />
                              <span>{t('ministryInteractiveMeetings', 'reminderCount', '{count} reminders').replace('{count}', String(meeting.reminder_offsets!.length))}</span>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-3 mt-3">
                          {meeting.enable_chat && (
                            <div className="flex items-center gap-1 text-sm text-gray-600">
                              <MessageSquare className="h-4 w-4" />
                              <span>{t('ministryInteractiveMeetings', 'chat', 'Chat')}</span>
                            </div>
                          )}
                          {meeting.enable_screenshare && (
                            <div className="flex items-center gap-1 text-sm text-gray-600">
                              <MonitorUp className="h-4 w-4" />
                              <span>{t('ministryInteractiveMeetings', 'screenShare', 'Screen Share')}</span>
                            </div>
                          )}
                          {meeting.meeting_type === 'scheduled' && !meeting.is_active && meeting.registration_enabled && (
                            <RegisterMeetingButton
                              meetingId={meeting.id}
                              meetingKind="ministry"
                              meetingTitle={meeting.title}
                              isHost={meeting.host_id === user?.id}
                              allowGuests={meeting.access_level === 'public'}
                            />
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={async () => {
                            const link = meetingJoinLink(meeting);
                            const r = await shareMeeting({ hostName: ministryName, title: meeting.title, scheduledTime: meetingNextStart(meeting), recurrenceLabel: meeting.is_recurring ? describeMeetingRecurrence(meeting.recurrence_pattern) : null, timezone: meeting.timezone, registrationEnabled: meeting.registration_enabled, url: link });
                            if (r.method !== 'native') toast.success(t('ministryInteractiveMeetings', 'inviteCopied', 'Meeting invite copied — paste it anywhere to invite people!'));
                          }}
                          title={t('ministryInteractiveMeetings', 'copyMeetingLink', 'Copy meeting link')}
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                        <LinkQrButton size="icon" url={meetingJoinLink(meeting)} title={meeting.title} />
                        {isLeader && (
                          <>
                            <Button
                              variant="outline"
                              size="sm"
                              className="border-purple-300 text-purple-700 hover:bg-purple-50"
                              onClick={() => {
                                setInsightsMeeting(meeting);
                                setShowInsightsDialog(true);
                              }}
                              title={t('ministryInteractiveMeetings', 'viewAiInsights', 'View AI insights')}
                            >
                              <Sparkles className="h-4 w-4 mr-1" />
                              {t('ministryInteractiveMeetings', 'insights', 'Insights')}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={recordingBusyId === meeting.id || meeting.is_active}
                              onClick={() => toggleMeetingRecording(meeting, meeting.enable_recording === false)}
                              title={meeting.is_active ? t('ministryInteractiveMeetings', 'recordingCantChangeLive', "Recording can't be changed while the meeting is live") : (meeting.enable_recording !== false ? t('ministryInteractiveMeetings', 'recordingOnClickOff', 'Recording on — click to turn off') : t('ministryInteractiveMeetings', 'recordingOffClickOn', 'Recording off — click to turn on'))}
                            >
                              {recordingBusyId === meeting.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Circle className={`h-4 w-4 mr-1 ${meeting.enable_recording !== false ? 'fill-red-500 text-red-500' : 'text-gray-400'}`} />
                              )}
                              {meeting.enable_recording !== false ? t('ministryInteractiveMeetings', 'recOn', 'Rec On') : t('ministryInteractiveMeetings', 'recOff', 'Rec Off')}
                            </Button>
                            {meeting.enable_recording !== false && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setRecordingsMeeting(meeting)}
                                title={t('ministryInteractiveMeetings', 'viewRecordings', 'View recordings')}
                              >
                                <Video className="h-4 w-4 mr-1" />
                                {t('ministryInteractiveMeetings', 'recordingsBtn', 'Recordings')}
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setParticipantsMeeting(meeting)}
                              title={t('ministryInteractiveMeetings', 'viewParticipants', 'View participants')}
                            >
                              <Users className="h-4 w-4 mr-1" />
                              {t('ministryInteractiveMeetings', 'participantsBtn', 'Participants')}
                            </Button>
                            <Button
                              variant="outline"
                              size="icon"
                              onClick={() => handleDeleteMeeting(meeting.id)}
                              disabled={deletingMeetingId === meeting.id}
                            >
                              {deletingMeetingId === meeting.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4 text-red-500" />
                              )}
                            </Button>
                          </>
                        )}
                        {activeCallId === meeting.id ? (
                          <Button onClick={() => maximize()} className="bg-green-600 hover:bg-green-700">
                            <Play className="h-4 w-4 mr-2" />
                            {t('ministryInteractiveMeetings', 'returnToMeeting', 'Return')}
                          </Button>
                        ) : (
                          <Button
                            onClick={() => handleJoinMeeting(meeting)}
                            className="bg-blue-600 hover:bg-blue-700"
                          >
                            <Play className="h-4 w-4 mr-2" />
                            {t('ministryInteractiveMeetings', 'joinNow', 'Join Now')}
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Scheduled Meetings Section */}
          {meetings.some(m => !m.is_active) && (
            <div className="space-y-4 mt-8">
              <h3 className="text-xl font-bold">{t('ministryInteractiveMeetings', 'scheduledMeetings', 'Scheduled Meetings')}</h3>

              <div className="space-y-3">
                {meetings.filter(m => !m.is_active).map((meeting) => (
                  <div key={meeting.id} className="bg-white border border-gray-200 rounded-lg p-4">
                    <div className="flex flex-col gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-3">
                          <h4 className="text-lg font-semibold">{meeting.title}</h4>
                          {meeting.mode === 'webinar' && (
                            <Badge variant="outline" className="bg-purple-50 text-purple-700 border-purple-200">{t('ministryInteractiveMeetings', 'presentationBadge', 'Broadcast')}</Badge>
                          )}
                          <Badge variant="outline" className="border-gray-300">
                            <Globe className="h-3 w-3 mr-1" />
                            {t('ministryInteractiveMeetings', 'publicBadge', 'Public')}
                          </Badge>
                          <Badge variant="outline" className="bg-emerald-50 text-emerald-700 border-emerald-200">
                            <Crown className="h-3 w-3 mr-1" />
                            {t('ministryInteractiveMeetings', 'ministryPlus', 'Ministry Plus')}
                          </Badge>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm text-gray-600">
                          {meeting.meeting_type === 'scheduled' && meeting.scheduled_time && (() => {
                            const next = meeting.is_recurring
                              ? nextMeetingOccurrence(meeting.scheduled_time, meeting.timezone, meeting.recurrence_pattern, meeting.duration_minutes)
                              : meeting.scheduled_time;
                            return (
                              <div className="flex items-center gap-1 font-medium text-gray-800">
                                <Calendar className="h-4 w-4 text-purple-600" />
                                <span>
                                  {next
                                    ? formatMeetingTime(next, meeting.timezone)
                                    : t('ministryInteractiveMeetings', 'seriesEnded', 'Series ended')}
                                </span>
                              </div>
                            );
                          })()}
                          {meeting.meeting_type === 'scheduled' && meeting.is_recurring && describeMeetingRecurrence(meeting.recurrence_pattern) && (
                            <div className="flex items-center gap-1 text-purple-700">
                              <Repeat className="h-4 w-4" />
                              <span>{describeMeetingRecurrence(meeting.recurrence_pattern)}</span>
                            </div>
                          )}
                          <div className="flex items-center gap-1">
                            <Clock className="h-4 w-4" />
                            <span>{t('ministryInteractiveMeetings', 'durationMinutes', '{count} minutes').replace('{count}', String(meeting.duration_minutes))}</span>
                          </div>
                          <div className="flex items-center gap-1">
                            <Users className="h-4 w-4" />
                            <span>{meeting.participant_count} / {meeting.max_participants}</span>
                          </div>
                          {meeting.meeting_type === 'scheduled' && (meeting.reminder_offsets?.length ?? 0) > 0 && (
                            <div className="flex items-center gap-1 text-purple-700" title={t('ministryInteractiveMeetings', 'remindersOn', 'Reminders on')}>
                              <MessageSquare className="h-4 w-4" />
                              <span>{t('ministryInteractiveMeetings', 'reminderCount', '{count} reminders').replace('{count}', String(meeting.reminder_offsets!.length))}</span>
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-3 mt-3">
                          {meeting.enable_chat && (
                            <div className="flex items-center gap-1 text-sm text-gray-600">
                              <MessageSquare className="h-4 w-4" />
                              <span>{t('ministryInteractiveMeetings', 'chat', 'Chat')}</span>
                            </div>
                          )}
                          {meeting.enable_screenshare && (
                            <div className="flex items-center gap-1 text-sm text-gray-600">
                              <MonitorUp className="h-4 w-4" />
                              <span>{t('ministryInteractiveMeetings', 'screenShare', 'Screen Share')}</span>
                            </div>
                          )}
                          {meeting.meeting_type === 'scheduled' && !meeting.is_active && meeting.registration_enabled && (
                            <RegisterMeetingButton
                              meetingId={meeting.id}
                              meetingKind="ministry"
                              meetingTitle={meeting.title}
                              isHost={meeting.host_id === user?.id}
                              allowGuests={meeting.access_level === 'public'}
                            />
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 border-t border-gray-100 pt-3">
                        <Button
                          variant="outline"
                          size="icon"
                          onClick={async () => {
                            const link = meetingJoinLink(meeting);
                            const r = await shareMeeting({ hostName: ministryName, title: meeting.title, scheduledTime: meetingNextStart(meeting), recurrenceLabel: meeting.is_recurring ? describeMeetingRecurrence(meeting.recurrence_pattern) : null, timezone: meeting.timezone, registrationEnabled: meeting.registration_enabled, url: link });
                            if (r.method !== 'native') toast.success(t('ministryInteractiveMeetings', 'inviteCopied', 'Meeting invite copied — paste it anywhere to invite people!'));
                          }}
                          title={t('ministryInteractiveMeetings', 'copyMeetingLink', 'Copy meeting link')}
                        >
                          <Copy className="h-4 w-4" />
                        </Button>
                        <LinkQrButton size="icon" url={meetingJoinLink(meeting)} title={meeting.title} />
                        {isLeader && (
                          <>
                            {meeting.meeting_type === 'scheduled' && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setEditingMeeting(meeting)}
                                title={t('ministryInteractiveMeetings', 'editMeeting', 'Edit meeting')}
                              >
                                <Calendar className="h-4 w-4 mr-1" />
                                {t('ministryInteractiveMeetings', 'edit', 'Edit')}
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              className="border-purple-300 text-purple-700 hover:bg-purple-50"
                              onClick={() => {
                                setInsightsMeeting(meeting);
                                setShowInsightsDialog(true);
                              }}
                              title={t('ministryInteractiveMeetings', 'viewAiInsightsPrevious', 'View AI insights from previous sessions')}
                            >
                              <Sparkles className="h-4 w-4 mr-1" />
                              {t('ministryInteractiveMeetings', 'insights', 'Insights')}
                            </Button>
                            <Button
                              variant="outline"
                              size="sm"
                              disabled={recordingBusyId === meeting.id || meeting.is_active}
                              onClick={() => toggleMeetingRecording(meeting, meeting.enable_recording === false)}
                              title={meeting.is_active ? t('ministryInteractiveMeetings', 'recordingCantChangeLive', "Recording can't be changed while the meeting is live") : (meeting.enable_recording !== false ? t('ministryInteractiveMeetings', 'recordingOnClickOff', 'Recording on — click to turn off') : t('ministryInteractiveMeetings', 'recordingOffClickOn', 'Recording off — click to turn on'))}
                            >
                              {recordingBusyId === meeting.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Circle className={`h-4 w-4 mr-1 ${meeting.enable_recording !== false ? 'fill-red-500 text-red-500' : 'text-gray-400'}`} />
                              )}
                              {meeting.enable_recording !== false ? t('ministryInteractiveMeetings', 'recOn', 'Rec On') : t('ministryInteractiveMeetings', 'recOff', 'Rec Off')}
                            </Button>
                            {meeting.enable_recording !== false && (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() => setRecordingsMeeting(meeting)}
                                title={t('ministryInteractiveMeetings', 'viewRecordings', 'View recordings')}
                              >
                                <Video className="h-4 w-4 mr-1" />
                                {t('ministryInteractiveMeetings', 'recordingsBtn', 'Recordings')}
                              </Button>
                            )}
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setParticipantsMeeting(meeting)}
                              title={t('ministryInteractiveMeetings', 'viewParticipants', 'View participants')}
                            >
                              <Users className="h-4 w-4 mr-1" />
                              {t('ministryInteractiveMeetings', 'participantsBtn', 'Participants')}
                            </Button>
                            <Button
                              variant="outline"
                              size="icon"
                              onClick={() => handleDeleteMeeting(meeting.id)}
                              disabled={deletingMeetingId === meeting.id}
                            >
                              {deletingMeetingId === meeting.id ? (
                                <Loader2 className="h-4 w-4 animate-spin" />
                              ) : (
                                <Trash2 className="h-4 w-4 text-red-500" />
                              )}
                            </Button>
                          </>
                        )}
                        <Button
                          onClick={() => handleJoinMeeting(meeting)}
                          className="bg-blue-600 hover:bg-blue-700"
                        >
                          <Play className="h-4 w-4 mr-2" />
                          {t('ministryInteractiveMeetings', 'startMeeting', 'Start Meeting')}
                        </Button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      <CreateMeetingModal
        isOpen={showCreateModal || !!editingMeeting}
        meeting={editingMeeting}
        onClose={() => { setShowCreateModal(false); setEditingMeeting(null); }}
        onSuccess={() => {
          fetchMeetings();
        }}
        ministryId={ministryId}
      />

      {/* Guest Name Dialog - shown when unauthenticated user tries to join */}
      <GuestNameDialog
        isOpen={!!pendingJoinMeeting}
        onConfirm={handleGuestNameConfirm}
        onCancel={handleGuestNameCancel}
      />

      {/* Cloudflare recordings for webinar meetings */}
      <MeetingRecordings
        meetingId={recordingsMeeting?.id || ''}
        open={!!recordingsMeeting}
        onClose={() => setRecordingsMeeting(null)}
        retentionDaysOverride={retentionDaysOverride}
      />

      {/* Per-meeting attendance: total participants, names, join times */}
      <MeetingParticipantsPanel
        meetingId={participantsMeeting?.id || ''}
        open={!!participantsMeeting}
        onClose={() => setParticipantsMeeting(null)}
        meetingKind="ministry_meeting"
        title={participantsMeeting?.title}
      />

      {/* AI Insights Dialog - view post-session insights for any meeting */}
      <Dialog open={showInsightsDialog} onOpenChange={(open) => {
        setShowInsightsDialog(open);
        if (!open) setInsightsMeeting(null);
      }}>
        <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-purple-500" />
              {t('ministryInteractiveMeetings', 'meetingInsightsTitle', 'Meeting Insights — {title}').replace('{title}', String(insightsMeeting?.title ?? ''))}
            </DialogTitle>
            <DialogDescription>
              {t('ministryInteractiveMeetings', 'insightsDialogDesc', 'AI-generated summary, action items, and insights from this meeting session.')}
            </DialogDescription>
          </DialogHeader>
          {insightsMeeting && (
            <SavedMeetingInsights
              meetingTitle={insightsMeeting.title}
              meetingId={insightsMeeting.id}
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
};

export default MinistryInteractiveMeetings;