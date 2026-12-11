import React, { useEffect, useRef } from 'react';
import { Room, Track, type RemoteTrack, type RemoteParticipant } from 'livekit-client';
import { gridColumns, recordingStageState, resolveStage, type MeetingLayoutState } from '../layout/meetingLayout';

/**
 * The composite "stage" picture: what the webinar/recording egress records
 * (RecordingTemplatePage) and, since 2026-12-11, what live webinar attendees
 * watch directly over WebRTC (WebinarLiveView). Both draw from the same room
 * metadata (spotlight order + recording layout) through resolveStage, so the
 * live attendee view matches the HLS stream / recording exactly.
 */

export interface Tile {
  identity: string;
  name: string;
  camera?: RemoteTrack;
  screen?: RemoteTrack;
  isSpeaking: boolean;
  /** An OBS/encoder feed published through livekit-ingress. */
  isIngress: boolean;
}

// livekit-ingress publishes the OBS feed as "host-<channel or meeting id>";
// real participants are identified by their user id.
const isIngressIdentity = (identity: string) => identity.startsWith('host-');

export const VideoEl: React.FC<{ track?: RemoteTrack; fit?: 'cover' | 'contain' }> = ({ track, fit = 'cover' }) => {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !track) return;
    track.attach(el);
    return () => { track.detach(el); };
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted className={`absolute inset-0 h-full w-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`} />;
};

export const PersonTile: React.FC<{ tile: Tile }> = ({ tile }) => (
  <div className="relative h-full w-full overflow-hidden rounded-lg bg-gray-900">
    {tile.camera ? (
      <VideoEl track={tile.camera} />
    ) : (
      <div className="absolute inset-0 flex items-center justify-center bg-gradient-to-br from-purple-600 to-indigo-700">
        <div className="flex h-24 w-24 items-center justify-center rounded-full bg-white/20 text-4xl font-bold text-white">
          {tile.name.charAt(0).toUpperCase()}
        </div>
      </div>
    )}
    <div className="absolute bottom-2 left-2 rounded bg-black/60 px-2 py-0.5 text-sm text-white">{tile.name}</div>
  </div>
);

export function readTiles(room: Room): Tile[] {
  const out: Tile[] = [];
  const shadows: RemoteParticipant[] = [];
  room.remoteParticipants.forEach((p: RemoteParticipant) => {
    // The translation bot never appears on a recording.
    if (p.identity.startsWith('rlt-bot-')) return;
    if (p.identity.endsWith('-screenshare')) { shadows.push(p); return; }
    const camera = p.getTrackPublication(Track.Source.Camera);
    const screen = p.getTrackPublication(Track.Source.ScreenShare);
    out.push({
      identity: p.identity,
      name: p.name || p.identity,
      camera: camera?.track && !camera.isMuted ? (camera.track as RemoteTrack) : undefined,
      screen: screen?.track ? (screen.track as RemoteTrack) : undefined,
      isSpeaking: p.isSpeaking,
      isIngress: isIngressIdentity(p.identity),
    });
  });
  // Native Android screen share comes from a "<identity>-screenshare" shadow
  // participant: merge it into the real participant's tile.
  for (const shadow of shadows) {
    const real = out.find((t) => t.identity === shadow.identity.slice(0, -'-screenshare'.length));
    const screen = shadow.getTrackPublication(Track.Source.ScreenShare);
    if (real && !real.screen && screen?.track) real.screen = screen.track as RemoteTrack;
  }
  return out;
}

export function CompositeStage({ tiles, layout, activeSpeaker }: {
  tiles: Tile[];
  layout: MeetingLayoutState;
  activeSpeaker: string | null;
}) {
  const recState = recordingStageState(layout);
  const stage = resolveStage({
    state: recState,
    participants: tiles.map((t) => ({ sessionId: t.identity, isSpeaking: t.isSpeaking, hasScreenShare: !!t.screen })),
    activeSpeakerId: activeSpeaker,
    includeLocalInThumbnails: true,
  });
  const byId = new Map(tiles.map((t) => [t.identity, t] as const));
  const main = stage.main.map((id) => byId.get(id)).filter(Boolean) as Tile[];
  const thumbs = stage.thumbnails.map((id) => byId.get(id)).filter(Boolean) as Tile[];
  const sharer = stage.screenOf ? byId.get(stage.screenOf) : undefined;
  // An OBS feed is already the producer's finished mix (a shared screen,
  // slides, cameras), so it takes the whole frame, uncropped.
  const obsFeed = tiles.find((t) => t.isIngress && (t.camera || t.screen));

  let body: React.ReactNode;
  if (tiles.length === 0) {
    body = <div className="flex h-full items-center justify-center text-2xl text-white/60">Waiting for participants…</div>;
  } else if (obsFeed) {
    body = <VideoEl track={obsFeed.camera ?? obsFeed.screen} fit="contain" />;
  } else if (stage.kind === 'screen' && sharer?.screen) {
    body = (
      <div className="flex h-full flex-col gap-3 p-3">
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-lg bg-black">
          <VideoEl track={sharer.screen} fit="contain" />
        </div>
        {main.length > 0 && (
          <div className={`mx-auto grid h-[26%] shrink-0 gap-3 ${main.length > 1 ? 'w-[60%] grid-cols-2' : 'w-[30%] grid-cols-1'}`}>
            {main.map((t) => <PersonTile key={t.identity} tile={t} />)}
          </div>
        )}
        {/* Recordings keep their audience strip to Screen + Gallery; the live
            meeting also shows it under Screen + Speaker / Dual. */}
        {stage.screenMode === 'screen-gallery' && thumbs.length > 0 && (
          <div className="flex h-[16%] shrink-0 gap-2">
            {thumbs.slice(0, 8).map((t) => <div key={t.identity} className="aspect-video h-full"><PersonTile tile={t} /></div>)}
          </div>
        )}
      </div>
    );
  } else if (stage.kind === 'dual') {
    body = (
      <div className="grid h-full grid-cols-2 items-center gap-3 p-3">
        {main.map((t) => <div key={t.identity} className="aspect-video w-full"><PersonTile tile={t} /></div>)}
      </div>
    );
  } else if (stage.kind === 'speaker' && main[0]) {
    body = (
      <div className="flex h-full flex-col gap-3 p-3">
        <div className="min-h-0 flex-1"><PersonTile tile={main[0]} /></div>
        {thumbs.length > 0 && (
          <div className="flex h-[16%] shrink-0 justify-center gap-2">
            {thumbs.slice(0, 8).map((t) => <div key={t.identity} className="aspect-video h-full"><PersonTile tile={t} /></div>)}
          </div>
        )}
      </div>
    );
  } else {
    const list = stage.kind === 'multi' ? main : thumbs.length ? thumbs : tiles;
    const shown = list.slice(0, 16);
    const cols = shown.length > 9 ? 4 : gridColumns(shown.length);
    body = (
      <div className="grid h-full gap-3 p-3" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: '1fr' }}>
        {shown.map((t) => <PersonTile key={t.identity} tile={t} />)}
      </div>
    );
  }

  return <>{body}</>;
}
