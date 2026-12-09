import React, { useEffect, useRef, useState } from 'react';
import {
  Mic,
  MicOff,
  Send,
  Image as ImageIcon,
  Volume2,
  VolumeX,
  Check,
  FileAudio,
  Sparkles,
} from 'lucide-react';
import { useI18n } from '../i18n';
import type { ChatMessage, MemoryOrb, SoundSpatial, UploadedAudio } from '../types/memory';
import { buildApiHeaders, type ModalityConfig } from '../modalities/config';
import { soundscapeEngine } from '../modalities/soundscape';
import { narrationEngine } from '../modalities/narration';

interface ConversationPanelProps {
  relationshipSet: boolean;
  onSelectRelationship: (type: 'ex-partner' | 'friend' | 'family' | 'other', label: string) => void;
  focusedOrb: MemoryOrb | null;
  onClearFocus: () => void;
  messages: ChatMessage[];
  isThinking: boolean;
  isAiSpeaking: boolean;
  config: ModalityConfig;
  onSendMessage: (text: string) => Promise<void>;
  onUploadPhoto: (file: File) => Promise<void>;
  onUploadAudio: (file: File) => Promise<void>;
  onUpdateCueSpatial: (orbId: string, cueId: string, patch: Partial<SoundSpatial>) => void;
  onConfirmRecordingTrim: (orbId: string, startSec: number, endSec: number) => void;
  onStartJourney: () => void;
  canStartJourney: boolean;
}

const WAVE_BARS = [34, 58, 82, 100, 78, 54, 30];

