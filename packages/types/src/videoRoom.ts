/**
 * Backend-neutral video-room types (Phase 2, plan §9).
 *
 * The seam: the hook exposes `DailyParticipantInfo` today. `NormalizedParticipant`
 * is the SAME shape (plus `metadata.role`), so a LiveKit-backed wrapper can emit it
 * directly and the hook's `updateParticipants` becomes a pass-through instead of a
 * Daily-specific `convertParticipant`.
 */
import type { ParticipantRole } from './liveChannelTypes';

/** Maps 1:1 to `DailyParticipantInfo` in useDailyRoom/useVideoRoom. */
export interface NormalizedParticipant {
  id: string; // LiveKit identity (== user.id) / Daily user_id
  sessionId: string; // identity or sid / Daily session_id
  userName: string;
  isLocal: boolean;
  isOwner: boolean; // derived from metadata.role, NOT a Daily `owner` flag
  hasAudio: boolean;
  hasVideo: boolean;
  hasScreenShare: boolean;
  isInCall: boolean;
  /** LiveKit's own speech-detection — undefined on the Daily wrapper (never
   *  set there). Drives the auto active-speaker layout in DailyVideoCall.tsx. */
  isSpeaking?: boolean;
  joinedAt: Date;
  audioTrack?: MediaStreamTrack;
  videoTrack?: MediaStreamTrack;
  screenVideoTrack?: MediaStreamTrack;
  screenAudioTrack?: MediaStreamTrack;
  /** Profile display picture, shown in place of the initial-letter avatar
   *  when this participant's camera is off. Undefined for guests / users
   *  with no photo uploaded. */
  avatarUrl?: string;
  metadata?: { role?: ParticipantRole };
}

/** One on-demand caption segment (agents/captions → LiveKit transcription
 *  event). `id` is stable per phrase: interim updates reuse it and the final
 *  result closes it. Times are wall-clock epoch ms of when it was spoken. */
export interface LiveCaptionSegment {
  id: string;
  text: string;
  final: boolean;
  language: string;
  startTime: number;
  endTime: number;
  speakerIdentity: string;
  speakerName: string;
}

/** Callbacks the hook wires into a wrapper. Superset of the Daily wrapper's,
 *  plus `onData` (LiveKit data channel → Phase 3 advisory handler). */
export interface VideoWrapperCallbacks {
  onJoined?: () => void;
  /** reason: why the room connection ended, when LiveKit says (2026-10-10). */
  onLeft?: (reason?: DisconnectKind) => void;
  // Participant/event args are `any` to stay drop-in compatible with the existing
  // hook callback bodies (which read Daily-ish fields defensively) across both backends.
  onParticipantJoined?: (participant: any) => void;
  onParticipantLeft?: (participant: any) => void;
  onParticipantUpdated?: (participant: any) => void;
  onTrackStarted?: (event: any) => void;
  onTrackStopped?: (event: any) => void;
  onError?: (error: any) => void;
  onCameraError?: (error: any) => void;
  /** Something failed that doesn't affect the connection (a mic that won't
   *  open, a device switch, a cancelled screen share...). Shown as a toast,
   *  never as the full-screen connection error that onError means. */
  onWarning?: (message: string) => void;
  /** The browser/OS refused the mic or camera (NotAllowedError). Shown as one
   *  toast with fix steps for the platform, not the raw error (2026-12-16). */
  onMediaPermissionDenied?: (kind: 'microphone' | 'camera', dismissed?: boolean) => void;
  /** Our own screen share ended outside our control (the browser's "Stop
   *  sharing" bar, the shared tab closing). */
  onScreenShareStopped?: () => void;
  onMediaStateChange?: (video: boolean, audio: boolean) => void;
  /** LiveKit `DataReceived` — feeds the Phase 3 advisory (hand-raise/spotlight) handler. */
  onData?: (data: any, fromIdentity?: string) => void;
  /** ReKindle Live Translation — fires whenever the set of available
   *  "rlt-translated-{lang}" tracks changes (a bot joins/leaves or
   *  publishes/unpublishes). LiveKit-only, additive; unset on the Daily
   *  path (there is none left, but kept optional for interface stability —
   *  see LiveKitRoomWrapper.getAvailableTranslations). */
  onTranslationTracksChanged?: (tracks: Array<{ language: string; botIdentity: string }>) => void;
  /** Reconnection UX (2026-09-23, meeting architecture review): before this,
   *  a transient network blip gave zero feedback — tiles just froze with no
   *  "Reconnecting…" state, and if LiveKit's own reconnect succeeded there
   *  was nothing telling the user it recovered. Fired from RoomEvent.
   *  Reconnecting / RoomEvent.Reconnected. */
  onReconnecting?: () => void;
  onReconnected?: () => void;
  /** Autoplay-blocked audio (same review, Issue 2/4) — before this, a user
   *  whose browser blocked audio autoplay on join saw full video and heard
   *  nothing, with no indication why. Fired from RoomEvent.
   *  AudioPlaybackStatusChanged whenever room.canPlaybackAudio is false. */
  onAudioPlaybackBlocked?: () => void;
  /** Audio can play again (the user tapped, or the browser allowed it). */
  onAudioPlaybackResumed?: () => void;
  /** Per-participant network quality (same review) — identity is the
   *  participant's LiveKit identity ('' for the local participant's own
   *  updates, mirroring how RoomEvent.ConnectionQualityChanged reports the
   *  local participant). quality is livekit-client's ConnectionQuality
   *  string ('excellent' | 'good' | 'poor' | 'lost' | 'unknown') — typed as
   *  string here rather than importing the LiveKit enum, same as this
   *  interface's other loosely-typed args, to stay drop-in compatible
   *  across both backends. */
  onConnectionQualityChanged?: (identity: string, quality: string) => void;
  /** On-demand captions: LiveKit RoomEvent.TranscriptionReceived, already
   *  resolved to the speaker's identity and display name. */
  onTranscription?: (segments: LiveCaptionSegment[]) => void;
  /** LiveKit room metadata (JSON string) — on connect and on every
   *  RoomEvent.RoomMetadataChanged. Carries the host's shared meeting layout
   *  and spotlight list (packages/live/src/layout/meetingLayout.ts). */
  onRoomMetadataChanged?: (metadata: string) => void;
}

