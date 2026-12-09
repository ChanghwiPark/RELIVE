import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Send,
  Image as ImageIcon,
  Volume2,
  VolumeX,
  Check,
  CassetteTape,
  Keyboard,
  History,
  X,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { ChatMessage, MemoryOrb, SoundSpatial, UploadedAudio } from '../types/memory';
import { buildApiHeaders, type ModalityConfig } from '../modalities/config';
import { soundscapeEngine } from '../modalities/soundscape';
import { narrationEngine } from '../modalities/narration';
import { realtimeVoiceEngine } from '../modalities/realtimeVoice';

interface VoiceOverlayDockProps {
  relationshipSet: boolean;
  onSelectRelationship: (type: 'ex-partner' | 'friend' | 'family' | 'other', label: string) => void;
  focusedOrb: MemoryOrb | null;
  messages: ChatMessage[];
  isThinking: boolean;
  isAiSpeaking: boolean;
  isTransitioning?: boolean;
  streamingAiText?: string;
  realtimeActive?: boolean;
  realtimeUserTalking?: boolean;
  realtimeUserTranscript?: string;
  previewingSoundLabel?: string | null;
  config: ModalityConfig;
  onInterruptAi?: () => void;
  onTranscribingChange?: (transcribing: boolean) => void;
  onSendMessage: (text: string) => Promise<void>;
  onUploadPhoto: (file: File) => Promise<void>;
  onUploadAudio: (file: File) => Promise<void>;
  onUpdateCueSpatial: (orbId: string, cueId: string, patch: Partial<SoundSpatial>) => void;
  onConfirmRecordingTrim: (orbId: string, startSec: number, endSec: number) => void;
}

const STAGGER_PADS = [0, 42, 14, 62, 24, 48];

