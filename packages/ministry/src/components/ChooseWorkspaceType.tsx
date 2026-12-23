import { Building2, Video } from 'lucide-react';

// First step after sign-up for someone with no ministry yet (2026-12-23):
// the full ministry app, or ReKindle Meetings on its own. Picking Meetings
// opens CreateMeetingsSpace; picking the ministry opens CreateMinistryWizard.

export default function ChooseWorkspaceType({ onMinistry, onMeetings }: {
  onMinistry: () => void;
  onMeetings: () => void;
}) {
  const card = 'flex w-full items-start gap-4 rounded-2xl border bg-card p-5 text-left transition-colors hover:border-purple-500 hover:bg-purple-50/50 focus:outline-none focus-visible:ring-2 focus-visible:ring-purple-500';
  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
      <div className="w-full max-w-lg space-y-5">
        <div className="text-center">
          <h1 className="text-2xl font-semibold">What do you need?</h1>
          <p className="mt-1 text-sm text-muted-foreground">You can change this later in Settings.</p>
        </div>

        <button type="button" className={card} onClick={onMinistry}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-purple-600 to-indigo-600 text-white">
            <Building2 className="h-5 w-5" />
          </span>
          <span>
            <span className="block font-semibold">Full ministry app</span>
            <span className="mt-0.5 block text-sm text-muted-foreground">
              Live channel, meetings, webinars, devotionals, prayer, members and giving, all in one place.
            </span>
          </span>
        </button>

        <button type="button" className={card} onClick={onMeetings}>
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-red-500 to-rose-600 text-white">
            <Video className="h-5 w-5" />
          </span>
          <span>
            <span className="block font-semibold">Just meetings</span>
            <span className="mt-0.5 block text-sm text-muted-foreground">
              Video meetings for prayer lines, Bible studies and small groups, with Bible verses on screen and captions.
            </span>
          </span>
        </button>

        <p className="text-center text-xs text-muted-foreground">
          Joining your church? Open the join link your church shared with you.
        </p>
      </div>
    </div>
  );
}
