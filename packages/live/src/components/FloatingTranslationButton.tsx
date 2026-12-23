import { useActiveCallOptional } from '../ActiveCallContext';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Popover, PopoverContent, PopoverTrigger } from '@rekindle/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { Button } from '@rekindle/ui/button';
import { Languages, Check, Volume2, Copy, Square, Plus, Loader2, Captions, X } from 'lucide-react';
import { supabase } from '@rekindle/supabase';
import { toast } from '@rekindle/ui/use-toast';
import { ToastAction } from '@rekindle/ui/toast';
import { notify } from '@rekindle/features/notify';
import { useAuth } from '@rekindle/features/AuthContext';
import { useDraggableOverlay } from '../useDraggableOverlay';
import { useStackAbove } from '../useStackAbove';
import { updateCaptionPrefs, useCaptionPrefs } from '../captionPrefs';
import { ScripturePanel, useCurrentScripture, type ScriptureEvent } from './ScripturePanel';
import { useScriptureSettings, showScriptureVerse, hideScriptureVerse, editScriptureVerse, extendScriptureVerse } from './liveScripture';
import { ScriptureDetector, formatReference, parseReference } from '@rekindle/features/scripture/parser';
import type { LiveCaptionsBridge } from '../useLiveCaptions';
import { publicWebOrigin } from '@rekindle/features/platform';

// Human-readable name for a language code (e.g. "de" → "German (de)"),
// falling back to the bare code where the browser has no name for it.
const languageName = (code: string): string => {
  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    if (name && name.toLowerCase() !== code.toLowerCase()) return `${name} (${code})`;
  } catch { /* invalid or unsupported code */ }
  return code.toUpperCase();
};

interface CaptionLine {
  id: string;
  text: string;
}

/** 'off' | 'original' (source_text, whatever language the speaker is
 *  actually using) | a target language code (translated_text for that
 *  language's session). Independent of the audio picker below — a
 *  participant can keep the real voice AND read translated captions, or
 *  mute translated audio but still read along, same as any video app's
 *  separate CC menu. */
type CaptionMode = 'off' | 'original' | string;

export interface TranslationControls {
  tracks: Array<{ language: string; botIdentity: string }>;
  currentLanguage: string | null;
  setLanguage: (language: string | null) => void;
  /** Every other real participant currently in the room — for the host-only
   *  "Now captioning" picker (2026-09-23, captions pipeline review Phase 3,
   *  "Option C": live speaker hand-off instead of one bot per speaker). */
  participants: Array<{ identity: string; name: string }>;
}

interface FloatingTranslationButtonProps {
  translation: TranslationControls;
  /** Needed to dispatch start_bot_session for "+ Add language" (host-only)
   *  and for "Ask a question" (any participant) — the meeting's own LiveKit
   *  room name and ministry, from `meeting.room_name` / `meeting.ministry_id`. */
  ministryId: string;
  roomName: string;
  /** Shows the per-language Stop control and "+ Add language". Advisory
   *  only — start_bot_session/stop_bot_session actually require
   *  is_group_admin (or, for "Ask a question", ministry membership —
   *  migration 0278) server-side, so a non-admin "host" (e.g. a meeting
   *  co-host who isn't a ministry admin) would see the buttons but get an
   *  RPC error, same as every other advisory-vs-server-enforced control in
   *  this file (mute-all, etc). */
  isHost?: boolean;
  /** This participant's own LiveKit identity (== auth.uid() for a real
   *  user) — needed for "Ask a question": migration 0278 only allows a
   *  self-service start_bot_session call when p_speaker_identity is
   *  literally the caller's own auth.uid(), so the button is hidden
   *  entirely without this. */
  userId?: string;
  /** Show the same-language "Show Captions" row. Meetings pass false: they
   *  use on-demand captions (CaptionsButton / agents/captions) instead.
   *  Translated-language caption rows are unaffected either way. */
  showCaptionsOption?: boolean;
  /** On-demand captions (CC) for this room. Live Scripture's auto-detect
   *  also scans its final lines, so verses are still found where the old
   *  "Show Captions" row is hidden (showCaptionsOption false). */
  captionsBridge?: LiveCaptionsBridge | null;
  /** Whether this user has CC on — only used to word the auto-detect tip. */
  ccEnabled?: boolean;
  /** Fired on mount and whenever Live Scripture's control state changes, so
   *  the parent can render the toggle button + side panel itself (see
   *  ScriptureControlState doc comment above). */
  onScriptureStateChange?: (state: ScriptureControlState) => void;
}

const sessionIdFromBotIdentity = (botIdentity: string): string => botIdentity.replace(/^rlt-bot-/, '');

/** Lifted Live Scripture control state (2026-09-29) — the toggle button
 *  moved into DailyVideoCall's own control bar (replacing the old Layout
 *  slot) and its panel into a side panel there too (matching Chat/Host
 *  Controls), same "lift state to the parent, parent renders its own UI"
 *  pattern already used for background/raise-hand below. All the actual
 *  data logic (session start/stop, auto-detect) stays here, unchanged —
 *  only the control surface moved. */
export interface ScriptureControlState {
  on: boolean;
  starting: boolean;
  toggle: () => void;
  manual: string;
  setManual: (v: string) => void;
  manualError: string | null;
  onSubmit: () => void;
  onScreenVerse: ScriptureEvent | null;
  hiding: boolean;
  onHide: () => void;
  /** Host only: puts new wording for the on-screen verse up for everyone.
   *  Returns an error message, or null on success. */
  onEdit: (text: string) => Promise<string | null>;
  /** Keeps the on-screen verse up longer: seconds > 0 adds that much time,
   *  0 keeps it until hidden (2026-11-29). Returns an error or null. */
  onExtend: (seconds: number) => Promise<string | null>;
  /** Host or co-host with a verse on screen: may extend it, whether or not
   *  their own Live Scripture switch is on (2026-11-30). */
  canExtend: boolean;
  /** A meeting co-host who isn't a ministry admin: the database won't take
   *  their verses, so Show / Edit / Hide / turning it on send a request to
   *  the host and ministry admins in the meeting instead (2026-11-21). */
  needsApproval?: boolean;
  /** Only the host sees the manual-entry/hide controls (matches the old
   *  popover's `scriptureOn && isHost && scriptureSessionId` gate). */
  canControl: boolean;
  /** Only the host can turn Live Scripture on or off; everyone else gets a
   *  read-only panel showing the verse the host has on screen. */
  isHost: boolean;
  /** The ministry's "Detect references automatically" or "Show confirmed
   *  verses automatically" setting is off, so nothing shows on its own. */
  autoOff: boolean;
  /** Minimizes the meeting and opens Live Translation settings. */
  onOpenSettings: () => void;
}

/** Live-translation language picker + status, styled to match the other
 *  floating pills (FloatingSpeakerButton, FloatingBackgroundButton) that sit
 *  bottom-center above the control bar. Always visible to every participant
 *  now — it used to hide itself entirely for non-hosts with zero tracks
 *  ("nothing to pick yet"), but that made a state ("no language started")
 *  read exactly like a permission ("only the host can see this"), which is
 *  the opposite of what was intended. Non-hosts with nothing available yet
 *  now see the button with a "not started yet" message instead of no
 *  button at all — see the tracks.length === 0 branch in the popover body. */
