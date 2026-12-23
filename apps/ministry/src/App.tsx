import { lazy, Suspense, useEffect, useState } from 'react';
import { toast } from '@rekindle/ui/use-toast';
import { BrowserRouter, Routes, Route, Navigate, Outlet, Link, useNavigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from '@rekindle/features/AuthContext';
import { ModerationProvider } from '@rekindle/features/ModerationContext';
import { LanguageProvider } from '@rekindle/features/LanguageContext';
import { BrowserTranslationTip } from '@rekindle/features/components/BrowserTranslationTip';
import { CurrentMinistryProvider, useCurrentMinistry } from '@rekindle/features/CurrentMinistryContext';
import { useMinistryBranding } from '@rekindle/features/ministryBranding';
import { canShowPurchaseUI, nativePlatform } from '@rekindle/features/platform';
import { useNotifications } from '@rekindle/features/useNotifications';
import { NotificationFeed } from '@rekindle/features/components/NotificationFeed';
import { MinistrySwitcher } from '@rekindle/features/components/MinistrySwitcher';
import MinistriesHub from '@rekindle/ministry/components/MinistriesHub';
import MinistryJoinLanding from '@rekindle/ministry/components/MinistryJoinLanding';
import MinistryKiosk from '@rekindle/ministry/components/MinistryKiosk';
import GiftAidDeclarationPage from '@rekindle/ministry/components/GiftAidDeclarationPage';
import MemberMinistryProfile from '@rekindle/ministry/components/MemberMinistryProfile';
import CreateMinistryWizard from '@rekindle/ministry/components/CreateMinistryWizard';
import CreateMeetingsSpace, { wantsMeetingsSignup, setMeetingsSignup } from '@rekindle/ministry/components/CreateMeetingsSpace';
import ChooseWorkspaceType from '@rekindle/ministry/components/ChooseWorkspaceType';
import CustomDomainSettings from '@rekindle/ministry/components/CustomDomainSettings';
import BillingSettings from '@rekindle/ministry/components/BillingSettings';
import MemberAccountSettings from '@rekindle/ministry/components/MemberAccountSettings';
import RekindleTutorialPage from '@rekindle/features/components/RekindleTutorialPage';
import FaqPage from '@rekindle/features/components/FaqPage';
import TestimonialSubmitPage from '@rekindle/features/components/TestimonialSubmitPage';
import PrivacyPolicyPage from '@rekindle/features/components/PrivacyPolicyPage';
import TermsOfServicePage from '@rekindle/features/components/TermsOfServicePage';
import UnsubscribePage from '@rekindle/features/components/UnsubscribePage';
import { setDeepLink, DEEP_LINK_TAB } from '@rekindle/features/deepLink';
import { ScrollToTopButton } from '@rekindle/features/components/ScrollToTopButton';
import { HelpAssistant } from '@rekindle/features/components/HelpAssistant';
import { OnboardingTips, MINISTRY_LEADER_TIPS, MINISTRY_MEMBER_TIPS } from '@rekindle/features/components/OnboardingTips';
import { User, CreditCard, LogOut, ArrowLeft, Home, Bell, HelpCircle } from 'lucide-react';
import { ThemeProvider } from '@rekindle/ui/theme-provider';
import { Toaster } from '@rekindle/ui/toaster';
import { ConfirmDialogHost } from '@rekindle/ui/confirm-dialog';
import { ChannelWatchPage } from '@rekindle/live/components/ChannelWatchPage';
import { MeetingJoinPage } from '@rekindle/live/components/MeetingJoinPage';
import { ListenPage } from '@rekindle/live/components/ListenPage';
import { MeetingCodeRedirect } from '@rekindle/live/components/MeetingCodeRedirect';
import { WebinarCodeRedirect } from '@rekindle/live/webinar/WebinarCodeRedirect';
import { WebinarJoinPage } from '@rekindle/live/webinar/WebinarJoinPage';
import { WebinarSpeakerInvitePage } from '@rekindle/live/webinar/WebinarSpeakerInvitePage';
import { TranslationDisplayPage } from '@rekindle/live/components/TranslationDisplayPage';
import { ObsCaptionOverlay } from '@rekindle/live/components/ObsCaptionOverlay';
import { TranslationDisplayLanding } from '@rekindle/live/components/TranslationDisplayLanding';
import { SpeakerPage } from '@rekindle/live/components/SpeakerPage';
import { BilingualConversationJoinPage } from '@rekindle/live/components/BilingualConversationJoinPage';
import { ActiveCallProvider } from '@rekindle/live/ActiveCallContext';
import { GlobalAudioProvider } from '@rekindle/features/GlobalAudioContext';
import { ActiveCallHost } from '@rekindle/live/components/ActiveCallHost';
import MinistryLiveWrapper from '@rekindle/ministry/components/MinistryLiveWrapper';
import LandingPage from '@rekindle/features/components/LandingPage';
import { CanonicalLink } from '@rekindle/features/components/CanonicalLink';
import { registerPush } from '@rekindle/features/usePushNotifications';
import { ErrorBoundary } from '@rekindle/features/components/ErrorBoundary';
import AuthScreen from './screens/AuthScreen';

// Public preview for a shared ministry devotional (signed-out visitors only).
const SharedContentPreview = lazy(() => import('@rekindle/features/components/SharedContentPreview'));
const ForChurchesPage = lazy(() => import('@rekindle/features/components/ForChurchesPage'));
const MeetingsLandingPage = lazy(() => import('@rekindle/ministry/components/MeetingsLandingPage'));

// Phase 2/3/6 — standalone Ministry app: shared providers + routing. Public join/kiosk
// entry, an auth gate, self-onboarding for members with no ministry, and an authed
// area (current-ministry context) hosting the hub + ministry settings.

// Signed-out visitors on "/" get a dark first paint (public/boot.js) because
// the landing page they're about to see is dark.
const darkBoot = () => document.documentElement.classList.contains('rk-dark-boot');
const endDarkBoot = () => document.documentElement.classList.remove('rk-dark-boot');

function LoadingScreen() {
  // "Loading…" only if loading actually takes a while: on a normal visit
  // this screen lasts ~100ms, and flashing text for that long read as a
  // flicker (2026-10-10).
  const [showText, setShowText] = useState(false);
  useEffect(() => {
    const id = setTimeout(() => setShowText(true), 400);
    return () => clearTimeout(id);
  }, []);
  if (darkBoot()) return <div className="min-h-screen" />;
  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center">
      {showText && <p className="text-sm text-muted-foreground animate-pulse">Loading…</p>}
    </div>
  );
}

