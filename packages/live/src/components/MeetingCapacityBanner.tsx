import React, { useState } from 'react';
import { Users, X, ArrowUpRight } from 'lucide-react';

/**
 * Host-only warning that a ministry meeting is nearly full or full, with a
 * button to raise the limit (2026-12-16, Tola: "before a participant limit
 * is reached does the host get a pre-warning and opportunity to buy more").
 *
 * - Nearly full: from 8 of 10 on small meetings, or 90% of bigger ones
 *   (135 of 150, 270 of 300).
 * - Someone turned away: livekit-token tells the room when it refuses a join
 *   with meeting_full; that count comes in as `turnedAway`.
 *
 * Billing opens in a new tab so the host stays in the meeting. A purchase
 * takes effect for the next person who joins: the token server reads the
 * plan on every join.
 */

export type MeetingUpgrade = 'starter' | 'large_meetings' | 'webinar';

const BILLING_URL = 'https://rekindlebc.com/settings/billing';

export function capacityWarnAt(cap: number): number {
  return cap <= 20 ? Math.max(1, cap - 2) : Math.floor(cap * 0.9);
}

const UPGRADE_COPY: Record<MeetingUpgrade, { hint: string; button: string | null }> = {
  starter: { hint: 'Free meetings allow up to {cap} people. Starter ($12/month) allows up to 150.', button: 'Upgrade to Starter' },
  large_meetings: { hint: 'Your plan allows up to {cap} people. Large Meetings (+$7/month) allows up to 300.', button: 'Add Large Meetings' },
  webinar: { hint: 'Meetings allow up to {cap} people. For a bigger audience, run it as a Webinar.', button: null },
};

export const MeetingCapacityBanner: React.FC<{
  participantCount: number;
  cap: number;
  upgrade: MeetingUpgrade;
  turnedAway: number;
  className?: string;
}> = ({ participantCount, cap, upgrade, turnedAway, className }) => {
  // Once dismissed it stays hidden until things get worse: the meeting
  // fills up, or another person is turned away.
  const [dismissed, setDismissed] = useState<{ full: boolean; turnedAway: number } | null>(null);
  const full = participantCount >= cap;
  const nearly = participantCount >= capacityWarnAt(cap);

  if (!nearly && turnedAway === 0) return null;
  if (dismissed && !(full && !dismissed.full) && turnedAway <= dismissed.turnedAway) return null;

  const copy = UPGRADE_COPY[upgrade];
  const title = turnedAway > 0
    ? `${turnedAway === 1 ? 'Someone' : `${turnedAway} people`} couldn't join: the meeting is full (${cap})`
    : full
    ? `The meeting is full (${participantCount} of ${cap})`
    : `The meeting is almost full (${participantCount} of ${cap})`;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`flex max-w-[min(92vw,36rem)] items-start gap-3 rounded-xl bg-amber-50 px-3 py-2.5 text-amber-950 shadow-xl ring-1 ring-amber-300 ${className ?? ''}`}
    >
      <Users className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-xs text-amber-900/80">{copy.hint.replace('{cap}', String(cap))}</p>
        {copy.button && (
          <button
            type="button"
            onClick={() => window.open(BILLING_URL, '_blank', 'noopener')}
            className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-purple-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-purple-700"
          >
            {copy.button}
            <ArrowUpRight className="h-3 w-3" />
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={() => setDismissed({ full, turnedAway })}
        className="rounded p-0.5 text-amber-700 hover:bg-amber-100"
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
};

export default MeetingCapacityBanner;
