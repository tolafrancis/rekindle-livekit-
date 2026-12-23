// /listen/<recording id> — the page a "Share audio link" opens (0449).
// Plays and downloads a recording's MP3 for whoever livekit-egress allows:
// leaders always; signed-in attendees when the host switched on "Let
// attendees download the audio"; signed-out visitors are asked to sign up.
import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Loader2, Music, Download, Link2, Lock } from 'lucide-react';
import { useAuth } from '@rekindle/features/AuthContext';
import { toast } from '@rekindle/ui/toast-compat';
import { audioListenUrl, canDownloadAudio, getRecordingAudio, type ListenRecording } from '../recordingAudio';

interface Props {
  onSignUp: () => void;
  onSignIn: () => void;
}

const formatDuration = (s?: number) => {
  if (!s) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h} h ${m} min` : `${m} min`;
};

export function ListenPage({ onSignUp, onSignIn }: Props) {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const [loading, setLoading] = useState(true);
  const [rec, setRec] = useState<ListenRecording | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    getRecordingAudio(id).then((res) => {
      if (cancelled) return;
      setRec(res.recording ?? null);
      setError(res.recording ? null : res.error || 'Recording not found');
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [id, user?.id, refreshKey]);

  // Back from sign-in/sign-up: the return path has done its job.
  useEffect(() => {
    if (!user) return;
    try { sessionStorage.removeItem('rk-return-to'); } catch { /* private mode */ }
  }, [user]);

  // Still being prepared: check again every 30 seconds.
  useEffect(() => {
    if (rec?.audioStatus !== 'pending' || !canDownloadAudio(rec.audioAccess)) return;
    const t = setTimeout(() => setRefreshKey((k) => k + 1), 30_000);
    return () => clearTimeout(t);
  }, [rec]);

  const copyLink = async () => {
    if (!id) return;
    try {
      await navigator.clipboard.writeText(audioListenUrl(id));
      toast.success('Link copied');
    } catch {
      window.prompt('Copy this link:', audioListenUrl(id));
    }
  };

  const signUp = () => {
    try { sessionStorage.setItem('rk-return-to', window.location.pathname); } catch { /* private mode */ }
    onSignUp();
  };
  const signIn = () => {
    try { sessionStorage.setItem('rk-return-to', window.location.pathname); } catch { /* private mode */ }
    onSignIn();
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-purple-50 to-white flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl border bg-white p-6 shadow-sm">
        {loading ? (
          <div className="flex items-center justify-center py-10 text-gray-500">
            <Loader2 className="mr-2 h-5 w-5 animate-spin" /> Loading…
          </div>
        ) : error || !rec ? (
          <div className="py-8 text-center">
            <Music className="mx-auto mb-3 h-10 w-10 text-gray-300" />
            <p className="font-medium text-gray-800">This recording isn't available</p>
            <p className="mt-1 text-sm text-gray-500">It may have been deleted, or the link is wrong.</p>
          </div>
        ) : (
          <>
            <div className="mb-5 flex items-start gap-3">
              <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-purple-100">
                <Music className="h-6 w-6 text-purple-600" />
              </div>
              <div className="min-w-0">
                <h1 className="text-lg font-semibold leading-snug text-gray-900">{rec.title}</h1>
                <p className="text-sm text-gray-500">
                  {new Date(rec.created).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}
                  {rec.duration ? ` · ${formatDuration(rec.duration)}` : ''}
                </p>
              </div>
            </div>

            {canDownloadAudio(rec.audioAccess) ? (
              rec.audioStatus === 'ready' && rec.audio ? (
                <div className="space-y-4">
                  <audio controls preload="metadata" src={rec.audio} className="w-full" />
                  <div className="flex gap-2">
                    <a
                      href={rec.audio}
                      download
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg bg-purple-600 px-3 py-2.5 text-sm font-medium text-white hover:bg-purple-700"
                    >
                      <Download className="h-4 w-4" /> Download MP3
                    </a>
                    <button
                      type="button"
                      onClick={() => { void copyLink(); }}
                      className="inline-flex items-center justify-center gap-2 rounded-lg border px-3 py-2.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                    >
                      <Link2 className="h-4 w-4" /> Copy link
                    </button>
                  </div>
                </div>
              ) : rec.audioStatus === 'failed' ? (
                <p className="rounded-lg bg-gray-50 p-4 text-sm text-gray-600">
                  The audio for this recording isn't available. A leader can try again from the Recordings tab.
                </p>
              ) : (
                <div className="flex items-center gap-2 rounded-lg bg-gray-50 p-4 text-sm text-gray-600">
                  <Loader2 className="h-4 w-4 animate-spin" /> Preparing the audio. This page updates by itself.
                </div>
              )
            ) : rec.audioAccess === 'signin' ? (
              <div className="space-y-3 text-center">
                <p className="flex items-center justify-center gap-2 text-sm text-gray-600">
                  <Lock className="h-4 w-4" /> Sign up free to listen and download this audio.
                </p>
                <button
                  type="button"
                  onClick={signUp}
                  className="h-11 w-full rounded-full bg-purple-600 text-base font-semibold text-white hover:bg-purple-700"
                >
                  Sign up to download
                </button>
                <button type="button" onClick={signIn} className="text-sm text-purple-700 hover:underline">
                  Already have an account? Sign in
                </button>
              </div>
            ) : (
              <div className="space-y-3 text-center">
                <p className="flex items-center justify-center gap-2 text-sm text-gray-600">
                  <Lock className="h-4 w-4" /> This audio is only available to the ministry's leaders.
                </p>
                {!user && (
                  <button type="button" onClick={signIn} className="text-sm text-purple-700 hover:underline">
                    Leader? Sign in
                  </button>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export default ListenPage;
