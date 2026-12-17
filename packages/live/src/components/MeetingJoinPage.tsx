/**
 * ============================================================================
 * SKELETON.TSX - Meeting Share Link Join Page
 * ============================================================================
 * 
 * PURPOSE:
 * This component handles the complete flow for users clicking on shared
 * meeting links. It resolves meeting URLs, validates access, handles 
 * authentication, and redirects users to the appropriate meeting interface.
 * 
 * ROUTES HANDLED:
 * - /channel/:channelId/meeting/:meetingId (Channel meetings)
 * - /ministry/:ministryId/meeting/:meetingId (Ministry meetings)
 * 
 * KEY FUNCTIONS:
 * 
 * 1. MEETING VALIDATION
 *    - Fetches meeting data from database using meeting ID
 *    - Validates meeting exists and belongs to specified channel/ministry
 *    - Calculates meeting status (scheduled/live/ended)
 *    - Retrieves host information
 * 
 * 2. AUTHENTICATION HANDLING
 *    - Detects if user is authenticated
 *    - Shows login/signup forms for unauthenticated users
 *    - Preserves meeting context during auth flow
 *    - Auto-redirects after successful authentication
 * 
 * 3. MEETING ACCESS CONTROL
 *    - Prevents joining expired/ended meetings
 *    - Shows appropriate UI for scheduled meetings
 *    - Enables join button only for live meetings
 *    - Displays meeting status with visual badges
 * 
 * 4. ERROR HANDLING
 *    - Invalid meeting IDs
 *    - Meeting not found
 *    - Expired meetings
 *    - Network failures
 *    - Database errors
 * 
 * 5. USER REDIRECTION
 *    - Authenticated users: Auto-join after 1 second
 *    - After auth: Redirects to Live Channels or Ministry with meeting context
 *    - Preserves meeting ID in navigation state
 *    - Seamless transition to meeting interface
 * 
 * WORKFLOW:
 * 
 * Unauthenticated User:
 * 1. User clicks shared meeting link
 * 2. Component loads and validates meeting
 * 3. Displays meeting info + login/signup forms
 * 4. User authenticates
 * 5. Auto-redirects to meeting
 * 6. Meeting opens automatically
 * 
 * Authenticated User:
 * 1. User clicks shared meeting link
 * 2. Component validates meeting and user
 * 3. Shows "Join Meeting Now" button
 * 4. User clicks join (or auto-joins after 1s)
 * 5. Redirects to appropriate interface
 * 6. Meeting opens automatically
 * 
 * PREVENTS:
 * - 404 errors on meeting links
 * - Unauthorized meeting access
 * - Joining expired meetings
 * - Malformed URL handling
 * - Environment mismatched links
 * 
 * INTEGRATIONS:
 * - LiveChannelInteractiveMeetings: Generates channel meeting links
 * - MinistryInteractiveMeetings: Generates ministry meeting links
 * - AppLayout: Receives meeting context for auto-opening
 * - AuthContext: Handles authentication state
 * - Supabase: Validates meetings and fetches data
 * 
 * ============================================================================
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '@rekindle/ui/card';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@rekindle/ui/tabs';
import { Skeleton } from '@rekindle/ui/skeleton';
import { supabase } from '@rekindle/supabase';
import { useAuth } from '@rekindle/features/AuthContext';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { toast } from '@rekindle/ui/use-toast';
import { formatMeetingTime, nextMeetingOccurrence } from '@rekindle/features/meetingTime';
import { isNativeApp, isDesktopApp } from '@rekindle/features/platform';
import { DEFAULT_APP_DOWNLOAD_LINKS, loadAppDownloadLinks, type AppDownloadLinks } from '@rekindle/features/appDownloadLinks';
import RegisterMeetingButton from './RegisterMeetingButton';
import { getRoomOccupancy } from '../roomOccupancy';
import {
  Loader2,
  Video,
  Calendar,
  Clock,
  Users,
  AlertCircle,
  CheckCircle,
  ArrowRight,
  Home,
  Lock,
  Mail,
  Eye,
  EyeOff,
  Shield,
  Sparkles
} from 'lucide-react';

// The visitor's device, for the "Didn't open?" download link (2026-11-21):
// each device gets its own store or installer instead of always Windows.
type VisitorOs = 'android' | 'ios' | 'mac' | 'windows' | 'other';
function visitorOs(): VisitorOs {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  if (/android/i.test(ua)) return 'android';
  // iPadOS reports itself as a Mac; touch support tells them apart.
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/macintosh|mac os x/i.test(ua)) return 'mac';
  if (/windows/i.test(ua)) return 'windows';
  return 'other';
}

interface MeetingData {
  id: string;
  title: string;
  description: string;
  scheduled_time: string | null;
  timezone?: string | null;
  access_level?: string;
  registration_enabled?: boolean;
  host_id?: string;
  duration_minutes: number;
  room_name: string;
  channel_id?: string;
  ministry_id?: string;
  host_name?: string;
  status: 'scheduled' | 'live' | 'ended';
  max_participants?: number;
  enable_chat: boolean;
  enable_recording: boolean;
  enable_screenshare: boolean;
  is_active: boolean;
  ended_at?: string | null;
  is_recurring?: boolean;
  recurrence_pattern?: unknown;
}

// While a meeting is still 'scheduled', re-run the same meeting query on this
// cadence so the page flips to "Join" by itself when the host starts early or
// the start time arrives — no manual refresh.
const WAITING_POLL_MS = 10000;

// "1d 3h", "2h 05m", "4m 09s", "45s" — compact countdown to the start time.
const formatCountdown = (ms: number): string => {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${pad(minutes)}m`;
  if (minutes > 0) return `${minutes}m ${pad(seconds)}s`;
  return `${seconds}s`;
};

const MeetingJoinPage: React.FC = () => {
  const { channelId, ministryId, meetingId } = useParams<{ 
    channelId?: string; 
    ministryId?: string; 
    meetingId: string;
  }>();
  const navigate = useNavigate();
  const location = useLocation();
  const { user, isLoading: authLoading, signIn, signUp } = useAuth();
  const { t } = useLanguage();

  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [meetingData, setMeetingData] = useState<MeetingData | null>(null);
  
  // Auth form state
  const [authTab, setAuthTab] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [authLoading2, setAuthLoading2] = useState(false);
  // Guest join state
  const [guestName, setGuestName] = useState('');
  // Set when the visitor signs in (or signs up and gets a session) from this
  // page — they asked to "Sign In & Join", so join as soon as the meeting is
  // live instead of making them press Join again.
  const [autoJoinPending, setAutoJoinPending] = useState(false);
  // The meeting's host, or a leader/admin of its ministry / owner of its
  // channel: can start or rejoin the meeting from the link at any time.
  const [canHost, setCanHost] = useState(false);
  // Ticks once a second while waiting, to drive the countdown.
  const [nowMs, setNowMs] = useState(() => Date.now());
  const mountedRef = useRef(true);
  const zeroRefetchDoneRef = useRef(false);

  const meetingType = channelId ? 'channel' : 'ministry';

  // "Open in App" handoff (Zoom-style click-to-launch) — offers the
  // installed desktop app as an alternative to the browser join flow below,
  // never a replacement for it. isNativeApp()/isDesktopApp() guard against
  // offering to open an app the visitor is already inside (a mobile-app
  // visitor, or the desktop shell's own loaded copy of this exact page —
  // without that second guard, clicking a meeting link *inside* the
  // Electron shell would try to re-launch its own protocol on itself).
  const [handoffDismissed, setHandoffDismissed] = useState(false);
  const [handoffFailed, setHandoffFailed] = useState(false);
  // Store/installer links from Platform Admin > Settings > App download
  // links (platform_settings), the same ones the landing page uses.
  const [downloadLinks, setDownloadLinks] = useState<AppDownloadLinks>(DEFAULT_APP_DOWNLOAD_LINKS);
  useEffect(() => {
    let cancelled = false;
    loadAppDownloadLinks().then((l) => { if (!cancelled) setDownloadLinks(l); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const handoffTimerRef = useRef<number | null>(null);

  // Which app can actually host this meeting — a ministry meeting only ever
  // runs inside the Ministry app's /ministries/:id/live, a channel meeting
  // only inside ReKindle's live-channels tab — so this follows meetingType
  // (what the meeting IS), not which web origin happens to be serving this
  // page right now. Reuses the same custom scheme already registered
  // (inert) for each app's mobile build, see AndroidManifest.xml in each
  // apps/* — rekindleministry:// / rekindle://.
  const desktopScheme = channelId ? 'rekindle' : 'rekindleministry';
  // Fixed arbitrary host token ("app") after the scheme so this parses
  // predictably as a WHATWG URL, then the exact same path+query as the real
  // web route — the desktop shell just does location.pathname+search on
  // whatever URL it receives, no translation table to keep in sync.
  const desktopHandoffUrl = `${desktopScheme}://app${location.pathname}${location.search}`;
  // The download for this visitor's device, for the app that hosts this
  // meeting (Ministry app for a ministry meeting, ReKindle BC for a channel).
  // Empty when the admin hasn't set one for that device: the link is hidden.
  const appDownload = (() => {
    const ministry = !channelId;
    switch (visitorOs()) {
      case 'android': return { url: ministry ? downloadLinks.ministryPlayStore : downloadLinks.consumerPlayStore, label: t('skeleton', 'getOnGooglePlay', 'get it on Google Play'), file: false };
      case 'ios': return { url: ministry ? downloadLinks.ministryAppStore : downloadLinks.consumerAppStore, label: t('skeleton', 'getOnAppStore', 'get it on the App Store'), file: false };
      case 'mac': {
        const url = ministry ? downloadLinks.ministryMac : downloadLinks.consumerMac;
        return { url, label: t('skeleton', 'downloadMac', 'download for Mac'), file: /\.(dmg|pkg|zip)(\?|$)/i.test(url) };
      }
      case 'windows': return { url: ministry ? downloadLinks.ministryWindows : downloadLinks.consumerWindows, label: t('skeleton', 'downloadWindows', 'download for Windows'), file: true };
      default: return { url: '', label: '', file: false };
    }
  })();

  // Timeout-based failure detection, not the older hidden-iframe probe
  // technique (progressively restricted by Chrome/Firefox, never reliable
  // in Safari). A real app launch backgrounds this tab — if we see that
  // happen before the timer fires, treat it as success and do nothing
  // further; if the timer wins, reveal a small "didn't open?" fallback line.
  const attemptDesktopHandoff = () => {
    setHandoffFailed(false);
    const cleanup = () => {
      if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
      handoffTimerRef.current = null;
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('blur', onHidden);
    };
    const onHidden = () => {
      if (document.hidden) cleanup();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('blur', onHidden);
    handoffTimerRef.current = window.setTimeout(() => {
      cleanup();
      setHandoffFailed(true);
    }, 1800);
  };

  useEffect(() => {
    return () => {
      if (handoffTimerRef.current !== null) window.clearTimeout(handoffTimerRef.current);
    };
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  // Fetch meeting data. `silent` is the background re-check while waiting for
  // a scheduled meeting: no skeleton, no error screen on a transient failure,
  // and the already-resolved host name is kept.
  const fetchMeetingData = useCallback(async (silent = false) => {
    if (!meetingId) return;

    if (!silent) {
      setLoading(true);
      setError(null);
    }

    try {
      // Use the correct table based on meeting type
      const tableName = channelId ? 'live_channel_video_meetings' : 'ministry_video_meetings';
      
      if (!silent) console.log('[Skeleton] Querying table:', tableName);

      // First, fetch the meeting by ID only
      const { data: meeting, error: meetingError } = await supabase
        .from(tableName)
        .select('*')
        .eq('id', meetingId)
        .maybeSingle();

      if (!silent) console.log('[Skeleton] Meeting query result:', { meeting, meetingError });

      if (meetingError) {
        console.error('Meeting fetch error:', meetingError);
        throw meetingError;
      }

      if (silent && !mountedRef.current) return;

      if (!meeting) {
        if (silent) return; // keep showing what we have; next poll retries
        // Deleted (or never existed): say so plainly.
        setError(t('skeleton', 'meetingLinkExpired', "This meeting link has expired or doesn't exist."));
        setLoading(false);
        return;
      }

      // Validate that meeting belongs to the specified channel/ministry
      if (channelId && meeting.channel_id !== channelId) {
        if (silent) return;
        setError(t('skeleton', 'meetingNotInChannel', 'Meeting does not belong to this channel'));
        setLoading(false);
        return;
      }

      if (ministryId && meeting.ministry_id !== ministryId) {
        if (silent) return;
        setError(t('skeleton', 'meetingNotInMinistry', 'Meeting does not belong to this ministry'));
        setLoading(false);
        return;
      }

      // Status, Zoom-style (2026-12-15): a meeting link never "ends".
      //  - live:      the host (or anyone, inside the scheduled window) has it
      //               running, or we're inside the scheduled window and it
      //               wasn't already ended during this occurrence.
      //  - scheduled: everything else — before the start, after the window,
      //               or after the host ended it. Visitors wait here (the page
      //               re-checks and joins them once the host starts it), and a
      //               host / ministry leader gets a Start button.
      //  - ended:     only a recurring series that has run past its end date.
      // Before this, any meeting past its window or with an ended_at (even one
      // from a quick early test start, or last week's overtime session that
      // was ended after the cron rolled the series forward) read as "Meeting
      // ended" and nobody, the host included, could start it from the link.
      const now = new Date();
      let seriesOver = false;
      // Recurring meeting: the link always points at the NEXT occurrence.
      if (meeting.is_recurring && meeting.scheduled_time && !meeting.is_active) {
        const next = nextMeetingOccurrence(meeting.scheduled_time, meeting.timezone, meeting.recurrence_pattern, meeting.duration_minutes, now.getTime());
        if (next) meeting.scheduled_time = next;
        else seriesOver = true;
      }
      const startTime = meeting.scheduled_time ? new Date(meeting.scheduled_time) : new Date();
      const endTime = new Date(startTime.getTime() + (meeting.duration_minutes || 60) * 60000);
      const endedThisOccurrence = !!meeting.ended_at && new Date(meeting.ended_at).getTime() >= startTime.getTime();

      let status: 'scheduled' | 'live' | 'ended' = 'scheduled';

      if (meeting.is_active) {
        status = 'live';
      } else if (seriesOver) {
        status = 'ended';
      } else if (now >= startTime && now <= endTime && !endedThisOccurrence) {
        status = 'live';
      }

      // "Live" must mean somebody is actually in the room (2026-12-17). Being
      // inside the scheduled window (or a stale is_active) used to send
      // visitors straight into an empty room before the host had started it;
      // the call screen then saw nobody there and told them "The host has
      // ended this meeting". Ask LiveKit: an empty room is still waiting for
      // its host. If LiveKit can't be reached, trust is_active alone.
      if (status === 'live') {
        const occupants = await getRoomOccupancy(meeting.room_name);
        if (occupants === 0 || (occupants === null && !meeting.is_active)) status = 'scheduled';
      }

      if (silent) {
        setMeetingData(prev => prev ? { ...meeting, status, host_name: prev.host_name } : prev);
        return;
      }

      // Fetch host name
      let hostName = t('skeleton', 'unknownHost', 'Unknown Host');
      if (channelId || meeting.channel_id) {
        const { data: channel } = await supabase
          .from('live_channels')
          .select('owner_name')
          .eq('id', channelId || meeting.channel_id)
          .maybeSingle();
        hostName = channel?.owner_name || t('skeleton', 'unknownHost', 'Unknown Host');
      } else if (ministryId || meeting.ministry_id) {
        // Resolve the canonical ministry name (ministry_groups) via a
        // security-definer RPC — ministry_groups itself is not anon-readable,
        // and the old direct read of the stale `ministries` mirror produced
        // "Unknown Host" for guests. See migration 0160.
        const { data: name } = await supabase
          .rpc('public_ministry_name', { p_id: ministryId || meeting.ministry_id });
        hostName = (typeof name === 'string' && name) ? name : t('skeleton', 'unknownHost', 'Unknown Host');
      }

      setMeetingData({
        ...meeting,
        status,
        host_name: hostName
      });

    } catch (err: any) {
      if (silent) {
        console.warn('[Skeleton] Background meeting re-check failed:', err?.message || err);
        return;
      }
      console.error('[Skeleton] Error fetching meeting:', err);
      console.error('[Skeleton] Error details:', {
        message: err.message,
        code: err.code,
        details: err.details,
        hint: err.hint
      });
      setError(
        t('skeleton', 'failedToLoadMeeting', 'Failed to load meeting: {error}').replace(
          '{error}',
          String(err.message || t('skeleton', 'unknownError', 'Unknown error'))
        )
      );
    } finally {
      if (!silent) setLoading(false);
    }
    // t is intentionally left out, as before — re-running the fetch on a
    // language switch isn't wanted.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [meetingId, channelId, ministryId]);

  useEffect(() => {
    if (!meetingId) {
      setError(t('skeleton', 'invalidMeetingLink', 'Invalid meeting link'));
      setLoading(false);
      return;
    }
    console.log('[Skeleton] Fetching meeting:', { meetingId, channelId, ministryId });
    void fetchMeetingData(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchMeetingData]);

  // Who may start the meeting from this link (Zoom: the host's click starts it).
  useEffect(() => {
    let cancelled = false;
    setCanHost(false);
    if (!user?.id || !meetingData) return;
    if (meetingData.host_id === user.id) { setCanHost(true); return; }
    const resolve = async () => {
      try {
        if (meetingData.channel_id || channelId) {
          const { data } = await supabase
            .from('live_channels')
            .select('owner_id')
            .eq('id', channelId || meetingData.channel_id)
            .maybeSingle();
          if (!cancelled && data?.owner_id === user.id) setCanHost(true);
          return;
        }
        const mId = ministryId || meetingData.ministry_id;
        if (!mId) return;
        const [{ data: group }, { data: member }] = await Promise.all([
          supabase.from('ministry_groups').select('owner_id, leader_id').eq('id', mId).maybeSingle(),
          supabase.from('ministry_group_members').select('role, is_leader').eq('ministry_id', mId).eq('user_id', user.id).maybeSingle(),
        ]);
        const leader =
          group?.owner_id === user.id ||
          group?.leader_id === user.id ||
          member?.role === 'owner' ||
          member?.role === 'leader' ||
          member?.role === 'admin' ||
          member?.is_leader === true;
        if (!cancelled && leader) setCanHost(true);
      } catch { /* not a leader as far as we can tell — they wait like anyone else */ }
    };
    void resolve();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, meetingData?.id, meetingData?.host_id, channelId, ministryId]);

  const isWaitingToStart = meetingData?.status === 'scheduled';
  const scheduledStartMs = meetingData?.scheduled_time ? new Date(meetingData.scheduled_time).getTime() : null;

  // Re-run the same meeting query while it hasn't started (skipped while the
  // tab is hidden; an immediate re-check runs when it becomes visible again).
  useEffect(() => {
    if (!isWaitingToStart) return;
    const id = window.setInterval(() => {
      if (!document.hidden) void fetchMeetingData(true);
    }, WAITING_POLL_MS);
    const onVisible = () => {
      if (!document.hidden) void fetchMeetingData(true);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [isWaitingToStart, fetchMeetingData]);

  // Countdown tick, only while waiting on a known start time.
  useEffect(() => {
    if (!isWaitingToStart || scheduledStartMs === null) return;
    zeroRefetchDoneRef.current = false;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isWaitingToStart, scheduledStartMs]);

  const msUntilStart = isWaitingToStart && scheduledStartMs !== null ? scheduledStartMs - nowMs : null;

  // When the countdown reaches zero, re-check right away instead of waiting
  // for the next poll (status is recomputed from the same start-time rule).
  useEffect(() => {
    if (msUntilStart === null || msUntilStart > 0 || zeroRefetchDoneRef.current) return;
    zeroRefetchDoneRef.current = true;
    void fetchMeetingData(true);
  }, [msUntilStart, fetchMeetingData]);

  // Handle login
  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) {
      toast({
        title: t('skeleton', 'error', 'Error'),
        description: t('skeleton', 'fillAllFields', 'Please fill in all fields'),
        variant: 'destructive'
      });
      return;
    }

    setAuthLoading2(true);
    try {
      const { error } = await signIn(email, password);
      if (error) throw error;
      setAutoJoinPending(true);

      toast({
        title: t('skeleton', 'welcomeBack', 'Welcome back!'),
        description: t('skeleton', 'nowSignedIn', 'You are now signed in')
      });
    } catch (error: any) {
      toast({
        title: t('skeleton', 'loginFailed', 'Login Failed'),
        description: error.message || t('skeleton', 'invalidCredentials', 'Invalid credentials'),
        variant: 'destructive'
      });
    } finally {
      setAuthLoading2(false);
    }
  };

  // Handle signup
  const handleSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password || !fullName) {
      toast({
        title: t('skeleton', 'error', 'Error'),
        description: t('skeleton', 'fillAllFields', 'Please fill in all fields'),
        variant: 'destructive'
      });
      return;
    }

    if (password.length < 6) {
      toast({
        title: t('skeleton', 'error', 'Error'),
        description: t('skeleton', 'passwordMinLength', 'Password must be at least 6 characters'),
        variant: 'destructive'
      });
      return;
    }

    setAuthLoading2(true);
    try {
      const { error } = await signUp(email, password, fullName);
      if (error) throw error;
      // Only auto-join when sign-up actually produced a session (with email
      // confirmation on there is none until the link is clicked).
      try {
        const { data } = await supabase.auth.getSession();
        if (data.session) setAutoJoinPending(true);
      } catch { /* no auto-join; the Join button still works */ }

      toast({
        title: t('skeleton', 'accountCreated', 'Account Created!'),
        description: t('skeleton', 'checkEmailVerify', 'Please check your email to verify your account')
      });
    } catch (error: any) {
      toast({
        title: t('skeleton', 'signupFailed', 'Signup Failed'),
        description: error.message || t('skeleton', 'couldNotCreateAccount', 'Could not create account'),
        variant: 'destructive'
      });
    } finally {
      setAuthLoading2(false);
    }
  };

  // Handle joining the meeting (works for both authenticated and guest users)
  const handleJoinMeeting = async (overrideGuestName?: string) => {
    if (!meetingData) return;

    // The host / a leader starts (or rejoins) it from the link whatever its
    // status, like Zoom. Everyone else waits for the host.
    if (!canHost && meetingData.status === 'ended') {
      toast({
        title: t('skeleton', 'meetingEnded', 'Meeting Ended'),
        description: t('skeleton', 'seriesHasEnded', 'This meeting series has ended'),
        variant: 'destructive'
      });
      return;
    }

    // For guests: require a name before joining
    if (!user) {
      const nameToUse = overrideGuestName || guestName.trim();
      if (!nameToUse) {
        toast({
          title: t('skeleton', 'nameRequired', 'Name Required'),
          description: t('skeleton', 'enterNameToJoin', 'Please enter your name to join'),
          variant: 'destructive'
        });
        return;
      }
      // Store guest name so meeting components can use it after navigation
      sessionStorage.setItem('guestDisplayName', nameToUse);
      if (!guestName.trim()) setGuestName(nameToUse);
    }

    if (!canHost && meetingData.status !== 'live') {
      // Waiting room: join them automatically as soon as the host starts it.
      setAutoJoinPending(true);
      return;
    }

    setJoining(true);

    try {
      if (channelId) {
        navigate(`/?tab=live-channels&channelId=${channelId}&meetingId=${meetingId}&autoJoin=true`);
      } else if (ministryId) {
        navigate(`/ministries/${ministryId}/live?meetingId=${meetingId}&autoJoin=true`);
      }

      toast({
        title: t('skeleton', 'openingMeeting', 'Opening Meeting'),
        description: t('skeleton', 'takingYouToRoom', 'Taking you to the meeting room...')
      });
    } catch (error: any) {
      console.error('Error joining meeting:', error);
      toast({
        title: t('skeleton', 'failedToJoin', 'Failed to Join'),
        description: error.message || t('skeleton', 'couldNotJoinMeeting', 'Could not join meeting'),
        variant: 'destructive'
      });
    } finally {
      setJoining(false);
    }
  };

  // Join automatically after signing in here, as soon as the meeting is live
  // (immediately if it already is; otherwise when the waiting poll sees it go
  // live). handleJoinMeeting keeps all its existing checks.
  useEffect(() => {
    if (!autoJoinPending || !meetingData) return;
    if (!user && !guestName.trim()) return;
    if (meetingData.status === 'ended') { setAutoJoinPending(false); return; }
    if (meetingData.status !== 'live') return;
    setAutoJoinPending(false);
    void handleJoinMeeting();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoJoinPending, user, meetingData?.status]);

  // A signed-in visitor who opens the link before the meeting is running is
  // in the waiting room: join them by themselves once it goes live.
  const waitingRoomArmedRef = useRef(false);
  useEffect(() => {
    if (waitingRoomArmedRef.current || !user || !meetingData) return;
    waitingRoomArmedRef.current = true;
    if (meetingData.status === 'scheduled') setAutoJoinPending(true);
  }, [user, meetingData]);

  // Loading state
  if (authLoading || loading) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-purple-900 via-indigo-900 to-slate-900 flex items-center justify-center">
        <Card className="w-full max-w-md">
          <CardContent className="p-8 text-center">
            <Skeleton className="h-16 w-16 rounded-full mx-auto mb-4" />
            <Skeleton className="h-6 w-48 mx-auto mb-2" />
            <Skeleton className="h-4 w-32 mx-auto mb-6" />
            <Skeleton className="h-12 w-full rounded-xl" />
          </CardContent>
        </Card>
      </div>
    );
  }

  // Error state
  if (error || !meetingData) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-purple-900 via-indigo-900 to-slate-900 flex items-center justify-center p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-red-600">
              <AlertCircle className="h-6 w-6" />
              {t('skeleton', 'meetingNotFound', 'Meeting Not Found')}
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <p className="text-muted-foreground">
              {error || t('skeleton', 'linkInvalidOrExpired', 'This meeting link is invalid or has expired.')}
            </p>
            <div className="flex flex-col gap-2">
              <Button 
                onClick={() => navigate('/')}
                className="w-full bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl"
              >
                <Home className="h-4 w-4 mr-2" />
                {t('skeleton', 'goToHome', 'Go to Home')}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  // App-handoff banner — computed once, rendered identically in both the
  // guest and signed-in branches below. Only offered once the meeting is
  // actually live (nothing to hand off to before then) and never to a
  // visitor who's already inside a native/desktop app.
  const showAppHandoffBanner = meetingData.status === 'live' && !isNativeApp() && !isDesktopApp() && !handoffDismissed;
  const appHandoffBanner = showAppHandoffBanner && (
    <div className="rounded-lg border border-purple-200 dark:border-purple-800 bg-purple-50 dark:bg-purple-900/20 p-3 space-y-2">
      <p className="text-xs text-muted-foreground text-center">
        {t('skeleton', 'noAppInstalledPrefix', "If you don't have the ReKindle app installed, please click")}{' '}
        <span className="font-bold text-foreground">{t('skeleton', 'continueInBrowser', 'Continue in Browser')}</span>
      </p>
      <div className="flex gap-2">
        {/* A real <a href> with a genuine click, not a scripted
            window.location assignment — the most broadly-compatible way to
            trigger a custom-scheme handoff across Chrome/Edge/Firefox/Safari,
            and lets the browser's own "Open X app?" confirmation do its job. */}
        <a
          href={desktopHandoffUrl}
          onClick={attemptDesktopHandoff}
          className="flex-1 inline-flex items-center justify-center h-9 rounded-md bg-purple-600 text-white text-sm font-medium hover:bg-purple-700 transition-colors"
        >
          {t('skeleton', 'openInApp', 'Open in App')}
        </a>
        <Button type="button" variant="ghost" size="sm" className="flex-1 font-bold" onClick={() => setHandoffDismissed(true)}>
          {t('skeleton', 'continueInBrowser', 'Continue in Browser')}
        </Button>
      </div>
      {handoffFailed && (
        <p className="text-xs text-muted-foreground text-center">
          {t('skeleton', 'didntOpen', "Didn't open?")}{' '}
          <a href={desktopHandoffUrl} onClick={attemptDesktopHandoff} className="underline">
            {t('skeleton', 'tryAgain', 'Try again')}
          </a>
          {' · '}
          <button type="button" onClick={() => setHandoffDismissed(true)} className="underline">
            {t('skeleton', 'continueInBrowserLower', 'continue in browser')}
          </button>
          {/* "Didn't open?" most often means the app isn't installed at all,
              not that the handoff glitched — offer the actual install for
              this device (Play Store, App Store, Mac or Windows), from the
              admin-editable download links; hidden when none is set. */}
          {appDownload.url && (
            <>
              {' · '}
              {t('skeleton', 'dontHaveApp', "don't have the app?")}{' '}
              <a
                href={appDownload.url}
                {...(appDownload.file ? { download: '' } : { target: '_blank', rel: 'noopener noreferrer' })}
                className="underline"
              >
                {appDownload.label}
              </a>
            </>
          )}
        </p>
      )}
    </div>
  );

  // Countdown + "this page updates itself" note for a scheduled meeting.
  const waitingStatus = meetingData.status === 'scheduled' && (
    <div className="space-y-1" aria-live="polite">
      {msUntilStart !== null && msUntilStart > 0 && (
        <p className="text-2xl font-semibold tabular-nums text-blue-700 dark:text-blue-300">
          {t('skeleton', 'startsIn', 'Starts in {time}').replace('{time}', formatCountdown(msUntilStart))}
        </p>
      )}
      {(msUntilStart === null || msUntilStart <= 0) && (
        <p className="text-sm font-medium text-blue-700 dark:text-blue-300 inline-flex items-center gap-1.5">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('skeleton', 'meetingNotStartedWaiting', "This meeting hasn't started yet. Waiting for the host to start it…")}
        </p>
      )}
      <p className="text-xs text-muted-foreground">
        {autoJoinPending
          ? (user
            ? t('skeleton', 'autoJoinWhenLive', "You're signed in — we'll join you automatically when it starts.")
            : t('skeleton', 'guestAutoJoinWhenLive', "We'll join you automatically when the host starts it."))
          : t('skeleton', 'pageUpdatesItself', 'Keep this page open — it updates by itself when the meeting starts.')}
      </p>
    </div>
  );

  // Host / leader: start (or rejoin) from the link at any time.
  const hostStartButton = (
    <Button
      onClick={() => handleJoinMeeting()}
      className="w-full h-12 bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl"
      disabled={joining}
    >
      {joining ? <Loader2 className="h-5 w-5 animate-spin mr-2" /> : <Video className="h-5 w-5 mr-2" />}
      {t('skeleton', 'startMeeting', 'Start Meeting')}
    </Button>
  );

  // Not authenticated - show guest join + optional sign-in
  if (!user) {
    return (
      <div className="min-h-screen bg-gradient-to-br from-purple-900 via-indigo-900 to-slate-900 flex items-center justify-center p-4">
        <div className="w-full max-w-md">
          <Card className="overflow-hidden">
            {/* Meeting Header */}
            <div className="bg-gradient-to-r from-purple-600 to-indigo-600 p-6 text-white">
              <div className="flex items-center gap-2 mb-2">
                <Video className="h-6 w-6" />
                <span className={`text-xs px-2 py-1 rounded-full ${
                  meetingData.status === 'live' ? 'bg-red-500 animate-pulse' :
                  meetingData.status === 'scheduled' ? 'bg-blue-500' : 'bg-gray-500'
                }`}>
                  {meetingData.status === 'live' ? t('skeleton', 'liveNow', 'LIVE NOW') :
                   meetingData.status === 'scheduled' ? t('skeleton', 'upcoming', 'UPCOMING') : t('skeleton', 'endedBadge', 'ENDED')}
                </span>
              </div>
              <h2 className="text-2xl font-bold mb-1">{meetingData.title}</h2>
              <p className="text-purple-100">{meetingData.description}</p>
            </div>

            <CardContent className="p-6 space-y-5">
              {/* Meeting Info */}
              <div className="space-y-2 p-4 bg-purple-50 dark:bg-purple-900/20 rounded-lg">
                <div className="flex items-center gap-2 text-sm">
                  <Users className="h-4 w-4 text-purple-600" />
                  <span className="font-medium">{t('skeleton', 'hostedBy', 'Hosted by {name}').replace('{name}', String(meetingData.host_name))}</span>
                </div>
                <div className="flex items-center gap-2 text-sm">
                  <Clock className="h-4 w-4 text-purple-600" />
                  <span>
                    {meetingData.scheduled_time
                      ? new Date(meetingData.scheduled_time).toLocaleTimeString()
                      : t('skeleton', 'startTimeTbd', 'Start time TBD')}
                    {' '}{t('skeleton', 'durationMin', '({minutes} min)').replace('{minutes}', String(meetingData.duration_minutes))}
                  </span>
                </div>
              </div>

              {appHandoffBanner}

              {/* Guest Join Section — also shown while waiting for the host
                  (Zoom-style waiting room: they're joined automatically). */}
              {meetingData.status !== 'ended' && (
                <div className="space-y-3">
                  <h3 className="font-semibold text-center">{t('skeleton', 'joinAsGuest', 'Join as Guest')}</h3>
                  <p className="text-sm text-muted-foreground text-center">
                    {t('skeleton', 'enterNameNoAccount', 'Enter your name to join — no account needed')}
                  </p>
                  <Input
                    type="text"
                    placeholder={t('skeleton', 'yourNamePlaceholder', 'Your name (e.g. John Smith)')}
                    value={guestName}
                    onChange={(e) => setGuestName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') handleJoinMeeting(); }}
                    autoFocus
                    className="border-2 border-purple-300 focus-visible:border-purple-500 dark:border-purple-700"
                  />
                  <Button
                    onClick={() => handleJoinMeeting()}
                    className="w-full h-12 bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl"
                    disabled={joining || !guestName.trim() || (autoJoinPending && meetingData.status !== 'live')}
                  >
                    {joining || (autoJoinPending && meetingData.status !== 'live') ? (
                      <Loader2 className="h-5 w-5 animate-spin mr-2" />
                    ) : (
                      <Video className="h-5 w-5 mr-2" />
                    )}
                    {meetingData.status === 'live'
                      ? t('skeleton', 'joinMeetingNow', 'Join Meeting Now')
                      : autoJoinPending
                        ? t('skeleton', 'waitingForHostShort', 'Waiting for the host…')
                        : t('skeleton', 'joinWhenHostStarts', 'Join — wait for the host')}
                  </Button>
                </div>
              )}

              {meetingData.status === 'scheduled' && (
                <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-center space-y-3">
                  <Clock className="h-8 w-8 text-blue-600 mx-auto" />
                  <p className="font-medium">{t('skeleton', 'meetingScheduled', 'Meeting Scheduled')}</p>
                  <p className="text-sm text-muted-foreground">
                    {meetingData.scheduled_time && new Date(meetingData.scheduled_time).getTime() > nowMs
                      ? t('skeleton', 'startsAt', 'Starts at {time}').replace('{time}', formatMeetingTime(meetingData.scheduled_time, meetingData.timezone))
                      : t('skeleton', 'waitingForHostToStartLink', 'The meeting will open as soon as the host starts it.')}
                  </p>
                  {waitingStatus}
                  {meetingData.registration_enabled && (
                    <>
                      <div className="flex justify-center">
                        <RegisterMeetingButton
                          meetingId={meetingData.id}
                          meetingKind={meetingType}
                          meetingTitle={meetingData.title}
                          isHost={!!user && user.id === meetingData.host_id}
                          allowGuests={meetingData.access_level === 'public'}
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t('skeleton', 'registerJoinLater', "Register to get a reminder with the join link. When it's time, open this same link to join.")}
                      </p>
                    </>
                  )}
                </div>
              )}

              {meetingData.status === 'ended' && (
                <div className="p-4 bg-gray-50 dark:bg-gray-900/20 rounded-lg text-center">
                  <AlertCircle className="h-8 w-8 text-gray-600 mx-auto mb-2" />
                  <p className="font-medium">{t('skeleton', 'meetingEnded', 'Meeting Ended')}</p>
                </div>
              )}

              {/* Divider */}
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <span className="w-full border-t" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-white dark:bg-gray-950 px-2 text-muted-foreground">
                    {t('skeleton', 'orSignInFullAccess', 'or sign in for full access')}
                  </span>
                </div>
              </div>

              {/* Auth Tabs */}
              <Tabs value={authTab} onValueChange={(v) => setAuthTab(v as 'login' | 'signup')}>
                <TabsList className="grid w-full grid-cols-2 mb-4">
                  <TabsTrigger value="login">{t('skeleton', 'signIn', 'Sign In')}</TabsTrigger>
                  <TabsTrigger value="signup">{t('skeleton', 'createAccount', 'Create Account')}</TabsTrigger>
                </TabsList>

                <TabsContent value="login">
                  <form onSubmit={handleLogin} className="space-y-3">
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        type="email"
                        placeholder={t('skeleton', 'emailAddress', 'Email address')}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="pl-10"
                      />
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        type={showPassword ? 'text' : 'password'}
                        placeholder={t('skeleton', 'password', 'Password')}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="pl-10 pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <Button
                      type="submit"
                      className="w-full bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl"
                      disabled={authLoading2}
                    >
                      {authLoading2 ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <ArrowRight className="h-4 w-4 mr-2" />}
                      {t('skeleton', 'signInAndJoin', 'Sign In & Join Meeting')}
                    </Button>
                  </form>
                </TabsContent>

                <TabsContent value="signup">
                  <form onSubmit={handleSignup} className="space-y-3">
                    <Input
                      type="text"
                      placeholder={t('skeleton', 'fullName', 'Full name')}
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                    />
                    <div className="relative">
                      <Mail className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        type="email"
                        placeholder={t('skeleton', 'emailAddress', 'Email address')}
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="pl-10"
                      />
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                      <Input
                        type={showPassword ? 'text' : 'password'}
                        placeholder={t('skeleton', 'passwordMin6', 'Password (min 6 characters)')}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        className="pl-10 pr-10"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(!showPassword)}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                      >
                        {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                      </button>
                    </div>
                    <Button
                      type="submit"
                      className="w-full bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl"
                      disabled={authLoading2}
                    >
                      {authLoading2 ? <Loader2 className="h-4 w-4 animate-spin mr-2" /> : <Shield className="h-4 w-4 mr-2" />}
                      {t('skeleton', 'createAccountAndJoin', 'Create Account & Join')}
                    </Button>
                  </form>
                </TabsContent>
              </Tabs>

              <div className="text-center">
                <Button variant="ghost" size="sm" onClick={() => navigate('/')}>
                  <Home className="h-4 w-4 mr-2" />
                  {t('skeleton', 'goToHome', 'Go to Home')}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>
    );
  }

  // User authenticated - show join button
  return (
    <div className="min-h-screen bg-gradient-to-br from-purple-900 via-indigo-900 to-slate-900 flex items-center justify-center p-4">
      <Card className="w-full max-w-md overflow-hidden">
        {/* Meeting Header */}
        <div className="bg-gradient-to-r from-purple-600 to-indigo-600 p-6 text-white">
          <div className="flex items-center gap-2 mb-2">
            <Video className="h-6 w-6" />
            <span className={`text-xs px-2 py-1 rounded-full ${
              meetingData.status === 'live' ? 'bg-red-500 animate-pulse' : 
              meetingData.status === 'scheduled' ? 'bg-blue-500' : 'bg-gray-500'
            }`}>
              {meetingData.status === 'live' ? t('skeleton', 'liveNow', 'LIVE NOW') :
               meetingData.status === 'scheduled' ? t('skeleton', 'upcoming', 'UPCOMING') : t('skeleton', 'endedBadge', 'ENDED')}
            </span>
          </div>
          <h2 className="text-2xl font-bold mb-1">{meetingData.title}</h2>
          <p className="text-purple-100">{meetingData.description}</p>
        </div>

        <CardContent className="p-6 space-y-6">
          {/* Meeting Info */}
          <div className="space-y-3">
            <div className="flex items-center gap-3 text-sm">
              <div className="w-10 h-10 rounded-full bg-purple-100 dark:bg-purple-900/30 flex items-center justify-center">
                <Video className="h-5 w-5 text-purple-600" />
              </div>
              <div>
                <p className="font-medium">{t('skeleton', 'hostedBy', 'Hosted by {name}').replace('{name}', String(meetingData.host_name))}</p>
                <div className="text-muted-foreground flex items-center gap-2">
                  <Calendar className="h-3 w-3" />
                  {meetingData.scheduled_time ? new Date(meetingData.scheduled_time).toLocaleDateString() : t('skeleton', 'notScheduled', 'Not scheduled')}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Clock className="h-4 w-4" />
              <span>
                {meetingData.scheduled_time ? new Date(meetingData.scheduled_time).toLocaleTimeString() : t('skeleton', 'startTimeTbd', 'Start time TBD')}
                {' '}{t('skeleton', 'durationMinutes', '({minutes} minutes)').replace('{minutes}', String(meetingData.duration_minutes))}
              </span>
            </div>
          </div>

          {appHandoffBanner}

          {/* Action Buttons */}
          <div className="space-y-3">
            {meetingData.status === 'live' && (
              <Button
                onClick={handleJoinMeeting}
                className="w-full h-14 bg-gradient-to-br from-purple-600 to-indigo-700 text-white shadow-sm transition-transform hover:scale-105 hover:text-white rounded-xl"
                disabled={joining}
              >
                {joining ? (
                  <Loader2 className="h-5 w-5 animate-spin mr-2" />
                ) : (
                  <Video className="h-5 w-5 mr-2" />
                )}
                {t('skeleton', 'joinMeetingNow', 'Join Meeting Now')}
              </Button>
            )}

            {meetingData.status === 'scheduled' && (
              <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-center space-y-3">
                <Clock className="h-8 w-8 text-blue-600 mx-auto" />
                <p className="font-medium">{t('skeleton', 'meetingScheduled', 'Meeting Scheduled')}</p>
                <p className="text-sm text-muted-foreground">
                  {meetingData.scheduled_time && new Date(meetingData.scheduled_time).getTime() > nowMs
                    ? t('skeleton', 'willStartAt', 'This meeting will start at {time}').replace('{time}', formatMeetingTime(meetingData.scheduled_time, meetingData.timezone))
                    : canHost
                      ? t('skeleton', 'hostCanStartNow', 'You can start the meeting now.')
                      : t('skeleton', 'waitingForHostToStartLink', 'The meeting will open as soon as the host starts it.')}
                </p>
                {canHost ? hostStartButton : waitingStatus}
                {meetingData.registration_enabled && (
                  <>
                    <div className="flex justify-center">
                      <RegisterMeetingButton
                        meetingId={meetingData.id}
                        meetingKind={meetingType}
                        meetingTitle={meetingData.title}
                        isHost={!!user && user.id === meetingData.host_id}
                        allowGuests={meetingData.access_level === 'public'}
                      />
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {t('skeleton', 'registerJoinLater', "Register to get a reminder with the join link. When it's time, open this same link to join.")}
                    </p>
                  </>
                )}
              </div>
            )}

            {meetingData.status === 'ended' && (
              <div className="p-4 bg-gray-50 dark:bg-gray-900/20 rounded-lg text-center space-y-3">
                <AlertCircle className="h-8 w-8 text-gray-600 mx-auto mb-2" />
                <p className="font-medium">{t('skeleton', 'meetingEnded', 'Meeting Ended')}</p>
                <p className="text-sm text-muted-foreground mt-1">
                  {t('skeleton', 'seriesHasEnded', 'This meeting series has ended')}
                </p>
                {canHost && hostStartButton}
              </div>
            )}
          </div>

          {/* Success indicator */}
          {meetingData.status === 'live' && (
            <div className="flex items-center justify-center gap-2 text-sm text-green-600 dark:text-green-400">
              <CheckCircle className="h-4 w-4" />
              <span>{t('skeleton', 'readyToJoin', 'Ready to join')}</span>
            </div>
          )}

          {/* Back to home */}
          <Button 
            variant="ghost" 
            className="w-full"
            onClick={() => navigate('/')}
          >
            <Home className="h-4 w-4 mr-2" />
            {t('skeleton', 'goToHome', 'Go to Home')}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
};

export default MeetingJoinPage;
export { MeetingJoinPage };