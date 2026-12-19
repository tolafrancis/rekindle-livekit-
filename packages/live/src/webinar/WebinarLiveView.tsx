import React, { useEffect, useRef, useState } from 'react';
import { Room, RoomEvent, Track, DisconnectReason, type Participant, type RemoteTrack } from 'livekit-client';
import { Loader2 } from 'lucide-react';
import { supabase } from '@rekindle/supabase';
import { DEFAULT_LAYOUT_STATE, layoutFromRoomMetadata, type MeetingLayoutState } from '../layout/meetingLayout';
import { CompositeStage, readTiles, type Tile } from '../components/CompositeStage';

/**
 * Near-real-time webinar watching (2026-12-11, Tola: "the webinar is taking
 * like 20s+ late from live meeting"). The HLS stream goes through a cloud
 * compositor, 4s segments, an S3 upload and the player's buffer, so it runs
 * 15–25s behind the stage. This view instead joins the LiveKit room as a
 * HIDDEN, subscribe-only participant and draws the same composite picture the
 * egress records (CompositeStage), so attendees see the stage within ~1s.
 *
 * Capacity: livekit-token hands out at most the plan's live seats (Starter 100
 * … Ministry Plus / Large Audience 300, migration 0440) of these per webinar
 * (it answers `webinar_live_full` past that), because every
 * live watcher costs LiveKit minutes and bandwidth. Anyone refused, or whose
 * connection fails, falls back to the HLS stream via `onFallback`.
 */
export type WebinarLiveStatus = 'connecting' | 'live';

interface WebinarLiveViewProps {
  webinarId: string;
  roomName: string;
  userName: string;
  muted: boolean;
  /** `info` carries the plan's limits when the refusal was webinar_live_full. */
  onFallback: (reason: string, info?: { liveSeats?: number; audienceCap?: number }) => void;
  onEnded: () => void;
  /** Called when the browser blocks sound until the viewer taps (no user
   *  gesture yet). The parent shows its mute button as muted + "Tap for sound". */
  onAudioBlocked?: () => void;
}

const TOKEN_TIMEOUT_MS = 12000;

