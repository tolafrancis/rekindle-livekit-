import React, { useEffect, useRef, useState, useCallback, useMemo, createContext, useContext } from 'react';
import type { TrackAttachSource } from '@rekindle/types/videoRoom';
import { Card, CardContent } from '@rekindle/ui/card';
import { Button } from '@rekindle/ui/button';
import { Badge } from '@rekindle/ui/badge';
import { Popover, PopoverTrigger, PopoverContent } from '@rekindle/ui/popover';
import { useDailyRoom, DailyParticipantInfo } from '../useDailyRoom';
import { isLiveKitBackend } from '../videoBackend';
import { trackMeetingParticipant } from '../meetingStreamControl';
import { HostControlPanel } from './HostControlPanel';
import { RoomChatSidebar } from './RoomChatSidebar';
import { ReactionButton } from './MeetingReactions';
import { ParticipantTileMenu, type LayoutActions } from './MeetingLayoutControls';
import { MeetingControlsMenu } from './MeetingControlsMenu';
import { LiveScriptureSidebar } from './LiveScriptureSidebar';
import { ScreenShareControls, type ScreenShareControlsHandle } from './ScreenShareControls';
import { ParticipantStrip } from './ParticipantStrip';
import { MeetingCapacityBanner } from './MeetingCapacityBanner';
import { MeetingBackstage, type BackstageReadyState } from './MeetingBackstage';
import type { ScriptureControlState } from './FloatingTranslationButton';
import { gridColumns, resolveStage } from '../layout/meetingLayout';
import {
  Mic, MicOff, Video, VideoOff, Phone, PhoneOff,
  Monitor, MonitorOff, Users, Clock, Loader2, AlertCircle,
  Maximize2, Minimize2, Settings, VolumeX, Volume2, CheckCircle2,
  XCircle, HelpCircle, X, MessageSquare, Hand, Circle, Square, Pin, Sparkles, Shield, PictureInPicture2, WifiOff,
  LogOut, BookOpen, MoreHorizontal, ChevronDown, ChevronUp, ChevronLeft, ChevronRight, LayoutGrid,
} from 'lucide-react';
import { supabase } from '@rekindle/supabase';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { useAuth } from '@rekindle/features/AuthContext';
import { useActiveCallOptional } from '../ActiveCallContext';
import { useAudioOutput } from '../AudioOutputContext';
import { useDuckedVolume } from '../translationDuck';
import { useToast } from '@rekindle/ui/use-toast';
import { Alert, AlertDescription } from '@rekindle/ui/alert';
import { Progress } from '@rekindle/ui/progress';
import { Capacitor } from '@capacitor/core';
import type { LiveCaptionsBridge } from '../useLiveCaptions';

interface DailyVideoCallProps {
  roomName: string;
  userName: string;
  userId: string;
  isHost: boolean;
  sessionId?: string;
  onCallEnd?: () => void;
  onSessionComplete?: (duration: number) => void;
  /** Host's "End meeting for everyone": the page's own end-for-all (marks the
   *  meeting ended, stops translation, closes the LiveKit room). Without it
   *  the call just closes the LiveKit room. */
  onEndForAll?: () => Promise<void> | void;
  showControls?: boolean;
  autoJoin?: boolean;
  meetingId?: string;
  /** LiveKit role-derivation: which DB table holds this meeting's host_id.
   *  Defaults to 'meeting' (the `meetings` table). */
  meetingKind?: 'meeting' | 'ministry_meeting' | 'channel_meeting' | 'channel' | 'ministry_webinar';
  showParticipantList?: boolean;
  onAdmitParticipant?: (participantId: string) => void;
  onRemoveParticipant?: (participantId: string) => void;
  /** Hide the control bar's own built-in Chat button (real bug found live,
   *  2026-09-22: WebinarStage.tsx has its OWN correctly-wired Chat/Q&A/Polls/
   *  Speakers "Manage webinar" panel, but this component's generic Chat
   *  button/RoomChatSidebar renders regardless and is a SEPARATE,
   *  disconnected conversation — a host could send a message here that the
   *  webinar's real audience-facing chat never shows at all. Defaults to
   *  true (shown) so every existing plain-meeting caller is unaffected. */
  showChatButton?: boolean;
  /** Same reasoning as showChatButton, for the "Manage"/Host Controls button
   *  (waiting-room admit/deny — a regular-meeting concept webinars don't
   *  use; audience never has a waiting room, they're HLS-only viewers).
   *  Defaults to true. */
  showHostControlsButton?: boolean;
  /** Extra buttons rendered inline in the real control bar, styled like the
   *  built-in ones (same circular button/icon/label shape) — for a caller
   *  like WebinarStage.tsx that suppresses the generic, disconnected Chat/
   *  Host Controls buttons above but still needs its OWN correctly-wired
   *  Chat/Q&A/Polls buttons to live among the actual controls, not buried in
   *  a separate top-right overlay a host has no reason to open (real report,
   *  2026-09-22: "you can't know if a message entered until you click
   *  manage and go to chats"). Rendered after Screen Share, before whichever
   *  of the built-in Chat/Host Controls/Recording/End buttons are enabled. */
  extraControlButtons?: React.ReactNode;
  /** Whether the meeting was created with recording enabled (subscription-gated) */
  enableRecording?: boolean;
  /** When set (webinar mode, host only), push an RTMP stream to this URL so attendees can watch via HLS */
  liveStreamRtmpUrl?: string;
  /** Fired when a side panel (chat or host controls) opens/closes, so the parent
   *  overlay can hide its own chrome (Copy Link / End) that would collide with it. */
  onSidePanelToggle?: (open: boolean) => void;
  /** Broadcast a reaction emoji — wired to the mini-player's reaction button so the
   *  host can react while the call is minimized (the overlay bar is hidden then). */
  onReact?: (emoji: string) => void;
  /** Raise-hand lives inside useDailyRoom (internal to this component); this lets
   *  the parent render its own Raise Hand button — e.g. beside its floating
   *  ReactionButton — instead of it living in the control bar. Fired on mount and
   *  whenever handRaised changes. */
  onRaiseHandStateChange?: (state: { handRaised: boolean; raiseHand: () => void; lowerHand: () => void; toggleHand: () => void }) => void;
  /** Virtual-background/effects picker lives inside useDailyRoom (internal to this
   *  component); this lets the parent render its own Background button — e.g.
   *  beside its floating ReactionButton and Raise Hand button — instead of it
   *  living in the control bar (which was cramped on mobile). `isNative` tells the
   *  parent which trigger to render: EffectsButton (native — bundles audio-output
   *  too) or VirtualBackgroundButton (web). Fired on mount and whenever
   *  videoBackground changes. */
  onBackgroundStateChange?: (state: { videoBackground: string; setVideoBackground: (mode: string) => void; isNative: boolean }) => void;
  /** ReKindle Live Translation — same lift-state-to-parent pattern as
   *  onBackgroundStateChange/onRaiseHandStateChange, so the parent can render
   *  its own floating language-picker/status control instead of it living in
   *  the control bar. `tracks` is every "rlt-translated-{lang}" track
   *  currently published in the room; empty means no translation bot has
   *  joined. Fired on mount and whenever the track list or selection changes. */
  onTranslationControlsChange?: (state: {
    tracks: Array<{ language: string; botIdentity: string }>;
    currentLanguage: string | null;
    setLanguage: (language: string | null, originalSpeakerIdentity?: string) => void;
    /** Every other real (non-bot, non-local) participant currently in the
     *  room — for FloatingTranslationButton's host-only "Now captioning"
     *  picker (2026-09-23, captions pipeline review Phase 3, "Option C":
     *  live speaker hand-off). Reuses this same lift-state-to-parent
     *  pattern as tracks/currentLanguage above rather than threading a new
     *  prop through every caller individually. */
    participants: Array<{ identity: string; name: string }>;
  }) => void;
  /** On-demand captions (agents/captions) — same lift-state-to-parent
   *  pattern: the bridge while connected, null otherwise. The parent drives
   *  it with useLiveCaptions and renders CaptionsButton + CaptionOverlay. */
  onCaptionsBridgeChange?: (bridge: LiveCaptionsBridge | null) => void;
  /** Host/co-host controls lifted to the parent, same pattern as
   *  onTranslationControlsChange — WebinarStage renders its own people panel
   *  (mute, spotlight) from this instead of the generic HostControlPanel.
   *  Only fired while the local user is a moderator; null otherwise. */
  onModeratorControlsChange?: (controls: ModeratorControls | null) => void;
  /** Fires with whether the local user is a moderator (host or co-host),
   *  on join and whenever they're made or removed as co-host (2026-11-21:
   *  meeting co-hosts get Live Scripture controls). */
  onModeratorChange?: (isModerator: boolean) => void;
  /** Live Scripture's control state, lifted from FloatingTranslationButton.tsx
   *  (see its ScriptureControlState doc comment) — the toggle button lives
   *  in the control bar (replacing the old Layout slot) and its panel opens
   *  as a side panel like Chat/Host Controls, both rendered here so they sit
   *  among the call's own real controls instead of buried in a popover. */
  scriptureControl?: ScriptureControlState | null;
  /** The parent's secondary call controls (reactions, raise hand, speaker,
   *  live translation, captions…). Rendered here, ONCE, so their state is
   *  never duplicated: a floating row just above the control bar from tablet
   *  width up, and inside the control bar's "More" tray on phones, where the
   *  bottom bar only shows Mic, Camera, Chat, More and Leave. */
  secondaryControls?: React.ReactNode;
}

export interface ModeratorControls {
  /** Everyone in the room, local user included. `id` is the LiveKit identity
   *  (the user id) — the same id the spotlight and moderation calls take. */
  participants: Array<{ id: string; name: string; isLocal: boolean; hasAudio: boolean; role: string }>;
  spotlightIds: string[];
  mute: (id: string) => void;
  muteAll: () => void;
  spotlight: (id: string) => void;
  removeSpotlight: (id: string) => void;
}

