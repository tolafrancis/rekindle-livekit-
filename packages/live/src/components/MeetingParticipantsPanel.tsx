import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@rekindle/ui/dialog';
import { Badge } from '@rekindle/ui/badge';
import { getMeetingParticipants, MeetingParticipant, MeetingKind } from '../meetingStreamControl';
import { Button } from '@rekindle/ui/button';
import { Loader2, Users, AlertCircle, Download, FileText } from 'lucide-react';
import { buildAttendancePdf } from '../attendancePdf';

interface MeetingParticipantsPanelProps {
  meetingId: string;
  open: boolean;
  onClose: () => void;
  meetingKind?: MeetingKind;
  /** Used in the downloaded file's name. */
  title?: string;
}

const formatDuration = (joinedAt: string, leftAt: string | null): string => {
  const end = leftAt ? new Date(leftAt) : new Date();
  const ms = end.getTime() - new Date(joinedAt).getTime();
  const mins = Math.max(0, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins / 60)}h ${mins % 60}m`;
};

const formatTime = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// Names are typed by attendees: a leading = + - @ would run as a formula in Excel.
const csvCell = (raw: string) => {
  const v = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};

const minutesBetween = (joinedAt: string, leftAt: string | null) => {
  const end = leftAt ? new Date(leftAt) : new Date();
  return Math.max(0, Math.round((end.getTime() - new Date(joinedAt).getTime()) / 60000));
};

const leftLabel = (p: MeetingParticipant) => (p.leftAt ? formatTime(p.leftAt) : (p.isActive ? 'Still here' : ''));

const fileBase = (title?: string) =>
  (title || 'attendance').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'attendance';

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadAttendanceCsv(participants: MeetingParticipant[], title?: string) {
  const header = ['Name', 'Guest', 'Joined', 'Left', 'Time spent (minutes)'];
  const rows = participants.map((p) => [
    p.userName,
    p.isGuest ? 'Yes' : 'No',
    formatTime(p.joinedAt),
    leftLabel(p),
    String(minutesBetween(p.joinedAt, p.leftAt)),
  ]);
  const csv = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  // BOM so Excel reads names with accents correctly.
  saveBlob(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }), `${fileBase(title)}-attendance.csv`);
}

function downloadAttendancePdf(participants: MeetingParticipant[], title?: string) {
  const pdf = buildAttendancePdf(
    `${title || 'Meeting'} - attendance`,
    participants.map((p) => ({
      name: p.userName,
      guest: p.isGuest,
      joined: formatTime(p.joinedAt),
      left: leftLabel(p),
      minutes: minutesBetween(p.joinedAt, p.leftAt),
    })),
  );
  saveBlob(pdf, `${fileBase(title)}-attendance.pdf`);
}

/**
 * Host-only per-meeting attendance: total participant count, plus who joined
 * and when. Reads meeting_participants via livekit-egress's 'list-participants'
 * action (host-checked server-side — this is participant PII, not public data).
 */
export const MeetingParticipantsPanel: React.FC<MeetingParticipantsPanelProps> = ({
  meetingId, open, onClose, meetingKind = 'ministry_meeting', title,
}) => {
  const [loading, setLoading] = useState(false);
  const [participants, setParticipants] = useState<MeetingParticipant[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !meetingId) return;
    setLoading(true);
    setLoadError(null);
    getMeetingParticipants(meetingId, meetingKind)
      .then(({ participants: list, totalCount: count, error }) => {
        setParticipants(list);
        setTotalCount(count);
        setLoadError(error ?? null);
      })
      .finally(() => setLoading(false));
  }, [open, meetingId, meetingKind]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-5 w-5" />
            Participants{totalCount > 0 && <Badge variant="secondary">{totalCount}</Badge>}
            {participants.length > 0 && (
              <div className="ml-auto mr-6 flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8"
                  onClick={() => downloadAttendancePdf(participants, title)}
                >
                  <FileText className="h-3.5 w-3.5 mr-1.5" /> PDF
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className="h-8"
                  onClick={() => downloadAttendanceCsv(participants, title)}
                >
                  <Download className="h-3.5 w-3.5 mr-1.5" /> CSV
                </Button>
              </div>
            )}
          </DialogTitle>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-12 text-gray-500">
            <Loader2 className="h-5 w-5 animate-spin mr-2" /> Loading participants…
          </div>
        ) : loadError ? (
          <div className="flex flex-col items-center gap-2 py-8 text-center">
            <AlertCircle className="h-6 w-6 text-red-400" />
            <p className="text-sm text-red-500">Couldn't load participants — {loadError}</p>
          </div>
        ) : participants.length === 0 ? (
          <p className="text-sm text-gray-500 py-8 text-center">
            No attendance recorded for this meeting yet.
          </p>
        ) : (
          <div className="max-h-[60vh] overflow-y-auto -mx-1 px-1">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-400 border-b">
                  <th className="py-2 font-medium">Name</th>
                  <th className="py-2 font-medium">Joined</th>
                  <th className="py-2 font-medium">Left</th>
                  <th className="py-2 font-medium text-right">Time spent</th>
                </tr>
              </thead>
              <tbody>
                {participants.map((p) => (
                  <tr key={`${p.userId}-${p.joinedAt}`} className="border-b last:border-0">
                    <td className="py-2 pr-2">
                      <span className="font-medium">{p.userName}</span>
                      {p.isGuest && <span className="ml-1.5 text-xs text-gray-400">(guest)</span>}
                      {p.isActive && (
                        <span className="ml-1.5 inline-flex items-center gap-1 text-xs text-green-600">
                          <span className="h-1.5 w-1.5 rounded-full bg-green-500" /> in call
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-2 text-gray-500">{formatTime(p.joinedAt)}</td>
                    <td className="py-2 pr-2 text-gray-500">{p.leftAt ? formatTime(p.leftAt) : '—'}</td>
                    <td className="py-2 text-right text-gray-500">{formatDuration(p.joinedAt, p.leftAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};

export default MeetingParticipantsPanel;