export function WebinarLiveView({ webinarId, roomName, userName, muted, onFallback, onEnded, onAudioBlocked }: WebinarLiveViewProps) {
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [layout, setLayout] = useState<MeetingLayoutState>(DEFAULT_LAYOUT_STATE);
  const [activeSpeaker, setActiveSpeaker] = useState<string | null>(null);
  const [status, setStatus] = useState<WebinarLiveStatus>('connecting');
  const audioRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef<Room | null>(null);
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const onFallbackRef = useRef(onFallback);
  onFallbackRef.current = onFallback;
  const onEndedRef = useRef(onEnded);
  const onAudioBlockedRef = useRef(onAudioBlocked);
  onAudioBlockedRef.current = onAudioBlocked;
  onEndedRef.current = onEnded;

  useEffect(() => {
    let cancelled = false;
    // adaptiveStream: only pull the simulcast layer each tile is actually
    // drawn at, which keeps per-attendee bandwidth (and cost) down.
    // pixelDensity 1: don't pull a 2x layer on retina/phone screens — keeps
    // viewers at roughly 540p for a normal-size player (≈40% less bandwidth).
    const room = new Room({ adaptiveStream: { pixelDensity: 1 }, dynacast: false });
    roomRef.current = room;
    const refresh = () => { if (!cancelled) setTiles(readTiles(room)); };
    const readLayout = () => {
      if (!cancelled) setLayout(layoutFromRoomMetadata(room.metadata) ?? { ...DEFAULT_LAYOUT_STATE });
    };

    room
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, participant) => {
        // Same rule as the recording: the translation bot is never part of the stage audio.
        if (track.kind === Track.Kind.Audio && audioRef.current && !participant.identity.startsWith('rlt-bot-')) {
          const el = track.attach() as HTMLAudioElement;
          el.muted = mutedRef.current;
          audioRef.current.appendChild(el);
        }
        refresh();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack) => {
        track.detach().forEach((el) => el.remove());
        refresh();
      })
      .on(RoomEvent.TrackMuted, refresh)
      .on(RoomEvent.TrackUnmuted, refresh)
      .on(RoomEvent.TrackPublished, refresh)
      .on(RoomEvent.TrackUnpublished, refresh)
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.RoomMetadataChanged, readLayout)
      .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        const first = speakers.find((s) => !s.isLocal);
        if (first && !cancelled) setActiveSpeaker(first.identity);
        refresh();
      })
      .on(RoomEvent.AudioPlaybackStatusChanged, () => {
        if (!cancelled && !room.canPlaybackAudio && !mutedRef.current) onAudioBlockedRef.current?.();
      })
      .on(RoomEvent.Disconnected, (reason?: DisconnectReason) => {
        if (cancelled) return;
        // The host ended the webinar (room deleted) → same as the stream ending.
        if (reason === DisconnectReason.ROOM_DELETED) { onEndedRef.current(); return; }
        // Anything else (network gave up, kicked as a duplicate tab, …):
        // keep watching on the HLS stream rather than a dead screen.
        onFallbackRef.current(`disconnected:${reason ?? 'unknown'}`);
      });

    (async () => {
      try {
        const { data, error } = await Promise.race([
          supabase.functions.invoke('livekit-token', {
            body: {
              action: 'token',
              roomName,
              userName,
              viewerOnly: true,
              webinarWatch: true,
              context: { kind: 'ministry_webinar', meetingId: webinarId },
            },
          }),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('token_timeout')), TOKEN_TIMEOUT_MS)),
        ]);
        if (cancelled) return;
        if (error || data?.error || !data?.url || !data?.token) {
          // A refusal (webinar_live_full, not_entitled, …) arrives as a non-2xx;
          // supabase-js puts the body on error.context.
          let body = data as { error?: string; liveSeats?: number; audienceCap?: number } | null;
          if (!body?.error && error && 'context' in error) {
            try { body = await (error as { context: Response }).context.json(); } catch { /* ignore */ }
          }
          onFallbackRef.current(body?.error || error?.message || 'no_token', {
            liveSeats: body?.liveSeats, audienceCap: body?.audienceCap,
          });
          return;
        }
        await room.connect(data.url, data.token, { autoSubscribe: true });
        if (cancelled) { room.disconnect(); return; }
        readLayout();
        refresh();
        setStatus('live');
        // Sound is on by default (2026-12-18). If the browser still blocks it
        // (no tap yet on this page), tell the parent so it can ask for one.
        if (!mutedRef.current) {
          room.startAudio().catch(() => {}).finally(() => {
            if (!cancelled && !room.canPlaybackAudio && !mutedRef.current) onAudioBlockedRef.current?.();
          });
        }
      } catch (err) {
        if (!cancelled) onFallbackRef.current((err as Error)?.message || 'connect_failed');
      }
    })();

    return () => {
      cancelled = true;
      roomRef.current = null;
      room.disconnect();
    };
  }, [webinarId, roomName, userName]);

  // Mute toggle: the button press is a user gesture, so it's also the moment
  // to unblock audio playback (browsers block unmuted autoplay without one).
  useEffect(() => {
    const el = audioRef.current;
    if (el) el.querySelectorAll('audio').forEach((a) => { (a as HTMLAudioElement).muted = muted; });
    if (!muted) roomRef.current?.startAudio().catch(() => { /* still blocked; next tap retries */ });
  }, [muted]);

  return (
    <div className="relative h-full w-full overflow-hidden bg-black">
      {status === 'connecting' ? (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center text-gray-300">
          <Loader2 className="h-6 w-6 animate-spin text-gray-400" />
          <span>Connecting…</span>
        </div>
      ) : (
        <CompositeStage tiles={tiles} layout={layout} activeSpeaker={activeSpeaker} />
      )}
      <div ref={audioRef} className="hidden" />
    </div>
  );
}

export default WebinarLiveView;