function BrandedHeader() {
  const { name, logoUrl, whiteLabel } = useMinistryBranding();
  const { currentMinistry } = useCurrentMinistry();
  const { profile, signOut } = useAuth();
  const location = useLocation();
  const notif = useNotifications();
  const [showNotifications, setShowNotifications] = useState(false);
  // Billing & Domain are leader/admin concerns; regular members see only Account.
  const canManage = !!(currentMinistry?.isLeader || currentMinistry?.isOwner || currentMinistry?.role === 'admin');
  // Native builds ship with no purchase surfaces (Phase 0 — Apple 3.1.1).
  const showBilling = canManage && canShowPurchaseUI();
  const firstName = (profile?.full_name || '').trim().split(' ')[0];
  const iconBtn = 'flex h-9 w-9 items-center justify-center rounded-xl text-white shadow-sm transition-transform hover:scale-105';
  return (
    <header className="flex h-14 items-center gap-3 border-b px-3 sm:px-4">
      {location.pathname !== '/' && location.pathname !== '/home' && (
        <Link to="/" aria-label="All Ministries" title="All Ministries"
          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground shrink-0">
          <ArrowLeft className="h-4 w-4" />
          <span className="hidden sm:inline">All Ministries</span>
        </Link>
      )}
      {logoUrl ? <img src={logoUrl} alt="" className="h-8 w-8 rounded object-cover" /> : null}
      <Link to="/" className="font-semibold truncate hover:opacity-80">{name ?? 'Ministry'}</Link>
      {!whiteLabel && <span className="text-xs text-muted-foreground hidden sm:inline">· ReKindle</span>}
      <div className="ml-auto flex items-center gap-2">
        {firstName && <span className="hidden md:inline text-sm text-muted-foreground mr-1">Welcome back, {firstName}</span>}
        <Link to="/home" aria-label="Ministry Home" title="Ministry Home" className={`${iconBtn} bg-gradient-to-br from-fuchsia-500 to-pink-600`}>
          <Home className="h-4 w-4" />
        </Link>
        <div className="relative">
          <button
            onClick={() => setShowNotifications((v) => !v)}
            aria-label="Notifications"
            title="Notifications"
            className={`${iconBtn} bg-gradient-to-br from-amber-400 to-orange-500`}
          >
            <Bell className="h-4 w-4" />
          </button>
          {notif.unreadCount > 0 && (
            <span
              className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 flex items-center justify-center rounded-full bg-red-600 text-white text-[11px] font-bold leading-none shadow ring-2 ring-white pointer-events-none"
              aria-label={`${notif.unreadCount} unread`}
            >
              {notif.unreadCount > 99 ? '99+' : notif.unreadCount}
            </span>
          )}
          <NotificationFeed
            open={showNotifications}
            onClose={() => setShowNotifications(false)}
            notifications={notif.notifications}
            unreadCount={notif.unreadCount}
            loading={notif.loading}
            markRead={notif.markRead}
            markAllRead={notif.markAllRead}
            dismiss={notif.dismiss}
            topOffsetClassName="top-14"
          />
        </div>
        <Link to="/help" aria-label="Help & support" title="Help & support" className={`${iconBtn} bg-gradient-to-br from-emerald-500 to-teal-600`}>
          <HelpCircle className="h-4 w-4" />
        </Link>
        <Link to="/settings/account" aria-label="Account" title="Account" className={`${iconBtn} bg-gradient-to-br from-indigo-500 to-purple-600`}>
          <User className="h-4 w-4" />
        </Link>
        {showBilling && (
          <Link to="/settings/billing" aria-label="Billing" title="Billing" className={`${iconBtn} bg-gradient-to-br from-sky-500 to-blue-600`}>
            <CreditCard className="h-4 w-4" />
          </Link>
        )}
        {/* No Custom domain shortcut: custom domains are set up through support,
            not self-serve. /settings/domain stays routed for support-led setups. */}
        <button onClick={() => void signOut()} aria-label="Sign out" title="Sign out" className={`${iconBtn} bg-gradient-to-br from-rose-500 to-red-600`}>
          <LogOut className="h-4 w-4" />
        </button>
        <MinistrySwitcher />
      </div>
    </header>
  );
}

