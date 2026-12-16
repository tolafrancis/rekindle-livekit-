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

function browserName(): string {
  const ua = typeof navigator === 'undefined' ? '' : navigator.userAgent || '';
  if (/Edg\//.test(ua)) return 'Microsoft Edge';
  if (/Firefox\//.test(ua)) return 'Firefox';
  if (/OPR\//.test(ua)) return 'Opera';
  if (/Chrome\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua)) return 'Safari';
  return 'your browser';
}

export function getMediaPermissionSteps(kind: MediaPermissionKind): string[] {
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
export function mediaPermissionToast(kind: MediaPermissionKind) {
  const steps = getMediaPermissionSteps(kind);
  return {
    title: kind === 'microphone' ? 'Your microphone is blocked' : 'Your camera is blocked',
    description: (
      <div className="space-y-1">
        <p>Your device didn't let ReKindle use your {kind}. To fix it:</p>
        <ol className="list-decimal pl-4 space-y-1">
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      </div>
    ),
  };
}