function splitStaggerLines(text: string): string[] {
  const sentences = text
    .split(/(?<=[.?!요다])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (sentences.length >= 2) return sentences;
  const words = text.split(/\s+/);
  const lines: string[] = [];
  for (let i = 0; i < words.length; i += 4) {
    lines.push(words.slice(i, i + 4).join(' '));
  }
  return lines.length ? lines : [text];
}

export const VoiceOverlayDock: React.FC<VoiceOverlayDockProps> = ({
  relationshipSet,
  onSelectRelationship,
  focusedOrb,
  messages,
  isThinking,
  isAiSpeaking,
  isTransitioning = false,
  streamingAiText = '',
  realtimeActive = false,
  realtimeUserTalking = false,
  realtimeUserTranscript = '',
  previewingSoundLabel,
  config,
  onInterruptAi,
  onTranscribingChange,
  onSendMessage,
  onUploadPhoto,
  onUploadAudio,
  onUpdateCueSpatial,
  onConfirmRecordingTrim,
}) => {
  const { t, locale } = useI18n();
  const [liveMode, setLiveMode] = useState(true);
  const [listening, setListening] = useState(false);
  const [userTalking, setUserTalking] = useState(false);
  const [voiceAmp, setVoiceAmp] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [micStatusNote, setMicStatusNote] = useState<string | null>(null);
  const [interimText, setInterimText] = useState('');
  const [showKeyboard, setShowKeyboard] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [inputText, setInputText] = useState('');
  const lastKeystrokeAtRef = useRef<number>(0);
  const [talkOverlayVisible, setTalkOverlayVisible] = useState(true);
  const [userDismissedOverlay, setUserDismissedOverlay] = useState(false);
  const [dismissedCardId, setDismissedCardId] = useState<string | null>(null);
  const [previewPlayingId, setPreviewPlayingId] = useState<string | null>(null);
  const [trimRanges, setTrimRanges] = useState<Record<string, { start: number; end: number }>>({});

  const recognitionRef = useRef<unknown>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const speechTextRef = useRef<string>('');
  const speechFailedRef = useRef<boolean>(false);
  const rollingSttTimerRef = useRef<number | null>(null);
  const rollingSttInFlightRef = useRef<boolean>(false);
  const lastChunkCountRef = useRef<number>(0);
  const vadRafRef = useRef<number>(0);
  const vadSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const vadAnalyserRef = useRef<AnalyserNode | null>(null);
  const hasSpokenRef = useRef<boolean>(false);
  const speechActiveMsRef = useRef<number>(0);
  const lastVadTickRef = useRef<number>(0);
  const silenceStartRef = useRef<number>(0);
  const listeningRef = useRef<boolean>(false);
  const hideOverlayTimerRef = useRef<number | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const activeTrimStopRef = useRef<(() => void) | null>(null);

  const onSendMessageRef = useRef(onSendMessage);
  const onSelectRelationshipRef = useRef(onSelectRelationship);
  const onInterruptAiRef = useRef(onInterruptAi);
  const relationshipSetRef = useRef(relationshipSet);
  onSendMessageRef.current = onSendMessage;
  onSelectRelationshipRef.current = onSelectRelationship;
  onInterruptAiRef.current = onInterruptAi;
  relationshipSetRef.current = relationshipSet;

  useEffect(() => {
    onTranscribingChange?.(transcribing);
  }, [transcribing, onTranscribingChange]);

  const latestAiMessage = [...messages].reverse().find((m) => m.role === 'ai') || null;
  const activeOverlayText = streamingAiText || latestAiMessage?.text || '';
  const activeOverlayKey = streamingAiText ? 'streaming_ai' : latestAiMessage?.id || 'none';
  const activeTrimCard =
    latestAiMessage?.recordingConfirm && focusedOrb?.audio && dismissedCardId !== latestAiMessage.id
      ? latestAiMessage
      : null;

  const prevAiMsgIdRef = useRef<string | null>(latestAiMessage?.id || null);
  const wasStreamingRef = useRef<boolean>(false);
  const userDismissedDuringStreamRef = useRef<boolean>(false);

  const dismissTalkOverlay = () => {
    if (streamingAiText || isAiSpeaking) {
      userDismissedDuringStreamRef.current = true;
    }
    setUserDismissedOverlay(true);
    setTalkOverlayVisible(false);
  };

  // Reset user dismissal ONLY when a genuinely new AI turn begins (not mid-turn or right after dismissing a stream)
  useEffect(() => {
    const curMsgId = latestAiMessage?.id || null;
    const isNowStreaming = Boolean(streamingAiText);
    const startedNewStream = isNowStreaming && !wasStreamingRef.current;
    const receivedNewMsg = Boolean(curMsgId && curMsgId !== prevAiMsgIdRef.current);

    wasStreamingRef.current = isNowStreaming;
    if (curMsgId) prevAiMsgIdRef.current = curMsgId;

    if ((startedNewStream || receivedNewMsg) && !isTransitioning) {
      // If user already dismissed while this exact turn was streaming, don't pop the veil back up when it commits
      if (receivedNewMsg && !startedNewStream && userDismissedDuringStreamRef.current) {
        userDismissedDuringStreamRef.current = false;
        return;
      }
      userDismissedDuringStreamRef.current = false;
      setUserDismissedOverlay(false);
      setTalkOverlayVisible(true);
    }
  }, [latestAiMessage?.id, streamingAiText, isTransitioning]);

  // Keep poetic AI prompt calmly visible until the user responds or clicks anywhere around the outside to view memories
  useEffect(() => {
    if (hideOverlayTimerRef.current) {
      clearTimeout(hideOverlayTimerRef.current);
      hideOverlayTimerRef.current = null;
    }

    if (isThinking || transcribing) {
      userDismissedDuringStreamRef.current = false;
    }

    if (isTransitioning || isThinking || transcribing) {
      // Keep the center clear during chapter bloom or while listening/thinking so 3D dust convergence shines
      setTalkOverlayVisible(false);
    } else if (userDismissedOverlay) {
      // Respect user clicking outside to view the 3D memory map even while AI is still speaking/streaming
      setTalkOverlayVisible(false);
    } else if (isAiSpeaking || Boolean(streamingAiText) || Boolean(latestAiMessage)) {
      setTalkOverlayVisible(true);
    }

    return () => {
      if (hideOverlayTimerRef.current) clearTimeout(hideOverlayTimerRef.current);
    };
  }, [isTransitioning, isAiSpeaking, streamingAiText, isThinking, transcribing, userDismissedOverlay, latestAiMessage?.id]);

// Cleanup on unmount + track physical keystrokes (mute click transients + Esc to dismiss overlay)
useEffect(() => {
  const onKeyDown = (e: KeyboardEvent) => {
    lastKeystrokeAtRef.current = performance.now();
    if (e.key === 'Escape') {
      if (wasStreamingRef.current) userDismissedDuringStreamRef.current = true;
      setUserDismissedOverlay(true);
      setTalkOverlayVisible(false);
    }
  };
  window.addEventListener('keydown', onKeyDown);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    cancelVad();
    stopListening(false);
    soundscapeEngine.stopPreview();
    activeTrimStopRef.current?.();
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, []);

  // When Option 2 (OpenAI Realtime WebRTC) is active, shut down local MediaRecorder/VAD so WebRTC Server VAD owns the mic
  useEffect(() => {
    if (realtimeActive) {
      stopListening(false);
      realtimeVoiceEngine.setMicMuted(!liveMode);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realtimeActive, liveMode]);

  // Gemini Live-style auto turn-taking once AI finishes speaking AND any sound preview finishes
  useEffect(() => {
    if (!liveMode || realtimeActive) return;
    if (isTransitioning || isAiSpeaking || isThinking || transcribing || Boolean(previewingSoundLabel) || listeningRef.current) return;

    const timer = window.setTimeout(() => {
      if (
        liveMode &&
        !realtimeActive &&
        !isTransitioning &&
        !isAiSpeaking &&
        !isThinking &&
        !transcribing &&
        !previewingSoundLabel &&
        !listeningRef.current
      ) {
        startListening();
      }
    }, 180);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveMode, realtimeActive, relationshipSet, isTransitioning, isAiSpeaking, isThinking, transcribing, previewingSoundLabel]);

// Barge-In Monitor (Option 1 & Baseline — paused while ambient sound preview plays so speaker playback never self-cancels!)
useEffect(() => {
  if (!liveMode || realtimeActive || !isAiSpeaking || isTransitioning || isThinking || Boolean(previewingSoundLabel) || listeningRef.current) return;

  let cancelled = false;
  let rafId = 0;
  let settleTimer = 0;
  let src: MediaStreamAudioSourceNode | null = null;
  let analyser: AnalyserNode | null = null;

  const setupBargeIn = async () => {
    let stream = soundscapeEngine.getMicStream();
    if (!stream || !stream.active) {
      try {
        await soundscapeEngine.init(true);
        stream = soundscapeEngine.getMicStream();
      } catch {
        return;
      }
    }
    if (!stream || !stream.active || cancelled) return;
    await soundscapeEngine.init(false);
    const ctx = soundscapeEngine.getAudioContext();
    if (!ctx || cancelled) return;
    if (ctx.state === 'suspended') {
      try { await ctx.resume(); } catch { }
    }

    try {
      src = ctx.createMediaStreamSource(stream);
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);
    } catch {
      return;
    }

    const data = new Uint8Array(analyser.fftSize);
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    const binHz = ctx.sampleRate / analyser.fftSize;
    const voiceMinBin = Math.max(1, Math.floor(260 / binHz));
    const voiceMaxBin = Math.min(freqData.length - 1, Math.ceil(2800 / binHz));
    const clickMinBin = Math.min(freqData.length - 1, Math.floor(3600 / binHz));
    const clickMaxBin = Math.min(freqData.length - 1, Math.ceil(9500 / binHz));

    const BARGE_IN_RMS = 0.036; // Human voice triggers cleanly; keyboard clicks rejected by spectral ratio
    const BARGE_IN_HOLD_MS = 140;
    let sustainedMs = 0;
    let lastTick = performance.now();

    const poll = () => {
      if (cancelled || !analyser) return;
      const now = performance.now();
      const dt = Math.min(60, now - lastTick);
      lastTick = now;

      // Ignore keystroke acoustic transients right after user presses a key
      if (now - lastKeystrokeAtRef.current < 260) {
        sustainedMs = 0;
        rafId = requestAnimationFrame(poll);
        return;
      }

      analyser.getByteTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / data.length);

      analyser.getByteFrequencyData(freqData);
      let voiceSum = 0;
      for (let i = voiceMinBin; i <= voiceMaxBin; i++) voiceSum += freqData[i];
      const voiceAvg = voiceSum / Math.max(1, voiceMaxBin - voiceMinBin + 1);

      let clickSum = 0;
      for (let i = clickMinBin; i <= clickMaxBin; i++) clickSum += freqData[i];
      const clickAvg = clickSum / Math.max(1, clickMaxBin - clickMinBin + 1);

      const isVoiceLike = rms > BARGE_IN_RMS && voiceAvg > 24 && voiceAvg > clickAvg * 1.35;

      if (isVoiceLike) {
        sustainedMs += dt;
        if (sustainedMs >= BARGE_IN_HOLD_MS) {
          // User barged in -> immediately silence AI & open live dictation!
          cancelled = true;
          try {
            src?.disconnect();
            analyser?.disconnect();
          } catch { }
          narrationEngine.stop();
          soundscapeEngine.stopPreview();
          onInterruptAiRef.current?.();
          startListening(true);
          return;
        }
      } else {
        sustainedMs = Math.max(0, sustainedMs - dt * 2.4);
      }

      rafId = requestAnimationFrame(poll);
    };

    // Short 220ms settle after AI starts speaking so initial audio transient passes
    settleTimer = window.setTimeout(() => {
      if (!cancelled) {
        lastTick = performance.now();
        rafId = requestAnimationFrame(poll);
      }
    }, 220);
  };

  setupBargeIn();

  return () => {
    cancelled = true;
    if (settleTimer) clearTimeout(settleTimer);
    if (rafId) cancelAnimationFrame(rafId);
    try {
      src?.disconnect();
      analyser?.disconnect();
    } catch { }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, [liveMode, realtimeActive, isAiSpeaking, isTransitioning, isThinking, previewingSoundLabel]);

const cancelVad = () => {
  if (rollingSttTimerRef.current) {
    clearInterval(rollingSttTimerRef.current);
    rollingSttTimerRef.current = null;
  }
  rollingSttInFlightRef.current = false;
  if (vadRafRef.current) {
    cancelAnimationFrame(vadRafRef.current);
    vadRafRef.current = 0;
  }
  try {
    vadSourceRef.current?.disconnect();
    vadAnalyserRef.current?.disconnect();
  } catch { }
  vadSourceRef.current = null;
  vadAnalyserRef.current = null;
  setUserTalking(false);
  setVoiceAmp(0);
};

const dispatchSpokenTurn = async (text: string) => {
  const clean = text.trim();
  if (!clean) return;
  await onSendMessageRef.current(clean);
};

const transcribeBlobWithWhisper = async (blob: Blob, isFinalSubmit = true) => {
  if (blob.size < 1200) return '';
  if (isFinalSubmit) setTranscribing(true);
  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ''));
      r.onerror = () => reject(r.error);
      r.readAsDataURL(blob);
    });
    const res = await fetch('/api/stt', {
      method: 'POST',
      headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ dataUrl, mimeType: blob.type || 'audio/webm', lang: locale }),
    });
    if (!res.ok) throw new Error(`STT HTTP ${res.status}`);
    const data = await res.json();
    const text = (data.text || '').trim();
    if (text) {
      if (isFinalSubmit) {
        setInterimText('');
        await dispatchSpokenTurn(text);
      } else if (listeningRef.current) {
        // Live progressive preview while still speaking!
        setInterimText(text);
      }
    }
    return text;
  } catch {
    return '';
  } finally {
    if (isFinalSubmit) setTranscribing(false);
  }
};