// Inside CurrentMinistryProvider: members with no ministry self-onboard; everyone else
// gets the branded shell with the child route rendered in <Outlet/>.
function AuthedShell() {
  const { user } = useAuth();
  const { ministries, loading, currentMinistry } = useCurrentMinistry();
  const { name } = useMinistryBranding();
  const navigate = useNavigate();
  // Signed up from /meetings (ReKindle Meetings): name a meeting space
  // instead of creating a full ministry. Someone who already belongs to a
  // ministry gets the same step, with "Not now".
  const [meetingsSignup, setMeetingsSignupState] = useState(wantsMeetingsSignup);
  // First step for someone with no ministry: full app or just meetings.
  const [pickedMinistry, setPickedMinistry] = useState(false);

  useEffect(() => {
    if (user?.id) {
      registerPush('user', 'com.rekindle.ministry').catch(console.error);
    }
  }, [user?.id]);
  if (loading) return <LoadingScreen />;
  const leadsMeetingsSpace = ministries.some((m) => m.workspaceType === 'meetings' && (m.isOwner || m.isLeader));
  if (meetingsSignup && !leadsMeetingsSpace) {
    return <CreateMeetingsSpace onCancel={() => setMeetingsSignupState(false)} />;
  }
  if (ministries.length === 0 && !pickedMinistry) {
    return (
      <ChooseWorkspaceType
        onMinistry={() => setPickedMinistry(true)}
        onMeetings={() => { setMeetingsSignup(true); setMeetingsSignupState(true); }}
      />
    );
  }
  if (ministries.length === 0) return <CreateMinistryWizard onChooseMeetings={() => setMeetingsSignupState(true)} />;
  const meetingsWorkspace = currentMinistry?.workspaceType === 'meetings';
  // Members and leaders both get onboarding, but different sets: leaders get the
  // devotional-SOURCE tip (they choose it); members don't (their leader sets it).
  const isLeader = !!(currentMinistry?.isLeader || currentMinistry?.isOwner || currentMinistry?.role === 'admin');
  return (
    <div className="min-h-screen bg-background text-foreground">
      <BrandedHeader />
      <main>
        <Outlet />
      </main>
      <ScrollToTopButton />
      <HelpAssistant app="ministry" />
      {/* One-time welcome tips, titled with the ministry's own name. Not for a
          ReKindle Meetings space: they're about setting up a ministry. */}
      {!meetingsWorkspace && (
        <OnboardingTips
          title={`Welcome to ${name ?? 'your ministry'}`}
          subtitle={isLeader ? 'A few things to help you set up your ministry.' : 'A few things to help you get started.'}
          tips={isLeader ? MINISTRY_LEADER_TIPS : MINISTRY_MEMBER_TIPS}
          storageKey={isLeader ? 'rekindle_ministry_leader_tips_v1' : 'rekindle_ministry_member_tips_v1'}
          primaryAction={null}
        />
      )}
    </div>
  );
}

