import React, { useEffect, useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@rekindle/ui/card';
import { Button } from '@rekindle/ui/button';
import { PhoneOff, Clock, BarChart3, PlayCircle, Loader2 } from 'lucide-react';
import { VodPlayer } from '../components/VodPlayer';
import { WebinarAnalytics } from './WebinarAnalytics';
import { WebinarTranscriptPanel } from './WebinarTranscriptPanel';
import { ReplayVisibilitySelect } from './ReplayVisibilitySelect';
import { getWebinarReplay, type MinistryWebinar, type WebinarReplayInfo } from './webinarControl';

interface WebinarEndScreenProps {
  webinar: MinistryWebinar;
  onHome: () => void;
  /** Only the host/co-host sees the Analytics action — attendees just see the
   *  plain "ended" screen. */
  isHost?: boolean;
  /** A guest's personal ?tk= registration token, so a guest who registered
   *  can watch an "Attendees" replay. */
  guestToken?: string | null;
}

/** Attendee/speaker-facing "this webinar has ended" screen — shown once
 *  webinar.status flips to 'ended'/'recording_processing'/'completed'. The
 *  host's own end confirmation dialog lives in WebinarStage.tsx.
 *
 *  The replay (and transcript) only show when the host's Recording
 *  visibility lets this viewer watch it (2026-12-11, migration 0441). The
 *  URL comes from the webinar-registration function after that check, never
 *  from the webinar row. */
export function WebinarEndScreen({ webinar, onHome, isHost = false, guestToken = null }: WebinarEndScreenProps) {
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [replay, setReplay] = useState<WebinarReplayInfo | null>(null);
  const [replayLoading, setReplayLoading] = useState(true);
  const [playing, setPlaying] = useState(false);
  const durationMinutes = webinar.started_at && webinar.ended_at
    ? Math.round((new Date(webinar.ended_at).getTime() - new Date(webinar.started_at).getTime()) / 60000)
    : null;

  // Re-check when the host changes visibility or the recording finishes
  // (the parent keeps `webinar` live via realtime).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const r = await getWebinarReplay(webinar.id, guestToken);
      if (cancelled) return;
      setReplay(r);
      setReplayLoading(false);
      if (r?.status !== 'ready') setPlaying(false);
    })();
    return () => { cancelled = true; };
  }, [webinar.id, webinar.recording_visibility, webinar.recording_status, guestToken]);

  const canManage = isHost || !!replay?.canManage;
  const allowed = !!replay && replay.status !== 'not_allowed';

  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-gray-950 p-4 text-center">
      <Card className={`w-full ${playing ? 'max-w-3xl' : 'max-w-md'}`}>
        <CardHeader>
          <div className="mx-auto mb-2 h-10 w-10 rounded-full bg-gray-100 flex items-center justify-center">
            <PhoneOff className="h-5 w-5 text-gray-500" />
          </div>
          <CardTitle>This webinar has ended</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <p className="text-sm text-gray-500">{webinar.title}</p>
          {durationMinutes !== null && (
            <p className="text-sm text-gray-500 flex items-center justify-center gap-2">
              <Clock className="h-4 w-4" /> {durationMinutes} min
            </p>
          )}

          {replayLoading ? (
            <Loader2 className="h-4 w-4 animate-spin text-gray-400 mx-auto" />
          ) : !allowed ? (
            <p className="text-sm text-gray-500">Thanks for joining.</p>
          ) : replay?.status === 'processing' ? (
            <p className="text-xs text-gray-400">The replay will be ready soon.</p>
          ) : replay?.status === 'ready' && replay.url ? (
            playing ? (
              <div className="aspect-video w-full bg-black rounded-lg overflow-hidden">
                <VodPlayer src={replay.url} className="w-full h-full" />
              </div>
            ) : (
              <Button onClick={() => setPlaying(true)} className="w-full bg-purple-600 hover:bg-purple-700 text-white">
                <PlayCircle className="h-4 w-4 mr-2" /> Watch replay
              </Button>
            )
          ) : (
            <p className="text-sm text-gray-500">{canManage ? 'No recording was saved for this webinar.' : 'Thanks for joining.'}</p>
          )}

          {canManage && replay?.status !== 'none' && (
            <ReplayVisibilitySelect
              webinarId={webinar.id}
              value={webinar.recording_visibility}
              label="Who can watch the replay"
            />
          )}
          {isHost && (
            <Button onClick={() => setShowAnalytics(true)} variant="outline" className="w-full">
              <BarChart3 className="h-4 w-4 mr-2" /> View analytics
            </Button>
          )}
          <Button onClick={onHome} variant="outline" className="w-full">Back home</Button>
          {allowed && <WebinarTranscriptPanel webinarId={webinar.id} roomName={webinar.room_name} />}
        </CardContent>
      </Card>
      {isHost && <WebinarAnalytics webinar={webinar} open={showAnalytics} onClose={() => setShowAnalytics(false)} />}
    </div>
  );
}

export default WebinarEndScreen;
