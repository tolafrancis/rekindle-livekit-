import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Room, RoomEvent, Track,
  type Participant, type RemoteTrack,
} from 'livekit-client';
import {
  DEFAULT_LAYOUT_STATE, layoutFromRoomMetadata,
  type MeetingLayoutState, type RecordingLayout, RECORDING_LAYOUTS,
} from '../layout/meetingLayout';
import { CompositeStage, readTiles, type Tile } from './CompositeStage';

/**
 * LiveKit Egress recording template (/recording-template).
 *
 * livekit-egress starts a Room Composite recording with customBaseUrl pointing
 * here for every recording layout except Gallery (which uses LiveKit's own
 * grid). Egress opens this page in a headless browser as a hidden participant
 * with ?url=…&token=…&layout=…, records whatever it draws plus the audio it
 * plays, starts when it logs START_RECORDING and stops on END_RECORDING.
 *
 * What it draws comes from the room metadata the host sets (the spotlight
 * order and the recording layout), through the same resolveStage every
 * participant uses, so the recording never depends on any viewer's screen.
 */

export default function RecordingTemplatePage() {
  const params = useMemo(() => new URLSearchParams(window.location.search), []);
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [layout, setLayout] = useState<MeetingLayoutState>(DEFAULT_LAYOUT_STATE);
  const [activeSpeaker, setActiveSpeaker] = useState<string | null>(null);
  const audioRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const url = params.get('url');
    const token = params.get('token');
    const layoutParam = params.get('layout') as RecordingLayout | null;
    if (!url || !token) {
      console.error('recording template: missing url or token');
      return;
    }
    const room = new Room({ adaptiveStream: false, dynacast: false });
    const refresh = () => setTiles(readTiles(room));
    const readLayout = () => {
      const fromRoom = layoutFromRoomMetadata(room.metadata);
      const base = fromRoom ?? { ...DEFAULT_LAYOUT_STATE };
      // The layout egress was started with wins until the host changes it.
      if (!fromRoom && layoutParam && RECORDING_LAYOUTS.includes(layoutParam)) base.recordingLayout = layoutParam;
      setLayout(base);
    };
    let started = false;

    room
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack) => {
        if (track.kind === Track.Kind.Audio && audioRef.current) {
          const el = track.attach();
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
      .on(RoomEvent.ParticipantConnected, refresh)
      .on(RoomEvent.ParticipantDisconnected, refresh)
      .on(RoomEvent.RoomMetadataChanged, readLayout)
      .on(RoomEvent.ActiveSpeakersChanged, (speakers: Participant[]) => {
        const first = speakers.find((s) => !s.isLocal);
        // Same idea as the meeting's debounce: keep the last speaker through silence.
        if (first) setActiveSpeaker(first.identity);
        refresh();
      })
      .on(RoomEvent.Disconnected, () => {
        console.log('END_RECORDING');
      });

    room.connect(url, token).then(() => {
      readLayout();
      refresh();
      if (!started) {
        started = true;
        // Egress starts recording on this line.
        console.log('START_RECORDING');
      }
    }).catch((err) => {
      console.error('recording template: connect failed', err);
    });

    return () => { room.disconnect(); };
  }, [params]);

  return (
    <div className="fixed inset-0 overflow-hidden bg-black">
      <CompositeStage tiles={tiles} layout={layout} activeSpeaker={activeSpeaker} />
      <div ref={audioRef} className="hidden" />
    </div>
  );
}