// Layout route: gates auth, then provides the current-ministry context to its children.
// The root path is special-cased for logged-out visitors: rather than bouncing
// straight to /auth, it shows the shared marketing landing page (same one the
// consumer app uses) — rekindlebc.com and app.rekindlebc.com present the same
// front door. Other authed paths (settings/*) still redirect to /auth as before.
function AuthedArea() {
  const { user, loading, initialized } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  // The iOS app opens on sign-in like any other iPhone app; the marketing
  // landing page is for the web (and the Android app).
  const landingAtRoot = nativePlatform() !== 'ios';
  // The dark first paint is only for the landing page.
  const showingLanding = !loading && initialized && !user && location.pathname === '/' && landingAtRoot;
  useEffect(() => {
    if (!loading && initialized && !showingLanding) endDarkBoot();
  }, [loading, initialized, showingLanding]);
  if (loading || !initialized) return <LoadingScreen />;
  if (!user) {
    if (location.pathname === '/' && landingAtRoot) {
      return (
        <LandingPage
          appContext="ministry"
          onSignIn={() => navigate('/auth')}
          onSignUp={() => navigate('/auth', { state: { mode: 'signup' } })}
        />
      );
    }
    // A shared ministry devotional gets the same public preview the consumer
    // app shows, with the choice to join the ministry or just read it on
    // Rekindle. SharedContentDeepLinkHandler has already saved the link, so
    // signing in from here still opens the devotional.
    if (location.pathname.startsWith('/ministry-devotional/')) {
      return (
        <Suspense fallback={<LoadingScreen />}>
          <SharedContentPreview
            appContext="ministry"
            onSignIn={() => navigate('/auth')}
            onSignUp={() => navigate('/auth', { state: { mode: 'signup' } })}
          />
        </Suspense>
      );
    }
    return <Navigate to="/auth" replace />;
  }
  return (
    <CurrentMinistryProvider>
      <AuthedShell />
    </CurrentMinistryProvider>
  );
}

// A page that sent the visitor to sign in/up (e.g. the /listen audio page)
// leaves its path here, so they land back on it afterwards. Read only (render
// may run twice); the page clears it once the visitor is back and signed in.
function takeReturnTo(): string {
  try {
    const path = sessionStorage.getItem('rk-return-to');
    return path && path.startsWith('/') && !path.startsWith('//') ? path : '/';
  } catch {
    return '/';
  }
}

function AuthRoute() {
  const { user, loading, initialized } = useAuth();
  const location = useLocation();
  if (loading || !initialized) return <LoadingScreen />;
  return user ? <Navigate to={takeReturnTo()} replace /> : <AuthScreen initialView={(location.state as { mode?: 'login' | 'signup' } | null)?.mode} />;
}

function ListenRoute() {
  const navigate = useNavigate();
  return (
    <ListenPage
      onSignUp={() => navigate('/auth', { state: { mode: 'signup' } })}
      onSignIn={() => navigate('/auth')}
    />
  );
}