const formatDuration = (seconds: number): string => {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  
  if (hours > 0) {
    return `${hours}:${minutes.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  }
  return `${minutes}:${secs.toString().padStart(2, '0')}`;
};

// Audio Status Indicator Component
const AudioStatusIndicator: React.FC<{
  status: 'detecting' | 'active' | 'blocked' | 'inactive';
  level?: number;
}> = ({ status, level = 0 }) => {
  const { t } = useLanguage();
  const getStatusConfig = () => {
    switch (status) {
      case 'detecting':
        return {
          icon: HelpCircle,
          text: t('dailyVideoCall', 'detectingMicrophone', 'Detecting microphone...'),
          color: 'text-yellow-500',
          bgColor: 'bg-yellow-50 border-yellow-200'
        };
      case 'active':
        return {
          icon: CheckCircle2,
          text: t('dailyVideoCall', 'microphoneActive', 'Microphone active'),
          color: 'text-green-500',
          bgColor: 'bg-green-50 border-green-200'
        };
      case 'blocked':
        return {
          icon: XCircle,
          text: t('dailyVideoCall', 'microphoneBlocked', 'Microphone blocked'),
          color: 'text-red-500',
          bgColor: 'bg-red-50 border-red-200'
        };
      case 'inactive':
        return {
          icon: MicOff,
          text: t('dailyVideoCall', 'microphoneInactive', 'Microphone inactive'),
          color: 'text-gray-500',
          bgColor: 'bg-gray-50 border-gray-200'
        };
    }
  };

  const config = getStatusConfig();
  const Icon = config.icon;

  return (
    <div className={`flex items-center gap-3 p-3 border rounded-lg ${config.bgColor}`}>
      <Icon className={`h-5 w-5 ${config.color}`} />
      <div className="flex-1">
        <p className={`text-sm font-medium ${config.color}`}>{config.text}</p>
        {status === 'active' && level > 0 && (
          <div className="mt-1">
            <Progress value={level} className="h-1" />
          </div>
        )}
      </div>
    </div>
  );
};

// Test Microphone Component - releases resources before joining
const TestMicrophone: React.FC<{
  onTestComplete: (success: boolean) => void;
  onStopTest?: () => void;
}> = ({ onTestComplete, onStopTest }) => {
  const { t } = useLanguage();
  const [isTesting, setIsTesting] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [status, setStatus] = useState<'detecting' | 'active' | 'blocked'>('detecting');
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const animationFrameRef = useRef<number | null>(null);

  const stopTest = useCallback(() => {
    console.log('[TestMicrophone] Stopping test and releasing resources...');
    
    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }
    
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => {
        track.stop();
        console.log('[TestMicrophone] Stopped track:', track.kind);
      });
      streamRef.current = null;
    }
    
    if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
      audioContextRef.current.close().catch(console.error);
      audioContextRef.current = null;
    }
    
    analyserRef.current = null;
    setIsTesting(false);
    setAudioLevel(0);
    
    onStopTest?.();
  }, [onStopTest]);

  const startTest = async () => {
    // Stop any existing test first
    stopTest();
    
    setIsTesting(true);
    setStatus('detecting');

    try {
      console.log('[TestMicrophone] Requesting microphone access...');
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        } 
      });
      streamRef.current = stream;
      console.log('[TestMicrophone] Got microphone stream');

      const audioContext = new AudioContext();
      audioContextRef.current = audioContext;
      
      const analyser = audioContext.createAnalyser();
      analyserRef.current = analyser;
      analyser.fftSize = 256;
      
      const source = audioContext.createMediaStreamSource(stream);
      source.connect(analyser);

      const dataArray = new Uint8Array(analyser.frequencyBinCount);

      const updateLevel = () => {
        if (!analyserRef.current || !streamRef.current) return;
        
        analyserRef.current.getByteFrequencyData(dataArray);
        const average = dataArray.reduce((a, b) => a + b) / dataArray.length;
        const level = Math.min(100, (average / 128) * 100);
        
        setAudioLevel(level);
        setStatus('active');
        
        animationFrameRef.current = requestAnimationFrame(updateLevel);
      };

      updateLevel();
      onTestComplete(true);
      console.log('[TestMicrophone] Test started successfully');

    } catch (error) {
      console.error('[TestMicrophone] Microphone test failed:', error);
      setStatus('blocked');
      onTestComplete(false);
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopTest();
    };
  }, [stopTest]);

  // Expose stopTest for parent to call
  useEffect(() => {
    // Store reference for external access
    (window as any).__stopMicTest = stopTest;
    return () => {
      delete (window as any).__stopMicTest;
    };
  }, [stopTest]);

  return (
    <div className="space-y-3">
      <AudioStatusIndicator status={status} level={audioLevel} />
      
      <div className="flex gap-2">
        {!isTesting ? (
          <Button onClick={startTest} variant="outline" className="w-full">
            <Mic className="h-4 w-4 mr-2" />
            {t('dailyVideoCall', 'testMicrophone', 'Test Microphone')}
          </Button>
        ) : (
          <Button onClick={stopTest} variant="outline" className="w-full">
            <MicOff className="h-4 w-4 mr-2" />
            {t('dailyVideoCall', 'stopTest', 'Stop Test')}
          </Button>
        )}
      </div>

      {status === 'blocked' && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t('dailyVideoCall', 'micBlockedHelp', 'Microphone access is blocked. Please enable microphone permissions in your browser settings.')}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};

// Video Status Indicator Component
const VideoStatusIndicator: React.FC<{
  status: 'inactive' | 'detecting' | 'active' | 'blocked';
}> = ({ status }) => {
  const { t } = useLanguage();
  const getStatusConfig = () => {
    switch (status) {
      case 'detecting':
        return {
          icon: HelpCircle,
          text: t('dailyVideoCall', 'detectingCamera', 'Detecting camera...'),
          color: 'text-yellow-500',
          bgColor: 'bg-yellow-50 border-yellow-200'
        };
      case 'active':
        return {
          icon: CheckCircle2,
          text: t('dailyVideoCall', 'cameraActive', 'Camera active'),
          color: 'text-green-500',
          bgColor: 'bg-green-50 border-green-200'
        };
      case 'blocked':
        return {
          icon: XCircle,
          text: t('dailyVideoCall', 'cameraBlocked', 'Camera blocked'),
          color: 'text-red-500',
          bgColor: 'bg-red-50 border-red-200'
        };
      case 'inactive':
      default:
        return {
          icon: VideoOff,
          text: t('dailyVideoCall', 'cameraInactive', 'Camera inactive'),
          color: 'text-gray-500',
          bgColor: 'bg-gray-50 border-gray-200'
        };
    }
  };

  const config = getStatusConfig();
  const Icon = config.icon;

  return (
    <div className={`flex items-center gap-3 p-3 border rounded-lg ${config.bgColor}`}>
      <Icon className={`h-5 w-5 ${config.color}`} />
      <p className={`text-sm font-medium ${config.color}`}>{config.text}</p>
    </div>
  );
};

// Serializable camera device info (MediaDeviceInfo is not cloneable)
interface CameraDevice {
  deviceId: string;
  label: string;
  kind: string;
  groupId: string;
}

// Test Camera Component - releases resources before joining
const TestCamera: React.FC<{
  onTestComplete: (success: boolean) => void;
  onStopTest?: () => void;
  onCameraSelect?: (deviceId: string) => void;
}> = ({ onTestComplete, onStopTest, onCameraSelect }) => {
  const { t } = useLanguage();
  const [isTesting, setIsTesting] = useState(false);
  const [status, setStatus] = useState<'inactive' | 'detecting' | 'active' | 'blocked'>('inactive');
  const [availableCameras, setAvailableCameras] = useState<CameraDevice[]>([]);
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');
  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);

  // Populate available cameras on mount so selection is ready before testing
  useEffect(() => {
    getAvailableCameras();
  }, []);

  // Effect to attach stream to video element when both are available
  useEffect(() => {
    const attachStream = async () => {
      if (videoRef.current && streamRef.current && isTesting) {
        console.log('[TestCamera] Attaching stream to video element');
        try {
          videoRef.current.srcObject = streamRef.current;
          await videoRef.current.play();
          console.log('[TestCamera] Video playback started successfully');
        } catch (e) {
          console.error('[TestCamera] Error playing video:', e);
        }
      }
    };
    
    attachStream();
  }, [isTesting, status]); // Re-run when testing state or status changes

  const stopTest = useCallback(() => {
    console.log('[TestCamera] Stopping test and releasing resources...');
    
    // First, clear the video element
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
    
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => {
        track.stop();
        console.log('[TestCamera] Stopped track:', track.kind, track.label);
      });
      streamRef.current = null;
    }
    
    setIsTesting(false);
    setStatus('inactive');
    
    onStopTest?.();
  }, [onStopTest]);

  // Get available cameras - extract serializable properties only
  const getAvailableCameras = async () => {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      // Extract only serializable properties from MediaDeviceInfo objects
      const cameras: CameraDevice[] = devices
        .filter(device => device.kind === 'videoinput')
        .map(device => ({
          deviceId: device.deviceId,
          label: device.label || `Camera ${device.deviceId.slice(0, 8)}`,
          kind: device.kind,
          groupId: device.groupId
        }));
      
      console.log('[TestCamera] Available cameras:', cameras);
      setAvailableCameras(cameras);
      
      if (cameras.length > 0 && !selectedCameraId) {
        setSelectedCameraId(cameras[0].deviceId);
        onCameraSelect?.(cameras[0].deviceId);
      }
      
      return cameras;
    } catch (error) {
      console.error('[TestCamera] Error getting cameras:', error);
      return [];
    }
  };


  const startTest = async (cameraId?: string) => {
    // Stop any existing test first
    stopTest();
    
    // Small delay to ensure cleanup is complete
    await new Promise(resolve => setTimeout(resolve, 100));
    
    setIsTesting(true);
    setStatus('detecting');

    try {
      console.log('[TestCamera] Requesting camera access...', cameraId ? `deviceId: ${cameraId}` : 'default camera');
      
      const constraints: MediaStreamConstraints = {
        video: cameraId 
          ? { deviceId: { exact: cameraId } } 
          : { 
              width: { ideal: 1280 },
              height: { ideal: 720 },
              facingMode: 'user'
            }
      };
      
      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      streamRef.current = stream;
      
      const videoTrack = stream.getVideoTracks()[0];
      console.log('[TestCamera] Got camera stream, track:', videoTrack?.label, 'enabled:', videoTrack?.enabled, 'readyState:', videoTrack?.readyState);

      // Directly attach to video element if available
      if (videoRef.current) {
        console.log('[TestCamera] Video ref available, attaching stream directly');
        videoRef.current.srcObject = stream;
        
        // Wait for video to be ready
        videoRef.current.onloadedmetadata = () => {
          console.log('[TestCamera] Video metadata loaded, playing...');
          videoRef.current?.play()
            .then(() => {
              console.log('[TestCamera] Video playback started');
            })
            .catch(e => {
              console.error('[TestCamera] Play failed:', e);
            });
        };
      }
      
      // Get available cameras after permission is granted
      await getAvailableCameras();
      
      setStatus('active');
      onTestComplete(true);
      console.log('[TestCamera] Test started successfully');

    } catch (error: any) {
      console.error('[TestCamera] Camera test failed:', error?.name, error?.message);
      setStatus('blocked');
      setIsTesting(false);
      onTestComplete(false);
    }
  };

  // Switch camera
  const switchCamera = async (newCameraId: string) => {
    console.log('[TestCamera] Switching to camera:', newCameraId);
    setSelectedCameraId(newCameraId);
    onCameraSelect?.(newCameraId);
    if (isTesting) {
      await startTest(newCameraId);
    }
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopTest();
    };
  }, [stopTest]);

  // Expose stopTest for parent to call
  useEffect(() => {
    (window as any).__stopCameraTest = stopTest;
    return () => {
      delete (window as any).__stopCameraTest;
    };
  }, [stopTest]);

  return (
    <div className="space-y-3">
      {/* Video Preview - Always render the video element, just hide when not active */}
      <div className={`relative aspect-video bg-gray-900 rounded-lg overflow-hidden ${!isTesting ? 'hidden' : ''}`}>
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="w-full h-full object-cover mirror"
          style={{ transform: 'scaleX(-1)' }} // Mirror the preview
        />
        {status === 'active' && (
          <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between">
            <Badge className="bg-green-500/80 text-white text-xs">
              <Video className="h-3 w-3 mr-1" />
              {t('dailyVideoCall', 'preview', 'Preview')}
            </Badge>
          </div>
        )}
        {status === 'detecting' && (
          <div className="absolute inset-0 flex items-center justify-center bg-gray-900/80">
            <div className="text-center text-white">
              <Loader2 className="h-8 w-8 mx-auto mb-2 animate-spin" />
              <p className="text-sm">{t('dailyVideoCall', 'startingCamera', 'Starting camera...')}</p>
            </div>
          </div>
        )}
      </div>
      
      {/* Camera not active placeholder */}
      {!isTesting && (
        <div className="aspect-video bg-gray-100 rounded-lg flex items-center justify-center border-2 border-dashed border-gray-300">
          <div className="text-center text-gray-500">
            <VideoOff className="h-10 w-10 mx-auto mb-2 opacity-50" />
            <p className="text-sm">{t('dailyVideoCall', 'cameraPreviewPlaceholder', 'Camera preview will appear here')}</p>
          </div>
        </div>
      )}
      
      <VideoStatusIndicator status={status} />
      
      {/* Camera selector - show whenever cameras are available */}
      {availableCameras.length > 0 && (
        <div className="space-y-2">
          <label className="text-sm font-medium text-gray-700">{t('dailyVideoCall', 'selectCamera', 'Select Camera')}</label>
          <select
            value={selectedCameraId}
            onChange={(e) => switchCamera(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 rounded-md text-sm focus:outline-none focus:ring-2 focus:ring-purple-500"
          >
            {availableCameras.map((camera, index) => (
              <option key={camera.deviceId} value={camera.deviceId}>
                {camera.label || t('dailyVideoCall', 'cameraN', 'Camera {n}').replace('{n}', String(index + 1))}
              </option>
            ))}
          </select>
        </div>
      )}
      
      <div className="flex gap-2">
        {!isTesting ? (
          <Button onClick={() => startTest(selectedCameraId || undefined)} variant="outline" className="w-full">
            <Video className="h-4 w-4 mr-2" />
            {t('dailyVideoCall', 'testCamera', 'Test Camera')}
          </Button>
        ) : (
          <Button onClick={stopTest} variant="outline" className="w-full">
            <VideoOff className="h-4 w-4 mr-2" />
            {t('dailyVideoCall', 'stopPreview', 'Stop Preview')}
          </Button>
        )}
      </div>

      {status === 'blocked' && (
        <Alert variant="destructive">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>
            {t('dailyVideoCall', 'cameraBlockedHelp', 'Camera access is blocked. Please enable camera permissions in your browser settings.')}
          </AlertDescription>
        </Alert>
      )}
    </div>
  );
};





// Waiting Room Component
const WaitingRoom: React.FC<{
  roomName: string;
  userName: string;
  isHost: boolean;
  hostHasJoined: boolean;
  onCancel: () => void;
}> = ({ roomName, userName, isHost, hostHasJoined, onCancel }) => {
  const { t } = useLanguage();
  return (
    <Card className="w-full max-w-lg mx-auto">
      <CardContent className="p-8 text-center">
        <div className="w-20 h-20 mx-auto rounded-full bg-gradient-to-br from-purple-500 to-indigo-600 flex items-center justify-center mb-6">
          <Users className="h-10 w-10 text-white" />
        </div>

        <h3 className="text-xl font-semibold mb-2">
          {isHost ? t('dailyVideoCall', 'readyToStart', 'Ready to Start') : t('dailyVideoCall', 'waitingRoom', 'Waiting Room')}
        </h3>

        <p className="text-gray-500 mb-6">
          {isHost
            ? t('dailyVideoCall', 'aboutToStartMeeting', 'You\'re about to start the meeting "{name}"').replace('{name}', String(roomName))
            : hostHasJoined
              ? t('dailyVideoCall', 'hostWillLetYouIn', 'The host will let you in shortly...')
              : t('dailyVideoCall', 'waitingForHostToStart', 'Waiting for the host to start the meeting...')
          }
        </p>

        {!isHost && (
          <div className="mb-6">
            <div className="flex justify-center mb-4">
              <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
            </div>
            <p className="text-sm text-gray-400">
              {t('dailyVideoCall', 'joinedAs', 'Joined as:')} <strong>{userName}</strong>
            </p>
          </div>
        )}

        <div className="flex gap-3">
          {isHost ? (
            <Button 
              onClick={() => {}} 
              size="lg"
              className="flex-1 bg-green-600 hover:bg-green-700"
            >
              <Video className="h-5 w-5 mr-2" />
              {t('dailyVideoCall', 'startMeeting', 'Start Meeting')}
            </Button>
          ) : null}

          <Button
            onClick={onCancel}
            variant="outline"
            size="lg"
            className={isHost ? 'flex-1' : 'w-full'}
          >
            {t('dailyVideoCall', 'cancel', 'Cancel')}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
};

// LiveKit's attach() for the current call (useDailyRoom.attachTrack). Tiles
// render through it when present, so LiveKit sees every element: adaptive
// stream sizes each video to its tile and pauses it when hidden, autoplay
// blocking is detected (the "Tap to enable sound" banner), and the local
// camera picks up background effects and restarts by itself. Falls back to
// handing the raw track to srcObject if a track isn't attachable yet.
type AttachFn = (identity: string, source: TrackAttachSource, el: HTMLMediaElement) => (() => void) | null;
const TrackAttachContext = createContext<AttachFn | null>(null);

// Participant Video Component with Audio Element
const ParticipantVideo: React.FC<{
  participant: DailyParticipantInfo;
  isLarge?: boolean;
  /** Fill the parent box (w/h 100%) instead of using a fixed aspect ratio.
   *  Used by the mini-player, whose parent already sets the frame size — without
   *  this the aspect-ratio box collapses to zero width and the video goes blank. */
  fill?: boolean;
  /** Hide the name/status overlay (the mini-player draws its own title bar). */
  hideOverlay?: boolean;
  /** With `fill`: letterbox (contain) instead of crop (cover). Gallery and
   *  speaker tiles use this so a phone held upright isn't cropped to a chin. */
  contain?: boolean;
  /** Small tile (screen-share pop-out): smaller avatar, no name under it. */
  compact?: boolean;
}> = ({ participant, isLarge = false, fill = false, hideOverlay = false, contain = false, compact = false }) => {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [videoAttached, setVideoAttached] = useState(false);
  const [avatarError, setAvatarError] = useState(false);
  // A stale/broken uploaded photo shouldn't leave a blank hole forever — fall
  // back to the initial-letter circle. Reset if the URL itself changes (e.g.
  // the user re-uploads mid-call), so a fixed one isn't stuck hidden.
  useEffect(() => { setAvatarError(false); }, [participant.avatarUrl]);
  const attachTrack = useContext(TrackAttachContext);

  // Attach video track - with retry logic for tracks that aren't immediately ready
  useEffect(() => {
    const el = videoRef.current;
    if (attachTrack && el && participant.hasVideo) {
      const detach = attachTrack(participant.sessionId, 'camera', el);
      if (detach) {
        setVideoAttached(true);
        el.play().catch(() => { /* autoplay may defer */ });
        return () => { detach(); setVideoAttached(false); };
      }
    }

    let retryCount = 0;
    const maxRetries = 10;
    let retryTimeout: NodeJS.Timeout | null = null;

    const attachVideo = () => {
      if (!videoRef.current) {
        console.log('[ParticipantVideo] No video ref for:', participant.userName);
        return false;
      }

      // Try to get the video track
      const track = participant.videoTrack;

      if (track && track.readyState === 'live') {
        // FLICKER FIX: if this exact track is already attached, do nothing.
        // Reassigning srcObject to a fresh MediaStream reloads the <video> and
        // flickers on every participant update (mute/unmute, roster refresh, etc.).
        const cur = videoRef.current.srcObject;
        if (cur instanceof MediaStream && cur.getVideoTracks()[0] === track) {
          setVideoAttached(true);
          return true;
        }
        try {
          videoRef.current.srcObject = new MediaStream([track]);
          videoRef.current.play().catch(() => { /* autoplay may defer */ });
          setVideoAttached(true);
          return true;
        } catch (e) {
          console.error('[ParticipantVideo] Error attaching video:', e);
        }
      }

      return false;
    };

    const tryAttach = () => {
      if (attachVideo()) {
        return; // Success
      }
      
      // Retry if we have a track but it's not ready yet
      if (participant.videoTrack && retryCount < maxRetries) {
        retryCount++;
        console.log('[ParticipantVideo] Retrying video attach for:', participant.userName, 'attempt:', retryCount);
        retryTimeout = setTimeout(tryAttach, 500);
      }
    };

    // Gate on hasVideo alone, not videoTrack — normalize() (LiveKitRoomWrapper.ts)
    // already folds mute state into hasVideo (`!!videoTrack && !camera?.isMuted`),
    // but leaves `videoTrack` pointing at the (now-muted) MediaStreamTrack. Toggling
    // the camera off mutes the publication rather than tearing down the track, so
    // `videoTrack` stays truthy and `track.readyState` stays 'live' — the old
    // `hasVideo || videoTrack` check kept attaching that muted track instead of
    // falling through to the avatar fallback below, so the tile just went black
    // instead of showing the "camera off" placeholder.
    if (participant.hasVideo) {
      tryAttach();
    } else {
      // No video - clear the element
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setVideoAttached(false);
    }

    return () => {
      if (retryTimeout) {
        clearTimeout(retryTimeout);
      }
    };
    // `fill` is included so switching into the mini-player (a fresh, empty <video>)
    // re-runs the attach — otherwise the host's own tile could stay a black frame
    // until the camera was toggled (the old "re-toggle to show" bug).
  }, [participant.videoTrack, participant.hasVideo, participant.userName, participant.sessionId, fill, attachTrack]);

  // NOTE: audio is intentionally NOT played here. It's handled by the persistent
  // RemoteAudioLayer so it survives layout changes (screen share / pin / reflow)
  // that unmount these tiles. Playing it here too would double up.

  // Only once something is actually attached: a camera that's on but not
  // playable yet shows the avatar, not a black tile.
  const showVideo = videoAttached && participant.hasVideo;

  return (
    <div className={`relative bg-gray-900 rounded-lg overflow-hidden flex items-center justify-center ${fill ? 'w-full h-full' : isLarge ? 'aspect-video' : 'aspect-square'}`}>
      {/* Always render video element, just hide if no video */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted={participant.isLocal}
        // A freshly-mounted <video> (e.g. the mini-player tile) sometimes has its
        // srcObject set before it can play; nudge it to play once it's ready so the
        // frame actually appears without needing a camera re-toggle.
        onLoadedMetadata={() => { videoRef.current?.play().catch(() => {}); }}
        onCanPlay={() => { videoRef.current?.play().catch(() => {}); }}
        className={`w-full h-full ${fill && !contain ? 'object-cover' : 'object-contain'} ${showVideo ? '' : 'hidden'}`}
        // Your own camera mirrored, like the self-view and every video app.
        style={participant.isLocal ? { transform: 'scaleX(-1)' } : undefined}
      />
      
      {/* Avatar fallback when no video — a real uploaded photo (participant.avatarUrl,
          carried in LiveKit metadata since join) takes priority over the initial-letter
          circle, which stays as the fallback for guests / anyone without a photo. */}
      {!showVideo && (
        <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-purple-600 to-indigo-700">
          <div className="text-center">
            {participant.avatarUrl && !avatarError ? (
              <img
                src={participant.avatarUrl}
                alt=""
                className={`${compact ? 'w-10 h-10' : 'w-16 h-16 mb-2'} mx-auto rounded-full object-cover ring-2 ring-white/30`}
                onError={() => setAvatarError(true)}
              />
            ) : (
              <div className={`${compact ? 'w-10 h-10 text-lg' : 'w-16 h-16 mb-2 text-2xl'} mx-auto rounded-full bg-white/20 flex items-center justify-center text-white font-bold`}>
                {participant.userName.charAt(0).toUpperCase()}
              </div>
            )}
            {/* Only when there's no bottom name label: showing both stacked two
                copies of the name on short filmstrip tiles (2026-12-04). */}
            {!compact && hideOverlay && <p className="text-white text-sm">{participant.userName}</p>}
          </div>
        </div>
      )}
      
      {!hideOverlay && (
      <div className="absolute bottom-0 left-0 right-0 bg-gradient-to-t from-black/70 to-transparent p-2">
        <div className="flex items-center justify-between">
          <span className="text-white text-sm font-medium truncate">
            {participant.userName}
            {participant.isLocal && ` ${t('dailyVideoCall', 'youSuffix', '(You)')}`}
          </span>
          <div className="flex items-center gap-1">
            {participant.hasAudio ? (
              <Mic className="h-4 w-4 text-green-400" />
            ) : (
              <MicOff className="h-4 w-4 text-red-400" />
            )}
            {participant.hasScreenShare && (
              <Monitor className="h-4 w-4 text-blue-400" />
            )}
          </div>
        </div>
      </div>
      )}

      {!hideOverlay && participant.isOwner && (
        <Badge className="absolute top-2 left-2 bg-amber-500 text-xs">{t('dailyVideoCall', 'host', 'Host')}</Badge>
      )}
    </div>
  );
};

// Renders a participant's SCREEN-SHARE track as the main stage. Previously the UI
// only showed a Monitor *icon* when hasScreenShare was true — the shared screen
// track (participant.screenVideoTrack) was never bound to a <video>, so no one
// could actually see the shared screen. Attaches with a short retry because the
// remote track can arrive a beat after the participant object updates.
const ScreenShareView: React.FC<{ participant: DailyParticipantInfo }> = ({ participant }) => {
  const { t } = useLanguage();
  const videoRef = useRef<HTMLVideoElement>(null);
  const attachTrack = useContext(TrackAttachContext);

  useEffect(() => {
    const track = participant.screenVideoTrack;
    const el0 = videoRef.current;
    if (attachTrack && el0 && track) {
      const detach = attachTrack(participant.sessionId, 'screen', el0);
      if (detach) {
        el0.play().catch(() => { /* autoplay may defer until interaction */ });
        return detach;
      }
    }
    let tries = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const attach = () => {
      const el = videoRef.current;
      if (el && track && track.readyState === 'live') {
        const cur = el.srcObject;
        if (!(cur instanceof MediaStream) || cur.getVideoTracks()[0] !== track) {
          el.srcObject = new MediaStream([track]);
          el.play().catch(() => { /* autoplay may defer until interaction */ });
        }
        return;
      }
      if (tries++ < 20) timer = setTimeout(attach, 150); // ~3s window
    };
    attach();
    return () => { if (timer) clearTimeout(timer); if (videoRef.current) videoRef.current.srcObject = null; };
  }, [participant.screenVideoTrack, participant.sessionId, attachTrack]);

  return (
    <div className="flex flex-col h-full gap-2 p-2">
      <div className="relative flex-1 min-h-0 flex items-center justify-center bg-black rounded-xl overflow-hidden">
        {/* absolute inset-0 pins the video to the container box, so a large shared
            screen (e.g. 2560x1440) is letterboxed to fit (object-contain) and can
            NEVER grow the panel to its native resolution. */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className="absolute inset-0 h-full w-full object-contain"
        />
        {/* Bottom-left, not top-centre: at the top it sat under the meeting's
            status bar (Live · timer · icons) and the two overlapped. */}
        <div className="pointer-events-none absolute bottom-2 left-2 flex max-w-[calc(100%-1rem)] items-center gap-1.5 text-white/90 text-[11px] sm:text-xs bg-black/60 backdrop-blur-sm px-2 py-0.5 rounded-full">
          <Monitor className="h-3 w-3 shrink-0" />
          <span className="truncate">{t('dailyVideoCall', 'isSharingScreen', '{name} is sharing their screen').replace('{name}', participant.userName)}</span>
        </div>
      </div>
    </div>
  );
};

// One hidden <audio> for a remote participant, kept alive regardless of the
// visual layout. Audio MUST NOT live inside the video tiles: any layout that
// unmounts them (a screen share taking the stage, pin/unpin, grid reflow) would
// otherwise silently cut that participant's audio.
const RemoteAudio: React.FC<{ participant: DailyParticipantInfo }> = ({ participant }) => {
  const ref = useRef<HTMLAudioElement>(null);
  // Real bug found live (2026-08-19): this element never registered with
  // AudioOutputContext, so picking a device in the Speaker picker did
  // nothing to actual call audio — selectDevice() only ever applies
  // setSinkId to elements that called registerAudioElement, and this was
  // never one of them. Doesn't fix Android's earpiece/speaker limitation
  // (that's a real platform gap, not a wiring bug — see FloatingSpeakerButton's
  // doc comment), but it makes the picker actually work for the cases it
  // legitimately can: Bluetooth headsets, wired headphones, multi-speaker
  // desktop setups.
  const { registerAudioElement, unregisterAudioElement } = useAudioOutput();
  const attachTrack = useContext(TrackAttachContext);
  useDuckedVolume(ref);
  useEffect(() => {
    const track = participant.audioTrack;
    const el = ref.current;
    if (!el || !track || track.readyState !== 'live') return;
    // Through LiveKit: it plays the element and, if the browser blocks
    // autoplay, raises the "Tap to enable sound" banner, whose button
    // (startAudio) resumes every attached element.
    const detach = attachTrack?.(participant.sessionId, 'microphone', el);
    if (detach) {
      registerAudioElement(el);
      return () => { unregisterAudioElement(el); detach(); };
    }
    el.srcObject = new MediaStream([track]);
    registerAudioElement(el);
    // Autoplay can be blocked until a user gesture — resume on the next click
    // (and stop listening once unmounted: this listener used to leak).
    const resume = () => { el.play().catch(() => {}); document.removeEventListener('click', resume); };
    el.play().catch(() => document.addEventListener('click', resume));
    return () => {
      document.removeEventListener('click', resume);
      unregisterAudioElement(el);
      if (el) el.srcObject = null;
    };
  }, [participant.audioTrack, participant.sessionId, attachTrack, registerAudioElement, unregisterAudioElement]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
};

// Always-mounted audio for every remote participant, independent of the grid /
// pinned / screen-share view.
const RemoteAudioLayer: React.FC<{ participants: DailyParticipantInfo[] }> = ({ participants }) => (
  <>{participants.filter((p) => !p.isLocal && p.audioTrack).map((p) => <RemoteAudio key={p.sessionId} participant={p} />)}</>
);

// One hidden <audio> for a remote participant's shared TAB/SCREEN audio (a
// second, separate published track from their mic — see LiveKitRoomWrapper's
// startScreenShare, which now requests `{ audio: true }` so a shared video's
// sound publishes alongside its picture). Kept as its own persistent element
// for the same reason as RemoteAudio: ScreenShareView's <video> is muted (so
// its audio doesn't double up with this element) and can unmount/remount as
// the layout changes, so the audio can't live inside it.
const RemoteScreenAudio: React.FC<{ participant: DailyParticipantInfo }> = ({ participant }) => {
  const ref = useRef<HTMLAudioElement>(null);
  const { registerAudioElement, unregisterAudioElement } = useAudioOutput();
  const attachTrack = useContext(TrackAttachContext);
  useDuckedVolume(ref);
  useEffect(() => {
    const track = participant.screenAudioTrack;
    const el = ref.current;
    if (!el || !track || track.readyState !== 'live') return;
    const detach = attachTrack?.(participant.sessionId, 'screen-audio', el);
    if (detach) {
      registerAudioElement(el);
      return () => { unregisterAudioElement(el); detach(); };
    }
    el.srcObject = new MediaStream([track]);
    registerAudioElement(el);
    const resume = () => { el.play().catch(() => {}); document.removeEventListener('click', resume); };
    el.play().catch(() => document.addEventListener('click', resume));
    return () => {
      document.removeEventListener('click', resume);
      unregisterAudioElement(el);
      if (el) el.srcObject = null;
    };
  }, [participant.screenAudioTrack, participant.sessionId, attachTrack, registerAudioElement, unregisterAudioElement]);
  return <audio ref={ref} autoPlay playsInline className="hidden" />;
};

const RemoteScreenAudioLayer: React.FC<{ participants: DailyParticipantInfo[] }> = ({ participants }) => (
  <>{participants.filter((p) => !p.isLocal && p.screenAudioTrack).map((p) => <RemoteScreenAudio key={`screen-${p.sessionId}`} participant={p} />)}</>
);


export const DailyVideoCall: React.FC<DailyVideoCallProps> = ({
  roomName,
  userName,
  userId,
  isHost,
  sessionId,
  onCallEnd,
  onSessionComplete,
  onEndForAll,
  showControls = true,
  autoJoin = false,
  meetingId,
  meetingKind,
  showParticipantList = false,
  onAdmitParticipant,
  onRemoveParticipant,
  showChatButton = true,
  showHostControlsButton = true,
  extraControlButtons,
  enableRecording = false,
  liveStreamRtmpUrl,
  onSidePanelToggle,
  onReact,
  onRaiseHandStateChange,
  onBackgroundStateChange,
  onTranslationControlsChange,
  onCaptionsBridgeChange,
  onModeratorControlsChange,
  onModeratorChange,
  scriptureControl,
  secondaryControls,
}) => {
  const isNative = Capacitor.isNativePlatform();
  // Phone layout (below Tailwind's `sm`): the bottom bar keeps Mic, Camera,
  // Chat, More and Leave; everything else moves into the "More" tray.
  const [isPhone, setIsPhone] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(max-width: 639px)').matches
      : false,
  );
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia('(max-width: 639px)');
    const onChange = () => setIsPhone(mql.matches);
    onChange();
    mql.addEventListener?.('change', onChange);
    return () => mql.removeEventListener?.('change', onChange);
  }, []);
  // Speaker view's participant strip (2026-12-04, Tola): it sits at the TOP of
  // the stage so it never covers captions or the Live Scripture verse.
  // 2026-12-18 (Tola): it used to drop down on any mouse movement and cover
  // the spotlight / tile controls. It now opens and closes ONLY with its
  // people button.
  // 2026-12-23 (Tola): opened, it has its own row above the speaker, like
  // Zoom, instead of covering them. The button is in the top bar.
  const [stripPinned, setStripPinned] = useState(false);
  // The control bar's real height, published as --call-bar-h so captions and
  // the Live Scripture card (drawn by the pages around this component) sit
  // just above it whether its buttons take one row or two.
  const barObserverRef = useRef<ResizeObserver | null>(null);
  const controlBarRef = useCallback((el: HTMLDivElement | null) => {
    barObserverRef.current?.disconnect();
    barObserverRef.current = null;
    const root = document.documentElement;
    if (!el) { root.style.removeProperty('--call-bar-h'); return; }
    const publish = () => root.style.setProperty('--call-bar-h', `${el.offsetHeight}px`);
    publish();
    if (typeof ResizeObserver !== 'undefined') {
      barObserverRef.current = new ResizeObserver(publish);
      barObserverRef.current.observe(el);
    }
  }, []);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreTrayId = React.useId();
  useEffect(() => { if (!isPhone) setMoreOpen(false); }, [isPhone]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  // iOS Safari has no Fullscreen API for arbitrary elements (only <video>), so
  // requestFullscreen() throws there. Detect support once and hide the button
  // rather than offering a control that silently does nothing on tap.
  const [supportsFullscreen] = useState(() =>
    typeof document !== 'undefined' &&
    !!(document.documentElement.requestFullscreen ||
      (document.documentElement as any).webkitRequestFullscreen)
  );
  const [micTestComplete, setMicTestComplete] = useState(false);
  const [cameraTestComplete, setCameraTestComplete] = useState(false);
  const [audioStatus, setAudioStatus] = useState<'detecting' | 'active' | 'blocked' | 'inactive'>('inactive');
  const [hostHasJoined, setHostHasJoined] = useState(isHost);
  const [meetingEnded, setMeetingEnded] = useState(false);
  // Real bug found live (2026-09-29): clicking "End for All" dropped the
  // connection (leaveRoom() flips isConnected false) before meetingEnded got
  // set — handleMeetingEnded (the realtime-broadcast path other participants
  // take) already set it, but the ACTING host's own direct click never did,
  // so the generic "You've been disconnected" card flashed instead of
  // "Meeting Ended" for the one person who just chose to end it. A ref (not
  // state) is enough: it only needs to be true by the next render, which the
  // isConnected state flip already triggers.
  const isExitingRef = useRef(false);
  // "Ending meeting…" screen (2026-11-06). Leaving the room clears the
  // participant list straight away, but the host's End for All then still
  // waits on the meeting row update, stopping translation and closing the
  // LiveKit room before the page closes the meeting. For that second or two
  // the host used to see an empty, half-torn-down call (the "glitch").
  const [isEnding, setIsEnding] = useState<'ending' | 'leaving' | null>(null);
  // Real bug found live (2026-09-22): a webinar host's LiveKit connection
  // silently dropped mid-broadcast (RoomEvent.Disconnected -> isConnected
  // false) with ZERO visible feedback — no banner, no frozen indicator,
  // nothing. The host's own camera preview kept rendering (it's drawn from
  // the raw local MediaStream, independent of whether the room connection
  // is actually alive), so "the host screen looked completely normal the
  // whole time" while the room had, in fact, gone empty from LiveKit's side
  // — confirmed via the Egress API reporting "Source closed" on the Room
  // Composite feed the audience was watching. The auto-join effect below
  // only ever runs once (mount-only deps), so nothing ever re-attempted the
  // connection either; only a manual page reload would have recovered it.
  // Track whether we've EVER connected so a later drop can be told apart
  // from the normal initial-connect spinner, and surface it explicitly.
  const [wasEverConnected, setWasEverConnected] = useState(false);
  // Private backstage (2026-09-29) — a local-only camera/mic/background check
  // before anyone else in the room can see or hear this person, for every
  // participant. Auto-join is gated on this being true; see MeetingBackstage.
  const [backstageComplete, setBackstageComplete] = useState(false);
  const backstageInitialRef = useRef<BackstageReadyState | null>(null);
  const [waitingParticipants, setWaitingParticipants] = useState<DailyParticipantInfo[]>([]);
  const [recordingStatus, setRecordingStatus] = useState<'idle' | 'starting' | 'recording' | 'stopping' | 'error'>('idle');
  // True while this meeting is being recorded — on the live LiveKit path (see
  // isLiveKitBackend() below) this reflects the livekit-egress recording
  // started via useDailyRoom's startRecording/stopRecording. Replaces Daily
  // cloud recording, which this app no longer uses.
  const [isRecordingActive, setIsRecordingActive] = useState(false);

  // Enhanced control panels
  const [showHostControls, setShowHostControls] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [showScripturePanel, setShowScripturePanel] = useState(false);

  // Tell the parent overlay whenever a side panel is open so it can hide its own
  // top-right chrome (Copy Link / End for All), which would otherwise sit under it.
  useEffect(() => {
    onSidePanelToggle?.(showChat || showHostControls || showScripturePanel);
  }, [showChat, showHostControls, showScripturePanel, onSidePanelToggle]);

  const containerRef = useRef<HTMLDivElement>(null);
  const { toast } = useToast();
  const { t } = useLanguage();
  const { user: authUser } = useAuth();  // members can attach files; guests cannot
  const activeCallCtx = useActiveCallOptional(); // present when hosted by ActiveCallHost


  const isGuestUser = !userId || userId.startsWith('guest-');

  // Self-reported attendance tracking for the host's participant analytics
  // (MeetingParticipantsPanel). Previously this fired per REMOTE tile mount/
  // unmount and wrote under the LOCAL viewer's own userId — every browser
  // watching a participant wrote a row keyed by itself, not that participant,
  // so rows ended up with the wrong name and the local user's own join was
  // never recorded at all. Self-reporting (this browser reports itself, once,
  // on connect/disconnect) is the only version where the row's identity is
  // actually correct.
  const trackParticipantJoin = async () => {
    if (!meetingId || meetingKind === 'channel') return;
    await trackMeetingParticipant(meetingId, userId, userName, isGuestUser, 'join', meetingKind);
  };

  const trackParticipantLeave = async () => {
    if (!meetingId || meetingKind === 'channel') return;
    await trackMeetingParticipant(meetingId, userId, userName, isGuestUser, 'leave', meetingKind);
  };

  // Fire join once per connection, leave on disconnect/unmount. isConnected is
  // destructured from useDailyRoom below, so this effect is defined after that
  // destructure (see the block starting `const { isConnected, ... } = useDailyRoom`).

  // All media control is handled by useDailyRoom - this is the SOLE source of truth
  const {
    isConnected,
    isConnecting,
    isJoining,
    connectionError,
    disconnectReason,
    deleteRoom,
    isReconnecting,
    audioPlaybackBlocked,
    enableAudioPlayback,
    connectionQuality,
    setParticipantVideoSubscribed,
    setParticipantVideoQuality,
    attachTrack,
    participants,
    participantStates,
    localParticipant,
    remoteParticipants,
    participantCount,
    meetingCapacity,
    capacityTurnedAway,
    hasTranslationBot,
    waitingRoomParticipants,
    meetingSettings,
    isRecording,
    isModerator,
    spotlightedParticipantId,
    pinnedParticipantId,
    layoutState,
    layoutLoaded,
    hasSharedLayout,
    handRaised,
    isMicOn,
    isCameraOn,
    isScreenSharing,
    toggleMic,
    toggleCamera,
    videoBackground,
    setVideoBackground,
    startScreenShare,
    stopScreenShare,
    switchActiveDevice,
    joinRoom,
    leaveRoom,
    sessionDuration,
    localVideoRef,
    callObject,
    // Enhanced host controls
    assignRole,
    getParticipantRole,
    muteParticipant,
    allowUnmute,
    requestUnmute,
    muteAll,
    disableParticipantVideo,
    allowVideo,
    requestVideo,
    disableAllVideo,
    removeParticipant,
    admitFromWaitingRoom,
    admitAllFromWaitingRoom,
    rejectFromWaitingRoom,
    lockMeeting,
    updateMeetingSettings,
    startRecording,
    stopRecording,
    pauseRecording,
    resumeRecording,
    spotlightParticipant,
    addToSpotlight,
    removeFromSpotlight,
    clearSpotlights,
    swapSpeakers,
    setLayoutMode,
    setScreenShareMode,
    setRecordingLayout,
    setShowThumbnails,
    pinParticipant,
    raiseHand,
    lowerHand,
    raisedHands,
    chatMessages,
    sendChatMessage,
    translationTracks,
    translationLanguage,
    setTranslationLanguage,
    captionsBridge,
  } = useDailyRoom({
    roomName,
    userName,
    userId,
    isHost,
    sessionId,
    meetingId,
    meetingKind,
    onHostJoined: () => {
      console.log('[DailyVideoCall] Host has joined - callback triggered');
      setHostHasJoined(true);
    },
    onParticipantJoined: (participant) => {
      if (participant.owner) {
        console.log('[DailyVideoCall] Host participant joined');
        setHostHasJoined(true);
      }
    },
    onParticipantLeft: (participant) => {
      if (participant.owner && !isHost) {
        console.log('[DailyVideoCall] Host left meeting');
      }
    }
  });

  // (The one-time "You've joined muted" toast on joining was removed
  // 2026-10-07 at the owner's request.)

  // Hooks must stay at the top level: these were once nested inside an effect
  // (07c9c21), which threw React error #321 the moment a meeting joined.
  const [selectedCameraId, setSelectedCameraId] = useState<string>('');

  // Apply selected camera device upon joining/connecting to the room
  useEffect(() => {
    if (isConnected && selectedCameraId && switchActiveDevice) {
      console.log('[DailyVideoCall] Applying selected camera device:', selectedCameraId);
      switchActiveDevice('videoinput', selectedCameraId);
    }
  }, [isConnected, selectedCameraId, switchActiveDevice]);

  // Token-expiry warning (2026-09-23, real gap flagged in a pre-test
  // pipeline review): livekit-token mints every JWT with a hardcoded 2h TTL
  // and there is no refresh mechanism anywhere in this connection path — a
  // session running longer than 2h gets everyone silently disconnected the
  // instant their token expires, with zero warning. A true seamless hot-swap
  // (reconnect with a fresh token without dropping published tracks) needs
  // deeper changes to LiveKitRoomWrapper's join path than is safe to make
  // without a live session to verify against — this closes the worse half
  // of the gap first: at least warn before it happens, so the drop is
  // expected instead of a mystery, and the existing "You've been
  // disconnected — Rejoin" screen (below) is what recovers it. Timer keyed
  // off the connection actually being established, not mount, so it's
  // accurate regardless of how long the pre-join screen took.
  //
  // Removed 2026-10-10: the premise was wrong. A LiveKit token is only
  // checked when connecting, and the server sends connected clients fresh
  // ones, so nothing happens at 2h; the warning only made people leave and
  // rejoin for no reason. (captions-start, the one thing that re-checked the
  // join token later, now ignores its expiry.)

  // Attendance tracking: report this participant joined once connected, and
  // report them left on disconnect/unmount (tab-close won't fire the cleanup —
  // an inherent limit of any client-side "leave" signal, same as presence
  // elsewhere in this app; acceptable for attendance analytics).
  useEffect(() => {
    if (!isConnected) return;
    trackParticipantJoin();
    return () => { trackParticipantLeave(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, meetingId]);

  // Tell every non-host participant the meeting is being recorded, with a
  // pop-up they close with OK: when the host starts recording, and on joining
  // a meeting that is already being recorded. The host gets their own toast from useDailyRoom's
  // startRecording. Tracks the broadcast meetingSettings.recordingStatus
  // rather than the host-local isRecordingActive/recordingStatus state, which
  // non-hosts never set.
  const recordingNoticeShownRef = useRef(false);
  const [recordingConsentOpen, setRecordingConsentOpen] = useState(false);
  useEffect(() => {
    if (isHost) return;
    if (meetingSettings.recordingStatus === 'recording' && !recordingNoticeShownRef.current) {
      recordingNoticeShownRef.current = true;
      setRecordingConsentOpen(true);
    } else if (meetingSettings.recordingStatus !== 'recording' && meetingSettings.recordingStatus !== 'paused') {
      // Reset once it stops, so a new recording asks again. Pause/resume
      // is the same recording and doesn't.
      recordingNoticeShownRef.current = false;
      setRecordingConsentOpen(false);
    }
  }, [isHost, meetingSettings.recordingStatus]);

  // OK on the recording notice: close it and keep a record of this person's
  // consent (0421). Best-effort, so a failed write never blocks the meeting.
  const acknowledgeRecording = useCallback(() => {
    setRecordingConsentOpen(false);
    if (!meetingId) return;
    void supabase.rpc('record_recording_consent', {
      p_meeting_id: meetingId,
      p_meeting_kind: meetingKind ?? null,
      p_participant_id: userId,
      p_participant_name: userName,
      p_is_guest: !!isGuestUser,
    }).then(({ error }) => {
      if (error) console.warn('[DailyVideoCall] recording consent not saved:', error.message);
    });
  }, [meetingId, meetingKind, userId, userName, isGuestUser]);

  // Raise-hand state/action live in useDailyRoom (internal to this component);
  // surface them to the parent so it can render its own Raise Hand button (e.g.
  // beside its floating ReactionButton) instead of the control bar.
  useEffect(() => {
    const lowerOwnHand = () => { void lowerHand(); };
    onRaiseHandStateChange?.({
      handRaised,
      raiseHand,
      lowerHand: lowerOwnHand,
      toggleHand: () => { if (handRaised) lowerOwnHand(); else void raiseHand(); },
    });
  }, [handRaised, raiseHand, lowerHand, onRaiseHandStateChange]);

  // Background/effects state lives in useDailyRoom (internal to this component);
  // surface it to the parent so it can render its own Background button (e.g.
  // beside its floating ReactionButton and Raise Hand button) instead of the
  // control bar.
  useEffect(() => {
    onBackgroundStateChange?.({ videoBackground, setVideoBackground, isNative });
  }, [videoBackground, setVideoBackground, isNative, onBackgroundStateChange]);

  // On-demand captions: surface the bridge only while actually connected, so
  // the parent never calls captions-start without a live room token.
  useEffect(() => {
    onCaptionsBridgeChange?.(isConnected ? captionsBridge : null);
  }, [isConnected, captionsBridge, onCaptionsBridgeChange]);

  // ReKindle Live Translation state lives in useDailyRoom too (via the
  // LiveKit wrapper); surface it the same way so the parent can render its
  // own floating language-picker instead of it living in the control bar.
  useEffect(() => {
    onTranslationControlsChange?.({
      tracks: translationTracks,
      currentLanguage: translationLanguage,
      setLanguage: setTranslationLanguage,
      participants: remoteParticipants
        .filter((p) => !p.isLocal && p.hasAudio)
        .map((p) => ({ identity: p.id, name: p.userName })),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [translationTracks, translationLanguage, setTranslationLanguage, onTranslationControlsChange, remoteParticipants]);

  useEffect(() => {
    onModeratorChange?.(isModerator);
  }, [onModeratorChange, isModerator]);

  useEffect(() => {
    if (!onModeratorControlsChange) return;
    if (!isModerator) { onModeratorControlsChange(null); return; }
    onModeratorControlsChange({
      participants: participants
        .filter((p) => !p.sessionId.startsWith('rlt-bot-') && !p.sessionId.endsWith('-screenshare'))
        .map((p) => ({
          id: p.sessionId,
          name: p.userName,
          isLocal: p.isLocal,
          hasAudio: p.hasAudio,
          role: getParticipantRole(p.sessionId),
        })),
      spotlightIds: layoutState.spotlightParticipants,
      mute: (id) => { muteParticipant(id); },
      muteAll: () => { muteAll(); },
      spotlight: (id) => { spotlightParticipant(id); },
      removeSpotlight: (id) => { removeFromSpotlight(id); },
    });
  }, [onModeratorControlsChange, isModerator, participants, layoutState.spotlightParticipants, getParticipantRole,
    muteParticipant, muteAll, spotlightParticipant, removeFromSpotlight]);

  // Legacy Daily-engine RTMP push path, superseded by the LiveKit migration
  // (see isLiveKitBackend() below, hardcoded true — that path records/
  // broadcasts via livekit-egress instead, no RTMP push or callObject
  // involved). Only fires at all if the liveStreamRtmpUrl/callObject props
  // are actually populated by the caller; not otherwise verified dead here.
  const liveStreamStartedRef = useRef(false);
  useEffect(() => {
    if (!isHost || !liveStreamRtmpUrl || !callObject || !isConnected) return;
    if (liveStreamStartedRef.current) return;
    liveStreamStartedRef.current = true;
    (async () => {
      try {
        await callObject.startLiveStreaming({ rtmpUrl: liveStreamRtmpUrl, width: 1280, height: 720 });
        setIsRecordingActive(true);
        setRecordingStatus('recording');
        console.log('[DailyVideoCall] RTMP push started (broadcast/recording)');
      } catch (e) {
        console.warn('[DailyVideoCall] Failed to start RTMP streaming:', e);
        liveStreamStartedRef.current = false;
      }
    })();
    return () => {
      if (liveStreamStartedRef.current && callObject) {
        try {
          const result = callObject.stopLiveStreaming();
          if (result && typeof (result as any).catch === 'function') {
            (result as any).catch(() => {});
          }
        } catch {
          // The call object may already be destroyed during teardown — ignore.
        }
        liveStreamStartedRef.current = false;
        setIsRecordingActive(false);
      }
    };
  }, [isHost, liveStreamRtmpUrl, callObject, isConnected]);

  // Toggle recording. On the live LiveKit path (below) this starts/stops a
  // livekit-egress recording. The rest of this function (past the
  // isLiveKitBackend() return) is the legacy Daily-engine RTMP-push
  // equivalent — see the comment on the effect above.
  const handleToggleRecording = async () => {
    if (!isHost) return;

    // LiveKit: recording is a room-composite Egress (no RTMP push, no call object).
    // The hook's startRecording/stopRecording hit the livekit-egress edge fn.
    if (isLiveKitBackend()) {
      if (isRecordingActive) {
        setRecordingStatus('stopping');
        try {
          await stopRecording();
          setIsRecordingActive(false);
          setRecordingStatus('idle');
        } catch {
          setRecordingStatus('error');
          toast({ title: t('dailyVideoCall', 'failedToStopRecording', 'Failed to stop recording'), variant: 'destructive' });
        }
      } else {
        setRecordingStatus('starting');
        try {
          await startRecording();
          setIsRecordingActive(true);
          setRecordingStatus('recording');
        } catch (err) {
          setRecordingStatus('error');
          // Show the server's reason (e.g. no recording hours left, 0448).
          const reason = err instanceof Error && err.message && err.message !== 'Request failed' && !err.message.includes('non-2xx') ? err.message : undefined;
          toast({ title: t('dailyVideoCall', 'failedToStartRecording', 'Failed to start recording'), description: reason, variant: 'destructive' });
        }
      }
      return;
    }

    if (!liveStreamRtmpUrl || !callObject) {
      toast({ title: t('dailyVideoCall', 'recordingNotAvailable', 'Recording not available'), description: t('dailyVideoCall', 'enableRecordingFirst', 'Enable recording for this meeting first.'), variant: 'destructive' });
      return;
    }

    if (isRecordingActive) {
      setRecordingStatus('stopping');
      try {
        await callObject.stopLiveStreaming();
        liveStreamStartedRef.current = false;
        setIsRecordingActive(false);
        setRecordingStatus('idle');
      } catch {
        setRecordingStatus('error');
        toast({ title: t('dailyVideoCall', 'failedToStopRecording', 'Failed to stop recording'), variant: 'destructive' });
      }
    } else {
      setRecordingStatus('starting');
      try {
        await callObject.startLiveStreaming({ rtmpUrl: liveStreamRtmpUrl, width: 1280, height: 720 });
        liveStreamStartedRef.current = true;
        setIsRecordingActive(true);
        setRecordingStatus('recording');
      } catch {
        setRecordingStatus('error');
        toast({ title: t('dailyVideoCall', 'failedToStartRecording', 'Failed to start recording'), variant: 'destructive' });
      }
    }
  };

  // Check if host is already in meeting when participant joins
  useEffect(() => {
    if (!isConnected || isHost) return;
    
    console.log('[DailyVideoCall] Checking for host presence, participants:', participants.length);

    const hasHost = participants.some(p => {
      console.log('[DailyVideoCall] Participant:', p.userName, 'isOwner:', p.isOwner);
      return p.isOwner;
    });
    
    if (hasHost) {
      console.log('[DailyVideoCall] Host detected in meeting - admitting participant');
      setHostHasJoined(true);
      return;
    }
    // Debounced (2026-10-10): a host's network blip or full reconnect briefly
    // drops them from the roster, which used to throw every attendee back to
    // the waiting screen mid-meeting. Only treat the host as gone if they stay
    // gone.
    console.log('[DailyVideoCall] No host present - participant waiting');
    const timer = setTimeout(() => setHostHasJoined(false), hostHasJoined ? 20000 : 0);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, participants, isHost]);

  // Track participants in waiting room (for host view)
  useEffect(() => {
    if (!isConnected || !isHost || !showParticipantList) return;

    const waiting = participants.filter(p => 
      !p.isOwner &&
      !p.hasAudio &&
      !p.hasVideo
    );
    
    console.log('[DailyVideoCall] Waiting room participants:', waiting.length);
    setWaitingParticipants(waiting);
  }, [isConnected, isHost, participants, showParticipantList]);

  // The host is no longer spotlit on join: a spotlight beats the active
  // speaker, so it pinned the host on stage for the whole meeting. Instead
  // whoever is talking is featured, and the host is the fallback between
  // speakers (stageFallbackId below). A spotlight the host sets by hand still
  // wins over both.

  // Who spoke most recently, newest first — Multi-Speaker with nobody
  // spotlit shows the top few. Only reorders when someone starts talking.
  const [recentSpeakers, setRecentSpeakers] = useState<string[]>([]);
  useEffect(() => {
    const speaking = participants.filter((p: any) => p.isSpeaking).map((p: any) => p.sessionId as string);
    if (speaking.length === 0) return;
    setRecentSpeakers((prev) => {
      const nextList = [...speaking, ...prev.filter((id) => !speaking.includes(id))].slice(0, 12);
      return nextList.length === prev.length && nextList.every((id, i) => id === prev[i]) ? prev : nextList;
    });
  }, [participants]);

  // Auto active-speaker layout: when nobody has explicitly pinned or spotlighted
  // anyone, feature whoever's currently talking instead of always showing the
  // full grid. This is a real cost lever, not just UX polish — LiveKit bills by
  // downstream bandwidth, and adaptiveStream (LiveKitRoomWrapper.ts's Room
  // config) only lowers a tile's resolution once something has actually made
  // that tile small; a flat, unfeatured grid never gives it the chance to. Two
  // debounces avoid flicker: a candidate must lead for 1.2s before becoming
  // featured (skips brief interjections), and once someone's featured they stay
  // featured for 3s of silence before falling back to the grid (skips gaps
  // between sentences). Runs in every meeting with at least one other person,
  // so the speaker is featured in small meetings too.
  const [autoSpeakerId, setAutoSpeakerId] = useState<string | null>(null);
  const autoSpeakerCandidateRef = useRef<string | null>(null);
  const autoSpeakerPromoteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSpeakerClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (remoteParticipants.length === 0) {
      autoSpeakerCandidateRef.current = null;
      if (autoSpeakerPromoteTimerRef.current) { clearTimeout(autoSpeakerPromoteTimerRef.current); autoSpeakerPromoteTimerRef.current = null; }
      if (autoSpeakerClearTimerRef.current) { clearTimeout(autoSpeakerClearTimerRef.current); autoSpeakerClearTimerRef.current = null; }
      setAutoSpeakerId(null);
      return;
    }
    const speaking = (remoteParticipants as any[]).find((p) => p.isSpeaking);
    if (speaking) {
      if (autoSpeakerClearTimerRef.current) { clearTimeout(autoSpeakerClearTimerRef.current); autoSpeakerClearTimerRef.current = null; }
      if (autoSpeakerCandidateRef.current !== speaking.sessionId) {
        autoSpeakerCandidateRef.current = speaking.sessionId;
        if (autoSpeakerPromoteTimerRef.current) clearTimeout(autoSpeakerPromoteTimerRef.current);
        autoSpeakerPromoteTimerRef.current = setTimeout(() => {
          setAutoSpeakerId(speaking.sessionId);
        }, 1200);
      }
    } else {
      autoSpeakerCandidateRef.current = null;
      if (autoSpeakerPromoteTimerRef.current) { clearTimeout(autoSpeakerPromoteTimerRef.current); autoSpeakerPromoteTimerRef.current = null; }
      if (autoSpeakerId && !autoSpeakerClearTimerRef.current) {
        autoSpeakerClearTimerRef.current = setTimeout(() => {
          setAutoSpeakerId(null);
          autoSpeakerClearTimerRef.current = null;
        }, 3000);
      }
    }
  }, [remoteParticipants, autoSpeakerId]);
  useEffect(() => () => {
    if (autoSpeakerPromoteTimerRef.current) clearTimeout(autoSpeakerPromoteTimerRef.current);
    if (autoSpeakerClearTimerRef.current) clearTimeout(autoSpeakerClearTimerRef.current);
  }, []);

  // Monitor the local mic's real state. Real bug reported live (2026-10-04):
  // on LiveKit `callObject` is always null, so the Daily-only check below
  // pinned audioStatus at 'inactive' and the top bar read "Mic Muted" the
  // whole time the mic was ON. Read the published LiveKit mic track instead:
  // no track yet = still publishing, a track the OS has muted (another app
  // holding the mic) = genuinely not sending audio, otherwise live.
  useEffect(() => {
    if (!isLiveKitBackend()) return;
    if (!isConnected || !isMicOn) {
      setAudioStatus('inactive');
      return;
    }
    const track = localParticipant?.audioTrack;
    const check = () => {
      if (!track || track.readyState !== 'live') setAudioStatus('detecting');
      else if (track.muted) setAudioStatus('inactive');
      else setAudioStatus('active');
    };
    check();
    track?.addEventListener('mute', check);
    track?.addEventListener('unmute', check);
    track?.addEventListener('ended', check);
    return () => {
      track?.removeEventListener('mute', check);
      track?.removeEventListener('unmute', check);
      track?.removeEventListener('ended', check);
    };
  }, [isConnected, isMicOn, localParticipant?.audioTrack]);

  // Monitor audio track state from Daily SDK
  useEffect(() => {
    if (isLiveKitBackend()) return;
    if (!callObject || !isConnected) {
      setAudioStatus('inactive');
      return;
    }

    const checkAudioState = () => {
      const local = callObject.participants()?.local;
      if (!local) {
        setAudioStatus('inactive');
        return;
      }

      if (local.tracks?.audio?.blocked) {
        setAudioStatus('blocked');
      } else if (local.tracks?.audio?.state === 'playable' && isMicOn) {
        setAudioStatus('active');
      } else if (isMicOn) {
        setAudioStatus('detecting');
      } else {
        setAudioStatus('inactive');
      }
    };

    checkAudioState();
    const interval = setInterval(checkAudioState, 1000);
    
    return () => clearInterval(interval);
  }, [callObject, isConnected, isMicOn]);

  // Subscribe to meeting end events
  useEffect(() => {
    if (!meetingId) return;

    const channel = supabase
      .channel(`meeting-${meetingId}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'meetings',
          filter: `id=eq.${meetingId}`
        },
        async (payload) => {
          console.log('[DailyVideoCall] Meeting update received:', payload.new);
          if (payload.new.status === 'ended' || payload.new.is_active === false) {
            console.log('[DailyVideoCall] Meeting ended by host');
            setMeetingEnded(true);
            await handleMeetingEnded();
          }
        }
      )
      .subscribe((status) => {
        console.log('[DailyVideoCall] Subscription status:', status);
      });

    return () => {
      console.log('[DailyVideoCall] Unsubscribing from meeting channel');
      channel.unsubscribe();
    };
  }, [meetingId]);

  const handleMeetingEnded = async () => {
    console.log('[DailyVideoCall] Handling meeting ended');
    isExitingRef.current = true;
    setIsEnding('leaving');

    toast({
      title: t('dailyVideoCall', 'meetingEnded', 'Meeting Ended'),
      description: t('dailyVideoCall', 'hostEndedThisMeeting', 'The host has ended this meeting'),
      variant: 'default'
    });

    try {
      await leaveRoom();
    } catch (error) {
      console.error('[DailyVideoCall] Error leaving room after meeting end:', error);
    }
    
    setTimeout(() => {
      onCallEnd?.();
    }, 500);
  };

  /** endForAll (default true): a host/co-host's own "End meeting for
   *  everyone" click. Passing false is "Leave meeting" — the host steps out
   *  and the meeting keeps running for everyone else, same as a non-host's
   *  single "Leave" click (which always calls this with the default, but
   *  the isHost guard below already no-ops the DB update for them either
   *  way). isExitingRef is set synchronously, before leaveRoom() flips
   *  isConnected, so the generic disconnect card never has a state gap to
   *  flash through, regardless of which action this is. */
  const handleEndCall = async (endForAll: boolean = true) => {
    if (isExitingRef.current && isEnding) return; // a second tap while ending
    isExitingRef.current = true;
    setIsEnding(isHost && endForAll ? 'ending' : 'leaving');
    // Before 2026-10-10 this only wrote to the unused `meetings` table, so
    // "End meeting for everyone" from the call bar just made the host leave
    // while everyone else stayed in the room.
    if (isHost && endForAll) {
      if (onEndForAll) {
        const duration = sessionDuration;
        await leaveRoom();
        onSessionComplete?.(duration);
        try {
          await onEndForAll();
        } catch (error) {
          console.error('[DailyVideoCall] Error ending meeting for all:', error);
          // The page normally closes the meeting itself; if ending failed
          // part way, don't leave the host on the "Ending meeting" screen.
          onCallEnd?.();
        }
        return;
      }
      try {
        if (await deleteRoom()) {
          toast({
            title: t('dailyVideoCall', 'meetingEnded', 'Meeting Ended'),
            description: t('dailyVideoCall', 'meetingEndedForAll', 'The meeting has been ended for all participants')
          });
        }
      } catch (error) {
        console.error('[DailyVideoCall] Error ending meeting:', error);
      }
    }

    const duration = sessionDuration;
    await leaveRoom();
    onSessionComplete?.(duration);
    onCallEnd?.();
  };

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;

    try {
      if (!isFullscreen) {
        const el = containerRef.current as any;
        if (el.requestFullscreen) {
          await el.requestFullscreen();
        } else if (el.webkitRequestFullscreen) {
          await el.webkitRequestFullscreen();
        }
        setIsFullscreen(true);
      } else {
        const doc = document as any;
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if (doc.webkitExitFullscreen) {
          await doc.webkitExitFullscreen();
        }
        setIsFullscreen(false);
      }
    } catch (error) {
      console.error('[DailyVideoCall] Fullscreen error:', error);
    }
  };

  const handleJoinRoom = async () => {
    console.log('[DailyVideoCall] Joining room...');
    const success = await joinRoom();
    
    if (success) {
      console.log('[DailyVideoCall] Successfully joined room');
    }
  };

  // Join once backstage is done (or immediately for a caller with no
  // backstage — see the backstageComplete default/render gate below).
  useEffect(() => {
    if (backstageComplete && !isConnected && !isConnecting && !isJoining) {
      handleJoinRoom();
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backstageComplete]);

  useEffect(() => { if (isConnected) setWasEverConnected(true); }, [isConnected]);

  // Background drop recovery (2026-10-21): minimizing the browser or app
  // during a call often costs the connection. Mobile browsers suspend hidden
  // tabs (iOS Safari always, Chrome when it freezes the page, and LiveKit
  // disconnects itself on 'freeze'/'pagehide'), and Android can freeze a
  // backgrounded app's process. Previously that left the "You've been
  // disconnected — Rejoin" card waiting on return. Rejoin on our own instead,
  // once per return to the page: either the drop happened while hidden, or it
  // surfaced within a few seconds of coming back (a frozen page only notices
  // the dead socket once it runs again). Removed / ended / joined-elsewhere
  // drops are never auto-rejoined.
  const droppedMidCall = wasEverConnected && !isConnected && !isConnecting && !isJoining && !meetingEnded
    && !isExitingRef.current
    && disconnectReason !== 'removed' && disconnectReason !== 'room_deleted' && disconnectReason !== 'duplicate_identity';
  const lastResumedAtRef = useRef(0);
  const autoRejoinedForRef = useRef(-1);
  const handleJoinRoomRef = useRef(handleJoinRoom);
  handleJoinRoomRef.current = handleJoinRoom;
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') lastResumedAtRef.current = Date.now(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  useEffect(() => {
    if (!droppedMidCall) return;
    const rejoinOnce = () => {
      const resumedAt = lastResumedAtRef.current;
      if (autoRejoinedForRef.current === resumedAt) return;
      autoRejoinedForRef.current = resumedAt;
      console.log('[DailyVideoCall] Rejoining after the page came back from the background');
      void handleJoinRoomRef.current();
    };
    if (document.visibilityState === 'visible') {
      if (lastResumedAtRef.current && Date.now() - lastResumedAtRef.current < 15000) rejoinOnce();
      return;
    }
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      lastResumedAtRef.current = Date.now();
      rejoinOnce();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [droppedMidCall]);

  // Keep the Android "You're in a meeting" service running (2026-11-22).
  // startCall() reports the call to the app (call:active → MainActivity
  // .setCallActive → MeetingForegroundService) the moment Join is tapped,
  // which is BEFORE the backstage asks for the microphone. On a phone that
  // hadn't granted the mic yet, the service refused to start (it needs the
  // permission) and nothing ever asked again, so minimizing let Android cut
  // the mic and freeze the app, and the meeting dropped. Report the call again
  // once the room is connected (the mic has been granted or refused by then)
  // and each time the app comes back to the front, which is when Android lets
  // the service start. Starting an already running service is a no-op.
  // Only for a call hosted by ActiveCallHost, the one that owns call:active.
  const hostedCall = !!activeCallCtx?.call;
  useEffect(() => {
    if (!isConnected || !hostedCall) return;
    const report = () => window.dispatchEvent(new CustomEvent('call:active', { detail: true }));
    report();
    const onVisible = () => { if (document.visibilityState === 'visible') report(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [isConnected, hostedCall]);

  // Apply backstage's chosen initial mic/camera/background state once the
  // room actually connects — setVideoBackground needs the real LiveKit
  // wrapper, which useDailyRoom only creates inside joinRoom() itself, so
  // this can't run any earlier than isConnected (calling it pre-join hits
  // the wrapper-not-ready branch and surfaces a spurious "Not supported"
  // toast). toggleMic/toggleCamera default to on, so only flip what the
  // person actually turned off in the preview.
  //
  // Not while an attendee sits on the "waiting for host" screen (2026-10-10):
  // that screen has no mic button and plays no audio, so publishing the mic
  // there meant a live mic the person couldn't see or turn off. The choice is
  // applied the moment the host arrives.
  const mediaAllowed = isHost || hostHasJoined;
  useEffect(() => {
    if (!isConnected || !mediaAllowed || !backstageInitialRef.current) return;
    const initial = backstageInitialRef.current;
    backstageInitialRef.current = null;
    // Real bug reported live (2026-10-04): the mic device switch used to fire
    // un-awaited right alongside the mic publish, so the two raced inside
    // LiveKit and the mic could come up unpublished while the button said ON
    // (voice never reached the room or the live stream). Pick the backstage
    // mic first, while no mic track exists yet (it only sets the capture
    // default then), and only then publish — one mic, opened once. The camera
    // goes through selectedCameraId, applied by its own effect above.
    (async () => {
      if (initial.micDeviceId && switchActiveDevice) {
        await switchActiveDevice('audioinput', initial.micDeviceId).catch(() => false);
      }
      if (initial.micEnabled !== isMicOn) await toggleMic();
      if (initial.cameraEnabled !== isCameraOn) await toggleCamera();
      if (initial.cameraBackground !== 'none') setVideoBackground(initial.cameraBackground);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, mediaAllowed]);

  const handleBackstageReady = (state: BackstageReadyState) => {
    backstageInitialRef.current = state;
    // The camera picked in backstage — previously dropped, so the call always
    // opened on the default camera (e.g. never a DroidCam/virtual camera).
    if (state.cameraDeviceId) setSelectedCameraId(state.cameraDeviceId);
    setBackstageComplete(true);
  };

  // Whoever is actively screen-sharing (local or remote) — their screen becomes
  // the main stage. Require the track to be LIVE: when a share stops, the track
  // ends (readyState 'ended') but the participant object can linger a beat; without
  // this check ScreenShareView kept rendering the dead track as a frozen black
  // stage instead of falling back to the camera grid.
  const screenSharer = participants.find((p: any) =>
    p.hasScreenShare && p.screenVideoTrack && p.screenVideoTrack.readyState === 'live') || null;
  // Floating controls for the presenter while they share (ScreenShareControls).
  const shareControlsRef = useRef<ScreenShareControlsHandle>(null);

  // What's on stage comes from the host's shared layout and spotlight list
  // (layout/meetingLayout.ts's resolveStage): this viewer's own PIN wins for
  // this viewer only, then a live screen share in the host's chosen screen
  // mode, then the spotlight (1 → Speaker, 2 in Dual Speaker → two equal
  // tiles, more → Multi-Speaker), then the selected layout, which falls back
  // on the automatic active speaker (autoSpeakerId above). Spotlight order is
  // fixed by the host; talking never reorders or enlarges anyone.
  const participantsById = useMemo(
    () => new Map(participants.map((p: any) => [p.sessionId as string, p])),
    [participants],
  );
  // Featured between speakers: the host, for everyone else. The host's own
  // screen shows the person who spoke last instead of the host's own camera.
  const stageFallbackId = useMemo(() => {
    const remoteHost = participants.find((p: any) => !p.isLocal && getParticipantRole(p.sessionId) === 'host')
      ?? participants.find((p: any) => !p.isLocal && p.isOwner);
    if (remoteHost) return remoteHost.sessionId as string;
    const remoteIds = new Set(participants.filter((p: any) => !p.isLocal).map((p: any) => p.sessionId as string));
    return recentSpeakers.find((id) => remoteIds.has(id)) ?? null;
  }, [participants, getParticipantRole, recentSpeakers]);

  // This viewer's own Speaker / Gallery choice (2026-12-04). 'host' follows
  // the host's shared layout; the others only change what THIS person sees
  // (never the recording or anyone else). A screen share still takes the stage.
  const [viewMode, setViewMode] = useState<'host' | 'speaker' | 'gallery'>('host');
  const viewState = useMemo(() => {
    if (viewMode === 'gallery') return { ...layoutState, layoutMode: 'gallery' as const, spotlightParticipants: [] };
    if (viewMode === 'speaker' && (layoutState.layoutMode === 'gallery' || layoutState.layoutMode === 'webinar')) {
      return { ...layoutState, layoutMode: 'speaker' as const };
    }
    return layoutState;
  }, [viewMode, layoutState]);
  // Webinar/meeting bug (2026-12-18, Tola): opening a tile's "⋯" menu and
  // reaching for Spotlight was impossible in a busy call: whoever spoke next
  // became the featured tile / jumped to the front of the strip, so the tile
  // (and its open menu) moved and the click landed on someone else. While any
  // tile menu is open the layout is held still.
  const [tileMenuOpen, setTileMenuOpen] = useState(false);
  const liveStage = useMemo(() => resolveStage({
    state: viewState,
    participants: participants.map((p: any) => ({
      sessionId: p.sessionId,
      isLocal: p.isLocal,
      isSpeaking: p.isSpeaking,
      hasScreenShare: !!screenSharer && p.sessionId === screenSharer.sessionId,
    })),
    pinnedId: viewMode === 'gallery' ? null : pinnedParticipantId,
    activeSpeakerId: autoSpeakerId,
    recentSpeakers,
    defaultFeaturedId: stageFallbackId,
  }), [viewState, viewMode, participants, screenSharer, pinnedParticipantId, autoSpeakerId, recentSpeakers, stageFallbackId]);
  const frozenStageRef = useRef(liveStage);
  if (!tileMenuOpen) frozenStageRef.current = liveStage;
  const stage = tileMenuOpen ? frozenStageRef.current : liveStage;
  const mainParticipants = useMemo(
    () => stage.main.map((id) => participantsById.get(id)).filter(Boolean) as any[],
    [stage, participantsById],
  );
  const thumbnailParticipants = useMemo(
    () => stage.thumbnails.map((id) => participantsById.get(id)).filter(Boolean) as any[],
    [stage, participantsById],
  );
  const featuredParticipant = mainParticipants[0] ?? null;
  const featuredIsLocal = mainParticipants.some((p: any) => p.isLocal);
  // During a screen share your own camera sits in the people strip beside the
  // screen instead of floating over it. The floating self-view used to land
  // on top of the presenter's tile (both bottom-right), hiding their video.
  const selfInline = stage.kind === 'screen' && !!screenSharer && !!localParticipant
    && remoteParticipants.length > 0 && !featuredIsLocal
    && !thumbnailParticipants.some((p: any) => p.isLocal)
    && (stage.screenMode === 'screen-dual' || stage.screenMode === 'screen-gallery'
      || (stage.screenMode === 'screen-speaker' && mainParticipants.length > 0));

  // On-screen tile capping (2026-09-23, meeting architecture review
  // follow-up). Active speakers are prioritized so a live conversation can't
  // get pushed off-screen by the cap; everyone else keeps their existing order
  // filling the remaining slots. Tiles beyond the cap collapse into a single
  // "+N more" indicator instead of each getting their own (still-mounted,
  // still-decoding) element. The big tiles (stage.main) are never capped.
  const MAX_ONSCREEN_TILES = 12;
  const lastOnScreenRef = useRef<Set<string>>(new Set());
  const lastQualityRef = useRef<Map<string, 'high' | 'low'>>(new Map());
  // Paging (2026-12-18): the "+N" tile used to be a dead end, so in a
  // 28-person meeting 13 people could never be seen. Clicking it now shows the
  // next page of tiles, and a "Back" tile returns. Only the page on screen is
  // subscribed, so the bandwidth cap still holds. Page 0 keeps active
  // speakers first; later pages use the plain join order so people don't jump
  // between pages whenever someone talks.
  const [tilePage, setTilePage] = useState(0);
  const lastPageOrderRef = useRef<string[]>([]);
  const capTiles = (list: any[], page: number, holdOrder = false): { visible: any[]; overflowCount: number; prevCount: number; page: number } => {
    if (list.length <= MAX_ONSCREEN_TILES) return { visible: list, overflowCount: 0, prevCount: 0, page: 0 };
    const pageCount = Math.ceil(list.length / MAX_ONSCREEN_TILES);
    const safePage = Math.min(Math.max(page, 0), pageCount - 1);
    if (safePage === 0) {
      // While a tile menu is open, keep the order the viewer is looking at.
      const prev = lastPageOrderRef.current;
      const ordered = holdOrder && prev.length
        ? [...list].sort((a, b) => {
          const ia = prev.indexOf(a.sessionId); const ib = prev.indexOf(b.sessionId);
          return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
        })
        : [...list].sort((a, b) => (b.isSpeaking ? 1 : 0) - (a.isSpeaking ? 1 : 0));
      lastPageOrderRef.current = ordered.map((p) => p.sessionId);
      return { visible: ordered.slice(0, MAX_ONSCREEN_TILES), overflowCount: ordered.length - MAX_ONSCREEN_TILES, prevCount: 0, page: 0 };
    }
    const start = safePage * MAX_ONSCREEN_TILES;
    const visible = list.slice(start, start + MAX_ONSCREEN_TILES);
    return { visible, overflowCount: list.length - start - visible.length, prevCount: start, page: safePage };
  };
  const cappedThumbnails = useMemo(() => capTiles(thumbnailParticipants, tilePage, tileMenuOpen), [thumbnailParticipants, tilePage, tileMenuOpen]);
  // Keep the stored page in range when people leave.
  useEffect(() => {
    if (cappedThumbnails.page !== tilePage) setTilePage(cappedThumbnails.page);
  }, [cappedThumbnails.page, tilePage]);

  // Track-level subscription control, not just visual capping (2026-09-23,
  // same follow-up) — the room auto-subscribes every remote CAMERA track on
  // join regardless of what's actually rendered, so capping the grid visually
  // alone still pulled full video bandwidth for everyone off-screen. Only the
  // big tiles and the visible thumbnails stay subscribed, and each is asked
  // for a quality to match its tile below (thumbnails a low layer, the main
  // stage a high one). Audio is deliberately left untouched —
  // hearing someone still matters even while their tile is off-screen.
  //
  // Real bug found live (2026-09-23): hooks here must run on every render,
  // before the early returns further down (meetingEnded / waiting-room /
  // disconnected / connecting), or React crashes with error #300.
  useEffect(() => {
    const onScreen = new Set<string>(cappedThumbnails.visible.map((p: any) => p.id));
    mainParticipants.forEach((p: any) => { if (!p.isLocal) onScreen.add(p.id); });

    // State the desired subscription for EVERY remote participant on every
    // run: the wrapper remembers it, skips no-op calls, and applies it when a
    // camera is published later. Diffing against the last run missed anyone
    // who was never on screen (or turned their camera on while off screen),
    // leaving them streaming unseen at full quality.
    remoteParticipants.forEach((p: any) => setParticipantVideoSubscribed(p.id, onScreen.has(p.id)));
    lastOnScreenRef.current = onScreen;

    // Receive quality, chosen by how big each tile is drawn (adaptiveStream
    // can't measure our tiles: they render the raw track):
    //  - spotlight / speaker / dual / multi: the main-stage tiles are big;
    //  - gallery (nobody spotlit) of up to 4 tiles: every tile is big;
    //  - screen share: the presenter's camera is a small side tile;
    //  - everything else (thumbnails, larger galleries): small.
    const GALLERY_HIGH_MAX = 4;
    const onStage = new Set<string>(
      stage.kind === 'screen'
        ? []
        : stage.kind === 'gallery'
          ? (cappedThumbnails.visible.length <= GALLERY_HIGH_MAX ? cappedThumbnails.visible.map((p: any) => p.id) : [])
          : mainParticipants.filter((p: any) => !p.isLocal).map((p: any) => p.id),
    );
    const prevQuality = lastQualityRef.current;
    const nextQuality = new Map<string, 'high' | 'low'>();
    remoteParticipants.forEach((p: any) => {
      if (!onScreen.has(p.id)) return;
      const q: 'high' | 'low' = onStage.has(p.id) ? 'high' : 'low';
      nextQuality.set(p.id, q);
      if (prevQuality.get(p.id) !== q) setParticipantVideoQuality(p.id, q);
    });
    lastQualityRef.current = nextQuality;
  }, [stage.kind, cappedThumbnails.visible, mainParticipants, remoteParticipants, setParticipantVideoSubscribed, setParticipantVideoQuality]);

  const layoutActions: LayoutActions = useMemo(() => ({
    spotlightOnly: (id: string) => spotlightParticipant(id),
    addToSpotlight,
    removeFromSpotlight,
    clearSpotlights,
    swapSpeakers,
    setLayoutMode,
    setScreenShareMode,
    setRecordingLayout,
    setShowThumbnails,
  }), [spotlightParticipant, addToSpotlight, removeFromSpotlight, clearSpotlights, swapSpeakers, setLayoutMode, setScreenShareMode, setRecordingLayout, setShowThumbnails]);

  // Private backstage — before anything else, including the connecting
  // spinner: nobody else in the room sees or hears this person until they
  // click "Join now" (MeetingBackstage creates its own standalone preview
  // tracks, entirely separate from the real call).
  if (!backstageComplete) {
    return <MeetingBackstage userName={userName} onReady={handleBackstageReady} />;
  }

  // Show meeting ended screen
  if (meetingEnded) {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardContent className="p-8 text-center">
          <div className="w-20 h-20 mx-auto rounded-full bg-gray-200 flex items-center justify-center mb-6">
            <PhoneOff className="h-10 w-10 text-gray-600" />
          </div>
          <h3 className="text-xl font-semibold mb-2">{t('dailyVideoCall', 'meetingEnded', 'Meeting Ended')}</h3>
          <p className="text-gray-500 mb-6">
            {t('dailyVideoCall', 'meetingEndedByHost', 'This meeting has been ended by the host')}
          </p>
          <Button onClick={onCallEnd} className="w-full">
            {t('dailyVideoCall', 'returnToHome', 'Return to Home')}
          </Button>
        </CardContent>
      </Card>
    );
  }

  // Show waiting room for non-hosts when connected but host hasn't joined
  if (isConnected && !isHost && !hostHasJoined) {
    return (
      <WaitingRoom
        roomName={roomName}
        userName={userName}
        isHost={isHost}
        hostHasJoined={hostHasJoined}
        onCancel={() => {
          isExitingRef.current = true;
          leaveRoom();
          onCallEnd?.();
        }}
      />
    );
  }

  // A join that never succeeded (token refused, meeting locked or full,
  // timeout). Before 2026-10-10 this fell through to the normal call screen
  // with no tiles, where every button silently did nothing. 'waiting-room'
  // isn't a failure: the admit round-trip rejoins on its own.
  if (connectionError && connectionError !== 'waiting-room' && !wasEverConnected && !isConnected && !isConnecting && !isJoining && !isExitingRef.current) {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardContent className="p-8 text-center">
          <div className="w-20 h-20 mx-auto rounded-full bg-red-100 flex items-center justify-center mb-6">
            <AlertCircle className="h-10 w-10 text-red-600" />
          </div>
          <h3 className="text-xl font-semibold mb-2">Couldn't join the call</h3>
          <p className="text-gray-500 mb-6">{connectionError}</p>
          <div className="flex gap-3">
            <Button variant="outline" className="flex-1" onClick={() => { isExitingRef.current = true; onCallEnd?.(); }}>
              Leave
            </Button>
            <Button onClick={handleJoinRoom} className="flex-1 bg-purple-600 hover:bg-purple-700">
              Try again
            </Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  // Connection lost mid-call — was connected before, isn't now, and nothing
  // is actively retrying (the mount-only auto-join effect above never fires
  // again on its own). Without this branch the component silently fell
  // through to rendering the last-known, now-stale participant grid — the
  // local host's own camera tile kept looking perfectly normal (it's the
  // raw local MediaStream, not dependent on the room connection), so there
  // was no visible sign anything had gone wrong, while the room had, in
  // fact, gone empty from LiveKit's side (confirmed live via the Egress API:
  // the audience's HLS feed ended with "Source closed" — the room was empty
  // this whole time even though the host's screen looked fine).
  if (wasEverConnected && !isConnected && !isConnecting && !isJoining && !meetingEnded && !isExitingRef.current) {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardContent className="p-8 text-center">
          <div className="w-20 h-20 mx-auto rounded-full bg-red-100 flex items-center justify-center mb-6">
            <AlertCircle className="h-10 w-10 text-red-600" />
          </div>
          <h3 className="text-xl font-semibold mb-2">
            {disconnectReason === 'duplicate_identity' ? 'Joined from somewhere else'
              : disconnectReason === 'removed' ? 'You were removed from the call'
              : disconnectReason === 'room_deleted' ? 'This call has ended'
              : "You've been disconnected"}
          </h3>
          <p className="text-gray-500 mb-6">
            {disconnectReason === 'duplicate_identity'
              ? 'You joined this call in another tab or on another device, so this one was disconnected. Rejoin here to move the call back.'
              : disconnectReason === 'removed'
                ? 'The host removed you from this call.'
                : disconnectReason === 'room_deleted'
                  ? 'The host ended the call for everyone.'
                  : <>Your connection to the call dropped. {isHost ? 'Attendees stop seeing you until you rejoin.' : 'Rejoin to get back in.'}</>}
          </p>
          {disconnectReason === 'removed' || disconnectReason === 'room_deleted' ? (
            <Button onClick={() => { isExitingRef.current = true; onCallEnd?.(); }} className="w-full bg-purple-600 hover:bg-purple-700">
              Close
            </Button>
          ) : (
            <div className="flex gap-3">
              <Button variant="outline" className="flex-1 min-h-11" onClick={() => { isExitingRef.current = true; onCallEnd?.(); }}>
                {t('dailyVideoCall', 'leave', 'Leave')}
              </Button>
              <Button onClick={handleJoinRoom} className="flex-1 min-h-11 bg-purple-600 hover:bg-purple-700">
                {t('dailyVideoCall', 'rejoin', 'Rejoin')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  // Ending screen: see isEnding above.
  if (isEnding) {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardContent className="p-8 text-center">
          <Loader2 className="h-12 w-12 mx-auto animate-spin text-purple-600 mb-6" />
          <h3 className="text-xl font-semibold mb-2">
            {isEnding === 'ending'
              ? t('dailyVideoCall', 'endingMeeting', 'Ending meeting...')
              : t('dailyVideoCall', 'leavingMeeting', 'Leaving meeting...')}
          </h3>
        </CardContent>
      </Card>
    );
  }

  // Connecting screen
  if (isConnecting || isJoining) {
    return (
      <Card className="w-full max-w-lg mx-auto">
        <CardContent className="p-8 text-center">
          <Loader2 className="h-12 w-12 mx-auto animate-spin text-purple-600 mb-6" />
          <h3 className="text-xl font-semibold mb-2">
            {isJoining ? t('dailyVideoCall', 'joiningCall', 'Joining Call...') : t('dailyVideoCall', 'connecting', 'Connecting...')}
          </h3>
          <p className="text-gray-500">
            {t('dailyVideoCall', 'settingUpVideoCall', 'Please wait while we set up your video call')}
          </p>
        </CardContent>
      </Card>
    );
  }

  // Per-tile menu (pin for anyone; spotlight, mute, video, roles and remove for
  // a host or co-host) and a Spotlight badge, shared by every tile.
  const renderTileControls = (p: any) => {
    const spotIndex = layoutState.spotlightParticipants.indexOf(p.sessionId);
    return (
      <div className="absolute top-1 right-1 z-10 flex items-center gap-1">
        {spotIndex >= 0 && (
          <span
            className="flex items-center gap-0.5 rounded bg-amber-500 px-1.5 py-0.5 text-xs font-medium text-white"
            title={t('dailyVideoCall', 'spotlight', 'Spotlight')}
          >
            <Sparkles className="h-2.5 w-2.5" />
            <span className="hidden sm:inline">{t('dailyVideoCall', 'spotlight', 'Spotlight')}</span>
          </span>
        )}
        {pinnedParticipantId === p.sessionId && (
          <span className="flex items-center rounded bg-purple-600 px-1.5 py-0.5 text-white" title={t('dailyVideoCall', 'pinned', 'Pinned')}>
            <Pin className="h-2.5 w-2.5" />
          </span>
        )}
        <ParticipantTileMenu
          participant={p}
          layout={layoutState}
          actions={layoutActions}
          isModerator={isModerator}
          canMakeHost={isHost}
          role={getParticipantRole(p.sessionId)}
          isPinned={pinnedParticipantId === p.sessionId}
          onPin={pinParticipant}
          onMute={(id) => muteParticipant(id)}
          onDisableVideo={(id) => disableParticipantVideo(id)}
          onSetRole={(id, role) => assignRole(id, role)}
          onRemove={(id) => removeParticipant(id)}
          onOpenChange={setTileMenuOpen}
        />
      </div>
    );
  };

  // Connection-quality badge (2026-09-23, meeting architecture review
  // follow-up) — connectionQuality is keyed by LiveKit identity
  // (NormalizedParticipant.id), not sessionId. Deliberately silent for
  // 'excellent'/'good'/'unknown' — same convention most meeting apps use of
  // only surfacing a warning once quality actually degrades, not a
  // permanent "you're fine" indicator cluttering every tile.
  const renderQualityBadge = (p: any) => {
    const quality = connectionQuality[p.id];
    if (quality !== 'poor' && quality !== 'lost') return null;
    return (
      <div
        className={`absolute bottom-1 left-1 z-10 flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-white ${quality === 'lost' ? 'bg-red-600' : 'bg-amber-500'}`}
        title={quality === 'lost' ? t('dailyVideoCall', 'connectionLost', 'Connection lost') : t('dailyVideoCall', 'poorConnection', 'Poor connection')}
      >
        <WifiOff className="h-2.5 w-2.5" />
      </div>
    );
  };

  // Minimized mini-player: a clean, centered, contained video ONLY — no top bar,
  // control bar, reactions or filmstrip (those belong to full-screen; the host's
  // maximize/leave chrome is drawn by ActiveCallHost). Audio keeps playing.
  const isPiP = (activeCallCtx?.minimized || activeCallCtx?.isSystemPiP) ?? false;
  const shareControls = (
    <ScreenShareControls
      ref={shareControlsRef}
      isSharing={isScreenSharing}
      // Android system PiP is a tiny window; the bar would cover it.
      hideInPage={!!activeCallCtx?.isSystemPiP}
      isMicOn={isMicOn}
      isCameraOn={isCameraOn}
      onToggleMic={toggleMic}
      onToggleCamera={toggleCamera}
      onStopShare={stopScreenShare}
      onLeave={() => handleEndCall(false)}
      participants={participants.map((p: any) => ({
        sessionId: p.sessionId,
        userName: p.userName,
        isLocal: p.isLocal,
        hasAudio: p.hasAudio,
        hasVideo: !!p.hasVideo,
        isSpeaking: p.isSpeaking,
        role: getParticipantRole(p.sessionId),
      }))}
      // Live video tiles in the pop-out (2026-12-03). Rendered through the
      // same ParticipantVideo as the meeting page, so LiveKit's attach() and
      // the avatar fallback (camera off) work the same way.
      renderVideoTile={(sessionId) => {
        const p = participants.find((x: any) => x.sessionId === sessionId);
        return p ? withAttach(<ParticipantVideo participant={p} fill hideOverlay compact />) : null;
      }}
      raisedHandIds={raisedHands.map((h) => h.sessionId)}
      isModerator={isModerator}
      onMuteParticipant={(id) => muteParticipant(id)}
      waitingRoom={waitingRoomParticipants.map((w: any) => ({ sessionId: w.session_id, userName: w.user_name }))}
      onAdmit={(id) => admitFromWaitingRoom(id)}
      verse={scriptureControl?.onScreenVerse ?? null}
      onExtendVerse={scriptureControl?.canExtend ? scriptureControl.onExtend : undefined}
    />
  );
  const withAttach = (node: React.ReactNode) => (
    <TrackAttachContext.Provider value={attachTrack}>{node}</TrackAttachContext.Provider>
  );
  if (isPiP) {
    // Prefer whoever is actually on-camera so the tiny frame isn't a black tile:
    // screen share → featured (if it has video) → any remote with video → local →
    // finally fall back to featured/first-remote/local even without video.
    const hasVid = (p: any) => !!p && (p.hasVideo || !!p.videoTrack);
    const miniFeature =
      screenSharer ||
      (hasVid(featuredParticipant) ? featuredParticipant : null) ||
      remoteParticipants.find(hasVid) ||
      (hasVid(localParticipant) ? localParticipant : null) ||
      featuredParticipant ||
      remoteParticipants[0] ||
      localParticipant;
    return withAttach(
      <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-gray-900">
        {shareControls}
        <RemoteAudioLayer participants={remoteParticipants} />
        <RemoteScreenAudioLayer participants={remoteParticipants} />
        {screenSharer ? (
          // A share in progress: show the shared screen, not the presenter's camera.
          <ScreenShareView key={`mini-screen-${screenSharer.sessionId}`} participant={screenSharer} />
        ) : miniFeature ? (
          // fill: the mini-player parent already fixes the frame size; without it
          // the aspect-ratio box collapses to zero width and the video goes blank.
          // key on the feature's id forces a clean remount (and re-attach) whenever
          // the featured participant changes while minimized.
          <ParticipantVideo
            key={`mini-${miniFeature.sessionId}`}
            participant={miniFeature}
            fill
            hideOverlay
          />
        ) : (
          <div className="text-xs text-white/50">{t('dailyVideoCall', 'connecting', 'Connecting…')}</div>
        )}

        {/* Compact media controls for the mini-player — mute, camera and (if wired)
            react — so the host doesn't have to maximize just to toggle their mic or
            camera. Sits bottom-center; the host maximize/leave chrome is up top. */}
        {!activeCallCtx?.isSystemPiP && (
          <div className="absolute bottom-1.5 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full bg-black/55 px-1.5 py-1 backdrop-blur-sm">
            <button
              onClick={toggleMic}
              title={isMicOn ? t('dailyVideoCall', 'mute', 'Mute') : t('dailyVideoCall', 'unmute', 'Unmute')}
              aria-label={isMicOn ? t('dailyVideoCall', 'mute', 'Mute') : t('dailyVideoCall', 'unmute', 'Unmute')}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-white transition-colors ${isMicOn ? 'bg-gray-700 hover:bg-gray-600' : 'bg-red-600 hover:bg-red-700'}`}
            >
              {isMicOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
            </button>
            <button
              onClick={toggleCamera}
              title={isCameraOn ? t('dailyVideoCall', 'stopVideo', 'Stop Video') : t('dailyVideoCall', 'startVideo', 'Start Video')}
              aria-label={isCameraOn ? t('dailyVideoCall', 'stopVideo', 'Stop Video') : t('dailyVideoCall', 'startVideo', 'Start Video')}
              className={`flex h-8 w-8 items-center justify-center rounded-full text-white transition-colors ${isCameraOn ? 'bg-gray-700 hover:bg-gray-600' : 'bg-red-600 hover:bg-red-700'}`}
            >
              {isCameraOn ? <Video className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
            </button>
            {onReact && <ReactionButton onReact={onReact} />}
          </div>
        )}
      </div>
    );
  }

  // Control-bar building blocks. 48px circles (over the 44px minimum touch
  // target; 64px ones from `sm` up took too much height from the video,
  // 2026-12-23); every button carries a visible
  // label and an aria-label.
  const ctlCircle = 'relative w-12 h-12 rounded-full flex items-center justify-center transition-all duration-200 transform group-hover:scale-105';
  const ctlIcon = 'h-5 w-5 sm:h-6 sm:w-6';
  const ctlLabel = 'block whitespace-nowrap text-xs font-medium text-gray-300';
  const micLabel = isMicOn ? t('dailyVideoCall', 'mute', 'Mute') : t('dailyVideoCall', 'unmute', 'Unmute');
  const cameraLabel = isCameraOn ? t('dailyVideoCall', 'stopVideo', 'Stop Video') : t('dailyVideoCall', 'startVideo', 'Start Video');
  const screenShareLabel = isScreenSharing ? t('dailyVideoCall', 'stopShare', 'Stop Share') : t('dailyVideoCall', 'shareScreen', 'Share Screen');

  // Screen share toggle - controlled by Daily SDK via useDailyRoom
  const screenShareButton = (
    <button
      type="button"
      onClick={isScreenSharing ? stopScreenShare : () => {
        // Open the always-on-top controls FIRST, while the click's user
        // activation is still unused: Chrome's getDisplayMedia consumes it,
        // so opening the pop-out after starting the share was silently
        // refused (the bar never appeared). Chrome doesn't need activation
        // for getDisplayMedia, so starting the share second is fine. If the
        // picker is cancelled the pop-out closes again.
        shareControlsRef.current?.openPopout();
        const started = startScreenShare();
        Promise.resolve(started).finally(() => {
          setTimeout(() => shareControlsRef.current?.closeIfNotSharing(), 1500);
        });
      }}
      title={isScreenSharing ? undefined : t('dailyVideoCall', 'shareScreenAudioHint', 'Tick "Share tab audio" / "Share system audio" in the picker to include sound')}
      aria-label={screenShareLabel}
      className="flex flex-col items-center gap-1 group shrink-0"
    >
      <div className={`
        ${ctlCircle}
        ${isScreenSharing 
          ? 'bg-blue-600 hover:bg-blue-700 text-white' 
          : 'bg-gray-700 hover:bg-gray-600 text-white'}
      `}>
        {isScreenSharing ? (
          <MonitorOff className={ctlIcon} />
        ) : (
          <Monitor className={ctlIcon} />
        )}
      </div>
      <span className={ctlLabel}>{screenShareLabel}</span>
    </button>
  );

  // Live Scripture — moved here from a buried Live Translation popover
  // section (2026-09-29), replacing Layout/Spotlight's old slot (those moved
  // into the top-right Meeting Controls menu, see MeetingControlsMenu). Opens
  // a side panel like Chat, not a popover, so the operator can keep an eye on
  // it while the call runs.
  const scriptureButton = scriptureControl ? (
    <button
      type="button"
      onClick={() => {
        setShowScripturePanel((v) => {
          const next = !v;
          if (next && !scriptureControl.on) scriptureControl.toggle();
          return next;
        });
        setShowChat(false);
        setShowHostControls(false);
        setMoreOpen(false);
      }}
      aria-label={t('dailyVideoCall', 'scripture', 'Scripture')}
      aria-expanded={showScripturePanel}
      className="flex flex-col items-center gap-1 group shrink-0"
    >
      <div className={`
        ${ctlCircle}
        ${showScripturePanel || scriptureControl.on
          ? 'bg-indigo-600 hover:bg-indigo-700 text-white'
          : 'bg-gray-700 hover:bg-gray-600 text-white'}
      `}>
        {scriptureControl.starting ? <Loader2 className={`${ctlIcon} animate-spin`} /> : <BookOpen className={ctlIcon} />}
      </div>
      <span className={ctlLabel}>
        {t('dailyVideoCall', 'scripture', 'Scripture')}
      </span>
    </button>
  ) : null;

  // Recording button — host only, shown when enableRecording is true
  const recordLabel = recordingStatus === 'starting' ? t('dailyVideoCall', 'startingEllipsis', 'Starting…')
    : recordingStatus === 'stopping' ? t('dailyVideoCall', 'stoppingEllipsis', 'Stopping…')
    : recordingStatus === 'error' ? t('dailyVideoCall', 'recError', 'Rec Error')
    : isRecordingActive ? t('dailyVideoCall', 'stopRec', 'Stop Rec')
    : t('dailyVideoCall', 'record', 'Record');
  const recordButton = isHost && enableRecording ? (
    <button
      type="button"
      onClick={handleToggleRecording}
      disabled={recordingStatus === 'starting' || recordingStatus === 'stopping'}
      aria-label={recordLabel}
      className="flex flex-col items-center gap-1 group shrink-0"
    >
      <div className={`
        ${ctlCircle}
        ${isRecordingActive
          ? 'bg-red-600 hover:bg-red-700 text-white'
          : recordingStatus === 'starting' || recordingStatus === 'stopping'
          ? 'bg-gray-600 text-gray-400 cursor-not-allowed'
          : recordingStatus === 'error'
          ? 'bg-orange-600 hover:bg-orange-700 text-white'
          : 'bg-gray-700 hover:bg-gray-600 text-white'}
      `}>
        {recordingStatus === 'starting' || recordingStatus === 'stopping' ? (
          <Loader2 className="h-4 w-4 sm:h-6 sm:w-6 animate-spin" />
        ) : isRecordingActive ? (
          <Square className={ctlIcon} />
        ) : (
          <Circle className={ctlIcon} />
        )}
      </div>
      <span className={ctlLabel}>{recordLabel}</span>
    </button>
  ) : null;

  const canToggleStrip = stage.kind === 'speaker' && !!featuredParticipant
    && remoteParticipants.length > 0 && cappedThumbnails.visible.length > 0;

  // Active call screen - all media controls come from useDailyRoom
  return withAttach(
    <div
      ref={containerRef}
      className={`relative flex h-full min-h-0 flex-col overflow-hidden rounded-xl bg-gray-900 sm:flex-row ${isFullscreen ? 'fixed inset-0 z-50' : ''}`}
    >
      {/* Must stay the FIRST child here and in the mini-player return above,
          so minimizing doesn't remount it (and close the pop-out window). */}
      {shareControls}
      {/* Reconnection UX (2026-09-23, meeting architecture review) — before
          this, a network blip gave zero feedback: tiles just froze with no
          indication anything was wrong, and a blocked audio autoplay left a
          joined participant watching video with no sound and no
          explanation. Both render as a non-blocking banner on top of the
          normal in-call UI (not a full-screen takeover like the hard-
          disconnect screen above) since the call itself is still usable
          while either is showing. */}
      {isReconnecting && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full bg-amber-500 text-white px-3 py-1.5 text-xs sm:text-sm shadow-lg">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {t('dailyVideoCall', 'reconnecting', 'Reconnecting…')}
        </div>
      )}
      {audioPlaybackBlocked && (
        <button
          type="button"
          onClick={enableAudioPlayback}
          className={`absolute left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white px-3 py-1.5 text-xs sm:text-sm shadow-lg ${isReconnecting ? 'top-11' : 'top-2'}`}
        >
          <Volume2 className="h-3.5 w-3.5" />
          {t('dailyVideoCall', 'tapToEnableSound', 'Tap to enable sound')}
        </button>
      )}

      {/* Recording notice: drawn inside the call container (not a portal) so
          it still shows when the call is full screen. */}
      {recordingConsentOpen && (
        <div className="absolute inset-0 z-[60] flex items-center justify-center bg-black/70 p-4">
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="recording-consent-title"
            aria-describedby="recording-consent-desc"
            className="w-full max-w-sm rounded-xl bg-gray-900 p-5 text-white shadow-2xl ring-1 ring-white/10"
          >
            <div className="mb-3 flex items-center gap-2">
              <Circle className="h-3 w-3 fill-red-500 text-red-500" />
              <h2 id="recording-consent-title" className="text-base font-semibold">
                {t('dailyVideoCall', 'meetingBeingRecorded', 'This meeting is being recorded')}
              </h2>
            </div>
            <p id="recording-consent-desc" className="text-sm text-white/80">
              {t('dailyVideoCall', 'meetingBeingRecordedDesc', 'The host has started recording this session.')}
            </p>
            <div className="mt-5 flex justify-end">
              <Button autoFocus onClick={acknowledgeRecording}>
                {t('dailyVideoCall', 'ok', 'OK')}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Persistent remote audio — mounted once, independent of the video layout
          below, so audio never cuts when a screen share takes the stage etc. */}
      <RemoteAudioLayer participants={remoteParticipants} />
      {/* Shared tab/screen audio (e.g. a video the presenter is playing) — a
          second track per participant, kept just as persistent as their mic. */}
      <RemoteScreenAudioLayer participants={remoteParticipants} />

      {/* Main video area */}
      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* min-h-0 is required: without it this flex-1 child can't shrink below its
            content, so a screen share (h-full video) grew the panel to the shared
            screen's native resolution instead of fitting within the stage. */}
        <div className="relative w-full flex-1 min-h-0 overflow-hidden bg-gray-800">
        {/* A live screen share takes over the main stage (local or remote), with a
            camera filmstrip beside it so viewers still see the presenter. */}
        {(() => {
          // A small audience tile (filmstrip / screen-share gallery).
          const thumb = (p: any, className: string) => (
            <div key={p.sessionId} className={`relative shrink-0 ${className}`}>
              <ParticipantVideo participant={p} isLarge />
              {renderTileControls(p)}
              {renderQualityBadge(p)}
            </div>
          );
          // "+N" opens the next page of people; "Back" (shown on later pages)
          // goes to the previous one.
          const overflowTile = (count: number, className: string) => count > 0 && (
            <button
              type="button"
              onClick={() => setTilePage((p) => p + 1)}
              title={`Show the next ${Math.min(count, MAX_ONSCREEN_TILES)} people`}
              className={`relative flex shrink-0 aspect-video items-center justify-center rounded-lg bg-gray-800 text-white hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 ${className}`}
            >
              <div className="text-center">
                <Users className="h-4 w-4 mx-auto mb-0.5 opacity-70" />
                <p className="text-xs font-medium">+{count}</p>
                <p className="flex items-center justify-center text-[10px] opacity-70">Show <ChevronRight className="h-3 w-3" /></p>
              </div>
            </button>
          );
          const backTile = (className: string) => cappedThumbnails.prevCount > 0 && (
            <button
              type="button"
              onClick={() => setTilePage((p) => Math.max(0, p - 1))}
              title="Show the previous people"
              className={`relative flex shrink-0 aspect-video items-center justify-center rounded-lg bg-gray-800 text-white hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-400 ${className}`}
            >
              <div className="text-center">
                <ChevronLeft className="h-4 w-4 mx-auto mb-0.5 opacity-70" />
                <p className="text-xs font-medium">Back</p>
                <p className="text-[10px] opacity-70">{cappedThumbnails.prevCount} more</p>
              </div>
            </button>
          );
          // The row of audience thumbnails under the main tiles.
          const filmstrip = (withSelf = false) => (cappedThumbnails.visible.length > 0 || (withSelf && selfInline)) && (
            <ParticipantStrip className="h-20 sm:h-24">
              {withSelf && selfInline && thumb(localParticipant, 'h-full aspect-video')}
              {backTile('h-full')}
              {cappedThumbnails.visible.map((p: any) => thumb(p, 'h-full aspect-video'))}
              {overflowTile(cappedThumbnails.overflowCount, 'h-full')}
            </ParticipantStrip>
          );
          // One of the equal big tiles (Dual / Multi / Screen + Dual). The
          // video fills a 16:9 box, so both Dual Speaker tiles are always the
          // same size no matter who is talking.
          const bigTile = (p: any) => (
            <div key={p.sessionId} className="relative w-full max-h-full aspect-video min-h-0 overflow-hidden rounded-lg">
              <ParticipantVideo participant={p} fill />
              {renderTileControls(p)}
              {renderQualityBadge(p)}
            </div>
          );

          // Largest 16:9 box that fits its cell both ways (Zoom-style). The
          // cell is a size container, so 100cqw/100cqh are its width/height.
          // Before (2026-11-08) gallery tiles had no width at all and shrank
          // to the video's intrinsic size: a 2-person call showed the other
          // person as a ~200px tile in the middle of an empty stage.
          const fitBox = 'relative aspect-video w-[min(100cqw,calc(100cqh*16/9))] max-h-full';
          const fitCell = 'flex h-full w-full min-h-0 min-w-0 items-center justify-center [container-type:size]';

          // A live screen share takes the stage, laid out the way the host chose.
          if (stage.kind === 'screen' && screenSharer) {
            const mode = stage.screenMode;
            // pt clears the top status bar so it never sits on the shared screen.
            const screenPad = 'p-2 pt-14';
            if (mode === 'screen-dual') {
              return (
                <div className={`flex h-full flex-col gap-2 overflow-hidden ${screenPad}`}>
                  <div className="flex-1 min-h-0"><ScreenShareView participant={screenSharer} /></div>
                  {mainParticipants.length > 0 && (
                    <div className={`grid shrink-0 gap-2 w-full max-w-2xl mx-auto ${mainParticipants.length > 1 ? 'grid-cols-2' : 'grid-cols-1 max-w-xs'}`}>
                      {mainParticipants.map(bigTile)}
                    </div>
                  )}
                  {filmstrip(true)}
                </div>
              );
            }
            if (mode === 'screen-speaker' && mainParticipants.length > 0) {
              return (
                <div className={`flex h-full flex-col gap-2 overflow-hidden ${screenPad}`}>
                  <div className="flex flex-1 min-h-0 flex-col gap-2 lg:flex-row">
                    <div className="flex-1 min-h-0"><ScreenShareView participant={screenSharer} /></div>
                    {/* Presenter's camera, with your own self-view NEXT to it
                        (never on top of it). Side by side under the screen on
                        phones, stacked beside it on wide screens. */}
                    <div className="flex shrink-0 items-end justify-center gap-2 lg:w-72 lg:flex-col lg:items-stretch lg:justify-center">
                      <div className="w-44 sm:w-56 lg:w-full">{bigTile(mainParticipants[0])}</div>
                      {selfInline && <div className="w-28 sm:w-36 lg:w-40 lg:self-end">{thumb(localParticipant, 'w-full')}</div>}
                    </div>
                  </div>
                  {filmstrip()}
                </div>
              );
            }
            if (mode === 'screen-gallery' && (cappedThumbnails.visible.length > 0 || selfInline)) {
              return (
                <div className={`flex h-full flex-col gap-2 overflow-hidden lg:flex-row ${screenPad}`}>
                  <div className="flex-1 min-h-0"><ScreenShareView participant={screenSharer} /></div>
                  <div className="flex lg:flex-col gap-2 lg:w-44 shrink-0 overflow-x-auto lg:overflow-y-auto overflow-y-hidden lg:overflow-x-hidden">
                    {selfInline && thumb(localParticipant, 'w-28 lg:w-full')}
                    {backTile('w-28 lg:w-full')}
                    {cappedThumbnails.visible.map((p: any) => thumb(p, 'w-28 lg:w-full'))}
                    {overflowTile(cappedThumbnails.overflowCount, 'w-28 lg:w-full')}
                  </div>
                </div>
              );
            }
            return <div className="h-full overflow-hidden p-2 pt-14"><ScreenShareView participant={screenSharer} /></div>;
          }

          if (remoteParticipants.length === 0) {
            return (
              <div className="h-full p-1 sm:p-2 pt-12 sm:pt-14">
                <div className="relative h-full w-full">
                  {localParticipant ? (
                    <ParticipantVideo participant={localParticipant} fill contain />
                  ) : (
                    <div className="h-full bg-gray-800 rounded-xl flex items-center justify-center">
                      <Users className="h-12 w-12 text-white/40" />
                    </div>
                  )}
                  <div className="absolute top-3 left-1/2 -translate-x-1/2 flex items-center gap-2 text-white/80 text-xs bg-black/40 backdrop-blur-sm px-3 py-1 rounded-full">
                    <Users className="h-3.5 w-3.5 opacity-70" />
                    {t('dailyVideoCall', 'waitingForOthers', 'Waiting for others to join…')}
                  </div>
                </div>
              </div>
            );
          }

          // Dual Speaker: two equal tiles, side by side from tablet width up,
          // stacked on a phone held upright. Order is the host's, left to right.
          if (stage.kind === 'dual') {
            return (
              <div className="flex flex-col h-full gap-2 p-1 sm:p-2 pt-12 sm:pt-14">
                <div className="flex-1 min-h-0 grid grid-cols-1 grid-rows-2 sm:grid-cols-2 sm:grid-rows-1 gap-2 place-items-center">
                  {mainParticipants.map(bigTile)}
                </div>
                {filmstrip()}
              </div>
            );
          }

          // Multi-Speaker: every spotlit person (or the latest speakers) at equal size.
          if (stage.kind === 'multi') {
            const cols = gridColumns(mainParticipants.length);
            return (
              <div className="flex flex-col h-full gap-2 p-1 sm:p-2 pt-12 sm:pt-14">
                <div className={`flex-1 min-h-0 overflow-y-auto grid gap-2 place-items-center content-center ${
                  cols === 1 ? 'grid-cols-1' : cols === 2 ? 'grid-cols-2' : 'grid-cols-2 md:grid-cols-3'
                }`}>
                  {mainParticipants.map(bigTile)}
                </div>
                {filmstrip()}
              </div>
            );
          }

          // Speaker: one featured tile, the rest in a filmstrip.
          if (stage.kind === 'speaker' && featuredParticipant) {
            return (
              <div
                className="relative flex flex-col h-full gap-2 p-1 sm:p-2 pt-12 sm:pt-14"
              >
                {/* Its own row above the speaker, never on top of them. */}
                {stripPinned && filmstrip()}
                <div className={`relative flex-1 ${fitCell}`}>
                  {/* Fills the stage at 16:9 (2026-11-08). The old max-w-3xl cap
                      (2026-09-22) predates tiles rendering through LiveKit's
                      attach(); adaptiveStream now sizes the layer to the
                      rendered element itself. */}
                  {/* Fills the whole stage (2026-12-04): the old 16:9 box left a
                      portrait phone camera as a small box with big empty sides.
                      The video is still letterboxed (contain), never cropped.
                      One small Spotlight / Pinned chip + the ... menu (which has
                      Remove from spotlight / Unpin) replace the two big badges. */}
                  <div className="relative h-full w-full">
                    <ParticipantVideo key={featuredParticipant.sessionId} participant={featuredParticipant} fill contain />
                    {renderTileControls(featuredParticipant)}
                    {renderQualityBadge(featuredParticipant)}
                  </div>
                </div>
              </div>
            );
          }

          // Gallery. Real gap found live (2026-09-23): every remote participant
          // used to get a live <video> with no cap at all; this uses the same
          // capped list the subscription effect above keeps subscribed.
          const { visible, overflowCount, prevCount } = cappedThumbnails;
          const tileCount = visible.length + (overflowCount > 0 ? 1 : 0) + (prevCount > 0 ? 1 : 0);
          return (
            <div className={`grid gap-1 sm:gap-2 p-1 sm:p-2 pt-12 sm:pt-14 h-full auto-rows-fr ${
              tileCount === 1 ? 'grid-cols-1' :
              tileCount <= 4 ? 'grid-cols-2' :
              'grid-cols-3'
            }`}>
              {prevCount > 0 && (
                <div className={fitCell}>
                  <button
                    type="button"
                    onClick={() => setTilePage((p) => Math.max(0, p - 1))}
                    className={`${fitBox} flex items-center justify-center rounded-lg bg-gray-800 text-white hover:bg-gray-700`}
                  >
                    <div className="text-center">
                      <ChevronLeft className="h-6 w-6 mx-auto mb-1 opacity-70" />
                      <p className="text-sm font-medium">Back ({prevCount})</p>
                    </div>
                  </button>
                </div>
              )}
              {visible.map((participant: any) => (
                <div key={participant.sessionId} className={fitCell}>
                  <div className={fitBox}>
                    <ParticipantVideo participant={participant} fill contain />
                    {renderTileControls(participant)}
                    {renderQualityBadge(participant)}
                  </div>
                </div>
              ))}
              {overflowCount > 0 && (
                <div className={fitCell}>
                  <button
                    type="button"
                    onClick={() => setTilePage((p) => p + 1)}
                    className={`${fitBox} flex items-center justify-center rounded-lg bg-gray-800 text-white hover:bg-gray-700`}
                  >
                    <div className="text-center">
                      <Users className="h-6 w-6 mx-auto mb-1 opacity-70" />
                      <p className="text-sm font-medium">+{overflowCount} {t('dailyVideoCall', 'moreParticipants', 'more')}</p>
                      <p className="flex items-center justify-center text-xs opacity-70">Show <ChevronRight className="h-3.5 w-3.5" /></p>
                    </div>
                  </button>
                </div>
              )}
            </div>
          );
        })()}

        {/* Local video (picture-in-picture). The <video> stays MOUNTED even while
            the local user is the featured (spotlit) tile — we just hide the PiP —
            so its stream stays attached. Unmounting it (the old behaviour) left it
            blank after removing your own spotlight until a re-render re-attached. */}
        {localParticipant && remoteParticipants.length > 0 && (
          <div className={`absolute bottom-3 right-3 z-20 aspect-video w-24 max-w-[40vw] overflow-hidden rounded-lg border-2 border-gray-700 bg-gray-800 shadow-lg sm:bottom-4 sm:right-4 sm:w-36 md:w-48 flex items-center justify-center ${featuredIsLocal || selfInline ? 'hidden' : ''}`}>
            {/* Always render video element so ref is available for track attachment */}
            <video
              ref={localVideoRef}
              autoPlay
              playsInline
              muted
              className={`w-full h-full object-contain ${isCameraOn ? '' : 'hidden'}`}
              style={{ transform: 'scaleX(-1)' }} // Mirror the local video
            />
            {/* Spotlight yourself / see that you're spotlighted (moderators). */}
            {isModerator && (() => {
              const selfSpotlit = layoutState.spotlightParticipants.includes(localParticipant.sessionId);
              return (
                <button
                  onClick={() => selfSpotlit ? removeFromSpotlight(localParticipant.sessionId) : spotlightParticipant(localParticipant.sessionId)}
                  title={selfSpotlit ? t('dailyVideoCall', 'youAreSpotlighted', "You're spotlighted — tap to remove") : t('dailyVideoCall', 'spotlightYourself', 'Spotlight yourself')}
                  aria-label={selfSpotlit ? t('dailyVideoCall', 'youAreSpotlighted', "You're spotlighted — tap to remove") : t('dailyVideoCall', 'spotlightYourself', 'Spotlight yourself')}
                  className={`absolute top-1 right-1 z-10 flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-white ${selfSpotlit ? 'bg-amber-500' : 'bg-black/60 hover:bg-amber-500'}`}
                >
                  <Sparkles className="h-2.5 w-2.5" />
                  {selfSpotlit && <span className="hidden sm:inline">{t('dailyVideoCall', 'spotlightedShort', 'Spotlight')}</span>}
                </button>
              );
            })()}
            {/* Avatar fallback when camera is off */}
            {!isCameraOn && (
              <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-purple-600 to-indigo-700">
                {localParticipant?.avatarUrl ? (
                  <img
                    src={localParticipant.avatarUrl}
                    alt=""
                    className="w-8 h-8 sm:w-12 sm:h-12 rounded-full object-cover ring-2 ring-white/30"
                    onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                  />
                ) : (
                  <div className="w-8 h-8 sm:w-12 sm:h-12 rounded-full bg-white/20 flex items-center justify-center text-white text-sm sm:text-xl font-bold">
                    {userName.charAt(0).toUpperCase()}
                  </div>
                )}
              </div>
            )}
            <div className="absolute bottom-1 left-1 right-1 flex items-center justify-between">
              <span className="text-white text-xs bg-black/50 px-1 rounded">{t('dailyVideoCall', 'you', 'You')}</span>
              <div className="flex items-center gap-1">
                {isMicOn ? (
                  <Mic className="h-3 w-3 text-green-400" />
                ) : (
                  <MicOff className="h-3 w-3 text-red-400" />
                )}
              </div>
            </div>
            
            {/* Audio status badge in local video */}
            {audioStatus === 'blocked' && (
              <div className="absolute top-1 left-1 right-1">
                <Badge variant="destructive" className="text-xs">
                  {t('dailyVideoCall', 'micBlocked', 'Mic Blocked')}
                </Badge>
              </div>
            )}
          </div>
        )}


        {/* Host-only: meeting almost full / someone turned away, with an
            upgrade button (ministry meetings; 2026-12-16). */}
        {isModerator && meetingCapacity && (
          <div className="pointer-events-auto absolute left-1/2 top-14 z-30 -translate-x-1/2 sm:top-20">
            <MeetingCapacityBanner
              participantCount={participantCount}
              cap={meetingCapacity.cap}
              upgrade={meetingCapacity.upgrade}
              turnedAway={capacityTurnedAway}
            />
          </div>
        )}

        {/* Top bar. Extra right padding reserves room for the wrapper's top-right
            Copy Link / End for All buttons so the meeting's own right controls
            (participant count · mini-player · fullscreen) don't sit under them. */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-20 bg-gradient-to-b from-black/70 to-transparent px-2 py-2 pr-36 sm:px-4 sm:pr-96">
          <div className="pointer-events-auto flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="bg-green-500/20 text-green-400 border-green-500/30">
                <span className="w-2 h-2 bg-green-400 rounded-full mr-2 animate-pulse" />
                {t('dailyVideoCall', 'live', 'Live')}
              </Badge>

              {/* Translation bot status (2026-08-22) — the bot itself never
                  appears as a participant tile (see useDailyRoom's
                  hasTranslationBot doc comment); this pulsing badge is the
                  only visible sign it's running, shown to everyone in the
                  room regardless of whether THEY personally have captions
                  or translated audio turned on. */}
              {hasTranslationBot && (
                <Badge variant="secondary" className="bg-indigo-500/20 text-indigo-300 border-indigo-500/30">
                  <span className="w-2 h-2 bg-indigo-400 rounded-full mr-2 animate-pulse" />
                  <span className="hidden sm:inline">{t('dailyVideoCall', 'liveTranslationOn', 'Live Translation')}</span>
                  <span className="sm:hidden">{t('dailyVideoCall', 'translationAbbrev', 'Translate')}</span>
                </Badge>
              )}

              <div className="flex items-center gap-2 text-white">
                <Clock className="h-4 w-4" />
                <span className="font-mono">{formatDuration(sessionDuration)}</span>
              </div>

              {/* Recording status badge — visible to every participant, not just the
                  host, since meetingSettings.recordingStatus is now broadcast (see
                  useDailyRoom's startRecording/stopRecording). isRecordingActive /
                  recordingStatus === 'starting' are the host's own optimistic local
                  state (flips before the broadcast round-trips); everyone else relies
                  on the shared meetingSettings value. */}
              {enableRecording && (isRecordingActive || recordingStatus === 'starting' || meetingSettings.recordingStatus === 'recording') && (
                <Badge className={`flex items-center gap-1 text-white text-xs border-0 ${
                  recordingStatus === 'starting' ? 'bg-orange-500' : 'bg-red-600'
                }`}>
                  {recordingStatus === 'starting'
                    ? <Loader2 className="h-2.5 w-2.5 animate-spin" />
                    : <Circle className="h-2 w-2 fill-current" />
                  }
                  {recordingStatus === 'starting' ? t('dailyVideoCall', 'startingEllipsis', 'Starting…') : t('dailyVideoCall', 'rec', 'REC')}
                </Badge>
              )}
              
              {/* Audio status in top bar */}
              {audioStatus === 'active' && (
                <Badge variant="secondary" className="bg-green-500/20 text-green-400 border-green-500/30">
                  <Mic className="h-3 w-3 sm:mr-1" />
                  <span className="hidden sm:inline">{t('dailyVideoCall', 'audioTransmitting', 'Audio Transmitting')}</span>
                </Badge>
              )}
              {audioStatus === 'blocked' && (
                <Badge variant="destructive" className="animate-pulse">
                  <XCircle className="h-3 w-3 sm:mr-1" />
                  <span className="hidden sm:inline">{t('dailyVideoCall', 'micBlockedCheckPermissions', 'Mic Blocked - Check Permissions')}</span>
                  <span className="sm:hidden">{t('dailyVideoCall', 'micBlocked', 'Mic Blocked')}</span>
                </Badge>
              )}
              {audioStatus === 'detecting' && (
                <Badge variant="secondary" className="bg-yellow-500/20 text-yellow-400 border-yellow-500/30">
                  <HelpCircle className="h-3 w-3 mr-1 animate-spin" />
                  {t('dailyVideoCall', 'detectingMicrophoneBadge', 'Detecting Microphone')}
                </Badge>
              )}
              {audioStatus === 'inactive' && isMicOn && (
                <Badge variant="secondary" className="bg-gray-500/20 text-gray-400 border-gray-500/30">
                  <MicOff className="h-3 w-3 mr-1" />
                  {t('dailyVideoCall', 'micMuted', 'Mic Muted')}
                </Badge>
              )}
            </div>
            <div className="flex items-center gap-3">
              {/* Labelled Speaker / Gallery switch for this viewer (2026-12-04). */}
              {layoutState.layoutMode !== 'webinar' && stage.kind !== 'screen' && remoteParticipants.length > 0 && (
                <div role="group" aria-label={t('dailyVideoCall', 'view', 'View')} className="hidden sm:flex items-center rounded-full bg-black/40 p-0.5 text-xs font-medium ring-1 ring-white/15">
                  {(['speaker', 'gallery'] as const).map((m) => {
                    const on = m === 'gallery' ? stage.kind === 'gallery' : stage.kind !== 'gallery';
                    return (
                      <button
                        key={m}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setViewMode(m)}
                        className={`flex items-center gap-1 rounded-full px-3 py-1 transition-colors ${on ? 'bg-white text-gray-900' : 'text-white/80 hover:text-white'}`}
                      >
                        {m === 'speaker' ? <Maximize2 className="h-3 w-3" /> : <LayoutGrid className="h-3 w-3" />}
                        {m === 'speaker' ? t('dailyVideoCall', 'speakerView', 'Speaker') : t('dailyVideoCall', 'galleryView', 'Gallery')}
                      </button>
                    );
                  })}
                </div>
              )}
              {/* In speaker view the people count also opens and closes the
                  participant strip. */}
              {canToggleStrip ? (
                <button
                  type="button"
                  onClick={() => setStripPinned((v) => !v)}
                  aria-pressed={stripPinned}
                  aria-label={`${stripPinned ? t('dailyVideoCall', 'hideParticipants', 'Hide participants') : t('dailyVideoCall', 'showParticipants', 'Show participants')} (${participantCount})`}
                  title={stripPinned ? t('dailyVideoCall', 'hideParticipants', 'Hide participants') : t('dailyVideoCall', 'showParticipants', 'Show participants')}
                  className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-white ring-1 ring-white/15 transition-colors ${stripPinned ? 'bg-purple-600 hover:bg-purple-700' : 'bg-black/40 hover:bg-white/20'}`}
                >
                  <Users className="h-4 w-4" />
                  <span>{participantCount}</span>
                  {stripPinned ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
              ) : (
                <div className="flex items-center gap-2 text-white">
                  <Users className="h-4 w-4" />
                  <span>{participantCount}</span>
                </div>
              )}
              {/* Meeting Controls (2026-09-29) — Layout, Spotlight, Background and
                  Host Controls consolidated into one flyout instead of crowding the
                  bottom control bar; sits beside the parent page's own Copy Link /
                  Stream Config buttons (reserved padding to the right, see the pr-36
                  sm:pr-96 comment above). */}
              <MeetingControlsMenu
                isModerator={isModerator}
                showHostControlsButton={showHostControlsButton}
                layoutState={layoutState}
                layoutActions={layoutActions}
                participants={participants.map((p: any) => ({ sessionId: p.sessionId, userName: p.userName, isLocal: p.isLocal }))}
                isNative={isNative}
                videoBackground={videoBackground}
                onBackgroundChange={setVideoBackground}
                waitingRoomCount={waitingRoomParticipants.length}
                onOpenHostControls={() => { setShowHostControls(true); setShowChat(false); setShowScripturePanel(false); }}
              />
              {/* Shrink into a floating mini-player so the user can browse other tabs
                  while the call keeps running (only when hosted by ActiveCallHost). */}
              {activeCallCtx && !activeCallCtx.minimized && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => activeCallCtx.minimize()}
                  className="text-white hover:bg-white/20"
                  title={t('dailyVideoCall', 'minimizeToMiniPlayer', 'Minimize to mini-player')}
                  aria-label={t('dailyVideoCall', 'minimizeToMiniPlayer', 'Minimize to mini-player')}
                >
                  <PictureInPicture2 className="h-5 w-5" />
                </Button>
              )}
              {supportsFullscreen && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleFullscreen}
                  aria-label={isFullscreen ? t('dailyVideoCall', 'exitFullscreen', 'Exit full screen') : t('dailyVideoCall', 'enterFullscreen', 'Full screen')}
                  title={isFullscreen ? t('dailyVideoCall', 'exitFullscreen', 'Exit full screen') : t('dailyVideoCall', 'enterFullscreen', 'Full screen')}
                  className="text-white hover:bg-white/20"
                >
                  {isFullscreen ? (
                    <Minimize2 className="h-5 w-5" />
                  ) : (
                    <Maximize2 className="h-5 w-5" />
                  )}
                </Button>
              )}
            </div>
          </div>
        </div>

        {/* Persistent raised-hands panel — visible to every participant, not just
            moderators (the hand-raise broadcast already reaches everyone via
            sendAppMessage(..., '*'); this panel just wasn't showing it to them).
            Lowering someone ELSE's hand stays a moderator-only action. */}
        {raisedHands.filter(h => h.sessionId !== localParticipant?.sessionId).length > 0 && (
          <div className="absolute top-16 right-2 sm:right-4 z-40 w-56 max-w-[70vw] bg-gray-900/90 backdrop-blur-sm rounded-lg p-3 text-white space-y-2 max-h-[40vh] overflow-y-auto">
            <p className="text-xs font-medium text-gray-300 flex items-center gap-1">
              <Hand className="h-3 w-3" /> {t('dailyVideoCall', 'raisedHandsCount', 'Raised hands ({count})').replace('{count}', String(raisedHands.filter(h => h.sessionId !== localParticipant?.sessionId).length))}
            </p>
            {raisedHands.filter(h => h.sessionId !== localParticipant?.sessionId).map(h => (
              <div key={h.sessionId} className="flex items-center justify-between gap-2">
                <span className="text-sm truncate">{h.userName}</span>
                {isModerator && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-11 sm:h-7 px-2 text-gray-300 hover:text-white"
                    onClick={() => lowerHand(h.sessionId)}
                  >
                    {t('dailyVideoCall', 'lower', 'Lower')}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Controls bar - all controls from useDailyRoom (Daily SDK).
          pb uses the iOS safe-area inset so the buttons clear the home indicator /
          browser chrome and stay tappable on mobile (they were being cut off).
          Phones (below `sm`) get five labelled buttons — Mic, Camera, Chat, More,
          Leave; Screen share, Scripture, Record, the caller's extra buttons
          (unless they stand in for Chat) and the caller's secondaryControls (reactions, raise hand, speaker,
          translation, captions) sit in the "More" tray. From `sm` up the bar
          shows everything inline, as before, with secondaryControls beside
          the main buttons. */}
      {!showControls && secondaryControls && (
        <div className="absolute bottom-3 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2">
          {secondaryControls}
        </div>
      )}
      {showControls && (
        <div ref={controlBarRef} data-call-bar className="relative shrink-0 bg-gray-900 border-t border-gray-800 px-2 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4 sm:pt-1 sm:pb-[max(0.5rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center justify-center sm:flex-wrap sm:gap-x-6 sm:gap-y-1">
            {/* The "More" tray on phones / the secondary buttons from `sm` up.
                Always rendered at this same spot (only its classes change) so
                the caller's stateful controls, e.g. the translation picker,
                never remount when the window crosses the breakpoint. From `sm`
                up they share ONE row with the main buttons (2026-12-23) so
                the video gets the height; the pair wraps to two rows only
                when the bar is too narrow. Kept outside the scrolling button
                group so its pop-ups aren't clipped. */}
            <div
              id={moreTrayId}
              role="group"
              aria-label={t('dailyVideoCall', 'moreControls', 'More controls')}
              onKeyDown={(e) => { if (e.key === 'Escape' && moreOpen) { e.stopPropagation(); setMoreOpen(false); } }}
              className={isPhone
                ? (moreOpen
                    ? 'absolute inset-x-2 bottom-full z-40 mb-2 flex flex-wrap items-start justify-center gap-3 rounded-2xl bg-gray-900/95 p-3 shadow-2xl backdrop-blur-sm'
                    : 'hidden')
                : (secondaryControls ? 'relative z-40 flex shrink-0 items-center gap-2' : 'hidden')}
            >
              {isPhone && (
                <>
                  {screenShareButton}
                  {showChatButton && extraControlButtons}
                  {scriptureButton}
                  {recordButton}
                </>
              )}
              {secondaryControls}
            </div>

          <div className="flex min-w-0 max-w-full items-start justify-center gap-2 px-1 sm:gap-4 sm:pt-1 overflow-x-auto [&::-webkit-scrollbar]:hidden [-ms-overflow-style:none] [scrollbar-width:none]">
            {/* Mic toggle - controlled by Daily SDK via useDailyRoom */}
            <button
              type="button"
              onClick={toggleMic}
              aria-label={micLabel}
              className="flex flex-col items-center gap-1 group shrink-0"
            >
              <div className={`
                ${ctlCircle}
                ${isMicOn
                  ? 'bg-gray-700 hover:bg-gray-600 text-white'
                  : 'bg-red-600 hover:bg-red-700 text-white'}
              `}>
                {isMicOn ? (
                  <Mic className={ctlIcon} />
                ) : (
                  <MicOff className={ctlIcon} />
                )}
              </div>
              <span className={ctlLabel}>{micLabel}</span>
            </button>

            {/* Camera toggle - controlled by Daily SDK via useDailyRoom */}
            <button
              type="button"
              onClick={toggleCamera}
              aria-label={cameraLabel}
              className="flex flex-col items-center gap-1 group shrink-0"
            >
              <div className={`
                ${ctlCircle}
                ${isCameraOn
                  ? 'bg-gray-700 hover:bg-gray-600 text-white'
                  : 'bg-red-600 hover:bg-red-700 text-white'}
              `}>
                {isCameraOn ? (
                  <Video className={ctlIcon} />
                ) : (
                  <VideoOff className={ctlIcon} />
                )}
              </div>
              <span className={ctlLabel}>{cameraLabel}</span>
            </button>

            {!isPhone && screenShareButton}

            {/* A caller that hides the built-in Chat (WebinarStage) passes its
                own Chat/Q&A/Polls here; on phones those keep Chat's slot in
                the bar so their unread badges stay visible. */}
            {(!isPhone || !showChatButton) && extraControlButtons}

            {/* Chat button — opening chat closes Host Controls so only one side
                panel shows at a time (they otherwise overlap on the right edge). */}
            {showChatButton && (
            <button
              type="button"
              onClick={() => { setShowChat((v) => !v); setShowHostControls(false); setShowScripturePanel(false); setMoreOpen(false); }}
              aria-label={chatMessages.length > 0 && !showChat
                ? `${t('dailyVideoCall', 'chat', 'Chat')} (${chatMessages.length})`
                : t('dailyVideoCall', 'chat', 'Chat')}
              aria-expanded={showChat}
              className="flex flex-col items-center gap-1 group shrink-0"
            >
              <div className={`
                ${ctlCircle}
                ${showChat
                  ? 'bg-purple-600 hover:bg-purple-700 text-white'
                  : 'bg-gray-700 hover:bg-gray-600 text-white'}
              `}>
                <MessageSquare className={ctlIcon} />
                {chatMessages.length > 0 && !showChat && (
                  <span aria-hidden="true" className="absolute -top-1 -right-1 bg-red-500 text-white text-xs rounded-full h-5 w-5 flex items-center justify-center">
                    {chatMessages.length > 9 ? '9+' : chatMessages.length}
                  </span>
                )}
              </div>
              <span className={ctlLabel}>
                {t('dailyVideoCall', 'chat', 'Chat')}
              </span>
            </button>
            )}

            {!isPhone && scriptureButton}

            {!isPhone && recordButton}

            {/* More (phones only) — opens the tray below, which holds every
                control that doesn't fit in the five-button phone bar. */}
            {isPhone && (
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                aria-label={t('dailyVideoCall', 'moreControls', 'More controls')}
                aria-expanded={moreOpen}
                aria-controls={moreTrayId}
                className="flex flex-col items-center gap-1 group shrink-0"
              >
                <div className={`${ctlCircle} ${moreOpen ? 'bg-purple-600 hover:bg-purple-700 text-white' : 'bg-gray-700 hover:bg-gray-600 text-white'}`}>
                  <MoreHorizontal className={ctlIcon} />
                </div>
                <span className={ctlLabel}>{t('dailyVideoCall', 'more', 'More')}</span>
              </button>
            )}

            {/* End call button — host/co-host gets a choice (Leave vs End for
                Everyone, real gap: a host stepping out had no way to leave
                without ending it for everyone else); everyone else just
                leaves, same as before. */}
            {isHost ? (
              <Popover>
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    aria-label={t('dailyVideoCall', 'leaveOrEndMeeting', 'Leave or end meeting')}
                    className="flex flex-col items-center gap-1 group shrink-0"
                  >
                    <div className={`${ctlCircle} bg-red-600 hover:bg-red-700 text-white`}>
                      <PhoneOff className={ctlIcon} />
                    </div>
                    <span className={ctlLabel}>
                      <span className="sm:hidden">{t('dailyVideoCall', 'leave', 'Leave')}</span>
                      <span className="hidden sm:inline">{t('dailyVideoCall', 'endForAll', 'End for All')}</span>
                    </span>
                  </button>
                </PopoverTrigger>
                <PopoverContent side="top" align="center" className="w-56 p-1.5">
                  <button
                    type="button"
                    onClick={() => handleEndCall(false)}
                    className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-gray-700 hover:bg-gray-100"
                  >
                    <LogOut className="h-4 w-4" />
                    {t('dailyVideoCall', 'leaveMeeting', 'Leave meeting')}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleEndCall(true)}
                    className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm text-red-600 hover:bg-red-50"
                  >
                    <PhoneOff className="h-4 w-4" />
                    {t('dailyVideoCall', 'endForEveryone', 'End meeting for everyone')}
                  </button>
                </PopoverContent>
              </Popover>
            ) : (
              <button
                type="button"
                onClick={() => handleEndCall()}
                aria-label={t('dailyVideoCall', 'leave', 'Leave')}
                className="flex flex-col items-center gap-1 group shrink-0"
              >
                <div className={`${ctlCircle} bg-red-600 hover:bg-red-700 text-white`}>
                  <PhoneOff className={ctlIcon} />
                </div>
                <span className={ctlLabel}>
                  {t('dailyVideoCall', 'leave', 'Leave')}
                </span>
              </button>
            )}
          </div>
          </div>
        </div>
      )}
      </div>

      {/* Host Control Panel (host or co-host) */}
      {showHostControls && isModerator && (
        <HostControlPanel
          participants={participantStates}
          waitingRoomParticipants={waitingRoomParticipants}
          meetingSettings={meetingSettings}
          isRecording={isRecordingActive}
          spotlightedParticipantId={spotlightedParticipantId}
          spotlightParticipants={layoutState.spotlightParticipants}
          isHost={isModerator}
          canRecord={isHost}
          onMuteAll={() => muteAll()}
          onDisableAllVideo={() => disableAllVideo()}
          onMuteParticipant={(id) => muteParticipant(id)}
          onAllowUnmute={(id) => allowUnmute(id)}
          onRequestUnmute={(id, name) => requestUnmute(id, name)}
          onDisableParticipantVideo={(id) => disableParticipantVideo(id)}
          onAllowVideo={(id) => allowVideo(id)}
          onRequestVideo={(id, name) => requestVideo(id, name)}
          onRemoveParticipant={(id) => removeParticipant(id)}
          onAssignRole={(id, role) => assignRole(id, role)}
          onAdmitFromWaitingRoom={(id) => admitFromWaitingRoom(id)}
          onAdmitAllFromWaitingRoom={admitAllFromWaitingRoom}
          onRejectFromWaitingRoom={(id) => rejectFromWaitingRoom(id)}
          onLockMeeting={(locked) => lockMeeting(locked)}
          onUpdateSettings={(settings) => updateMeetingSettings(settings)}
          onStartRecording={handleToggleRecording}
          onStopRecording={handleToggleRecording}
          enableRecording={enableRecording}
          recordingStatus={recordingStatus}
          onSpotlightParticipant={(id) => spotlightParticipant(id)}
          onAddSpotlight={addToSpotlight}
          onRemoveSpotlight={removeFromSpotlight}
          onLowerHand={(id) => lowerHand(id)}
          onClose={() => setShowHostControls(false)}
        />
      )}

      {/* Chat Sidebar */}
      {showChat && (
        <RoomChatSidebar
          messages={chatMessages}
          onSendMessage={sendChatMessage}
          currentUserId={userId}
          chatMode={meetingSettings.chatMode}
          onClose={() => setShowChat(false)}
          canAttach={!!authUser}
          meetingId={meetingId}
          participants={participants.map((p) => ({ sessionId: p.sessionId, userName: p.userName, isLocal: p.isLocal }))}
        />
      )}

      {/* Live Scripture Sidebar */}
      {showScripturePanel && scriptureControl && (
        <LiveScriptureSidebar
          {...scriptureControl}
          onClose={() => setShowScripturePanel(false)}
        />
      )}
    </div>
  );
};

export default DailyVideoCall;