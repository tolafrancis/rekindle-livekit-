// Download menu for one recording: video (MP4) and audio (MP3, 0449), plus
// "Share audio link" to the public listen page. Replaces the single
// "Download recording" button in MeetingRecordings, ChannelRecordingsViewer
// and MinistryRecordingsTab.
import { useEffect, useState } from 'react';
import { Download, Video, Music, Link2, Loader2, RotateCcw, ChevronDown } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@rekindle/ui/dropdown-menu';
import { toast } from '@rekindle/ui/toast-compat';
import {
  audioListenUrl,
  canDownloadAudio,
  retryRecordingAudio,
  setAudioDownloadForAttendees,
  type RecordingAudioFields,
} from '../recordingAudio';

interface Props {
  recording: RecordingAudioFields & { uid: string };
  /** MP4 URL, or null when the recording has none. */
  videoUrl: string | null;
  /** Called after Try again, so the parent can refresh the list. */
  onChanged?: () => void;
  className?: string;
}

export function RecordingDownloadMenu({ recording, videoUrl, onChanged, className }: Props) {
  const [retrying, setRetrying] = useState(false);
  const [allowAttendees, setAllowAttendees] = useState<boolean | null>(recording.audioAllowAttendees ?? null);
  const [savingAllow, setSavingAllow] = useState(false);
  useEffect(() => { setAllowAttendees(recording.audioAllowAttendees ?? null); }, [recording.uid, recording.audioAllowAttendees]);
  const allowed = canDownloadAudio(recording.audioAccess);
  const isLeader = recording.audioAccess === 'leader';
  const status = recording.audioStatus ?? null;

  // Nothing to offer: no video and no audio for this viewer.
  if (!videoUrl && !allowed) return null;

  const copyLink = async () => {
    const url = audioListenUrl(recording.uid);
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Audio link copied. Paste it in WhatsApp, email or a post.');
    } catch {
      window.prompt('Copy this audio link:', url);
    }
  };

  const retry = async () => {
    setRetrying(true);
    const res = await retryRecordingAudio(recording.uid);
    setRetrying(false);
    if (res.ok) {
      toast.success('Preparing the audio again. It takes a few minutes.');
      onChanged?.();
    } else {
      toast.error(res.error || 'Could not retry');
    }
  };

  const toggleAttendees = async (next: boolean) => {
    setSavingAllow(true);
    const res = await setAudioDownloadForAttendees(recording.uid, next);
    setSavingAllow(false);
    if (res.ok) {
      setAllowAttendees(next);
      toast.success(next ? 'Attendees can now download the audio.' : 'Only leaders can download the audio now.');
      onChanged?.();
    } else {
      toast.error(res.error || 'Could not save');
    }
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={className ?? 'inline-flex shrink-0 items-center gap-2 rounded-lg bg-purple-600 px-3 py-2 text-sm font-medium text-white transition hover:bg-purple-700'}
        >
          <Download className="h-4 w-4" /> Download <ChevronDown className="h-3.5 w-3.5 opacity-80" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {videoUrl && (
          <DropdownMenuItem asChild>
            <a href={videoUrl} download target="_blank" rel="noopener noreferrer">
              <Video className="mr-2 h-4 w-4" /> Download video (MP4)
            </a>
          </DropdownMenuItem>
        )}
        {allowed && (
          status === 'ready' && recording.audio ? (
            <DropdownMenuItem asChild>
              <a href={recording.audio} download target="_blank" rel="noopener noreferrer">
                <Music className="mr-2 h-4 w-4" /> Download audio (MP3)
              </a>
            </DropdownMenuItem>
          ) : status === 'failed' ? (
            isLeader ? (
              <DropdownMenuItem onSelect={(e) => { e.preventDefault(); void retry(); }} disabled={retrying}>
                {retrying ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RotateCcw className="mr-2 h-4 w-4" />}
                Audio not available. Try again
              </DropdownMenuItem>
            ) : (
              <DropdownMenuItem disabled>
                <Music className="mr-2 h-4 w-4" /> Audio not available
              </DropdownMenuItem>
            )
          ) : (
            <DropdownMenuItem disabled>
              <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Preparing audio…
            </DropdownMenuItem>
          )
        )}
        {allowed && status === 'ready' && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => { void copyLink(); }}>
              <Link2 className="mr-2 h-4 w-4" /> Share audio link
            </DropdownMenuItem>
          </>
        )}
        {isLeader && allowAttendees !== null && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={allowAttendees}
              disabled={savingAllow}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(v) => { void toggleAttendees(!!v); }}
            >
              Let attendees download the audio
            </DropdownMenuCheckboxItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export default RecordingDownloadMenu;
