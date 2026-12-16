import { Capacitor } from '@capacitor/core';

/**
 * "Permission denied" when turning on the mic or camera comes from the
 * person's browser or device, not from ReKindle. Before 2026-12-16 we showed
 * the raw browser text ("Couldn't turn on your microphone: Permission denied")
 * under "Something went wrong", once per click, so it stacked. This builds one
 * clear message with fix steps for the platform they're on.
 */

export type MediaPermissionKind = 'microphone' | 'camera';

/** The browser/OS refused access (site blocked, or the OS blocks the browser). */
export const isPermissionDeniedError = (e: unknown): boolean => {
  const err = e as { name?: string; message?: string } | null | undefined;
  const name = err?.name ?? '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') return true;
  return /permission denied/i.test(err?.message ?? '');
};

/** The browser already says this site's camera/mic is blocked. Then the
 *  browser shows no prompt at all and turning the device on fails at once,
 *  so we go straight to the fix steps. Not in the app (the WebView's answer
 *  doesn't reflect Android's own permission) or where the browser can't
 *  answer (Firefox doesn't know 'camera'): those just try as before. */
export async function isMediaPermissionBlocked(kind: MediaPermissionKind): Promise<boolean> {
  try {
    if (Capacitor.isNativePlatform()) return false;
  } catch {
    /* not in the app */
  }
  try {
    const status = await navigator.permissions?.query({ name: kind as PermissionName });
    return status?.state === 'denied';
  } catch {
    return false;
  }
}

/** Chrome/Brave on Android: the prompt was closed without an answer, or
 *  couldn't be answered at all. Android refuses taps on a permission prompt
 *  while another app draws on top of the screen (chat bubbles, a screen
 *  recorder, screen-filter/night-light apps) and says "This site can't ask
 *  for your permission"; the page then gets "Permission dismissed". Seen in a
 *  user's screen recording on Brave/Android, 2026-12-16. */
export const isPermissionDismissedError = (e: unknown): boolean =>
  /dismissed/i.test((e as { message?: string } | null | undefined)?.message ?? '');

export const OVERLAY_STEP =
  'If your phone said "This site can\'t ask for your permission": close any floating bubbles or apps drawing over the screen (chat bubbles, screen recorder, screen filter or night-light apps), then tap the button again and choose Allow.';

type Platform = 'android-app' | 'ios-app' | 'ios-web' | 'android-web' | 'mac' | 'windows' | 'other';

function detectPlatform(): Platform {
  try {
    if (Capacitor.isNativePlatform()) return Capacitor.getPlatform() === 'ios' ? 'ios-app' : 'android-app';
  } catch {
    /* not in the app */
  }
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const touch = (navigator as Navigator & { maxTouchPoints?: number }).maxTouchPoints ?? 0;
  // iPadOS reports itself as a Mac; touch points give it away.
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch > 1)) return 'ios-web';
  if (/Android/i.test(ua)) return 'android-web';
  if (/Macintosh|Mac OS X/i.test(ua)) return 'mac';
  if (/Windows/i.test(ua)) return 'windows';
  return 'other';
}

/** Brave reports itself as Chrome in its user agent; navigator.brave gives it away. */
function isBrave(): boolean {
  return typeof navigator !== 'undefined' && !!(navigator as Navigator & { brave?: unknown }).brave;
}

function browserName(): string {
  if (isBrave()) return 'Brave';
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
  if (/Edg\//.test(ua)) return 'Microsoft Edge';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'your browser';
}

/** Links opened inside WhatsApp, Facebook, Instagram etc. load in that app's
 *  own browser, which often can't use the camera or mic at all, even after
 *  "Allow". The fix there is to open the link in Chrome or Safari. */
export function isInAppBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  try {
    if (Capacitor.isNativePlatform()) return false;
  } catch {
    /* not in the app */
  }
  const ua = navigator.userAgent || '';
  return /FBAN|FBAV|FB_IAB|FBIOS|Instagram|WhatsApp|Line\/|Snapchat|TikTok|musical_ly|Twitter|LinkedInApp|; wv\)/i.test(ua);
}

export function getMediaPermissionSteps(kind: MediaPermissionKind): string[] {
  const steps = isBrave() ? braveSteps(kind) : platformSteps(kind);
  if (isInAppBrowser()) {
    steps.unshift(
      'You opened this link inside another app (like WhatsApp, Facebook or Instagram), which often blocks the camera and mic. Tap the menu (⋮ or ...) and choose "Open in Chrome" or "Open in Safari", then join again.',
    );
  }
  return steps;
}