function AppRoutes() {
  return (
    <Routes>
      {/* Public ministry-scoped entry points. */}
      <Route path="/join/:slug" element={<MinistryJoinLanding />} />
      <Route path="/register/:slug" element={<MinistryJoinLanding />} />
      <Route path="/kiosk/:slug" element={<MinistryKiosk />} />
      <Route path="/gift-aid/:slug" element={<GiftAidDeclarationPage />} />
      <Route path="/my-membership/:slug" element={<MemberMinistryProfile />} />
      <Route path="/auth" element={<AuthRoute />} />
      <Route path="/listen/:id" element={<ListenRoute />} />

      {/* Legal & support pages */}
      <Route path="/privacy" element={<PrivacyPolicyPage />} />
      <Route path="/terms" element={<TermsOfServicePage />} />
      <Route path="/unsubscribe" element={<UnsubscribePage />} />
      <Route path="/for-churches" element={<Suspense fallback={<LoadingScreen />}><ForChurchesPage /></Suspense>} />
      {/* ReKindle Meetings on its own (2026-12-23): public page; Start free leads to a meetings-only space. */}
      <Route path="/meetings" element={<Suspense fallback={<LoadingScreen />}><MeetingsLandingPage /></Suspense>} />
      <Route path="/testimonial" element={<TestimonialSubmitPage />} />

      {/* Public live-broadcast watch link (channel Share builds /channels/:id).
          Mounted OUTSIDE the auth gate so guests can watch without an account. */}
      <Route path="/channels/:id" element={<ChannelWatchPage context="ministry" />} />

      {/* Public guest meeting-join links — same self-contained flow as the consumer
          app, so a shared ministry meeting link shows the guest join page (name
          entry + optional sign-in) instead of forcing sign-up. The join page then
          routes into the live room below. All OUTSIDE the auth gate. */}
      <Route path="/m/:code" element={<MeetingCodeRedirect />} />
      <Route path="/w/:code" element={<WebinarCodeRedirect />} />
      <Route path="/ministry/:ministryId/meeting/:meetingId" element={<MeetingJoinPage />} />
      <Route path="/channel/:channelId/meeting/:meetingId" element={<MeetingJoinPage />} />
      <Route path="/ministry/:ministryId/webinar/:webinarId" element={<WebinarJoinPage />} />
      <Route path="/webinar-invite/:token" element={<WebinarSpeakerInvitePage />} />
      <Route path="/webinar-cohost/:token" element={<WebinarSpeakerInvitePage kind="cohost" />} />
      <Route path="/c/:token" element={<WebinarSpeakerInvitePage kind="cohost" />} />
      <Route path="/ministries/:ministryId/live" element={<MinistryLiveWrapper />} />

      {/* ReKindle Live Translation — public /display links. Anyone with the
          link or QR code lands here with no ReKindle account, same as the
          channel/meeting links above. RLS in migration 0273 gates public vs
          private, not this route gate. */}
      <Route path="/display/:sessionId" element={<TranslationDisplayPage />} />
      <Route path="/display" element={<TranslationDisplayLanding />} />
      {/* Transparent live-caption overlay for an OBS Browser Source (see
          docs/obs-live-captions.md). Public for the same reason as /display. */}
      <Route path="/obs-captions/:sessionId" element={<ObsCaptionOverlay />} />

      {/* "Speaker Link" (migration 0288) — a browser-only alternative to
          Meetings/the PA edge agent for starting a translation session.
          Public/unauthenticated same as /display; the ?t= token in the URL
          is the real credential, not this route. */}
      <Route path="/speak/:sessionId" element={<SpeakerPage />} />

      {/* Live Translation → Conversation invite links (bilingual two-person
          conversation). Public: the guest needs no account — the one-time
          invite in the URL fragment is the credential. */}
      <Route path="/conversation/:conversationId" element={<BilingualConversationJoinPage />} />

      {/* Authed area (current-ministry context). */}
      <Route element={<AuthedArea />}>
        <Route path="/" element={<MinistriesHub />} />
        <Route path="/home" element={<MinistriesHub />} />
        <Route path="/devotional-series/:id" element={<MinistriesHub />} />
        <Route path="/daily-devotional/:id" element={<MinistriesHub />} />
        <Route path="/ministry-devotional/:id" element={<MinistriesHub />} />
        <Route path="/prayer-series/:id" element={<MinistriesHub />} />
        <Route path="/prayer-topics/:id" element={<MinistriesHub />} />
        <Route path="/prayer-watch/:id" element={<MinistriesHub />} />
        <Route path="/prayer-watch/:id/:slot" element={<MinistriesHub />} />
        <Route path="/ministry-prayer/:id" element={<MinistriesHub />} />
        <Route path="/ministry-videos/:id" element={<MinistriesHub />} />
        <Route path="/small-group/:id" element={<MinistriesHub />} />
        <Route path="/messages/:id" element={<MinistriesHub />} />
        <Route path="/books/:id" element={<MinistriesHub />} />
        <Route path="/guide" element={<RekindleTutorialPage />} />
        <Route path="/faq" element={<FaqPage />} />
        <Route path="/help" element={<FaqPage />} />
        <Route path="/tutorial" element={<RekindleTutorialPage />} />
        <Route path="/settings/account" element={<MemberAccountSettings />} />
        {/* Billing is web-only: native builds ship without purchase surfaces
            (Phase 0 — Apple 3.1.1). Deep-linking it natively lands on Home. */}
        <Route
          path="/settings/billing"
          element={canShowPurchaseUI() ? <BillingSettings /> : <Navigate to="/" replace />}
        />
        <Route path="/settings/domain" element={<CustomDomainSettings />} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

const PushNotificationNavHandler = () => {
  const navigate = useNavigate();

  useEffect(() => {
    const handlePushNav = (e: Event) => {
      const link = (e as CustomEvent).detail?.link as string;
      if (!link) return;
      // Strip the origin if present, keep just the path
      try {
        const url = new URL(link, window.location.origin);
        navigate(url.pathname + url.search + url.hash);
      } catch {
        navigate(link);
      }
    };
    window.addEventListener('pushNotificationNav', handlePushNav);
    return () => window.removeEventListener('pushNotificationNav', handlePushNav);
  }, [navigate]);

  return null;
};

const SharedContentDeepLinkHandler = () => {
  const location = useLocation();

  useEffect(() => {
    const segments = location.pathname.split('/').filter(Boolean);
    const type = segments[0];
    if (type && DEEP_LINK_TAB[type] && segments[1]) {
      const ref = new URLSearchParams(location.search).get('ref') || undefined;
      setDeepLink({ type, id: segments[1], extra: segments[2], ref });
    }
  }, [location.pathname, location.search]);

  return null;
};

export default function App() {
  useEffect(() => {
    const handler = (e: Event) => {
      const notification = (e as CustomEvent).detail;
      toast({
        title: notification.title || 'Notification',
        description: notification.body || '',
      });
    };
    window.addEventListener('nativePushReceived', handler);
    return () => window.removeEventListener('nativePushReceived', handler);
  }, []);

  // ThemeProvider MUST wrap the tree: components that call useTheme() throw
  // (blanking the whole app) when no provider is present.
  return (
    <ErrorBoundary>
      <ThemeProvider defaultTheme="light">
        <AuthProvider>
        <ModerationProvider>
          <LanguageProvider>
            <GlobalAudioProvider>
              <ActiveCallProvider>
              {/* Toast renderers — without these mounted, every toast() call in the
                  ministry app (channel/meeting copy confirmations, etc.) is silent.
                  Toaster reads @rekindle/ui/use-toast; sonner-style calls go through
                  @rekindle/ui/toast-compat, which renders here too. */}
              <Toaster />
              <ConfirmDialogHost />
              <BrowserTranslationTip />
              <BrowserRouter>
                <PushNotificationNavHandler />
                <SharedContentDeepLinkHandler />
                <CanonicalLink appContext="ministry" />
                <AppRoutes />
                {/* Persistent meeting layer — keeps a live call mounted across
                    navigation and shows the minimized mini-player. */}
                <ActiveCallHost />
              </BrowserRouter>
              </ActiveCallProvider>
            </GlobalAudioProvider>
          </LanguageProvider>
        </ModerationProvider>
        </AuthProvider>
      </ThemeProvider>
    </ErrorBoundary>
  );
}
