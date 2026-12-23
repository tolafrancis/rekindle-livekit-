// MP3 audio of a recording (migration 0449). The VPS audio worker
// (agents/audio) makes recording.mp3 next to every finished recording;
// livekit-egress decides who may download it:
//   'leader' host / ministry leaders / webinar managers / channel owner
//   'yes'    signed-in viewer, when "Let attendees download the audio" is on
//   'signin' that switch is on but the viewer isn't signed in
//   'no'     anyone else
import { supabase } from '@rekindle/supabase';

export type AudioAccess = 'leader' | 'yes' | 'signin' | 'no';
export type AudioStatus = 'pending' | 'ready' | 'failed' | null;

/** The audio fields livekit-egress adds to each recording row. */
export interface RecordingAudioFields {
  /** MP3 URL, only when ready and the caller may download it. */
  audio?: string | null;
  audioStatus?: AudioStatus;
  audioAccess?: AudioAccess;
  /** Leaders only: the "Let attendees download the audio" switch of the
   *  meeting, webinar or channel this recording belongs to. null = none. */
  audioAllowAttendees?: boolean | null;
}

export interface ListenRecording extends RecordingAudioFields {
  uid: string;
  title: string;
  created: string;
  duration: number;
}

export const canDownloadAudio = (access?: AudioAccess | null) => access === 'leader' || access === 'yes';

/** Link to the listen page for a recording, on the app it was shared from. */
export function audioListenUrl(recordingId: string): string {
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://rekindlebc.com';
  return `${origin}/listen/${recordingId}`;
}

export async function getRecordingAudio(recordingId: string): Promise<{ recording?: ListenRecording; error?: string }> {
  const { data, error } = await supabase.functions.invoke('livekit-egress', {
    body: { action: 'get-audio', recordingId },
  });
  if (error || !data?.recording) return { error: data?.error || 'Recording not found' };
  return { recording: data.recording as ListenRecording };
}

/** Leaders: queue a failed MP3 again. */
export async function retryRecordingAudio(recordingId: string): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await supabase.functions.invoke('livekit-egress', {
    body: { action: 'retry-audio', recordingId },
  });
  if (error || !data?.ok) return { ok: false, error: data?.error || 'Could not retry' };
  return { ok: true };
}

/** Leaders: switch "Let attendees download the audio" for the meeting,
 *  webinar or channel a recording belongs to. */
export async function setAudioDownloadForAttendees(recordingId: string, allow: boolean): Promise<{ ok: boolean; error?: string }> {
  const { data, error } = await supabase.functions.invoke('livekit-egress', {
    body: { action: 'set-audio-download', recordingId, allow },
  });
  if (error || !data?.ok) return { ok: false, error: data?.error || 'Could not save' };
  return { ok: true };
}