const startListening = async (fromBargeIn = false) => {
  if (listeningRef.current) return;
  narrationEngine.stop();
  setMicStatusNote(null);
  speechTextRef.current = '';
  speechFailedRef.current = false;
  hasSpokenRef.current = fromBargeIn;
  speechActiveMsRef.current = fromBargeIn ? 260 : 0;
  silenceStartRef.current = 0;
  setInterimText('');
  if (fromBargeIn) setUserTalking(true);

  let stream = soundscapeEngine.getMicStream();
  if (!stream || !stream.active) {
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch {
      setLiveMode(false);
      setMicStatusNote(
        locale === 'ko'
          ? '마이크 권한이 필요해요. 키보드 버튼으로 입력하실 수도 있어요.'
          : 'Microphone access needed. You can also use the keyboard button.'
      );
      return;
    }
  }

  listeningRef.current = true;
  setListening(true);

  // 1. Background MediaRecorder for fast rolling Whisper live dictation fallback
  try {
    mediaChunksRef.current = [];
    const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
      ? 'audio/webm;codecs=opus'
      : MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : '';
    const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) mediaChunksRef.current.push(ev.data);
    };
    recorder.start(200);
    mediaRecorderRef.current = recorder;
    lastChunkCountRef.current = 0;

    // Fast 650ms rolling Whisper preview while speaking (real-time dictation even when Web Speech is blocked)
    if (rollingSttTimerRef.current) clearInterval(rollingSttTimerRef.current);
    rollingSttTimerRef.current = window.setInterval(async () => {
      if (!listeningRef.current || !hasSpokenRef.current) return;
      if (speechTextRef.current.length > 0 && !speechFailedRef.current) return;
      if (rollingSttInFlightRef.current) return;
      if (mediaChunksRef.current.length <= lastChunkCountRef.current) return;

      lastChunkCountRef.current = mediaChunksRef.current.length;
      const snapshot = new Blob(mediaChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
      if (snapshot.size < 1400) return;

      rollingSttInFlightRef.current = true;
      await transcribeBlobWithWhisper(snapshot, false);
      rollingSttInFlightRef.current = false;
    }, 650);
  } catch {
    mediaRecorderRef.current = null;
  }

  // 2. Spectral Voice-Band VAD (260Hz–2800Hz speech vs 3600Hz+ keyboard clicks + adaptive noise floor + decay)
  try {
    await soundscapeEngine.init(false);
    const ctx = soundscapeEngine.getAudioContext();
    if (ctx) {
      if (ctx.state === 'suspended') await ctx.resume();
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.4;
      src.connect(analyser);
      vadSourceRef.current = src;
      vadAnalyserRef.current = analyser;

      const data = new Uint8Array(analyser.fftSize);
      const freqData = new Uint8Array(analyser.frequencyBinCount);
      const binHz = ctx.sampleRate / analyser.fftSize;
      const voiceMinBin = Math.max(1, Math.floor(260 / binHz));
      const voiceMaxBin = Math.min(freqData.length - 1, Math.ceil(2800 / binHz));
      const clickMinBin = Math.min(freqData.length - 1, Math.floor(3600 / binHz));
      const clickMaxBin = Math.min(freqData.length - 1, Math.ceil(9500 / binHz));

      const BASE_RMS_THRESHOLD = 0.026;
      const MIN_SPEECH_MS = 240;
      const SILENCE_MS = Math.max(450, config.voicePipeline?.turnSilenceMs || 680);
      let noiseFloorRms = 0.008;
      lastVadTickRef.current = performance.now();

      const pollVad = () => {
        if (!listeningRef.current) return;
        const now = performance.now();
        const dt = Math.min(80, now - lastVadTickRef.current);
        lastVadTickRef.current = now;

        // Suppress transient keyboard sounds while actively pressing keys
        const recentKeystroke = now - lastKeystrokeAtRef.current < 240;

        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i++) {
          const v = (data[i] - 128) / 128;
          sumSq += v * v;
        }
        const rms = Math.sqrt(sumSq / data.length);

        analyser.getByteFrequencyData(freqData);
        let voiceSum = 0;
        for (let i = voiceMinBin; i <= voiceMaxBin; i++) voiceSum += freqData[i];
        const voiceAvg = voiceSum / Math.max(1, voiceMaxBin - voiceMinBin + 1);

        let clickSum = 0;
        for (let i = clickMinBin; i <= clickMaxBin; i++) clickSum += freqData[i];
        const clickAvg = clickSum / Math.max(1, clickMaxBin - clickMinBin + 1);

        const adaptiveThreshold = Math.max(BASE_RMS_THRESHOLD, noiseFloorRms * 2.35);
        // Human speech has sustained energy in 260–2800Hz dominating over high-frequency click energy (>3.6kHz)
        const isSpeechFrame =
          !recentKeystroke &&
          rms > adaptiveThreshold &&
          voiceAvg > 20 &&
          voiceAvg > clickAvg * 1.3;

        const normAmp = isSpeechFrame ? Math.min(1, rms / 0.11) : 0;
        setVoiceAmp((prev) => prev * 0.65 + normAmp * 0.35);

        if (isSpeechFrame) {
          speechActiveMsRef.current += dt;
          if (speechActiveMsRef.current >= MIN_SPEECH_MS) {
            hasSpokenRef.current = true;
          }
          silenceStartRef.current = 0;
          setUserTalking(true);
        } else {
          // Track ambient room noise floor smoothly during non-speech
          if (!recentKeystroke && rms < adaptiveThreshold * 1.1) {
            noiseFloorRms = noiseFloorRms * 0.96 + rms * 0.04;
          }
          // CRITICAL: Decay speechActiveMs before latch so isolated keyboard clicks NEVER accumulate into speech!
          if (!hasSpokenRef.current) {
            speechActiveMsRef.current = Math.max(0, speechActiveMsRef.current - dt * 2.6);
          }
          setUserTalking(false);
          if (hasSpokenRef.current || speechTextRef.current.length > 0) {
            if (!silenceStartRef.current) {
              silenceStartRef.current = now;
            } else if (now - silenceStartRef.current > SILENCE_MS) {
              stopListening(true);
              return;
            }
          }
        }
        vadRafRef.current = requestAnimationFrame(pollVad);
      };
      vadRafRef.current = requestAnimationFrame(pollVad);
    }
  } catch { }

  // 3. Web Speech API for live subtitles
  const SpeechRec =
    (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
      .SpeechRecognition ||
    (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

  if (SpeechRec) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec: any = new SpeechRec();
    rec.lang = locale === 'ko' ? 'ko-KR' : 'en-US';
    rec.continuous = true;
    rec.interimResults = true;

    rec.onresult = (event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => {
      let combined = '';
      for (let i = 0; i < event.results.length; i++) {
        combined += event.results[i][0].transcript;
      }
      speechTextRef.current = combined.trim();
      setInterimText(combined.trim());
      if (combined.trim()) {
        hasSpokenRef.current = true;
        silenceStartRef.current = 0;
      }
    };

    rec.onerror = (ev: { error?: string }) => {
      if (ev?.error === 'network' || ev?.error === 'service-not-allowed' || ev?.error === 'not-allowed') {
        speechFailedRef.current = true;
      }
    };

    rec.onend = () => {
      // Keep dictation alive if browser silently ended recognition mid-turn
      if (listeningRef.current && !speechFailedRef.current && recognitionRef.current === rec) {
        try {
          rec.start();
        } catch {
          speechFailedRef.current = true;
        }
      }
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {
      speechFailedRef.current = true;
    }
  } else {
    speechFailedRef.current = true;
  }
};

const stopListening = async (shouldSubmit = true) => {
  listeningRef.current = false;
  setListening(false);
  cancelVad();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rec = recognitionRef.current as any;
  if (rec) {
    try {
      rec.stop();
    } catch { }
    recognitionRef.current = null;
  }

  const webSpeechText = speechTextRef.current.trim();
  const hadVoice = hasSpokenRef.current;
  speechTextRef.current = '';
  hasSpokenRef.current = false;
  if (!shouldSubmit) setInterimText('');

  const recorder = mediaRecorderRef.current;
  mediaRecorderRef.current = null;

  const blobPromise = new Promise<Blob | null>((resolve) => {
    if (!recorder || recorder.state === 'inactive') return resolve(null);
    recorder.onstop = () => {
      const blob = new Blob(mediaChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
      mediaChunksRef.current = [];
      resolve(blob);
    };
    try {
      recorder.stop();
    } catch {
      resolve(null);
    }
  });

  if (!shouldSubmit) {
    await blobPromise;
    return;
  }

  if (webSpeechText && !speechFailedRef.current) {
    await blobPromise;
    setInterimText('');
    await dispatchSpokenTurn(webSpeechText);
    return;
  }

  const blob = await blobPromise;
  if (hadVoice && blob && blob.size > 0) {
    await transcribeBlobWithWhisper(blob, true);
  }
};

const handleSubmitText = async (e: React.FormEvent) => {
  e.preventDefault();
  const val = inputText.trim();
  if (!val || isThinking) return;
  if (listeningRef.current) await stopListening(false);
  setInputText('');
  await dispatchSpokenTurn(val);
};

const handlePreviewToggle = async (
  msgId: string,
  cueId: string,
  label: string,
  soundKey: string,
  spatial: SoundSpatial
) => {
  if (previewPlayingId === msgId) {
    soundscapeEngine.stopPreview();
    setPreviewPlayingId(null);
    return;
  }
  setPreviewPlayingId(msgId);
  await soundscapeEngine.previewCue(
    { id: cueId, category: 'sound', label, soundKey, spatial, source: 'user' },
    config,
    4.5
  );
  window.setTimeout(() => {
    setPreviewPlayingId((curr) => (curr === msgId ? null : curr));
  }, 4600);
};

const handlePreviewRecording = async (audio: UploadedAudio, startSec: number, endSec: number) => {
  activeTrimStopRef.current?.();
  activeTrimStopRef.current = await soundscapeEngine.playTrimmedRecording(
    { ...audio, trimStartSec: startSec, trimEndSec: endSec },
    0.8,
    undefined,
    config.soundscape.spatialEnabled
  );
};

const effectiveUserTalking = realtimeActive ? realtimeUserTalking : userTalking;
const liveTranscriptDisplay = realtimeActive ? realtimeUserTranscript : interimText;

return (
  <>
    {/* 1. Poetic Talk Overlay (click anywhere around the outside — even mid-speech — to exit to the 3D memory map) */}
    <div
      onClick={dismissTalkOverlay}
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 28,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '0 64px 160px',
        pointerEvents: talkOverlayVisible ? 'auto' : 'none',
        cursor: talkOverlayVisible ? 'pointer' : 'default',
        opacity: talkOverlayVisible ? 1 : 0,
        backdropFilter: talkOverlayVisible ? 'blur(22px) saturate(1.06)' : 'blur(0px)',
        WebkitBackdropFilter: talkOverlayVisible ? 'blur(22px) saturate(1.06)' : 'blur(0px)',
        background: talkOverlayVisible ? 'rgba(20, 16, 13, 0.54)' : 'rgba(20, 16, 13, 0)',
        transition: 'opacity 0.55s ease, backdrop-filter 0.55s ease, background 0.55s ease',
      }}
    >
      {activeOverlayText && (
        <div
          key={activeOverlayKey}
          className="serif-italic"
          style={{
            maxWidth: '680px',
            fontSize: 'clamp(24px, 2.7vw, 34px)',
            lineHeight: 1.48,
            color: 'var(--ink)',
            wordBreak: 'keep-all',
            textShadow: '0 4px 28px rgba(0, 0, 0, 0.35)',
          }}
        >
          {streamingAiText ? (
            <span style={{ display: 'block' }}>{streamingAiText}</span>
          ) : (
            splitStaggerLines(activeOverlayText).map((line, idx) => (
              <span
                key={idx}
                className="fade-in-blur"
                style={{
                  display: 'block',
                  paddingLeft: `${STAGGER_PADS[idx % STAGGER_PADS.length]}px`,
                  animationDelay: `${idx * 0.16}s`,
                }}
              >
                {line}
              </span>
            ))
          )}
        </div>
      )}
    </div>

    {/* 2. Ephemeral Floating Recording Trim Card ("이 소리 맞아?") */}
    {activeTrimCard?.recordingConfirm && focusedOrb?.audio && (
      <div
        className="glass-panel fade-in-blur"
        style={{
          position: 'fixed',
          left: 0,
          right: 0,
          margin: '0 auto',
          bottom: '150px',
          zIndex: 42,
          borderRadius: '2px',
          padding: '16px 20px',
          width: 'min(480px, 90vw)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        <div style={{ fontSize: '12.5px', fontWeight: 500 }}>
          {t.workspace.recordingFoundTitle}: {activeTrimCard.recordingConfirm.description}
        </div>
        {(() => {
          const range = trimRanges[activeTrimCard.id] || {
            start: activeTrimCard.recordingConfirm!.startSec,
            end: activeTrimCard.recordingConfirm!.endSec,
          };
          const dur = Math.max(1, focusedOrb.audio!.durationSec);
          return (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', fontSize: '11.5px' }}>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span>Start: {range.start.toFixed(1)}s</span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(0.5, range.end - 0.5)}
                    step={0.1}
                    value={range.start}
                    onChange={(e) =>
                      setTrimRanges((prev) => ({
                        ...prev,
                        [activeTrimCard.id]: { ...range, start: Number(e.target.value) },
                      }))
                    }
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <span>End: {range.end.toFixed(1)}s</span>
                  <input
                    type="range"
                    min={Math.min(dur, range.start + 0.5)}
                    max={dur}
                    step={0.1}
                    value={range.end}
                    onChange={(e) =>
                      setTrimRanges((prev) => ({
                        ...prev,
                        [activeTrimCard.id]: { ...range, end: Number(e.target.value) },
                      }))
                    }
                  />
                </label>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  className="glass-pill subtle"
                  onClick={() => handlePreviewRecording(focusedOrb.audio!, range.start, range.end)}
                >
                  <Volume2 size={12} />
                  {t.workspace.recordingPreviewBtn}
                </button>
                <button
                  type="button"
                  className="glass-pill primary"
                  style={{ padding: '6px 14px', fontSize: '12px' }}
                  onClick={() => {
                    onConfirmRecordingTrim(activeTrimCard.recordingConfirm!.orbId, range.start, range.end);
                    setDismissedCardId(activeTrimCard.id);
                  }}
                >
                  <Check size={12} />
                  {t.workspace.recordingConfirmBtn}
                </button>
              </div>
            </>
          );
        })()}
      </div>
    )}

    {/* 4. Direction 1: Full-Width Bottom Light Horizon (Glow Edge + Living Ripple on Waiting) */}
    {(() => {
      const horizonState =
        isThinking || transcribing
          ? 'thinking'
          : effectiveUserTalking && liveMode
            ? 'talking'
            : isAiSpeaking
              ? 'ai'
              : !liveMode
                ? 'muted'
                : 'idle';

      const bloomOpacity =
        horizonState === 'muted'
          ? 0.06
          : horizonState === 'talking'
            ? Math.min(0.95, 0.48 + voiceAmp * 0.55)
            : horizonState === 'ai'
              ? 0.52
              : horizonState === 'thinking'
                ? 0.48
                : 0.22;

      const bloomScaleY =
        horizonState === 'talking'
          ? 0.85 + voiceAmp * 0.75
          : horizonState === 'ai'
            ? 0.82
            : horizonState === 'thinking'
              ? 0.78
              : 0.42;

      const lineOpacity =
        horizonState === 'muted' ? 0.14 : horizonState === 'talking' ? 0.95 : horizonState === 'ai' ? 0.75 : 0.42;

      const isWaitingHorizon = horizonState === 'thinking';

      return (
        <div className={`light-horizon state-${horizonState}`}>
          <div
            className="light-horizon-bloom"
            style={
              isWaitingHorizon
                ? undefined
                : {
                    opacity: bloomOpacity,
                    transform: `scaleY(${bloomScaleY.toFixed(3)})`,
                  }
            }
          />
          {isWaitingHorizon && (
            <>
              <div className="light-horizon-ripple r1" />
              <div className="light-horizon-ripple r2" />
              <div className="light-horizon-wave-core" />
            </>
          )}
          <div
            className="light-horizon-line"
            style={isWaitingHorizon ? undefined : { opacity: lineOpacity }}
          />
        </div>
      );
    })()}

    {/* 5. Cinema Subtitles & Quiet Whisper Controls Above the Light Horizon */}
    <div
      style={{
        position: 'fixed',
        left: '50%',
        bottom: '34px',
        transform: 'translateX(-50%)',
        zIndex: 45,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: '10px',
        width: 'min(660px, 92vw)',
        pointerEvents: 'none',
      }}
    >
      {/* Persistent AI Question Subtitle (calm, balanced, never competes with live user text) */}
      {/* Whisper note only while a conversational sound preview is actively playing */}
      {previewingSoundLabel && (
        <div
          className="serif-italic fade-in-blur"
          style={{
            fontSize: '14.5px',
            color: 'var(--ink-soft)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '7px',
          }}
        >
          <Volume2 size={14} />
          {locale === 'ko' ? `${previewingSoundLabel} 들려드리는 중…` : `Playing ${previewingSoundLabel}…`}
        </div>
      )}

      {/* Live Recognized User Speech (editorial slow-shutter readout + voice-reactive hairline) */}
      {(() => {
        const lineWidthPx = Math.round(52 + voiceAmp * 116);
        if (liveTranscriptDisplay) {
          return (
            <div
              className="fade-in-blur"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '8px',
                maxWidth: '540px',
              }}
            >
              <div
                style={{
                  fontSize: '14.5px',
                  fontWeight: 300,
                  letterSpacing: '0.02em',
                  lineHeight: 1.55,
                  color: 'var(--ink)',
                  textAlign: 'center',
                  wordBreak: 'keep-all',
                  textShadow: '0 2px 18px rgba(0, 0, 0, 0.4)',
                }}
              >
                {liveTranscriptDisplay}
              </div>
              <span
                style={{
                  width: `${lineWidthPx}px`,
                  height: '1px',
                  background:
                    'linear-gradient(90deg, transparent, rgba(216, 190, 152, 0.88), transparent)',
                  transition: 'width 0.12s ease-out',
                }}
              />
            </div>
          );
        }
        if (effectiveUserTalking && (listening || realtimeActive)) {
          return (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                gap: '6px',
                paddingBottom: '2px',
              }}
            >
              <span
                style={{
                  width: `${lineWidthPx}px`,
                  height: '1px',
                  background:
                    'linear-gradient(90deg, transparent, rgba(216, 190, 152, 0.88), transparent)',
                  transition: 'width 0.12s ease-out',
                }}
              />
            </div>
          );
        }
        if (micStatusNote) {
          return (
            <div className="fade-in-blur" style={{ fontSize: '12px', color: '#e8c49a' }}>
              {micStatusNote}
            </div>
          );
        }
        return null;
      })()}

      {/* Relationship quick-pick bubbles appear ONLY above text field when keyboard is opened */}
      {showKeyboard && !relationshipSet && (
        <div
          className="fade-in-blur"
          style={{
            pointerEvents: 'auto',
            display: 'flex',
            flexWrap: 'wrap',
            justifyContent: 'center',
            gap: '8px',
          }}
        >
          {(['ex-partner', 'friend', 'family', 'other'] as const).map((relKey) => (
            <button
              key={relKey}
              type="button"
              className="glass-pill subtle"
              style={{ padding: '7px 14px', fontSize: '12.5px' }}
              onClick={() => onSelectRelationship(relKey, t.workspace.relationships[relKey])}
            >
              {t.workspace.relationships[relKey]}
            </button>
          ))}
        </div>
      )}

      {/* Optional floating pill keyboard input (shown only when user clicks keyboard icon) */}
      {showKeyboard && (
        <form
          onSubmit={handleSubmitText}
          className="glass-panel fade-in-blur"
          style={{
            pointerEvents: 'auto',
            display: 'flex',
            gap: '8px',
            alignItems: 'center',
            width: '100%',
            maxWidth: '460px',
            padding: '6px 6px 6px 16px',
            borderRadius: '2px',
          }}
        >
          <input
            type="text"
            autoFocus
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={t.workspace.inputPlaceholder}
            style={{
              flex: 1,
              border: 'none',
              background: 'transparent',
              color: 'var(--ink)',
              fontSize: '13.5px',
              outline: 'none',
            }}
          />
          <button
            type="submit"
            className="glass-pill primary"
            disabled={!inputText.trim() || isThinking}
            style={{ padding: '7px 14px' }}
            aria-label={t.workspace.send}
          >
            <Send size={13} />
          </button>
        </form>
      )}

      {/* Gemini Live-style Fixed Circular Icon Dock (zero text jitter) */}
      <div
        style={{
          pointerEvents: 'auto',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          gap: '12px',
          marginTop: '6px',
        }}
      >
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadPhoto(f);
            e.target.value = '';
          }}
        />
        <input
          ref={audioInputRef}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onUploadAudio(f);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          className="horizon-icon-btn"
          onClick={() => photoInputRef.current?.click()}
          title={t.workspace.uploadPhoto}
          aria-label={t.workspace.uploadPhoto}
        >
          <ImageIcon size={16} />
        </button>

        <button
          type="button"
          className="horizon-icon-btn"
          onClick={() => audioInputRef.current?.click()}
          title={t.workspace.uploadAudio}
          aria-label={t.workspace.uploadAudio}
        >
          <CassetteTape size={17} />
        </button>

        <button
          type="button"
          className={`horizon-icon-btn mic-center ${liveMode ? '' : 'muted'} ${effectiveUserTalking ? 'hearing' : ''}`}
          onClick={() => {
            if (realtimeActive) {
              if (isAiSpeaking) {
                onInterruptAiRef.current?.();
              } else {
                const next = !liveMode;
                setLiveMode(next);
                realtimeVoiceEngine.setMicMuted(!next);
              }
            } else if (isAiSpeaking) {
              // Tap mic while AI is speaking -> instant barge-in!
              onInterruptAiRef.current?.();
              setLiveMode(true);
              startListening(true);
            } else if (listening && userTalking) {
              stopListening(true);
            } else if (liveMode) {
              setLiveMode(false);
              stopListening(false);
            } else {
              setLiveMode(true);
              startListening();
            }
          }}
          title={
            liveMode
              ? locale === 'ko'
                ? '마이크 끄기'
                : 'Mute microphone'
              : locale === 'ko'
                ? '마이크 켜기'
                : 'Unmute microphone'
          }
          aria-label={liveMode ? 'Mute microphone' : 'Unmute microphone'}
        >
          {liveMode ? <Mic size={19} /> : <MicOff size={19} />}
        </button>

        <button
          type="button"
          className={`horizon-icon-btn ${showKeyboard ? 'active' : ''}`}
          onClick={() => setShowKeyboard((v) => !v)}
          title={locale === 'ko' ? '직접 입력' : 'Type'}
          aria-label={locale === 'ko' ? '직접 입력' : 'Type'}
        >
          <Keyboard size={16} />
        </button>

        <button
          type="button"
          className={`horizon-icon-btn ${showHistory ? 'active' : ''}`}
          onClick={() => setShowHistory((v) => !v)}
          title={locale === 'ko' ? '대화 기록 보기' : 'View transcript'}
          aria-label={locale === 'ko' ? '대화 기록 보기' : 'View transcript'}
        >
          <History size={16} />
        </button>
      </div>
    </div>

    {/* 6. Optional Slide-Over Transcript Drawer (ONLY if user taps History icon) */}
    {showHistory && (
      <div
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 80,
          background: 'rgba(12, 9, 7, 0.45)',
          backdropFilter: 'blur(8px)',
          display: 'flex',
          justifyContent: 'flex-end',
        }}
        onClick={() => setShowHistory(false)}
      >
        <aside
          className="glass-panel soft-scroll"
          style={{
            width: 'min(420px, 90vw)',
            height: '100%',
            background: 'rgba(22, 18, 14, 0.92)',
            borderLeft: '1px solid rgba(245, 240, 230, 0.14)',
            padding: '24px',
            overflowY: 'auto',
            display: 'flex',
            flexDirection: 'column',
            gap: '14px',
            color: 'var(--ink)',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div className="serif-italic" style={{ fontSize: '20px', color: 'var(--ink)' }}>
              {t.workspace.conversationTitle}
            </div>
            <button type="button" className="glass-pill subtle" onClick={() => setShowHistory(false)}>
              <X size={13} />
            </button>
          </div>
          {messages.map((m) => (
            <div
              key={m.id}
              style={{
                alignSelf: m.role === 'user' ? 'flex-end' : 'flex-start',
                maxWidth: '90%',
                fontSize: '13.5px',
                lineHeight: 1.6,
                padding: m.role === 'user' ? '8px 14px' : '4px 0',
                borderRadius: '2px',
                background: m.role === 'user' ? 'rgba(245, 240, 230, 0.1)' : 'transparent',
                color: m.role === 'ai' ? 'var(--ink)' : 'var(--ink-soft)',
              }}
            >
              {m.text}
            </div>
          ))}
        </aside>
      </div>
    )}
  </>
);
};