/** Brave (2026-12-16, a user clicked Allow and still had no camera): its
 *  Shields and its own site settings can block the camera/mic on top of the
 *  usual browser and OS permissions. */
function braveSteps(kind: MediaPermissionKind): string[] {
  const Device = kind === 'microphone' ? 'Microphone' : 'Camera';
  const shields = 'Tap or click the Brave lion icon at the right of the address bar and turn Shields off (Down) for this site.';
  switch (detectPlatform()) {
    case 'android-web':
      return [
        OVERLAY_STEP,
        `Tap the icon to the left of the web address > Site settings (or Permissions) > ${Device} > Allow.`,
        shields,
        `Still blocked? Open your phone's Settings > Apps > Brave > Permissions > ${Device} > Allow. Then reload the page.`,
      ];
    case 'ios-web':
      return [
        shields,
        `Open the iPhone Settings app > Brave > ${Device}, turn it on, then reload the page.`,
      ];
    case 'mac':
      return [
        `Click the icon to the left of the web address > Site settings, set ${Device} to Allow.`,
        shields,
        `Still blocked? Open System Settings > Privacy & Security > ${Device}, turn on Brave, then fully quit and reopen Brave.`,
      ];
    case 'windows':
      return [
        `Click the icon to the left of the web address > Site settings, set ${Device} to Allow.`,
        shields,
        `Still blocked? Open Windows Settings > Privacy & security > ${Device}, turn on "${Device} access" and "Let desktop apps access your ${kind}", then restart Brave.`,
      ];
    default:
      return [
        `Click the icon to the left of the web address > Site settings, set ${Device} to Allow.`,
        shields,
        'Reload the page.',
      ];
  }
}

function platformSteps(kind: MediaPermissionKind): string[] {
  const Device = kind === 'microphone' ? 'Microphone' : 'Camera';
  const platform = detectPlatform();
  const browser = browserName();
  const siteStep =
    browser === 'Safari'
      ? `In the menu bar, open Safari > Settings > Websites > ${Device}, set this site to Allow, then reload the page.`
      : `Click the lock (or settings) icon to the left of the web address, set ${Device} to Allow, then reload the page.`;

  switch (platform) {
    case 'android-app':
      return [
        `Open your phone's Settings > Apps > this app > Permissions > ${Device}, and choose Allow.`,
        `Come back to the meeting and tap the ${kind} button again.`,
      ];
    case 'ios-app':
      return [
        `Open the iPhone Settings app, scroll down to this app, and turn ${Device} on.`,
        `Come back to the meeting and tap the ${kind} button again.`,
      ];
    case 'ios-web':
      return [
        `Tap "aA" (or the settings icon) in the address bar > Website Settings > ${Device} > Allow, then reload the page.`,
        `Still blocked? Open the iPhone Settings app > ${browser === 'Safari' || browser === 'your browser' ? 'Safari' : browser} > ${Device}, and set it to Allow.`,
      ];
    case 'android-web':
      return [
        OVERLAY_STEP,
        `Tap the settings icon to the left of the web address > Permissions > ${Device} > Allow, then reload the page.`,
        `Still blocked? Open your phone's Settings > Apps > ${browser === 'your browser' ? 'your browser' : browser} > Permissions > ${Device} > Allow.`,
      ];
    case 'mac':
      return [
        siteStep,
        `Still blocked? Open System Settings > Privacy & Security > ${Device}, turn on ${browser}, then fully quit and reopen ${browser}.`,
      ];
    case 'windows':
      return [
        siteStep,
        `Still blocked? Open Windows Settings > Privacy & security > ${Device}, turn on "${Device} access" and "Let desktop apps access your ${kind}", then restart ${browser}.`,
      ];
    default:
      return [siteStep];
  }
}

/** Title + description for the toast (description renders as a numbered list). */
export function mediaPermissionToast(kind: MediaPermissionKind, dismissed = false) {
  const steps = getMediaPermissionSteps(kind);
  return {
    title: dismissed
      ? `Your ${kind} wasn't allowed`
      : kind === 'microphone' ? 'Your microphone is blocked' : 'Your camera is blocked',
    description: (
      <div className="space-y-1">
        <p>
          {dismissed
            ? `The permission pop-up closed before your ${kind} was allowed. To fix it:`
            : `Your device didn't let ReKindle use your ${kind}. To fix it:`}
        </p>
        <ol className="list-decimal pl-4 space-y-1">
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </div>
    ),
  };
}