/**
 * The common surface both wrappers expose to the hook. `getParticipants` is loosely
 * typed because the Daily wrapper still returns Daily-shaped rows (converted in the
 * hook) while the LiveKit wrapper returns `NormalizedParticipant` directly; the hook
 * branches on the active backend.
 */
/** Why a room connection ended: another tab/device took the same identity,
 *  a host removed us, the room was closed for everyone, or anything else. */
export type DisconnectKind = 'duplicate_identity' | 'removed' | 'room_deleted' | 'client' | 'other';

export type TrackAttachSource = 'camera' | 'microphone' | 'screen' | 'screen-audio';

export interface IVideoRoomWrapper {
  startCameraPreview(preferredDeviceId?: string): Promise<MediaStream | null>;
  stopCameraPreview(): Promise<void>;
  startMicrophonePreview(preferredDeviceId?: string): Promise<MediaStream | null>;
  stopMicrophonePreview(): Promise<void>;
  stopAllPreviews(): Promise<void>;

  joinMeeting(url: string, token: string, userName: string, viewerOnly?: boolean, isHost?: boolean): Promise<boolean>;
  leaveMeeting(): Promise<void>;
  destroy(): Promise<void>;

  toggleAudio(): Promise<boolean>;
  setAudio(on: boolean): Promise<boolean>;
  toggleVideo(): Promise<boolean>;
  setVideo(on: boolean): Promise<boolean>;
  startScreenShare(): Promise<boolean>;
  stopScreenShare(): Promise<void>;

  getParticipants(): Record<string, unknown> | null;
  getLocalParticipant(): unknown | null;

  sendAppMessage(data: unknown, to?: string): Promise<void>;

  getVideoDevices(): Promise<MediaDeviceInfo[]>;
  getAudioInputDevices(): Promise<MediaDeviceInfo[]>;
  switchActiveDevice?(kind: MediaDeviceKind, deviceId: string): Promise<boolean>;
  /** LiveKit only: resolve once the server has granted this participant
   *  canPublish (true), or false if that never arrives within timeoutMs. */
  waitForPublishPermission?(timeoutMs?: number): Promise<boolean>;
  isJoined(): boolean;
  isJoining(): boolean;
  isVideoEnabled(): boolean;
  isAudioEnabled(): boolean;

  /** Retries starting audio playback from within a real user gesture (e.g. a
   *  "Tap to enable sound" button click) — the counterpart to
   *  onAudioPlaybackBlocked above. A no-op that resolves immediately on a
   *  wrapper with nothing to resume. */
  resumeAudioPlayback(): Promise<void>;

  /** Subscribe/unsubscribe a remote participant's CAMERA track specifically
   *  (never audio, never screen share) — lets a capped/off-screen tile stop
   *  pulling video bandwidth without muting their mic or affecting a
   *  screen-share they may be presenting. identity is their LiveKit
   *  identity (== NormalizedParticipant.id). */
  setParticipantVideoSubscribed(identity: string, subscribed: boolean): void;
  /** 'high' for the main stage, 'low' for thumbnails (LiveKit only). */
  setParticipantVideoQuality?(identity: string, quality: 'high' | 'low'): void;
  /** Play a participant's track in an element through the SDK's own
   *  attach() (LiveKit only), so adaptive stream sees the element and local
   *  effects / camera restarts update it. Returns the detach function, or
   *  null when the track isn't available yet. identity == NormalizedParticipant.id. */
  attachTrack?(identity: string, source: TrackAttachSource, el: HTMLMediaElement): (() => void) | null;

  /** On-demand captions: set the local participant's LiveKit attributes
   *  (captions=on|off). Optional — LiveKit-only. */
  setLocalAttributes?(attributes: Record<string, string>): Promise<void>;
  /** The room token this wrapper joined with — captions-start uses it to
   *  prove the caller is in the room. Null when not joined. */
  getAccessToken?(): string | null;
}

export type VideoBackend = 'daily' | 'livekit';