export const ConversationPanel: React.FC<ConversationPanelProps> = ({
  relationshipSet,
  onSelectRelationship,
  focusedOrb,
  onClearFocus,
  messages,
  isThinking,
  isAiSpeaking,
  config,
  onSendMessage,
  onUploadPhoto,
  onUploadAudio,
  onUpdateCueSpatial,
  onConfirmRecordingTrim,
  onStartJourney,
  canStartJourney,
}) => {
  const { t, locale } = useI18n();
  const [inputText, setInputText] = useState('');
  const [liveMode, setLiveMode] = useState(true);
  const [listening, setListening] = useState(false);
  const [userTalking, setUserTalking] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [micStatusNote, setMicStatusNote] = useState<string | null>(null);
  const [interimText, setInterimText] = useState('');
  const [previewPlayingId, setPreviewPlayingId] = useState<string | null>(null);
  const [customRelText, setCustomRelText] = useState('');
  const [trimRanges, setTrimRanges] = useState<Record<string, { start: number; end: number }>>({});

  const listEndRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<unknown>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaChunksRef = useRef<Blob[]>([]);
  const speechTextRef = useRef<string>('');
  const speechFailedRef = useRef<boolean>(false);
  const vadRafRef = useRef<number>(0);
  const vadSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const vadAnalyserRef = useRef<AnalyserNode | null>(null);
  const hasSpokenRef = useRef<boolean>(false);
  const speechActiveMsRef = useRef<number>(0);
  const lastVadTickRef = useRef<number>(0);
  const silenceStartRef = useRef<number>(0);
  const listeningRef = useRef<boolean>(false);
  const onSendMessageRef = useRef(onSendMessage);
  const onSelectRelationshipRef = useRef(onSelectRelationship);
  const relationshipSetRef = useRef(relationshipSet);
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const audioInputRef = useRef<HTMLInputElement | null>(null);
  const activeTrimStopRef = useRef<(() => void) | null>(null);

  onSendMessageRef.current = onSendMessage;
  onSelectRelationshipRef.current = onSelectRelationship;
  relationshipSetRef.current = relationshipSet;

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, isThinking, interimText]);

  useEffect(() => {
    return () => {
      cancelVad();
      stopListening(false);
      soundscapeEngine.stopPreview();
      activeTrimStopRef.current?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gemini Live-style auto turn-taking: automatically resume listening once AI finishes speaking
  useEffect(() => {
    if (!liveMode) return;
    if (isAiSpeaking || isThinking || transcribing || listeningRef.current) return;

    const timer = window.setTimeout(() => {
      if (liveMode && !isAiSpeaking && !isThinking && !transcribing && !listeningRef.current) {
        startListening();
      }
    }, 450);

    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveMode, relationshipSet, isAiSpeaking, isThinking, transcribing]);

  const dispatchSpokenTurn = async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    if (!relationshipSetRef.current) {
      const lower = clean.toLowerCase();
      const relType =
        /연인|남자친구|여자친구|남친|여친|애인|전남|전여|partner|ex|boyfriend|girlfriend/.test(lower)
          ? 'ex-partner'
          : /친구|friend/.test(lower)
          ? 'friend'
          : /가족|엄마|아빠|어머니|아버지|부모|언니|오빠|누나|형|동생|family|mom|dad/.test(lower)
          ? 'family'
          : 'other';
      onSelectRelationshipRef.current(relType, clean);
      return;
    }
    await onSendMessageRef.current(clean);
  };

  const cancelVad = () => {
    if (vadRafRef.current) {
      cancelAnimationFrame(vadRafRef.current);
      vadRafRef.current = 0;
    }
    try {
      vadSourceRef.current?.disconnect();
      vadAnalyserRef.current?.disconnect();
    } catch {}
    vadSourceRef.current = null;
    vadAnalyserRef.current = null;
    setUserTalking(false);
  };

  const transcribeBlobWithWhisper = async (blob: Blob) => {
    if (blob.size < 800) return;
    setTranscribing(true);
    setMicStatusNote(locale === 'ko' ? '음성을 정리하고 있어요…' : 'Transcribing your voice…');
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
        setMicStatusNote(null);
        await dispatchSpokenTurn(text);
      } else {
        setMicStatusNote(locale === 'ko' ? '목소리가 잘 들리지 않았어요. 다시 말씀해 주세요.' : 'Could not hear clearly. Please try again.');
      }
    } catch {
      setMicStatusNote(locale === 'ko' ? '음성 인식에 실패했어요. 아래에 직접 입력하실 수도 있어요.' : 'Voice recognition failed. You can also type below.');
    } finally {
      setTranscribing(false);
    }
  };

  const startListening = async () => {
    if (listeningRef.current) return;
    narrationEngine.stop();
    setMicStatusNote(null);
    speechTextRef.current = '';
    speechFailedRef.current = false;
    hasSpokenRef.current = false;
    silenceStartRef.current = 0;
    setInterimText('');

    // Ensure mic stream is ready (works across Chrome, Dia, Arc, Safari)
    let stream = soundscapeEngine.getMicStream();
    if (!stream || !stream.active) {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch {
        setLiveMode(false);
        setMicStatusNote(
          locale === 'ko'
            ? '마이크 권한이 거부되었어요. 브라우저 주소창에서 마이크를 허용해 주세요.'
            : 'Microphone permission was denied. Please allow mic access in your browser.'
        );
        return;
      }
    }

    listeningRef.current = true;
    setListening(true);

    // 1. Start MediaRecorder in parallel as a rock-solid Whisper STT fallback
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
      recorder.start(250);
      mediaRecorderRef.current = recorder;
    } catch {
      mediaRecorderRef.current = null;
    }

    // 2. Web Audio VAD (Voice Activity Detection): auto-sends turn after ~1.6s of quiet pause
    try {
      await soundscapeEngine.init(false);
      const ctx = soundscapeEngine.getAudioContext();
      if (ctx) {
        if (ctx.state === 'suspended') await ctx.resume();
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        vadSourceRef.current = src;
        vadAnalyserRef.current = analyser;

        const data = new Uint8Array(analyser.fftSize);
        const SPEECH_THRESHOLD = 0.012;
        const MIN_SPEECH_MS = 180;
        const SILENCE_MS = 1650;
        speechActiveMsRef.current = 0;
        lastVadTickRef.current = performance.now();

        const pollVad = () => {
          if (!listeningRef.current) return;
          const now = performance.now();
          const dt = Math.min(100, now - lastVadTickRef.current);
          lastVadTickRef.current = now;

          analyser.getByteTimeDomainData(data);
          let sumSq = 0;
          for (let i = 0; i < data.length; i++) {
            const v = (data[i] - 128) / 128;
            sumSq += v * v;
          }
          const rms = Math.sqrt(sumSq / data.length);

          if (rms > SPEECH_THRESHOLD) {
            speechActiveMsRef.current += dt;
            if (speechActiveMsRef.current >= MIN_SPEECH_MS) {
              hasSpokenRef.current = true;
            }
            silenceStartRef.current = 0;
            setUserTalking(true);
          } else {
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
    } catch {
      // VAD optional; manual stop still works
    }

    // 3. Also run Web Speech API for live real-time subtitles when supported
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

    // Stop Web Speech
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec = recognitionRef.current as any;
    if (rec) {
      try {
        rec.stop();
      } catch {}
      recognitionRef.current = null;
    }

    const webSpeechText = speechTextRef.current.trim();
    const hadVoice = hasSpokenRef.current;
    speechTextRef.current = '';
    hasSpokenRef.current = false;
    setInterimText('');

    // Stop MediaRecorder & collect audio blob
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

    // If Web Speech captured text cleanly, send immediately!
    if (webSpeechText && !speechFailedRef.current) {
      await blobPromise;
      await dispatchSpokenTurn(webSpeechText);
      return;
    }

    // Otherwise seamlessly transcribe the recorded audio with OpenAI Whisper (/api/stt)!
    const blob = await blobPromise;
    if (hadVoice && blob && blob.size > 0) {
      await transcribeBlobWithWhisper(blob);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const val = inputText.trim();
    if (!val || isThinking) return;
    if (listeningRef.current) {
      await stopListening(false);
    }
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

  return (
    <aside
      className="glass-panel"
      style={{
        height: 'calc(100vh - 96px)',
        margin: '8px 28px 24px 0',
        borderRadius: '28px',
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        zIndex: 10,
      }}
    >
      {/* Panel Header */}
      <div
        style={{
          padding: '18px 22px 14px',
          borderBottom: '1px solid rgba(255,255,255,0.16)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '10px',
        }}
      >
        <div>
          <div style={{ fontSize: '12px', color: 'rgba(255,255,255,0.7)' }}>
            {focusedOrb ? t.workspace.sensoryModeBanner : t.workspace.allMemoriesMode}
          </div>
          <div className="serif-italic" style={{ fontSize: '20px', marginTop: '2px' }}>
            {focusedOrb ? focusedOrb.title : t.workspace.conversationTitle}
          </div>
        </div>

        {focusedOrb && (
          <button type="button" className="glass-pill subtle" onClick={onClearFocus}>
            {t.workspace.allMemoriesMode}
          </button>
        )}
      </div>

      {/* Relationship Selector (at start of fresh session) */}
      {!relationshipSet && (
        <div
          style={{
            padding: '18px 22px',
            borderBottom: '1px solid rgba(255,255,255,0.15)',
            display: 'flex',
            flexDirection: 'column',
            gap: '12px',
            background: 'rgba(255,255,255,0.06)',
          }}
        >
          <div className="serif-italic" style={{ fontSize: '18px' }}>
            {t.workspace.relationshipPrompt}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px' }}>
            {(['ex-partner', 'friend', 'family', 'other'] as const).map((relKey) => (
              <button
                key={relKey}
                type="button"
                className="glass-pill"
                onClick={() => onSelectRelationship(relKey, t.workspace.relationships[relKey])}
              >
                {t.workspace.relationships[relKey]}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <input
              type="text"
              value={customRelText}
              onChange={(e) => setCustomRelText(e.target.value)}
              placeholder={locale === 'ko' ? '직접 적기 (예: 4년 만난 전 연인)' : 'Or describe (e.g. 4-year ex-partner)'}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && customRelText.trim()) {
                  onSelectRelationship('other', customRelText.trim());
                }
              }}
              style={{
                flex: 1,
                border: '1px solid rgba(255,255,255,0.28)',
                borderRadius: '999px',
                background: 'rgba(255,255,255,0.12)',
                color: '#fff',
                padding: '8px 14px',
                fontSize: '12.5px',
                outline: 'none',
              }}
            />
            {customRelText.trim() && (
              <button
                type="button"
                className="glass-pill primary"
                onClick={() => onSelectRelationship('other', customRelText.trim())}
              >
                <Check size={14} />
              </button>
            )}
          </div>
        </div>
      )}

      {/* Dialogue & Interactive Sensory Cards Feed */}
      <div
        className="soft-scroll"
        style={{
          flex: 1,
          overflowY: 'auto',
          padding: '20px 22px',
          display: 'flex',
          flexDirection: 'column',
          gap: '18px',
        }}
      >
        {messages.map((msg) => {
          const isAi = msg.role === 'ai';
          const isSystem = msg.role === 'system';

          if (isSystem) {
            return (
              <div
                key={msg.id}
                style={{
                  textAlign: 'center',
                  fontSize: '11.5px',
                  color: 'rgba(255,255,255,0.68)',
                  padding: '4px 10px',
                }}
              >
                {msg.text}
              </div>
            );
          }

          return (
            <div
              key={msg.id}
              className="fade-in-blur"
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: isAi ? 'flex-start' : 'flex-end',
                gap: '8px',
              }}
            >
              <div
                className={isAi ? 'serif-regular' : ''}
                style={{
                  maxWidth: '92%',
                  fontSize: isAi ? '16.5px' : '13.5px',
                  lineHeight: isAi ? 1.65 : 1.55,
                  color: isAi ? '#ffffff' : 'rgba(255,255,255,0.92)',
                  background: isAi ? 'transparent' : 'rgba(255,255,255,0.16)',
                  border: isAi ? 'none' : '1px solid rgba(255,255,255,0.24)',
                  borderRadius: isAi ? '0' : '18px 18px 4px 18px',
                  padding: isAi ? '2px 0' : '10px 15px',
                  textShadow: isAi ? '0 2px 16px rgba(0,0,0,0.16)' : 'none',
                }}
              >
                {msg.text}
              </div>

              {/* Photo Attachment Preview */}
              {msg.attachmentType === 'photo' && msg.attachmentPreviewUrl && (
                <img
                  src={msg.attachmentPreviewUrl}
                  alt={msg.attachmentName || 'uploaded'}
                  style={{
                    width: '132px',
                    height: '92px',
                    objectFit: 'cover',
                    borderRadius: '14px',
                    filter: 'blur(2.5px)',
                    border: '1px solid rgba(255,255,255,0.4)',
                  }}
                />
              )}

              {/* Sound Preview & Real-time Adjustment Card ("이런 느낌이었어?") */}
              {msg.soundPreview && (
                <div
                  style={{
                    width: '100%',
                    borderRadius: '18px',
                    padding: '14px 15px',
                    background: 'rgba(255,255,255,0.13)',
                    border: '1px solid rgba(255,255,255,0.26)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div>
                      <div style={{ fontSize: '11px', color: 'rgba(255,255,255,0.72)' }}>
                        {t.workspace.previewQuestion}
                      </div>
                      <div style={{ fontSize: '13.5px', fontWeight: 500, marginTop: '2px' }}>
                        {msg.soundPreview.label} · {Math.round(msg.soundPreview.spatial.volume * 100)}% ·{' '}
                        {msg.soundPreview.spatial.distance} ({msg.soundPreview.spatial.direction})
                      </div>
                    </div>

                    <button
                      type="button"
                      className="glass-pill primary"
                      style={{ padding: '6px 13px', fontSize: '12px' }}
                      onClick={() =>
                        handlePreviewToggle(
                          msg.id,
                          msg.soundPreview!.cueId,
                          msg.soundPreview!.label,
                          msg.soundPreview!.soundKey,
                          msg.soundPreview!.spatial
                        )
                      }
                    >
                      {previewPlayingId === msg.id ? <VolumeX size={13} /> : <Volume2 size={13} />}
                      {previewPlayingId === msg.id ? t.workspace.previewStop : t.workspace.previewPlay}
                    </button>
                  </div>

                  {/* Quick Cognitive Interview Sound Adjustments */}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                    <button
                      type="button"
                      className="glass-pill subtle"
                      onClick={() => {
                        const nextVol = Math.max(0.15, Number((msg.soundPreview!.spatial.volume - 0.2).toFixed(2)));
                        onUpdateCueSpatial(msg.soundPreview!.orbId, msg.soundPreview!.cueId, { volume: nextVol });
                        handlePreviewToggle(msg.id, msg.soundPreview!.cueId, msg.soundPreview!.label, msg.soundPreview!.soundKey, {
                          ...msg.soundPreview!.spatial,
                          volume: nextVol,
                        });
                      }}
                    >
                      {t.workspace.previewQuieter}
                    </button>
                    <button
                      type="button"
                      className="glass-pill subtle"
                      onClick={() => {
                        const nextVol = Math.min(1, Number((msg.soundPreview!.spatial.volume + 0.2).toFixed(2)));
                        onUpdateCueSpatial(msg.soundPreview!.orbId, msg.soundPreview!.cueId, { volume: nextVol });
                        handlePreviewToggle(msg.id, msg.soundPreview!.cueId, msg.soundPreview!.label, msg.soundPreview!.soundKey, {
                          ...msg.soundPreview!.spatial,
                          volume: nextVol,
                        });
                      }}
                    >
                      {t.workspace.previewLouder}
                    </button>
                    <button
                      type="button"
                      className="glass-pill subtle"
                      onClick={() => {
                        onUpdateCueSpatial(msg.soundPreview!.orbId, msg.soundPreview!.cueId, { distance: 'far' });
                        handlePreviewToggle(msg.id, msg.soundPreview!.cueId, msg.soundPreview!.label, msg.soundPreview!.soundKey, {
                          ...msg.soundPreview!.spatial,
                          distance: 'far',
                        });
                      }}
                    >
                      {t.workspace.previewFarther}
                    </button>
                    <button
                      type="button"
                      className="glass-pill subtle"
                      onClick={() => {
                        onUpdateCueSpatial(msg.soundPreview!.orbId, msg.soundPreview!.cueId, { distance: 'near' });
                        handlePreviewToggle(msg.id, msg.soundPreview!.cueId, msg.soundPreview!.label, msg.soundPreview!.soundKey, {
                          ...msg.soundPreview!.spatial,
                          distance: 'near',
                        });
                      }}
                    >
                      {t.workspace.previewCloser}
                    </button>
                    <button
                      type="button"
                      className="glass-pill subtle"
                      onClick={() => {
                        const nextDir =
                          msg.soundPreview!.spatial.direction === 'left'
                            ? 'right'
                            : msg.soundPreview!.spatial.direction === 'right'
                            ? 'around'
                            : 'left';
                        onUpdateCueSpatial(msg.soundPreview!.orbId, msg.soundPreview!.cueId, { direction: nextDir });
                        handlePreviewToggle(msg.id, msg.soundPreview!.cueId, msg.soundPreview!.label, msg.soundPreview!.soundKey, {
                          ...msg.soundPreview!.spatial,
                          direction: nextDir,
                        });
                      }}
                    >
                      {msg.soundPreview.spatial.direction === 'left'
                        ? t.workspace.previewDirectionRight
                        : msg.soundPreview.spatial.direction === 'right'
                        ? t.workspace.previewDirectionAround
                        : t.workspace.previewDirectionLeft}
                    </button>
                  </div>
                </div>
              )}

              {/* Uploaded Audio Recording Trim Confirmation ("이 소리 맞아?") */}
              {msg.recordingConfirm && focusedOrb?.audio && (
                <div
                  style={{
                    width: '100%',
                    borderRadius: '18px',
                    padding: '14px 15px',
                    background: 'rgba(255,255,255,0.13)',
                    border: '1px solid rgba(255,255,255,0.28)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '10px',
                  }}
                >
                  <div style={{ fontSize: '12px', fontWeight: 500 }}>
                    {t.workspace.recordingFoundTitle}: {msg.recordingConfirm.description}
                  </div>

                  {(() => {
                    const range = trimRanges[msg.id] || {
                      start: msg.recordingConfirm!.startSec,
                      end: msg.recordingConfirm!.endSec,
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
                                  [msg.id]: { ...range, start: Number(e.target.value) },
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
                                  [msg.id]: { ...range, end: Number(e.target.value) },
                                }))
                              }
                            />
                          </label>
                        </div>

                        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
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
                              onConfirmRecordingTrim(msg.recordingConfirm!.orbId, range.start, range.end);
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
            </div>
          );
        })}

        {isThinking && (
          <div style={{ fontSize: '12.5px', color: 'rgba(255,255,255,0.72)', fontStyle: 'italic' }}>
            {t.workspace.uploadingAnalyze}
          </div>
        )}

        {interimText && (
          <div
            style={{
              alignSelf: 'flex-end',
              fontSize: '13.5px',
              color: 'rgba(255,255,255,0.82)',
              filter: 'blur(0.4px)',
              padding: '6px 12px',
            }}
          >
            {interimText}
          </div>
        )}

        <div ref={listEndRef} />
      </div>

      {/* Voice Wave + Media Uploads + Text Input Dock */}
      <div
        style={{
          padding: '14px 18px 16px',
          borderTop: '1px solid rgba(255,255,255,0.16)',
          background: 'rgba(20, 22, 18, 0.14)',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
        }}
      >
        {/* Voice status / error note */}
        {(micStatusNote || transcribing) && (
          <div style={{ fontSize: '11.5px', color: 'rgba(255, 246, 210, 0.88)', paddingLeft: '4px' }}>
            {micStatusNote || (locale === 'ko' ? '음성을 정리하고 있어요…' : 'Transcribing…')}
          </div>
        )}

        {/* Voice Wave Row */}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              type="button"
              className={`glass-pill ${liveMode ? 'primary' : ''}`}
              onClick={() => {
                if (liveMode) {
                  setLiveMode(false);
                  stopListening(false);
                } else {
                  setLiveMode(true);
                  startListening();
                }
              }}
              style={{ padding: '8px 14px', fontSize: '12.5px' }}
            >
              {liveMode ? <Mic size={14} /> : <MicOff size={14} />}
              {liveMode
                ? locale === 'ko'
                  ? 'Live 대화 켜짐'
                  : 'Live Voice On'
                : locale === 'ko'
                ? 'Live 대화 켜기'
                : 'Enable Live Voice'}
            </button>

            <div className={`vwave ${userTalking ? 'speaking' : listening || isAiSpeaking ? 'listening' : ''}`}>
              <div className="lay a">
                {WAVE_BARS.map((h, i) => (
                  <b
                    key={i}
                    style={{ ['--d' as string]: `${(i * 0.13).toFixed(2)}s`, ['--h' as string]: `${h}%` }}
                  />
                ))}
              </div>
              <div className="lay b">
                {WAVE_BARS.map((h, i) => (
                  <b
                    key={i}
                    style={{ ['--d' as string]: `${(i * 0.13).toFixed(2)}s`, ['--h' as string]: `${h}%` }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Photo & Audio Upload Triggers */}
          <div style={{ display: 'flex', gap: '6px' }}>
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
              className="glass-pill subtle"
              onClick={() => photoInputRef.current?.click()}
              title={t.workspace.uploadPhoto}
            >
              <ImageIcon size={13} />
              {t.workspace.uploadPhoto}
            </button>
            <button
              type="button"
              className="glass-pill subtle"
              onClick={() => audioInputRef.current?.click()}
              title={t.workspace.uploadAudio}
            >
              <FileAudio size={13} />
              {t.workspace.uploadAudio}
            </button>
          </div>
        </div>

        {/* Text Input Fallback */}
        <form onSubmit={handleSubmit} style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input
            type="text"
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            placeholder={listening ? t.workspace.micListening : t.workspace.inputPlaceholder}
            style={{
              flex: 1,
              border: '1px solid rgba(255,255,255,0.28)',
              borderRadius: '999px',
              background: 'rgba(255,255,255,0.14)',
              color: '#ffffff',
              padding: '10px 16px',
              fontSize: '13.5px',
              outline: 'none',
            }}
          />
          <button
            type="submit"
            className="glass-pill primary"
            disabled={!inputText.trim() || isThinking}
            style={{ padding: '10px 15px' }}
            aria-label={t.workspace.send}
          >
            <Send size={14} />
          </button>
        </form>

        {canStartJourney && (
          <button
            type="button"
            className="text-link-btn"
            onClick={onStartJourney}
            style={{
              alignSelf: 'flex-end',
              display: 'inline-flex',
              alignItems: 'center',
              gap: '5px',
              fontSize: '12px',
              color: 'rgba(255, 246, 210, 0.92)',
            }}
          >
            <Sparkles size={12} />
            {t.workspace.startJourneyBtn} →
          </button>
        )}
      </div>
    </aside>
  );
};
