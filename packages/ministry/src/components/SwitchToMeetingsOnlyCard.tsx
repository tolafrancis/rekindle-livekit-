import { useState } from 'react';
import { Button } from '@rekindle/ui/button';
import { Card, CardContent } from '@rekindle/ui/card';
import { toast } from '@rekindle/ui/use-toast';
import { confirmAction } from '@rekindle/ui/confirm-dialog';
import { setWorkspaceType } from './meetingsWorkspace';

// "Switch to meetings only" (2026-12-23): turns a full ministry into a
// ReKindle Meetings space (settings.workspace_type = 'meetings'). Shown in
// Settings > Ministry profile > Meetings only, and on Plan & billing.
// Nothing is deleted; Plan & billing has "Turn on the full ministry app".

export function SwitchToMeetingsOnlyCard({ ministryId, onPaidPlan }: { ministryId: string; onPaidPlan?: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const ok = await confirmAction({
      title: 'Switch to meetings only?',
      description: onPaidPlan
        ? 'Your app will show just Meetings and Settings, for you and your members. Nothing is deleted, and you can turn the full app back on any time from Plan & billing. Your current plan stays the same: to move to a Meetings plan, choose one on Plan & billing afterwards.'
        : 'Your app will show just Meetings and Settings, for you and your members. Nothing is deleted, and you can turn the full app back on any time from Plan & billing.',
      confirmLabel: 'Switch to meetings only',
    });
    if (!ok) return;
    setBusy(true);
    const res = await setWorkspaceType(ministryId, 'meetings');
    if (res.error) {
      setBusy(false);
      return toast({ title: 'Could not switch to meetings only', description: res.error, variant: 'destructive' });
    }
    toast({ title: 'Switched to meetings only' });
    // Reload so the nav, settings and plans all pick up the change.
    window.location.assign('/');
  };
  return (
    <Card>
      <CardContent className="pt-6 text-sm flex flex-wrap items-center gap-3">
        <div className="space-y-1">
          <p className="font-medium">Only use meetings?</p>
          <p className="text-muted-foreground">
            Switch to ReKindle Meetings: your app shows just Meetings and Settings, with the Meetings plans from $12 a month.
            Nothing is deleted, and you can switch back any time.
          </p>
        </div>
        <Button size="sm" variant="outline" className="ml-auto" onClick={run} disabled={busy}>
          {busy ? 'Switching…' : 'Switch to meetings only'}
        </Button>
      </CardContent>
    </Card>
  );
}