export const FloatingTranslationButton: React.FC<FloatingTranslationButtonProps> = ({
  translation,
  ministryId,
  roomName,
  isHost = false,
  userId,
  showCaptionsOption = true,
  captionsBridge = null,
  ccEnabled = false,
  onScriptureStateChange,
}) => {
  const { user } = useAuth();
  const { tracks, currentLanguage, setLanguage, participants } = translation;
  const [stoppingLanguage, setStoppingLanguage] = useState<string | null>(null);
  const [showAddLanguage, setShowAddLanguage] = useState(false);
  const [sourceLanguage, setSourceLanguage] = useState('en');
  const [supportedLanguages, setSupportedLanguages] = useState<string[]>([]);
  const [newLanguage, setNewLanguage] = useState('');
  const [starting, setStarting] = useState(false);
  // Live speaker hand-off (2026-09-23, captions pipeline review Phase 3,
  // "Option C"): retargets EVERY currently-active translation/captions
  // session for this room at once — a ministry running several target
  // languages simultaneously wants them all pointed at the same new speaker
  // together, not switched one language at a time. Local/optimistic (not
  // read back from translation_sessions) — same "advisory host control"
  // trade-off already accepted elsewhere in this file (isHost's own doc
  // comment), reasonable for a control the host just set themselves.
  const [nowCaptioning, setNowCaptioning] = useState<{ identity: string; name: string } | null>(null);
  const [retargeting, setRetargeting] = useState(false);
  const retargetAllSessions = async (identity: string, name: string) => {
    const sessionIds = Array.from(new Set(tracks.map((t) => sessionIdFromBotIdentity(t.botIdentity))));
    if (sessionIds.length === 0) return;
    setRetargeting(true);
    try {
      await Promise.all(
        sessionIds.map((sessionId) =>
          supabase.rpc('retarget_bot_session', {
            p_session_id: sessionId,
            p_speaker_identity: identity,
            p_speaker_name: name,
          }).then(({ error }) => {
            if (error) console.error(`[FloatingTranslationButton] retarget_bot_session failed for ${sessionId}:`, error.message);
          }),
        ),
      );
      setNowCaptioning({ identity, name });
    } finally {
      setRetargeting(false);
    }
  };

  // "Ask a question" (bidirectional Q&A — build plan) — a participant
  // push-to-talks a REVERSE translation (their language -> sourceLanguage,
  // the room's own language) instead of waiting on a host. askingLanguage
  // is captured at start (not re-derived from myLanguage below) so it
  // can't silently change out from under an in-progress question if the
  // asker fiddles with their own Audio/Captions selection mid-question.
  const [askingSessionId, setAskingSessionId] = useState<string | null>(null);
  const [askingLanguage, setAskingLanguage] = useState<string | null>(null);
  const [askStarting, setAskStarting] = useState(false);
  // Which languages already had a track last render — lets the host-facing
  // auto-surface effect below tell "a Q&A track for MY language just
  // appeared" apart from "it was already there."
  const prevTrackLangsRef = useRef<Set<string>>(new Set());

  // In-meeting captions (real first-class option, not just the "copy link
  // to /display" workaround) — same translation_logs Realtime feed
  // TranslationDisplayPage.tsx reads, just condensed for an in-call overlay.
  // Persisted per room (2026-09-23, real gap flagged in a captions pipeline
  // review: every reload/reconnect lost the viewer's caption choice — Meet/
  // Zoom/YouTube all remember it). Scoped by roomName since that's the
  // stable identifier already available here across reconnects.
  const CAPTION_MODE_STORAGE_KEY = `rk-caption-mode-${roomName}`;
  const [captionMode, setCaptionModeState] = useState<CaptionMode>(() => {
    try { return (localStorage.getItem(CAPTION_MODE_STORAGE_KEY) as CaptionMode) || 'off'; } catch { return 'off'; }
  });
  const setCaptionMode = (mode: CaptionMode) => {
    setCaptionModeState(mode);
    try { localStorage.setItem(CAPTION_MODE_STORAGE_KEY, mode); } catch { /* private-browsing / quota — non-fatal */ }
  };
  // Where the "Show Captions" row is hidden, original-language captions come
  // from on-demand CC (CaptionsButton / captionPrefs) instead. Listeners
  // looked for them here next to the translated languages and didn't find
  // them, so "Original" sits in this list too and drives the same CC switch.
  // Only one caption source shows at a time.
  const captionPrefs = useCaptionPrefs();
  const originalCcOn = !showCaptionsOption && captionPrefs.enabled;
  const pickCaptionMode = (mode: CaptionMode) => {
    if (captionPrefs.enabled) updateCaptionPrefs({ enabled: false });
    setCaptionMode(mode);
  };
  const turnOnOriginalCc = () => {
    setCaptionMode('off');
    updateCaptionPrefs({ enabled: true });
  };
  // CC turned on from the separate CC button: drop any translated captions.
  useEffect(() => {
    if (originalCcOn && captionMode !== 'off') setCaptionMode('off');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [originalCcOn]);
  const [captionLines, setCaptionLines] = useState<CaptionLine[]>([]);
  // Near-real-time captions (2026-09-13) — the growing, not-yet-finalized
  // line, updated every ~150ms while the speaker is still talking (migration
  // 0346 + rekindle-translation-bot's AudioPipeline.ts). 'original' mode
  // ("Show Captions") only — the bot only ever publishes this for a same-
  // language session; a translated-caption mode never receives updates here
  // at all, so this naturally stays empty for those without extra gating.
  const [interimText, setInterimText] = useState('');
  const captionChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  // Draggable overlay (2026-08-22) — default position is the existing
  // bottom-center anchor (`left-1/2` + this hook's own translateX(-50%)),
  // draggable anywhere afterward, viewport-clamped, and reset back to
  // default every time captions go off → on again (resetKey: captionMode
  // === 'off' ? 'off' : 'on' collapses every non-off mode to one reset key,
  // so switching BETWEEN caption languages while captions stay on doesn't
  // reset a position someone just dragged).
  const captionOverlay = useDraggableOverlay({
    resetKey: captionMode === 'off' ? 'off' : 'on',
    baseTransform: 'translateX(-50%)',
  });
  // "Show Captions" (standalone from Live Translate, 2026-08-22) — dispatches
  // a same-language (source==target) session on demand instead of requiring
  // one to already exist. captionsStarting drives the overlay's loading text
  // between "we just clicked" and "a track/session actually exists yet".
  const [captionsStarting, setCaptionsStarting] = useState(false);
  // Tracks whether the CURRENT captionMode has ever resolved a real session —
  // only auto-revert-to-off when a mode HAD one and it disappeared (host
  // stopped it), never on the very first tick right after switching modes,
  // before a freshly-dispatched session's track has shown up yet. Keyed by
  // mode so switching between modes doesn't leak a stale "had one" flag.
  const hadSessionForModeRef = useRef<{ mode: CaptionMode; had: boolean }>({ mode: 'off', had: false });

  // Resolve which session's log feed to read: an exact language match for a
  // real target code, or — for 'original' — any currently active session,
  // since every session for the same speaker carries the identical
  // source_text regardless of which target language it's translating to.
  const sessionIdForCaptionMode = (mode: CaptionMode): string | null => {
    if (mode === 'off') return null;
    const track = mode === 'original' ? tracks[0] : tracks.find((t) => t.language === mode);
    return track ? sessionIdFromBotIdentity(track.botIdentity) : null;
  };

  useEffect(() => {
    if (captionChannelRef.current) {
      supabase.removeChannel(captionChannelRef.current);
      captionChannelRef.current = null;
    }
    setCaptionLines([]);
    setInterimText('');

    const sessionId = sessionIdForCaptionMode(captionMode);
    const hadSessionForThisMode = hadSessionForModeRef.current.mode === captionMode && hadSessionForModeRef.current.had;
    if (!sessionId) {
      // Only snap back to off if THIS mode previously had a real session and
      // it's now gone — not on the first tick after a fresh "Show Captions"
      // click, while the just-dispatched session's track hasn't appeared yet.
      if (captionMode !== 'off' && hadSessionForThisMode) setCaptionMode('off');
      return;
    }
    hadSessionForModeRef.current = { mode: captionMode, had: true };

    const field = captionMode === 'original' ? 'source_text' : 'translated_text';
    let cancelled = false;

    supabase
      .from('translation_logs')
      .select('id, source_text, translated_text')
      .eq('session_id', sessionId)
      .order('created_at', { ascending: false })
      .limit(2)
      .then(({ data }) => {
        if (cancelled || !data) return;
        setCaptionLines([...data].reverse().map((row: any) => ({ id: row.id, text: row[field] })));
      });

    const channel = supabase
      .channel(`meeting-captions-${sessionId}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'translation_logs', filter: `session_id=eq.${sessionId}` },
        (payload) => {
          const row = payload.new as { id: string; source_text: string; translated_text: string };
          setCaptionLines((prev) => [...prev, { id: row.id, text: field === 'source_text' ? row.source_text : row.translated_text }].slice(-2));
          setInterimText(''); // a final line supersedes whatever was growing
        })
      // Near-real-time (2026-09-13): the bot overwrites
      // translation_sessions.interim_text on every Deepgram interim result
      // for a same-language ("Show Captions") session — see migration 0346.
      // Only ever populated for captionMode === 'original' server-side, but
      // this subscription itself is harmless for other modes (never fires).
      .on('postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'translation_sessions', filter: `id=eq.${sessionId}` },
        (payload) => {
          const row = payload.new as { interim_text: string | null };
          setInterimText(row.interim_text || '');
        })
      .subscribe();
    captionChannelRef.current = channel;

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [captionMode, tracks]);

  // Clear stale captions after silence (2026-09-23, real gap flagged in a
  // captions pipeline review): without this, the last spoken line(s) sat on
  // screen forever through any pause — reading as frozen/broken rather than
  // "no one's talking right now". Resets on every new final line OR interim
  // update, so an actively-talking speaker never gets cut off mid-flow.
  useEffect(() => {
    if (captionLines.length === 0 && !interimText) return;
    const CLEAR_AFTER_SILENCE_MS = 8000;
    const timer = setTimeout(() => { setCaptionLines([]); setInterimText(''); }, CLEAR_AFTER_SILENCE_MS);
    return () => clearTimeout(timer);
  }, [captionLines, interimText]);

  // Live Scripture, standalone from Captions (2026-09-28) — independent
  // toggle, own session. Persisted per room like captionMode above.
  // Deliberately NOT derived from `tracks` the way captionMode is: a
  // scripture-only session never gets a bot, so it never publishes a
  // LiveKit track — sessionIdForCaptionMode's track-matching approach would
  // never find it. This queries translation_sessions directly instead (see
  // the effect below), the same way TranslationListenerButton.tsx already
  // does for its own (HLS-viewer) captions picker.
  const SCRIPTURE_STORAGE_KEY = `rk-scripture-mode-${roomName}`;
  const [scriptureOnSaved, setScriptureOnState] = useState(() => {
    try { return localStorage.getItem(SCRIPTURE_STORAGE_KEY) === 'on'; } catch { return false; }
  });
  // Host-only (2026-11-01): only the host turns Live Scripture on or off.
  // A participant's switch is ignored, even one restored from localStorage
  // on a device that once hosted, so they always just watch whatever verse
  // the host puts up (see watchSessionId below). The database already lets
  // only ministry admins put verses up or change the settings (0373 RLS).
  const scriptureOn = isHost && scriptureOnSaved;
  // Set only by a user tap (not a restored-from-localStorage "on"), so the
  // captions tip below shows once per toggle rather than on every reload.
  const scriptureJustToggledOnRef = useRef(false);
  const setScriptureOn = (on: boolean) => {
    if (on && !isHost) return;
    scriptureJustToggledOnRef.current = on;
    setScriptureOnState(on);
    try { localStorage.setItem(SCRIPTURE_STORAGE_KEY, on ? 'on' : 'off'); } catch { /* non-fatal */ }
  };
  const [scriptureSessionId, setScriptureSessionId] = useState<string | null>(null);
  const [scriptureStarting, setScriptureStarting] = useState(false);
  const [scriptureManual, setScriptureManual] = useState('');
  const [scriptureManualError, setScriptureManualError] = useState<string | null>(null);
  const [scriptureHiding, setScriptureHiding] = useState(false);
  const scriptureSettings = useScriptureSettings(ministryId);
  const activeCall = useActiveCallOptional();
  const overlaysHidden = !!activeCall?.minimized && !activeCall?.isSystemPiP;
  // Watching without the switch on: whoever hasn't turned Live Scripture on
  // themselves (every participant, usually) still sees the verse the host
  // puts up. Their switch is per device and off by default, and the overlay
  // used to need it, so participants never saw any verse.
  const [watchSessionId, setWatchSessionId] = useState<string | null>(null);
  const displaySessionId = scriptureOn ? scriptureSessionId : watchSessionId;
  const onScreenVerse = useCurrentScripture(displaySessionId ?? undefined);
  // Draggable (2026-09-29, real usability report: the fixed top position sat
  // right under the "Copy Link" / stream-config buttons every host layout
  // puts in the top-right corner — WebinarStage.tsx and
  // MinistryInteractiveMeetings.tsx both anchor those around top-2/top-4).
  // Same pattern as captionOverlay above: default position clears that
  // button row, draggable anywhere afterward, resets on a fresh off → on.
  const scriptureOverlay = useDraggableOverlay({
    resetKey: displaySessionId ? 'on' : 'off',
    baseTransform: 'translateX(-50%)',
  });
  // Where the caption/scripture overlays render: the page body, or the
  // fullscreen element while the meeting is fullscreened (anything outside
  // it would be hidden).
  const [overlayRoot, setOverlayRoot] = useState<Element | null>(() =>
    typeof document === 'undefined' ? null : (document.fullscreenElement ?? document.body));
  useEffect(() => {
    const update = () => setOverlayRoot(document.fullscreenElement ?? document.body);
    update();
    document.addEventListener('fullscreenchange', update);
    document.addEventListener('webkitfullscreenchange', update);
    return () => {
      document.removeEventListener('fullscreenchange', update);
      document.removeEventListener('webkitfullscreenchange', update);
    };
  }, []);
  // Default spot (2026-11-21): bottom-center of the meeting, just above the
  // captions. With captions on, the card sits 8px above the captions box
  // (measured, since the box grows and shrinks with the lines in it); with
  // captions off it takes the captions' own spot. Both sit above the control bar's measured height
  // (--call-bar-h, set by DailyVideoCall).
  const scriptureBottom = useStackAbove(captionOverlay.ref, captionMode !== 'off', `${String(overlayRoot?.nodeName)}-${overlaysHidden}`);

  // Co-host approval flow (2026-11-21). A meeting co-host gets the Live
  // Scripture controls, but translation_scripture_events only accepts
  // inserts from ministry admins (RLS, migration 0373). So when a co-host
  // isn't one, their Show / Edit / Hide / turn-on goes to the host and
  // ministry admins in the meeting as a request (a Supabase broadcast on a
  // per-room channel, nothing stored), and any of them can approve it from
  // a toast. canShowVerses: null while checking, then whether this user is
  // a ministry admin.
  const [canShowVerses, setCanShowVerses] = useState<boolean | null>(null);
  const canShowVersesRef = useRef<boolean | null>(null);
  canShowVersesRef.current = canShowVerses;
  const [scriptureRetry, setScriptureRetry] = useState(0);
  useEffect(() => {
    if (!isHost || !user?.id || !ministryId) { setCanShowVerses(null); return; }
    let cancelled = false;
    supabase.rpc('is_group_admin', { p_ministry_id: ministryId, p_user_id: user.id })
      .then(({ data, error }) => {
        if (cancelled) return;
        // On an error, assume admin: the insert itself is still RLS-checked.
        setCanShowVerses(error ? true : !!data);
      });
    return () => { cancelled = true; };
  }, [isHost, user?.id, ministryId]);

  type ScriptureRequest =
    | { kind: 'turn_on' }
    | { kind: 'turned_on' }
    | { kind: 'show'; reference: string }
    | { kind: 'hide' }
    | { kind: 'edit'; text: string; reference?: string }
    | { kind: 'extend'; seconds: number; reference?: string };
  const requestChannelRef = useRef<ReturnType<typeof supabase.channel> | null>(null);
  const requesterName = (user?.user_metadata?.full_name as string | undefined)
    || user?.email?.split('@')[0] || 'A co-host';
  const sendScriptureRequest = (req: ScriptureRequest) => {
    requestChannelRef.current?.send({
      type: 'broadcast',
      event: 'scripture-request',
      payload: { ...req, from: requesterName, fromId: user?.id ?? null },
    });
  };
  // Latest values for the broadcast handler, so the channel below joins once
  // per room instead of on every render (see the 2026-11-11 join-flood note
  // in ScripturePanel.tsx).
  const approvalLive = useRef({
    scriptureOn: false, sessionId: null as string | null, settings: scriptureSettings,
    verse: null as ScriptureEvent | null, canShow: null as boolean | null,
  });
  approvalLive.current = {
    scriptureOn, sessionId: scriptureSessionId, settings: scriptureSettings,
    verse: onScreenVerse, canShow: canShowVerses,
  };
  const pendingShowRef = useRef<string | null>(null);
  // An admin's session is ready: show a verse approved while it was off, and
  // tell any co-host waiting on "turn on" to pick the session up.
  useEffect(() => {
    if (!scriptureSessionId || canShowVerses !== true) return;
    requestChannelRef.current?.send({ type: 'broadcast', event: 'scripture-request', payload: { kind: 'turned_on' } });
    const pending = pendingShowRef.current;
    pendingShowRef.current = null;
    if (pending) void showScriptureVerse(scriptureSessionId, ministryId, pending, scriptureSettings, sourceLanguage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptureSessionId, canShowVerses]);

  useEffect(() => {
    if (!isHost || !roomName) return;
    const channel = supabase
      .channel(`scripture-requests-${roomName}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'scripture-request' }, ({ payload }) => {
        const req = payload as ScriptureRequest & { from?: string; fromId?: string | null };
        const live = approvalLive.current;
        if (req.kind === 'turned_on') {
          // A requester waiting on the host: try again now.
          if (live.canShow === false && live.scriptureOn && !live.sessionId) setScriptureRetry((n) => n + 1);
          return;
        }
        if (live.canShow !== true) return; // only ministry admins approve
        const who = req.from || 'A co-host';
        const approve = async () => {
          const cur = approvalLive.current;
          if (req.kind === 'turn_on') {
            if (!cur.scriptureOn) setScriptureOn(true);
            else channel.send({ type: 'broadcast', event: 'scripture-request', payload: { kind: 'turned_on' } });
            return;
          }
          if (!cur.sessionId) {
            // Not on here yet: turn it on, then show once the session is ready.
            if (req.kind === 'show') pendingShowRef.current = req.reference;
            setScriptureOn(true);
            return;
          }
          if (req.kind === 'show') {
            const err = await showScriptureVerse(cur.sessionId, ministryId, req.reference, cur.settings, sourceLanguage);
            if (err) toast({ title: 'Could not show the verse', description: err, variant: 'destructive' });
          } else if (req.kind === 'hide') {
            await hideScriptureVerse(cur.sessionId, ministryId);
          } else if (req.kind === 'edit' && cur.verse) {
            const err = await editScriptureVerse(cur.sessionId, ministryId, cur.verse, req.text);
            if (err) toast({ title: 'Could not update the verse', description: err, variant: 'destructive' });
          } else if (req.kind === 'extend' && cur.verse) {
            const err = await extendScriptureVerse(cur.sessionId, ministryId, cur.verse, req.seconds);
            if (err) toast({ title: 'Could not extend the verse', description: err, variant: 'destructive' });
          }
        };
        const title = req.kind === 'turn_on' ? `${who} wants to turn on Live Scripture`
          : req.kind === 'show' ? `${who} wants to show ${req.reference}`
          : req.kind === 'hide' ? `${who} wants to hide the verse`
          : req.kind === 'extend' ? `${who} wants to keep the verse on screen ${req.seconds > 0 ? `${Math.round(req.seconds / 60)} more min` : 'until hidden'}`
          : `${who} edited the verse text`;
        const description = req.kind === 'edit'
          ? (req.text.length > 140 ? `${req.text.slice(0, 140)}…` : req.text)
          : 'Only ministry admins can put verses on screen.';
        const label = req.kind === 'turn_on' ? 'Turn on' : req.kind === 'hide' ? 'Hide' : req.kind === 'edit' ? 'Use edit' : req.kind === 'extend' ? 'Extend' : 'Show';
        toast({
          title,
          description,
          duration: 30_000,
          action: <ToastAction altText={label} onClick={() => { void approve(); }}>{label}</ToastAction>,
        });
      })
      .subscribe();
    requestChannelRef.current = channel;
    return () => {
      requestChannelRef.current = null;
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isHost, roomName, ministryId]);

  useEffect(() => {
    if (!scriptureOn) { setScriptureSessionId(null); return; }
    let cancelled = false;
    (async () => {
      setScriptureStarting(true);
      // Non-admin co-host (2026-11-21): start_bot_session would be refused,
      // so ask the host/admins to turn it on. Their "turned on" reply bumps
      // scriptureRetry and this runs again, now finding their session.
      const askToTurnOn = () => {
        sendScriptureRequest({ kind: 'turn_on' });
        toast({ title: 'Asked the host to turn on Live Scripture', description: "You'll get the controls as soon as they do." });
      };
      try {
        // Any already-running session for this room (real translation or
        // captions, any target language) is already a perfectly good
        // Scripture anchor — only dispatch a new (bot-less) one if the room
        // genuinely has nothing yet.
        const { data: existing } = await supabase
          .from('translation_sessions')
          .select('id, session_kind')
          .eq('livekit_room_name', roomName)
          .in('status', ['initialising', 'joining', 'active', 'paused'])
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        if (cancelled) return;
        // Auto-detect reads the caption bot's transcript, so a bot-less
        // (scripture_only) anchor can't detect anything until captions start.
        const tipIfNoCaptions = (hasCaptionBot: boolean) => {
          if (scriptureJustToggledOnRef.current && !hasCaptionBot && captionMode === 'off' && !ccEnabled) {
            toast(captionsBridge
              ? { title: 'Turn on CC to auto-detect verses', description: 'Live Scripture finds Bible references by listening through captions. Without CC on, only verses the host types in will show.' }
              : { title: 'Turn on captions to auto-detect verses', description: 'Live Scripture finds Bible references by listening through captions. Without them, only verses the host types in will show.' });
          }
          scriptureJustToggledOnRef.current = false;
        };
        if (existing) {
          setScriptureSessionId(existing.id);
          tipIfNoCaptions(existing.session_kind !== 'scripture_only');
          return;
        }
        if (canShowVersesRef.current === false) { askToTurnOn(); return; }

        const { data, error } = await supabase.rpc('start_bot_session', {
          p_ministry_id: ministryId,
          p_room_name: roomName,
          p_source_language: sourceLanguage,
          p_target_language: sourceLanguage,
          p_speaker_identity: isHost ? null : (userId || null),
          p_session_kind: 'scripture_only',
        });
        if (cancelled) return;
        if (error) throw error;
        setScriptureSessionId((data as { session_id: string } | null)?.session_id ?? null);
        tipIfNoCaptions(false);
      } catch (err: any) {
        console.error('[FloatingTranslationButton] could not start Live Scripture:', err);
        if (canShowVersesRef.current === false) {
          askToTurnOn();
        } else {
          toast({ title: 'Could not turn on Live Scripture', description: err.message, variant: 'destructive' });
          setScriptureOn(false);
        }
      } finally {
        if (!cancelled) setScriptureStarting(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptureOn, roomName, ministryId, sourceLanguage, isHost, userId, scriptureRetry]);

  // Find the room's Live Scripture session without starting one: the latest
  // live session for this room now, then any session a verse is shown on
  // later (the host may switch it on after this participant joined).
  useEffect(() => {
    if (scriptureOn || !ministryId) { setWatchSessionId(null); return; }
    let cancelled = false;
    const roomSessions = new Map<string, boolean>();
    const inThisRoom = async (sessionId: string) => {
      if (!roomSessions.has(sessionId)) {
        const { data } = await supabase
          .from('translation_sessions')
          .select('id')
          .eq('id', sessionId)
          .eq('livekit_room_name', roomName)
          .maybeSingle();
        roomSessions.set(sessionId, !!data);
      }
      return roomSessions.get(sessionId)!;
    };
    supabase
      .from('translation_sessions')
      .select('id')
      .eq('livekit_room_name', roomName)
      .in('status', ['initialising', 'joining', 'active', 'paused'])
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
      .then(({ data }) => { if (!cancelled && data) setWatchSessionId((cur) => cur ?? data.id); }, () => {});
    const channel = supabase
      .channel(`scripture-watch-${roomName}-${Math.random().toString(36).slice(2, 10)}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'translation_scripture_events', filter: `ministry_id=eq.${ministryId}` },
        (payload) => {
          const sessionId = (payload.new as { session_id?: string }).session_id;
          if (!sessionId) return;
          void inThisRoom(sessionId).then((ok) => { if (ok && !cancelled) setWatchSessionId(sessionId); });
        })
      .subscribe();
    return () => { cancelled = true; supabase.removeChannel(channel); };
  }, [scriptureOn, ministryId, roomName]);

  // Auto-detect (2026-09-29) — the original workflow: put a confirmed
  // reference on screen the moment it's heard, no manual "Show" tap needed.
  // Mirrors LiveScriptureOperatorCard.tsx's watch-captions effect, scanning
  // the same translation_logs feed the captions box above reads (its own
  // realtime channel, separate from that one). Everyone in the room runs
  // this independently — harmless, since they all write the exact same
  // translation_scripture_events row for a given detected reference.
  const scriptureLive = useRef({ settings: scriptureSettings, onScreenRef: onScreenVerse?.reference ?? null });
  scriptureLive.current = { settings: scriptureSettings, onScreenRef: onScreenVerse?.reference ?? null };
  useEffect(() => {
    if (!scriptureSessionId || !scriptureSettings.auto_detect || canShowVerses === false) return;
    const detector = new ScriptureDetector();
    const channel = supabase
      .channel(`scripture-detect-${scriptureSessionId}`)
      .on('postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'translation_logs', filter: `session_id=eq.${scriptureSessionId}` },
        (payload) => {
          try {
            const row = payload.new as { source_text?: string; translated_text?: string };
            const found = detector.scan(row.source_text || '', row.translated_text);
            const latest = found[found.length - 1];
            if (!latest || latest.status !== 'confirmed') return;
            const { settings: s, onScreenRef } = scriptureLive.current;
            const referenceText = formatReference(latest.reference);
            if (s.auto_show && onScreenRef !== referenceText) {
              showScriptureVerse(scriptureSessionId, ministryId, referenceText, s, sourceLanguage);
            }
          } catch (err) {
            console.warn('[FloatingTranslationButton] scripture detection skipped a line:', err);
          }
        })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [scriptureSessionId, scriptureSettings.auto_detect, ministryId, sourceLanguage, canShowVerses]);

  // Same auto-detect, fed by on-demand captions (CC) instead of
  // translation_logs. Only final lines are scanned, once each. The agent
  // runs while anyone in the room has CC on, and its transcription events
  // reach everyone, so this works even if this user's own CC is off.
  useEffect(() => {
    if (!scriptureSessionId || !scriptureSettings.auto_detect || !captionsBridge || canShowVerses === false) return;
    const detector = new ScriptureDetector();
    const scanned = new Set<string>();
    return captionsBridge.subscribe((segments) => {
      for (const seg of segments) {
        if (!seg.final || !seg.text || scanned.has(seg.id)) continue;
        if (scanned.size > 500) scanned.clear();
        scanned.add(seg.id);
        try {
          const found = detector.scan(seg.text);
          const latest = found[found.length - 1];
          if (!latest || latest.status !== 'confirmed') continue;
          const { settings: s, onScreenRef } = scriptureLive.current;
          const referenceText = formatReference(latest.reference);
          if (s.auto_show && onScreenRef !== referenceText) {
            showScriptureVerse(scriptureSessionId, ministryId, referenceText, s, sourceLanguage);
          }
        } catch (err) {
          console.warn('[FloatingTranslationButton] scripture detection skipped a caption:', err);
        }
      }
    });
  }, [scriptureSessionId, scriptureSettings.auto_detect, captionsBridge, ministryId, sourceLanguage, canShowVerses]);

  const showManualVerse = async () => {
    if (!scriptureSessionId || !scriptureManual.trim()) return;
    setScriptureManualError(null);
    if (canShowVerses === false) {
      const ref = parseReference(scriptureManual.trim());
      if (!ref) { setScriptureManualError('Not a passage I recognise. Try "John 3:16".'); return; }
      sendScriptureRequest({ kind: 'show', reference: formatReference(ref) });
      toast({ title: 'Sent to the host', description: `${formatReference(ref)} will show once the host or a ministry admin approves it.` });
      setScriptureManual('');
      return;
    }
    const err = await showScriptureVerse(scriptureSessionId, ministryId, scriptureManual.trim(), scriptureSettings, sourceLanguage);
    if (err) setScriptureManualError(err);
    else setScriptureManual('');
  };

  // The ministry app's Live > Live Translation > Settings tab, reached with
  // MinistrySpace's "rk:ministry-go" event (the meeting renders above the
  // tab router, so it can't switch tabs itself). The sub-tab is seeded in
  // history state for MinistryTranslationHub's useViewHistory, and the flag
  // tells LiveScriptureSettingsCard to scroll itself into view. The meeting
  // is minimized, not left: it keeps running in the mini player.
  const openScriptureSettings = () => {
    try {
      window.history.replaceState({ ...(window.history.state ?? {}), 'vh:ministry-translation-tab': 'settings' }, '', window.location.href);
      sessionStorage.setItem('rk-scroll-live-scripture', '1');
    } catch { /* non-fatal */ }
    const detail = { group: 'live', child: 'live-tech', handled: false };
    window.dispatchEvent(new CustomEvent('rk:ministry-go', { detail }));
    if (detail.handled) {
      activeCall?.minimize();
    } else {
      toast({
        title: 'Open Live Translation settings',
        description: "In your ministry, go to Live > Live Translation > Settings and switch on both options in the Live Scripture card.",
      });
    }
  };

  const hideVerse = async () => {
    if (!scriptureSessionId) return;
    if (canShowVerses === false) {
      sendScriptureRequest({ kind: 'hide' });
      toast({ title: 'Asked the host to hide the verse' });
      return;
    }
    setScriptureHiding(true);
    try {
      await hideScriptureVerse(scriptureSessionId, ministryId);
    } finally {
      setScriptureHiding(false);
    }
  };

  const canControlScripture = !!(scriptureOn && isHost && scriptureSessionId);
  const editVerse = async (text: string): Promise<string | null> => {
    if (!scriptureSessionId || !onScreenVerse) return 'Nothing on screen to edit.';
    if (canShowVerses === false) {
      if (!text.trim()) return "The verse text can't be empty.";
      sendScriptureRequest({ kind: 'edit', text: text.trim(), reference: onScreenVerse.reference ?? undefined });
      toast({ title: 'Sent to the host', description: 'Your edit will show once the host or a ministry admin approves it.' });
      return null;
    }
    return editScriptureVerse(scriptureSessionId, ministryId, onScreenVerse, text);
  };
  // Extend works for the host and co-hosts whether or not their own switch
  // is on (2026-11-30, Tola didn't see the buttons): a host who is watching
  // a verse put up from another device or by auto-detect can still keep it
  // up. Uses whichever session the verse is on.
  const canExtendScripture = !!(isHost && displaySessionId && onScreenVerse);
  const extendVerse = async (seconds: number): Promise<string | null> => {
    if (!displaySessionId || !onScreenVerse) return 'Nothing on screen to extend.';
    if (canShowVerses === false) {
      sendScriptureRequest({ kind: 'extend', seconds, reference: onScreenVerse.reference ?? undefined });
      toast({ title: 'Asked the host to extend the verse' });
      return null;
    }
    return extendScriptureVerse(displaySessionId, ministryId, onScreenVerse, seconds);
  };

  useEffect(() => {
    onScriptureStateChange?.({
      on: scriptureOn,
      starting: scriptureStarting,
      toggle: () => { if (isHost) setScriptureOn(!scriptureOn); },
      manual: scriptureManual,
      setManual: (v: string) => { setScriptureManual(v); setScriptureManualError(null); },
      manualError: scriptureManualError,
      onSubmit: showManualVerse,
      onScreenVerse,
      hiding: scriptureHiding,
      onHide: hideVerse,
      onEdit: editVerse,
      onExtend: extendVerse,
      canExtend: canExtendScripture,
      needsApproval: canShowVerses === false,
      canControl: canControlScripture,
      isHost,
      autoOff: !(scriptureSettings.auto_detect && scriptureSettings.auto_show),
      onOpenSettings: openScriptureSettings,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scriptureOn, scriptureStarting, scriptureManual, scriptureManualError, onScreenVerse, scriptureHiding, isHost, scriptureSessionId, scriptureSettings.auto_detect, scriptureSettings.auto_show, canShowVerses, displaySessionId]);

  // Used to be loaded lazily (host-only, only once "+ Add language" was
  // opened). Now fetched eagerly for everyone on mount — "Ask a question"
  // needs sourceLanguage (the room's own language, i.e. what a reverse
  // translation should target) available to any participant, not just a
  // host who happens to open the add-language panel.
  useEffect(() => {
    supabase
      .from('language_configs')
      .select('source_language, supported_target_languages')
      .eq('ministry_id', ministryId)
      .maybeSingle()
      .then(({ data }) => {
        if (data) {
          setSourceLanguage(data.source_language || 'en');
          setSupportedLanguages(data.supported_target_languages || []);
        }
      });
  }, [ministryId]);

  // "MY own spoken/understood language" — inferred from whichever picker
  // they've actually engaged with (per the product decision: no extra
  // "what language do you speak" prompt). Audio takes priority since it's
  // the stronger signal (they chose to LISTEN in that language, not just
  // read along); Captions is the fallback for someone who muted audio
  // entirely but is following the text.
  const myLanguage = currentLanguage || (captionMode !== 'off' && captionMode !== 'original' ? captionMode : null);

  const askQuestion = async () => {
    // sourceLanguage === 'auto' (2026-08-22) means the room has no single
    // fixed language to translate a question INTO — GPT-4o/ElevenLabs both
    // need a concrete target. "Ask a question" needs the ministry to have
    // pinned a real language in Settings; the button below is hidden in
    // that case, this is just the same guard defensively at the call site.
    if (!myLanguage || !userId || myLanguage === sourceLanguage || sourceLanguage === 'auto') return;
    setAskStarting(true);
    try {
      const { data, error } = await supabase.rpc('start_bot_session', {
        p_ministry_id: ministryId,
        p_room_name: roomName,
        p_source_language: myLanguage,
        p_target_language: sourceLanguage,
        p_speaker_identity: userId,
      });
      if (error) throw error;
      setAskingSessionId((data as { session_id: string })?.session_id ?? null);
      setAskingLanguage(myLanguage);
      toast({ title: 'Go ahead, ask your question', description: `Translating to ${sourceLanguage.toUpperCase()} for the host — tap "Done asking" when finished.` });
    } catch (err: any) {
      toast({ title: 'Could not start', description: err.message, variant: 'destructive' });
    } finally {
      setAskStarting(false);
    }
  };

  const doneAsking = async () => {
    if (!askingSessionId) return;
    const sessionId = askingSessionId;
    setAskingSessionId(null);
    setAskingLanguage(null);
    try {
      await supabase.rpc('stop_bot_session', { p_session_id: sessionId });
    } catch (err: any) {
      console.error('[FloatingTranslationButton] failed to stop Q&A session:', err);
    }
  };

  // Host-facing auto-surface: when a NEW track appears in the room's OWN
  // language (i.e. someone just started a reverse "Ask a question"
  // translation aimed at the host), automatically switch the host's Audio
  // to it and announce it — they shouldn't have to notice a new dropdown
  // entry mid-service to hear a question. Reverts to Original once that
  // track goes away (question finished), but only if they hadn't since
  // manually switched to something else themselves.
  //
  // Real bug found live (2026-08-22): "Question incoming" fired — and the
  // host's audio got auto-switched to it — the instant ANYONE (host or a
  // participant) clicked Show Captions, not just on a genuine question.
  // Root cause: Show Captions dispatches a same-language session
  // (target_language === sourceLanguage, so the bot skips translation),
  // which is EXACTLY the track shape "Ask a question" also produces
  // (deliberately translates back to sourceLanguage for the host to hear).
  // A LiveKit track carries no session_kind (that's DB-only), so this can't
  // be told apart from track data alone — auto-switching the host's actual
  // audio to a Show Captions track is especially bad since that track is
  // pure silence by design (rekindle-translation-bot's AudioPipeline.ts
  // skips TTS entirely for a same-language session), which reads exactly
  // like "the audio just went off." Cross-check session_kind (migration
  // 0291) before treating a new sourceLanguage track as a real question.
  useEffect(() => {
    const currentLangs = new Set(tracks.map((t) => t.language));
    const prevLangs = prevTrackLangsRef.current;

    if (isHost) {
      const newlyAppeared = [...currentLangs].filter((l) => !prevLangs.has(l));
      const questionTrackLang = newlyAppeared.find((l) => l === sourceLanguage);
      if (questionTrackLang) {
        const questionTrack = tracks.find((t) => t.language === questionTrackLang);
        if (questionTrack) {
          const sessionId = sessionIdFromBotIdentity(questionTrack.botIdentity);
          supabase
            .from('translation_sessions')
            .select('session_kind')
            .eq('id', sessionId)
            .maybeSingle()
            .then(({ data }) => {
              if (data?.session_kind === 'captions') return; // Show Captions, not a real question
              setLanguage(questionTrackLang);
              toast({ title: '🎤 Question incoming', description: `Playing the translated question in ${questionTrackLang.toUpperCase()} now.` });
            });
        }
      }
      const disappeared = [...prevLangs].filter((l) => !currentLangs.has(l));
      if (disappeared.includes(sourceLanguage) && currentLanguage === sourceLanguage) {
        setLanguage(null);
        toast({ title: 'Question finished', description: 'Back to the room\'s normal audio.' });
      }
    }

    prevTrackLangsRef.current = currentLangs;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracks, isHost, sourceLanguage]);

  // My own in-progress question ended from the other side too (e.g. it
  // auto-stopped) — don't leave the "Asking…" UI stuck forever.
  useEffect(() => {
    if (askingLanguage && !tracks.some((t) => t.language === sourceLanguage)) {
      setAskingSessionId(null);
      setAskingLanguage(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tracks]);

  const addLanguage = async () => {
    if (!newLanguage) return;
    setStarting(true);
    try {
      const { error } = await supabase.rpc('start_bot_session', {
        p_ministry_id: ministryId,
        p_room_name: roomName,
        p_source_language: sourceLanguage,
        p_target_language: newLanguage,
        // No configured speaker identity here — the host's "+ Add language"
        // has always run in first-active-speaker fallback mode in practice
        // (this call site never actually had a speakerIdentity to pass).
        p_speaker_identity: null,
      });
      if (error) throw error;
      toast({ title: `${newLanguage.toUpperCase()} translation starting…` });
      setNewLanguage('');
      setShowAddLanguage(false);
      // The new "rlt-translated-{lang}" track shows up via
      // onTranslationTracksChanged once the bot actually joins and
      // publishes — no local state to update here.
    } catch (err: any) {
      toast({ title: 'Could not start translation', description: err.message, variant: 'destructive' });
    } finally {
      setStarting(false);
    }
  };

  // "Show Captions" — standalone from Live Translate. Turns on captions
  // immediately (optimistic — the overlay appears right away in a loading
  // state) and, only if no session/track exists yet for the room's own
  // language, dispatches one via start_bot_session with target==source. The
  // bot skips translate/TTS for a same-language session (rekindle-translation-bot's
  // AudioPipeline.ts) but still runs STT and logs source_text — the existing
  // caption-rendering/realtime-subscription code above needs no changes at
  // all once that session's track appears via the normal track-scan.
  const startCaptionsSession = async () => {
    setCaptionMode('original');
    if (tracks.some((t) => t.language === sourceLanguage)) return; // already running
    setCaptionsStarting(true);
    try {
      const { error } = await supabase.rpc('start_bot_session', {
        p_ministry_id: ministryId,
        p_room_name: roomName,
        p_source_language: sourceLanguage,
        p_target_language: sourceLanguage,
        // Admin/host path doesn't care about this value (matches "+ Add
        // language" passing null); a non-host participant needs their own
        // id to qualify for the self-service path (migration 0278).
        p_speaker_identity: isHost ? null : (userId || null),
        // Real bug found live (2026-08-22): without this, useMeetingNotes.ts
        // couldn't tell this same-language session apart from its OWN
        // same-language dispatch and treated Show Captions as "AI Notes
        // started" for every participant. session_kind (migration 0291) is
        // the explicit fix.
        p_session_kind: 'captions',
      });
      if (error) throw error;
    } catch (err: any) {
      toast({ title: 'Could not start captions', description: err.message, variant: 'destructive' });
      setCaptionMode('off');
    } finally {
      setCaptionsStarting(false);
    }
  };

  const copyDisplayLink = (botIdentity: string) => {
    const url = `${publicWebOrigin()}/display/${sessionIdFromBotIdentity(botIdentity)}`;
    navigator.clipboard.writeText(url).then(
      () => toast({ title: 'Display link copied' }),
      () => toast({ title: 'Could not copy link', description: url, variant: 'destructive' }),
    );
  };

  const stopLanguage = async (track: { language: string; botIdentity: string }) => {
    setStoppingLanguage(track.language);
    try {
      const { error } = await supabase.rpc('stop_bot_session', {
        p_session_id: sessionIdFromBotIdentity(track.botIdentity),
      });
      if (error) throw error;
      if (currentLanguage === track.language) setLanguage(null);
      toast({ title: `${track.language.toUpperCase()} translation stopped` });
    } catch (err: any) {
      toast({ title: 'Could not stop translation', description: err.message, variant: 'destructive' });
    } finally {
      setStoppingLanguage(null);
    }
  };

  const row = 'w-full flex items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-left transition-colors';
  const sel = (on: boolean) => (on ? 'bg-indigo-50 text-indigo-700' : 'text-gray-700 hover:bg-gray-100');
  const placeholderText = captionsStarting
    ? 'Starting captions…'
    : captionMode === 'original' ? 'Waiting for speech…' : 'Waiting for translation…';
  // A same-language ("Show Captions") session's track shouldn't show up as
  // its own confusing duplicate "EN" row in either picker below — dubbing/
  // captioning your own language back at yourself isn't a real choice, it's
  // exactly what "Show Captions" (the row above) already is.
  const realTranslationTracks = tracks.filter((t) => t.language !== sourceLanguage);

  return (
    <>
      {/* In-meeting captions — a real overlay, not a link out to /display.
          Sits above the floating-pill row (bottom-24/28 in the meeting
          layout) so it never overlaps the controls beneath it. Only takes
          up space once a caption language is actually chosen.
          Widened + restyled per a real usability report ("not fitting and
          appealing... should be wider") — was capped at max-w-xl (576px),
          cramped against a real video-call width; now scales with the
          viewport up to a much larger cap, with room for the previous line
          too (context, like any real captions bar) instead of just the
          latest one. */}
      {/* Live Scripture overlay (2026-09-29, real usability report: a
          top-anchored position was landing under/behind whichever top
          toolbar the host page renders, forcing a drag every time) —
          default position now sits low, stacked above the captions bar so
          the two never collide, squarely inside the video stage instead of
          near any toolbar; still draggable anywhere afterward, same as the
          captions box below. Matches the same ScripturePanel "display" card
          /display renders (see TranslationDisplayPage.tsx). */}
      {/* Both overlays are portalled out of the control bar (2026-11-01).
          This component sits inside DailyVideoCall's secondary-controls
          tray, which is display:none on phones until More is opened and
          carries a translate transform from sm up, so a `fixed` child was
          either hidden or pinned to the tray instead of the screen. That
          is why participants missed verses, most visibly while someone
          was screen sharing. The portal target follows fullscreen so the
          verse still shows when the meeting is fullscreened. */}
      {/* z-[75] (2026-11-06): the meeting itself is a fixed z-[70] layer
          (ActiveCallHost.tsx), and once these overlays were portalled to the
          body their old z-50 put them BEHIND it, so nobody saw the verse on
          screen even though the Live Scripture tab showed it. 75 sits above
          the meeting and below Radix dialogs/popovers (z-80/90). Hidden while
          the meeting is shrunk to the mini-player so they don't float over
          the rest of the app. */}
      {overlayRoot && !overlaysHidden && createPortal(
        <>
          {displaySessionId && (
            <div
              ref={scriptureOverlay.ref}
              className={`fixed left-1/2 z-[75] w-[94vw] sm:w-[85vw] md:w-[70vw] lg:max-w-3xl px-2 ${scriptureBottom == null ? 'bottom-[calc(var(--call-bar-h,5.25rem)+0.75rem)]' : ''}`}
              style={{ ...scriptureOverlay.style, ...(scriptureBottom != null ? { bottom: scriptureBottom } : {}) }}
            >
              <div
                onPointerDown={scriptureOverlay.onPointerDown}
                onPointerMove={scriptureOverlay.onPointerMove}
                onPointerUp={scriptureOverlay.onPointerUp}
                onPointerCancel={scriptureOverlay.onPointerCancel}
                title="Drag to move"
                className={`select-none ${scriptureOverlay.isDragging ? 'cursor-grabbing' : 'cursor-grab'}`}
              >
                <ScripturePanel
                  sessionId={displaySessionId}
                  variant="card"
                  onEdit={canControlScripture ? editVerse : undefined}
                  onExtend={canExtendScripture ? extendVerse : undefined}
                />
              </div>
            </div>
          )}

          {captionMode !== 'off' && (
            <div
              ref={captionOverlay.ref}
              className="fixed bottom-[calc(var(--call-bar-h,5.25rem)+0.75rem)] left-1/2 z-[75] w-[94vw] sm:w-[85vw] md:w-[70vw] lg:max-w-3xl px-2"
              style={captionOverlay.style}
            >
              <div
                onPointerDown={captionOverlay.onPointerDown}
                onPointerMove={captionOverlay.onPointerMove}
                onPointerUp={captionOverlay.onPointerUp}
                onPointerCancel={captionOverlay.onPointerCancel}
                title="Drag to move"
                className={`flex items-start gap-3 rounded-2xl bg-black/80 backdrop-blur-md text-white px-5 py-4 shadow-xl ring-1 ring-white/10 select-none ${
                  captionOverlay.isDragging ? 'cursor-grabbing' : 'cursor-grab'
                }`}
              >
                {/* aria-live="polite" (2026-09-23, real gap flagged in a
                    captions pipeline review): announces each FINAL caption line
                    to screen readers. interimText is deliberately kept OUT of
                    this region (aria-hidden below) — it updates every ~150ms
                    while someone's talking, and including it would spam a
                    screen reader with a new announcement on every keystroke-
                    like update instead of once per settled sentence. */}
                <div className="flex-1 min-w-0 space-y-1" aria-live="polite" aria-atomic="false">
                  {captionLines.length === 0 && !interimText ? (
                    <p className="text-base sm:text-lg text-center text-white/60 leading-relaxed">{placeholderText}</p>
                  ) : (
                    <>
                      {/* Finalized lines all render as "history" (dim) once
                          there's a growing interim line to be the current one —
                          only the most recent final gets the bold "current"
                          treatment when nothing is actively being spoken. */}
                      {captionLines.map((line, i) => (
                        <p
                          key={line.id}
                          className={`text-center leading-relaxed ${
                            i === captionLines.length - 1 && !interimText
                              ? 'text-base sm:text-xl font-medium'
                              : 'text-sm sm:text-base text-white/50'
                          }`}
                        >
                          {line.text}
                        </p>
                      ))}
                      {/* F-CAP-1 (2026-09-23, captions pipeline review Phase 3):
                          the bot now publishes interim text for translated
                          sessions too, not just same-language "Show Captions"
                          — several real seconds of blank space while GPT-4o/
                          ElevenLabs are still working, previously. Deliberately
                          labeled "Hearing:" and styled dimmer/italic in
                          translated mode specifically so it can't be mistaken
                          for the actual translated line (the whole reason this
                          was gated off originally) — this IS the source
                          language, not a translation. 'original' mode keeps its
                          existing unlabeled, full-weight treatment (it already
                          IS the thing being captioned, no ambiguity to avoid). */}
                      {interimText && (
                        captionMode === 'original' ? (
                          <p aria-hidden="true" className="text-base sm:text-xl font-medium text-center leading-relaxed text-white/90">
                            {interimText}
                          </p>
                        ) : (
                          <p aria-hidden="true" className="text-sm text-center leading-relaxed text-white/40 italic">
                            Hearing: {interimText}
                          </p>
                        )
                      )}
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setCaptionMode('off')}
                  title="Turn off captions"
                  className="shrink-0 text-white/60 hover:text-white mt-0.5"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}
        </>,
        overlayRoot,
      )}

      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            title="Live Translation"
            aria-label="Live Translation"
            className={`flex h-11 items-center gap-1.5 rounded-full shadow-lg backdrop-blur-sm px-3 transition-colors ${
              currentLanguage || captionMode !== 'off' ? 'bg-indigo-600 text-white hover:bg-indigo-700' : 'bg-gray-900/70 text-white hover:bg-gray-800/80'
            }`}
          >
            <Languages className="h-5 w-5" />
            {currentLanguage && <span className="text-xs font-semibold">{currentLanguage.toUpperCase()}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="center" className="w-72 p-2">
          {tracks.length === 0 && !isHost && (
            <p className="text-xs text-muted-foreground px-2.5 py-2">
              No live translation running yet — ask the host to start one, and it'll show up here automatically.
            </p>
          )}
          {/* Now captioning (2026-09-23, captions pipeline review Phase 3,
              "Option C") — live speaker hand-off. Only worth showing once
              there's an active session to retarget AND someone else in the
              room to switch to. Every started language/captions session for
              this room is retargeted together — see retargetAllSessions. */}
          {isHost && tracks.length > 0 && participants.length > 0 && (
            <div className="px-2.5 pb-2 mb-1 border-b">
              <p className="text-xs font-semibold text-gray-700 mb-1">Now captioning</p>
              <Select
                value={nowCaptioning?.identity ?? '__auto__'}
                onValueChange={(v) => {
                  if (v === '__auto__') return;
                  const p = participants.find((p) => p.identity === v);
                  if (p) retargetAllSessions(p.identity, p.name);
                }}
                disabled={retargeting}
              >
                <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__auto__" disabled>
                    {nowCaptioning ? nowCaptioning.name : 'Auto (first speaker)'}
                  </SelectItem>
                  {participants.map((p) => (
                    <SelectItem key={p.identity} value={p.identity}>{p.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <p className="text-xs font-semibold text-gray-700 px-2.5 mb-1">Audio</p>
          <div className="max-h-40 overflow-y-auto space-y-0.5">
            <button type="button" onClick={() => setLanguage(null)} className={`${row} ${sel(currentLanguage === null)}`}>
              <Volume2 className="h-4 w-4" />
              <span className="flex-1">Original</span>
              {currentLanguage === null && <Check className="h-3.5 w-3.5 text-indigo-600" />}
            </button>
            {realTranslationTracks.map((track) => (
              <div key={track.botIdentity} className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setLanguage(track.language)}
                  className={`${row} flex-1 ${sel(currentLanguage === track.language)}`}
                >
                  <Languages className="h-4 w-4" />
                  <span className="flex-1">{track.language.toUpperCase()}</span>
                  {currentLanguage === track.language && <Check className="h-3.5 w-3.5 text-indigo-600" />}
                </button>
                <button
                  type="button"
                  onClick={() => copyDisplayLink(track.botIdentity)}
                  title="Copy display link"
                  className="p-2 text-gray-500 hover:text-gray-800"
                >
                  <Copy className="h-3.5 w-3.5" />
                </button>
                {isHost && (
                  <button
                    type="button"
                    onClick={() => stopLanguage(track)}
                    disabled={stoppingLanguage === track.language}
                    title="Stop this language"
                    className="p-2 text-gray-500 hover:text-red-600 disabled:opacity-50"
                  >
                    <Square className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Captions — standalone feature, independent of both the Audio
              choice above AND of Live Translate: "Show Captions" works the
              instant it's clicked, with no translation language ever having
              been selected by anyone (see startCaptionsSession above — it
              self-dispatches a same-language STT-only session on demand).
              Also independent of Audio the same way it always was: keep the
              real voice and still read captions, or mute translated audio
              but read along, same idea as any video app's separate CC menu. */}
          <>
          <p className="text-xs font-semibold text-gray-700 px-2.5 mb-1 mt-2 border-t pt-2">Captions</p>
          <div className="max-h-40 overflow-y-auto space-y-0.5">
            <button type="button" onClick={() => pickCaptionMode('off')} className={`${row} ${sel(captionMode === 'off' && !originalCcOn)}`}>
              <X className="h-4 w-4" />
              <span className="flex-1">Off</span>
              {captionMode === 'off' && !originalCcOn && <Check className="h-3.5 w-3.5 text-indigo-600" />}
            </button>
            {!showCaptionsOption && (
            <button type="button" onClick={turnOnOriginalCc} className={`${row} ${sel(originalCcOn)}`}>
              <Captions className="h-4 w-4" />
              <span className="flex-1">Original</span>
              {originalCcOn && <Check className="h-3.5 w-3.5 text-indigo-600" />}
            </button>
            )}
            {showCaptionsOption && (
            <button
              type="button"
              onClick={startCaptionsSession}
              disabled={captionsStarting}
              className={`${row} ${sel(captionMode === 'original')} disabled:opacity-50`}
            >
              {captionsStarting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Captions className="h-4 w-4" />}
              <span className="flex-1">Show Captions</span>
              {captionMode === 'original' && !captionsStarting && <Check className="h-3.5 w-3.5 text-indigo-600" />}
            </button>
            )}
            {realTranslationTracks.map((track) => (
              <button
                key={`caption-${track.botIdentity}`}
                type="button"
                onClick={() => pickCaptionMode(track.language)}
                className={`${row} ${sel(captionMode === track.language)}`}
              >
                <Captions className="h-4 w-4" />
                <span className="flex-1">{track.language.toUpperCase()}</span>
                {captionMode === track.language && <Check className="h-3.5 w-3.5 text-indigo-600" />}
              </button>
            ))}
          </div>
          </>

          {/* Live Scripture — moved to its own control-bar button + side
              panel (2026-09-29, LiveScriptureSidebar), matching Chat/Host
              Controls, so it's no longer buried in this popover. */}

          {/* Ask a question — bidirectional Q&A (build plan). Only makes
              sense once we know MY language (inferred from Audio/Captions
              above) and it differs from the room's own language — asking
              "in English" back to an English-speaking host is a no-op. */}
          {userId && myLanguage && myLanguage !== sourceLanguage && sourceLanguage !== 'auto' && (
            <div className="mt-2 border-t pt-2">
              {askingSessionId ? (
                <button type="button" onClick={doneAsking} className={`${row} text-red-600 hover:bg-red-50`}>
                  <Square className="h-4 w-4" />
                  <span className="flex-1">Asking in {askingLanguage?.toUpperCase()}… tap when done</span>
                </button>
              ) : (
                <button type="button" onClick={askQuestion} disabled={askStarting} className={`${row} text-indigo-700 hover:bg-indigo-50 disabled:opacity-50`}>
                  {askStarting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Languages className="h-4 w-4" />}
                  <span className="flex-1">Ask a question in {myLanguage.toUpperCase()}</span>
                </button>
              )}
            </div>
          )}

          {isHost && !showAddLanguage && (
          <button
            type="button"
            onClick={() => setShowAddLanguage(true)}
            className={`${row} text-indigo-700 hover:bg-indigo-50 mt-1`}
          >
            <Plus className="h-4 w-4" />
            <span className="flex-1">Add language</span>
          </button>
        )}

          {!isHost && !showAddLanguage && (
            <button
              type="button"
              onClick={async () => {
                toast({ title: 'Unavailable', description: 'Speech translation and caption translation are unavailable until the host adds that language.' });
                try {
                  await notify({
                    type: 'onboarding_tip',
                    title: 'Translation requested',
                    body: `${user?.email || 'A participant'} requested translation/captions in this meeting.`,
                    ministryId,
                    targetAudience: 'leaders',
                    link: `/ministries/${ministryId}/live`,
                  });
                } catch (err) {
                  // notify errors shouldn't block UX
                  console.error('[FloatingTranslationButton] notify failed', err);
                }
              }}
              className={`${row} text-gray-700 hover:bg-gray-100 mt-1`}
            >
              <Plus className="h-4 w-4" />
              <span className="flex-1">Add language</span>
            </button>
          )}

        {isHost && showAddLanguage && (
          <div className="mt-1.5 space-y-1.5 border-t pt-1.5">
            {supportedLanguages.length === 0 ? (
              <p className="text-xs text-muted-foreground px-2.5">
                No supported languages configured yet — set them in Live Translation → Settings first.
              </p>
            ) : (
              <>
                <Select value={newLanguage} onValueChange={setNewLanguage}>
                  <SelectTrigger className="h-9"><SelectValue placeholder="Choose a language" /></SelectTrigger>
                  <SelectContent>
                    {supportedLanguages
                      .filter((code) => !tracks.some((t) => t.language === code))
                      .map((code) => (
                        <SelectItem key={code} value={code}>{languageName(code)}</SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <div className="flex gap-1.5">
                  <Button size="sm" className="flex-1" onClick={addLanguage} disabled={!newLanguage || starting}>
                    {starting ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : null}
                    Start
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setShowAddLanguage(false)}>Cancel</Button>
                </div>
              </>
            )}
          </div>
        )}

        <p className="text-xs text-gray-400 px-2.5 pt-1.5">
          Audio "Original" mutes the translation and restores the room's normal audio. Captions run independently of
          whichever audio you're listening to.
        </p>
      </PopoverContent>
    </Popover>
    </>
  );
};

export default FloatingTranslationButton;
