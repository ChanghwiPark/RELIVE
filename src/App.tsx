import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { I18nProvider, useI18n } from './i18n';
import type {
  AppScreen,
  ChatMessage,
  MemoryMapSession,
  MemoryOrb,
  PainDisposition,
  SensoryCue,
  SoundSpatial,
} from './types/memory';
import { buildApiHeaders, loadModalityConfig, saveModalityConfig, type ModalityConfig } from './modalities/config';
import { soundscapeEngine } from './modalities/soundscape';
import { inferSoundKeyFromText, translateOrbSensoryAtmosphere } from './modalities/sensoryTranslation';
import { narrationEngine } from './modalities/narration';
import {
  analyzeUploadedAudio,
  analyzeUploadedPhoto,
  runConversationTurn,
  runConversationTurnStream,
} from './modalities/llm';
import { realtimeVoiceEngine, type RealtimeStatus } from './modalities/realtimeVoice';
import { generateAbstractImageForOrb } from './modalities/visual';
import { resolveSceneGradientVars } from './modalities/sceneGradient';
import { deleteSession, listSessions, saveSession } from './storage/db';
import { createArchiveDemoSessions, createJisuDemoSession } from './storage/demoSeed';
import { TopBar } from './components/TopBar';
import { StartScreen } from './components/StartScreen';
import { MemoryMapCanvas } from './components/MemoryMapCanvas';
import { VoiceOverlayDock } from './components/VoiceOverlayDock';
import { JourneyStage } from './components/JourneyStage';
import { ReviewMapScreen } from './components/ReviewMapScreen';
import { ArchiveScreen } from './components/ArchiveScreen';
import { ModalityLabDrawer } from './components/ModalityLabDrawer';
import { Relive3DScene, type CameraOrbit3D, type Drag3DPreview, type Projected3DOrb } from './components/Relive3DScene';

function uid(prefix: string) {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Resize huge camera photos (e.g. 12MP iPhone shots) to a crisp 1400px JPEG so
 * high-detail Vision APIs always analyze quickly without hitting payload/format errors.
 */
async function optimizePhotoForVision(file: File): Promise<{ dataUrl: string; mimeType: string }> {
  const raw = await fileToDataUrl(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = raw;
    });
    const maxSide = 1400;
    const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return { dataUrl: raw, mimeType: file.type || 'image/jpeg' };
    ctx.drawImage(img, 0, 0, w, h);
    const jpegUrl = canvas.toDataURL('image/jpeg', 0.86);
    return { dataUrl: jpegUrl, mimeType: 'image/jpeg' };
  } catch {
    return { dataUrl: raw, mimeType: file.type || 'image/jpeg' };
  }
}

async function decodeAudioDuration(dataUrl: string): Promise<number> {
  try {
    const res = await fetch(dataUrl);
    const arr = await res.arrayBuffer();
    const ctx =
      soundscapeEngine.getAudioContext() ||
      new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    const buf = await ctx.decodeAudioData(arr);
    return buf.duration || 10;
  } catch {
    return 10;
  }
}

async function localizeSpokenPrompt(
  text: string,
  targetLocale: 'ko' | 'en'
): Promise<string> {
  const clean = text.trim();
  if (!clean) return '';

  // Instant 0ms swap for known standard workspace greetings
  const KO_OPEN = '천천히 숨을 고르고 시작해 볼게요. 어떤 사람과의 기억을 떠올려 보고 싶으신가요?';
  const EN_OPEN = 'Take a slow breath as we begin. Who is the person whose memories you’d like to revisit?';
  const KO_REL = '그 사람과의 시간을 천천히 떠올려 볼게요. 그 사람을 떠올리면 어떤 장면이 떠오르나요?';
  const EN_REL = 'Let’s gently trace back your time together. When you think of them, what scene comes to mind?';

  if (clean === KO_OPEN || clean === EN_OPEN) return targetLocale === 'en' ? EN_OPEN : KO_OPEN;
  if (clean === KO_REL || clean === EN_REL) return targetLocale === 'en' ? EN_REL : KO_REL;

  const hasKorean = /[가-힣]/.test(clean);
  if (targetLocale === 'en' && !hasKorean) return clean;
  if (targetLocale === 'ko' && hasKorean) return clean;

  try {
    const res = await fetch('/api/translate-line', {
      method: 'POST',
      headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text: clean, targetLocale }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.text) return String(data.text).trim();
    }
  } catch {}
  return clean;
}

const ReliveAppInner: React.FC = () => {
  const { t, locale } = useI18n();
  const [screen, setScreen] = useState<AppScreen>('start');
  const [config, setConfig] = useState<ModalityConfig>(() => loadModalityConfig());
  const [sessions, setSessions] = useState<MemoryMapSession[]>([]);
  const [currentSession, setCurrentSession] = useState<MemoryMapSession | null>(null);
  const [focusedOrbId, setFocusedOrbId] = useState<string | null>(null);

  const [isThinking, setIsThinking] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [isAiSpeaking, setIsAiSpeaking] = useState(false);
  const [previewingSoundLabel, setPreviewingSoundLabel] = useState<string | null>(null);
  const [isResting, setIsResting] = useState(false);
  const [isQuittingFade, setIsQuittingFade] = useState(false);
  const [openWorkspaceInMapView, setOpenWorkspaceInMapView] = useState(false);
  const [labOpen, setLabOpen] = useState(false);
  const [generatingAbstractForId, setGeneratingAbstractForId] = useState<string | null>(null);
  const [bannerToast, setBannerToast] = useState<string | null>(null);
  const [isChapterTransitioning, setIsChapterTransitioning] = useState(false);
  const [streamingAiText, setStreamingAiText] = useState('');
  const [lastTurnLatencyMs, setLastTurnLatencyMs] = useState<number | null>(null);
  const [realtimeStatus, setRealtimeStatus] = useState<RealtimeStatus>('disconnected');
  const [realtimeUserTalking, setRealtimeUserTalking] = useState(false);
  const [realtimeUserTranscript, setRealtimeUserTranscript] = useState('');
  const [divingOrbId, setDivingOrbId] = useState<string | null>(null);
  const [drag3DPreview, setDrag3DPreview] = useState<Drag3DPreview | null>(null);
  const [cameraOrbit, setCameraOrbit] = useState<CameraOrbit3D>({ yaw: 0, pitch: 0, zoom: 1 });
  const [reviewSettled, setReviewSettled] = useState(false);

  const currentSessionRef = useRef<MemoryMapSession | null>(null);
  const focusedOrbIdRef = useRef<string | null>(null);
  const streamAbortRef = useRef<AbortController | null>(null);
  const sentenceSpeakerRef = useRef<{ cancel: () => void } | null>(null);
  currentSessionRef.current = currentSession;
  focusedOrbIdRef.current = focusedOrbId;

  const projectedListenerRef = useRef<((p: Record<string, Projected3DOrb>) => void) | null>(null);
  const registerProjectedListener = useCallback(
    (fn: ((p: Record<string, Projected3DOrb>) => void) | null) => {
      projectedListenerRef.current = fn;
    },
    []
  );
  const handleProjectFrame = useCallback((p: Record<string, Projected3DOrb>) => {
    projectedListenerRef.current?.(p);
  }, []);

  // Load saved archive on startup; auto-seed curated example memories & sync legacy demo titles
  useEffect(() => {
    const SEED_FLAG = 'relive_demo_seeded_v2';
    const DEMO_TITLE_MIGRATION: Record<string, string> = {
      '비 오는 날의 기억들': '4년 만난 전 연인과의 기억',
      '멀어진 친구와의 계절': '멀어진 대학 동기와의 기억',
      '여름날 마루의 기억': '어린 시절 가족과의 기억',
    };
    listSessions().then(async (existing) => {
      let mutated = false;
      for (const s of existing) {
        const nextTitle = DEMO_TITLE_MIGRATION[s.title];
        if (nextTitle) {
          await saveSession({ ...s, title: nextTitle });
          mutated = true;
        }
      }
      if (!localStorage.getItem(SEED_FLAG)) {
        const demos = createArchiveDemoSessions(locale);
        const existingIds = new Set(existing.map((s) => s.id));
        const toAdd = demos.filter((d) => !existingIds.has(d.id));
        for (const d of toAdd) {
          await saveSession(d);
          mutated = true;
        }
        localStorage.setItem(SEED_FLAG, '1');
      }
      setSessions(mutated ? await listSessions() : existing);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Persist config changes
  const handleConfigChange = useCallback((next: ModalityConfig) => {
    setConfig(next);
    saveModalityConfig(next);
    soundscapeEngine.setMasterVolume(next.soundscape.masterVolume);
  }, []);

  // Ensure Web AudioContext is unlocked on any user gesture (even when opening from Archive directly)
  useEffect(() => {
    const unlock = () => {
      soundscapeEngine.init(false).catch(() => {});
    };
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => window.removeEventListener('pointerdown', unlock);
  }, []);

  // Warm, quiet ambient sound bed during Stage 1 & 2 recall so the space never feels starkly silent
  useEffect(() => {
    if (screen === 'workspace' && !isResting) {
      soundscapeEngine.startWorkspaceBed(2.6).catch(() => {});
    } else {
      soundscapeEngine.stopWorkspaceBed(1.2);
    }
  }, [screen, isResting]);

  // Gently duck the workspace ambient bed whenever AI speaks or a sound/recording preview plays
  useEffect(() => {
    if (screen === 'workspace') {
      soundscapeEngine.duckWorkspaceBed(isAiSpeaking || Boolean(previewingSoundLabel));
    }
  }, [screen, isAiSpeaking, previewingSoundLabel]);

  // Keyboard shortcut Ctrl+Shift+L for Modality Lab
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        setLabOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const showToast = useCallback((msg: string) => {
    setBannerToast(msg);
    window.setTimeout(() => {
      setBannerToast((curr) => (curr === msg ? null : curr));
    }, 3600);
  }, []);

  const persistCurrentSession = useCallback(async (updated: MemoryMapSession) => {
    currentSessionRef.current = updated;
    setCurrentSession(updated);
    await saveSession(updated);
    const all = await listSessions();
    setSessions(all);
  }, []);

  const aiInterruptedRef = useRef(false);
  const speechTurnSeqRef = useRef(0);
  const recordingPreviewStopRef = useRef<(() => void) | null>(null);
  const realtimePreviewTriggeredRef = useRef(false);
  const realtimeAiActiveRef = useRef(false);

  const speakAi = useCallback(
    async (text: string) => {
      aiInterruptedRef.current = false;
      setIsAiSpeaking(true);
      try {
        await narrationEngine.speak(text, config, locale);
      } finally {
        setIsAiSpeaking(false);
      }
    },
    [config, locale]
  );

  const prevLocaleRef = useRef<'ko' | 'en'>(locale);

  // Immediately switch voice & active workspace prompt when the user toggles KO <-> EN
  useEffect(() => {
    if (prevLocaleRef.current === locale) return;
    prevLocaleRef.current = locale;

    // Stop any speech currently playing in the previous language
    narrationEngine.stop();
    setIsAiSpeaking(false);

    if (screen !== 'workspace') return;
    const sess = currentSessionRef.current;
    if (!sess) return;

    const lastAiIdx = [...sess.messages].map((m) => m.role).lastIndexOf('ai');
    if (lastAiIdx < 0) return;
    const lastAi = sess.messages[lastAiIdx];
    const hasKorean = /[가-힣]/.test(lastAi.text);
    const needsSwitch = (locale === 'en' && hasKorean) || (locale === 'ko' && !hasKorean);
    if (!needsSwitch) return;

    let cancelled = false;
    (async () => {
      const translated = await localizeSpokenPrompt(lastAi.text, locale);
      if (cancelled || !translated) return;
      const latestSess = currentSessionRef.current;
      if (!latestSess || latestSess.id !== sess.id) return;

      const updatedMsgs = latestSess.messages.map((m) =>
        m.id === lastAi.id ? { ...m, text: translated } : m
      );
      const updatedTitle =
        latestSess.title === '새로운 기억 지도' && locale === 'en'
          ? 'New Memory Map'
          : latestSess.title === 'New Memory Map' && locale === 'ko'
            ? '새로운 기억 지도'
            : latestSess.title;
      const updatedSess = { ...latestSess, title: updatedTitle, messages: updatedMsgs };
      currentSessionRef.current = updatedSess;
      setCurrentSession(updatedSess);
      if (updatedSess.relationshipLabel) {
        persistCurrentSession(updatedSess).catch(() => {});
      }
      await speakAi(translated);
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale, screen]);

  // Immediately stop AI speech, TTS queue, Realtime WebRTC, & sound preview on barge-in.
  // NOTE: Keep any in-flight SSE metadata stream alive quietly in background so newMemory/cues are NEVER lost!
  const handleInterruptAi = useCallback(() => {
    speechTurnSeqRef.current++;
    aiInterruptedRef.current = true;
    sentenceSpeakerRef.current?.cancel();
    sentenceSpeakerRef.current = null;
    realtimeVoiceEngine.interrupt();
    narrationEngine.stop();
    recordingPreviewStopRef.current?.();
    recordingPreviewStopRef.current = null;
    soundscapeEngine.stopPreview();
    setStreamingAiText('');
    setPreviewingSoundLabel(null);
    setIsAiSpeaking(false);
    setIsThinking(false);
  }, []);

  // Option 2: Native Speech-to-Speech via OpenAI Realtime WebRTC lifecycle
  useEffect(() => {
    const shouldConnect =
      screen === 'workspace' &&
      config.voicePipeline.mode === 'realtime-webrtc' &&
      Boolean(currentSessionRef.current);

    if (!shouldConnect) {
      realtimeVoiceEngine.disconnect();
      setRealtimeStatus('disconnected');
      setRealtimeUserTalking(false);
      setRealtimeUserTranscript('');
      return;
    }

    let cancelled = false;

    const connectRealtime = async () => {
      const { micGranted } = await soundscapeEngine.init(true);
      const stream = soundscapeEngine.getMicStream();
      if (cancelled || !micGranted || !stream || !currentSessionRef.current) {
        if (!cancelled) {
          setRealtimeStatus('error');
          showToast(
            locale === 'ko'
              ? '마이크 권한이 없어 Realtime WebRTC를 시작하지 못했어요.'
              : 'Microphone access is required for Realtime WebRTC.'
          );
        }
        return;
      }

      const ok = await realtimeVoiceEngine.connect({
        config,
        locale,
        relationshipLabel: currentSessionRef.current.relationshipLabel,
        orbs: currentSessionRef.current.orbs,
        history: currentSessionRef.current.messages,
        micStream: stream,
        callbacks: {
          onStatusChange: (st, err) => {
            if (cancelled) return;
            setRealtimeStatus(st);
            if (st === 'error' && err) {
              showToast(
                locale === 'ko'
                  ? `Realtime WebRTC 연결 실패 (${err.slice(0, 60)})`
                  : `Realtime WebRTC failed (${err.slice(0, 60)})`
              );
            }
          },
          onUserSpeechStart: () => {
            if (cancelled) return;
            realtimeAiActiveRef.current = false;
            realtimePreviewTriggeredRef.current = false;
            soundscapeEngine.stopPreview();
            setPreviewingSoundLabel(null);
            setRealtimeUserTalking(true);
            setRealtimeUserTranscript('');
            setStreamingAiText('');
          },
          onUserSpeechStop: () => {
            if (cancelled) return;
            setRealtimeUserTalking(false);
          },
          onUserTranscriptDelta: (partial) => {
            if (cancelled || realtimeAiActiveRef.current) return;
            setRealtimeUserTranscript(partial);
          },
          onUserTranscript: (txt) => {
            if (cancelled || !currentSessionRef.current) return;
            // Only display live subtitle if the AI hasn't already begun replying (never flash late over AI's turn!)
            if (!realtimeAiActiveRef.current) {
              setRealtimeUserTranscript(txt);
            }
            const sess = currentSessionRef.current;
            const userMsg: ChatMessage = {
              id: uid('msg'),
              role: 'user',
              text: txt,
              timestamp: Date.now(),
              orbId: focusedOrbIdRef.current || undefined,
            };
            const updated = { ...sess, messages: [...sess.messages, userMsg] };
            currentSessionRef.current = updated;
            setCurrentSession(updated);
            if (updated.relationshipLabel) persistCurrentSession(updated).catch(() => {});
          },
          onAiSpeakingChange: (speaking) => {
            if (cancelled) return;
            if (speaking) {
              realtimeAiActiveRef.current = true;
              setRealtimeUserTranscript('');
            }
            setIsAiSpeaking(speaking);
          },
          onAiTranscriptDelta: (partial) => {
            if (cancelled) return;
            realtimeAiActiveRef.current = true;
            setRealtimeUserTranscript('');
            setStreamingAiText(partial);
          },
          onAiTranscriptDone: (finalText) => {
            if (cancelled || !currentSessionRef.current) return;
            setStreamingAiText('');
            const sess = currentSessionRef.current;
            const aiMsg: ChatMessage = {
              id: uid('msg'),
              role: 'ai',
              text: finalText,
              timestamp: Date.now(),
              orbId: focusedOrbIdRef.current || undefined,
            };
            const updated = { ...sess, messages: [...sess.messages, aiMsg] };
            currentSessionRef.current = updated;
            setCurrentSession(updated);
            if (updated.relationshipLabel) persistCurrentSession(updated).catch(() => {});

            // Safety net for Option 2 (Realtime WebRTC): if AI promised to play a sound in speech
            // without calling preview_spatial_sound tool, infer & play it automatically!
            if (
              !realtimePreviewTriggeredRef.current &&
              /들려드릴|들려 드릴|들어보실|들어 보실|들어보시겠|재생해|이런 느낌이었나요|이런 소리|play a .*sound|feel like this/i.test(
                finalText
              )
            ) {
              const lastUser = [...sess.messages].reverse().find((m) => m.role === 'user')?.text || '';
              const inferredKey =
                inferSoundKeyFromText(finalText) ||
                inferSoundKeyFromText(lastUser) ||
                sess.orbs.find((o) => o.id === focusedOrbIdRef.current)?.cues.find((c) => c.soundKey)?.soundKey;
              if (inferredKey) {
                realtimePreviewTriggeredRef.current = true;
                setPreviewingSoundLabel(inferredKey);
                soundscapeEngine
                  .previewCue(
                    {
                      id: uid('prev_rt'),
                      category: 'sound',
                      label: inferredKey,
                      soundKey: inferredKey,
                      spatial: { direction: 'around', distance: 'mid', volume: 0.75, role: 'main' },
                      source: 'user',
                    },
                    config,
                    3.8
                  )
                  .then(() => {
                    window.setTimeout(() => {
                      setPreviewingSoundLabel((curr) => (curr === inferredKey ? null : curr));
                    }, 3900);
                  })
                  .catch(() => setPreviewingSoundLabel(null));
              }
            }
          },
          onLatencyMeasured: (ms) => {
            if (!cancelled) setLastTurnLatencyMs(ms);
          },
          onToolCall: async (name, args) => {
            const sess = currentSessionRef.current;
            if (!sess) return { ok: false };

            if (name === 'identify_person') {
              const label = String(args.label || '').trim();
              const title = String(args.title || `${label}의 기억`).trim();
              const relType = (args.type as MemoryMapSession['relationshipType']) || 'other';
              const isFirstReveal = !sess.relationshipLabel && Boolean(label);
              if (label) {
                const updated: MemoryMapSession = {
                  ...sess,
                  relationshipType: relType,
                  relationshipLabel: label,
                  title,
                };
                currentSessionRef.current = updated;
                setCurrentSession(updated);
                persistCurrentSession(updated).catch(() => {});
              }
              if (isFirstReveal) {
                // Wait for the full 2.4s chapter title reveal animation (+ calm breath) BEFORE letting AI ask the next question!
                setIsChapterTransitioning(true);
                await new Promise((r) => setTimeout(r, 2750));
                if (!cancelled) setIsChapterTransitioning(false);
              }
              return { ok: true, label, title };
            }

            if (name === 'create_memory_trace') {
              const minOrder = sess.orbs.length ? Math.min(...sess.orbs.map((o) => o.orderIndex)) : 1;
              const maxOrder = sess.orbs.length ? Math.max(...sess.orbs.map((o) => o.orderIndex)) : 0;
              const hint = String(args.orderHint || 'middle');
              const orderIndex =
                hint === 'earlier'
                  ? minOrder - 1
                  : hint === 'recent'
                    ? maxOrder + 1
                    : sess.orbs.length
                      ? (minOrder + maxOrder) / 2
                      : 0;
              const rawCues = Array.isArray(args.cues) ? (args.cues as Array<Record<string, unknown>>) : [];
              const cues: SensoryCue[] = rawCues.map((c) => ({
                id: uid('cue'),
                category: (c.category as SensoryCue['category']) || 'feeling',
                label: String(c.label || ''),
                detail: c.detail ? String(c.detail) : undefined,
                soundKey: c.soundKey ? String(c.soundKey) : undefined,
                bridgeTag: c.soundKey ? String(c.soundKey) : undefined,
                source: 'user',
              }));
              const newOrb: MemoryOrb = {
                id: uid('orb'),
                title: String(args.title || '기억의 장면'),
                periodLabel: String(args.periodLabel || ''),
                orderIndex,
                valence: args.valence === 'pain' ? 'pain' : 'good',
                summary: String(args.summary || ''),
                wordFragments: Array.isArray(args.wordFragments)
                  ? args.wordFragments.map((w) => String(w))
                  : [],
                cues,
                createdAt: Date.now(),
              };
              const updated = { ...sess, orbs: [...sess.orbs, newOrb] };
              currentSessionRef.current = updated;
              focusedOrbIdRef.current = newOrb.id;
              setFocusedOrbId(newOrb.id);
              setCurrentSession(updated);
              if (updated.relationshipLabel) persistCurrentSession(updated).catch(() => {});
              if (config.visual.abstractGenEnabled && !newOrb.photo && !newOrb.abstractImageUrl) {
                void handleGenerateAbstract(newOrb);
              }
              return { ok: true, orbId: newOrb.id, title: newOrb.title };
            }

            if (name === 'add_sensory_cues') {
              const targetId = focusedOrbIdRef.current || sess.orbs[sess.orbs.length - 1]?.id;
              if (!targetId) return { ok: false };
              const rawCues = Array.isArray(args.cues) ? (args.cues as Array<Record<string, unknown>>) : [];
              const addedCues: SensoryCue[] = rawCues.map((c) => ({
                id: uid('cue'),
                category: (c.category as SensoryCue['category']) || 'feeling',
                label: String(c.label || ''),
                detail: c.detail ? String(c.detail) : undefined,
                soundKey: c.soundKey ? String(c.soundKey) : undefined,
                bridgeTag: c.soundKey ? String(c.soundKey) : undefined,
                source: 'user',
              }));
              const addedFrags = Array.isArray(args.wordFragments)
                ? args.wordFragments.map((w) => String(w))
                : [];
              const nextOrbs = sess.orbs.map((o) =>
                o.id === targetId
                  ? {
                      ...o,
                      cues: [...o.cues, ...addedCues],
                      wordFragments: Array.from(new Set([...o.wordFragments, ...addedFrags])).slice(0, 8),
                    }
                  : o
              );
              const updated = { ...sess, orbs: nextOrbs };
              currentSessionRef.current = updated;
              setCurrentSession(updated);
              if (updated.relationshipLabel) persistCurrentSession(updated).catch(() => {});
              return { ok: true, addedCount: addedCues.length };
            }

            if (name === 'preview_spatial_sound') {
              realtimePreviewTriggeredRef.current = true;
              const soundKey = String(args.soundKey || 'rain');
              const label = String(args.label || soundKey);
              const spatial: SoundSpatial = {
                direction: (args.direction as SoundSpatial['direction']) || 'around',
                distance: (args.distance as SoundSpatial['distance']) || 'mid',
                volume: typeof args.volume === 'number' ? args.volume : 0.65,
                role: 'main',
              };
              setPreviewingSoundLabel(label);
              soundscapeEngine
                .previewCue(
                  { id: uid('prev'), category: 'sound', label, soundKey, spatial, source: 'user' },
                  config,
                  3.8
                )
                .then(() => {
                  window.setTimeout(() => {
                    setPreviewingSoundLabel((curr) => (curr === label ? null : curr));
                  }, 3800);
                })
                .catch(() => setPreviewingSoundLabel(null));
              return { ok: true, playing: soundKey };
            }

            if (name === 'enter_memory_journey') {
              if (sess.orbs.length > 0) {
                const diveTarget = focusedOrbIdRef.current || sess.orbs[sess.orbs.length - 1].id;
                realtimeVoiceEngine.disconnect();
                setDivingOrbId(diveTarget);
                window.setTimeout(() => {
                  setDivingOrbId(null);
                  handleStartJourney(sess);
                }, 760);
              }
              return { ok: true };
            }

            return { ok: true };
          },
        },
      });

      if (!ok && !cancelled) {
        setRealtimeStatus('error');
      }
    };

    connectRealtime();

    return () => {
      cancelled = true;
      realtimeVoiceEngine.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    screen,
    config.voicePipeline.mode,
    config.voicePipeline.realtimeModel,
    config.voicePipeline.realtimeVoice,
    locale,
    currentSession?.id,
  ]);

  // Create fresh session & initialize audio + mic with one click
  const handleStartFresh = async () => {
    setOpenWorkspaceInMapView(false);
    const { micGranted } = await soundscapeEngine.init(true);
    if (!micGranted) showToast(t.start.permissionDenied);

    const fresh: MemoryMapSession = {
      id: uid('session'),
      relationshipType: 'ex-partner',
      relationshipLabel: '',
      title: locale === 'ko' ? '새로운 기억 지도' : 'New Memory Map',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      journeyCompletedCount: 0,
      painDisposition: 'faded',
      orbs: [],
      messages: [
        {
          id: uid('msg'),
          role: 'ai',
          text:
            locale === 'ko'
              ? '천천히 숨을 고르고 시작해 볼게요. 어떤 사람과의 기억을 떠올려 보고 싶으신가요?'
              : 'Take a slow breath as we begin. Who is the person whose memories you’d like to revisit?',
          timestamp: Date.now(),
        },
      ],
    };

    setCurrentSession(fresh);
    setFocusedOrbId(null);
    setScreen('workspace');
    speakAi(fresh.messages[0].text);
  };

  // Load Jisu's 4-year rain demo session
  const handleStartDemo = async () => {
    const { micGranted } = await soundscapeEngine.init(true);
    if (!micGranted) showToast(t.start.permissionDenied);

    const demo = createJisuDemoSession(locale);
    await persistCurrentSession(demo);
    setFocusedOrbId(demo.orbs[0]?.id || null);
    setScreen('workspace');
    speakAi(demo.messages[0].text);
  };

  // Relationship selection in Stage 1
  const handleSelectRelationship = async (
    type: 'ex-partner' | 'friend' | 'family' | 'other',
    label: string
  ) => {
    if (!currentSession) return;
    const isLongSentence = label.length > 10 || /[.?!다요]$/.test(label.trim());
    const cleanLabel = isLongSentence ? t.workspace.relationships[type] : label.trim();

    const promptText =
      locale === 'ko'
        ? '그 사람과의 시간을 천천히 떠올려 볼게요. 그 사람을 떠올리면 어떤 장면이 떠오르나요?'
        : 'Let’s gently trace back your time together. When you think of them, what scene comes to mind?';

    const isFirstReveal = !currentSession.relationshipLabel;
    const baseUpdated: MemoryMapSession = {
      ...currentSession,
      relationshipType: type,
      relationshipLabel: cleanLabel,
      title: locale === 'ko' ? `${cleanLabel}와의 기억` : `Memories · ${cleanLabel}`,
      messages: [
        ...currentSession.messages,
        { id: uid('msg'), role: 'user', text: label, timestamp: Date.now() },
      ],
    };

    if (isFirstReveal) {
      setIsChapterTransitioning(true);
      setCurrentSession(baseUpdated);
      await new Promise((r) => setTimeout(r, 2450));
      setIsChapterTransitioning(false);
    }

    const updated: MemoryMapSession = {
      ...baseUpdated,
      messages: [
        ...baseUpdated.messages,
        { id: uid('msg'), role: 'ai', text: promptText, timestamp: Date.now() },
      ],
    };
    await persistCurrentSession(updated);
    speakAi(promptText);
  };

  const lastSubmittedTurnRef = useRef<{ text: string; at: number }>({ text: '', at: 0 });

  // Send user speech/text message
  const handleSendMessage = async (text: string) => {
    const cleanText = text.trim();
    if (!cleanText) return;
    const nowTs = Date.now();
    // Guard against duplicate submits (Korean IME double-Enter, rapid double-click, or echo)
    if (
      lastSubmittedTurnRef.current.text === cleanText &&
      nowTs - lastSubmittedTurnRef.current.at < 2500
    ) {
      return;
    }
    lastSubmittedTurnRef.current = { text: cleanText, at: nowTs };

    // Always read latest session from ref so rapid turns, barge-ins, or photo/audio uploads NEVER lose prior context!
    const baseSession = currentSessionRef.current;
    if (!baseSession) return;
    const activeFocusedId = focusedOrbIdRef.current;

    // If Option 2 (OpenAI Realtime WebRTC) is connected, send keyboard turns directly over WebRTC DataChannel
    if (config.voicePipeline.mode === 'realtime-webrtc' && realtimeVoiceEngine.getStatus() === 'connected') {
      const userMsg: ChatMessage = {
        id: uid('msg'),
        role: 'user',
        text,
        timestamp: Date.now(),
        orbId: activeFocusedId || undefined,
      };
      const withUser: MemoryMapSession = {
        ...baseSession,
        messages: [...baseSession.messages, userMsg],
      };
      currentSessionRef.current = withUser;
      setCurrentSession(withUser);
      if (withUser.relationshipLabel) persistCurrentSession(withUser).catch(() => {});
      realtimeVoiceEngine.sendTextTurn(text);
      return;
    }

    const turnStartMs = performance.now();
    // Claim exclusive audio ownership for THIS turn so no previous interrupted turn can ever speak or play sound concurrently!
    const mySpeechToken = ++speechTurnSeqRef.current;
    const isTurnAudioDead = () => aiInterruptedRef.current || speechTurnSeqRef.current !== mySpeechToken;
    aiInterruptedRef.current = false;
    streamAbortRef.current?.abort();
    streamAbortRef.current = null;
    sentenceSpeakerRef.current?.cancel();
    sentenceSpeakerRef.current = null;
    narrationEngine.stop();
    soundscapeEngine.stopPreview();
    recordingPreviewStopRef.current?.();
    recordingPreviewStopRef.current = null;

    const priorMessages = baseSession.messages;
    const userMsg: ChatMessage = {
      id: uid('msg'),
      role: 'user',
      text,
      timestamp: Date.now(),
      orbId: activeFocusedId || undefined,
    };

    const withUser: MemoryMapSession = {
      ...baseSession,
      messages: [...priorMessages, userMsg],
    };
    currentSessionRef.current = withUser;
    setCurrentSession(withUser);
    setIsThinking(true);
    setStreamingAiText('');

    // Option 1 (Full Streaming Pipeline): SSE LLM + sentence-pipelined TTS
    // Keep standard turn on the very first turn before person ID so the 2.4s chapter reveal never overlaps speech!
    const useStreamingPipeline =
      config.voicePipeline.mode === 'streaming-pipeline' &&
      Boolean(withUser.relationshipLabel) &&
      config.llm.provider !== 'demo-local';

    let activeSpeaker: ReturnType<typeof narrationEngine.createSentenceSpeaker> | null = null;
    let firstAudioMeasured = false;

    try {
      let result;
      if (useStreamingPipeline) {
        const abortCtrl = new AbortController();
        streamAbortRef.current = abortCtrl;

        activeSpeaker = narrationEngine.createSentenceSpeaker(config, locale, () => {
          if (isTurnAudioDead()) return;
          if (!firstAudioMeasured) {
            firstAudioMeasured = true;
            setLastTurnLatencyMs(Math.round(performance.now() - turnStartMs));
          }
          setIsThinking(false);
          setIsAiSpeaking(true);
        });
        sentenceSpeakerRef.current = activeSpeaker;

        result = await runConversationTurnStream(
          {
            userText: text,
            relationshipLabel: withUser.relationshipLabel,
            orbs: withUser.orbs,
            focusedOrbId: activeFocusedId,
            history: priorMessages,
            config,
            locale,
          },
          {
            signal: abortCtrl.signal,
            onDelta: (partial) => {
              // Avoid flashing an awkward partial fragment like "괜찮아요," mid-comma before a full sentence or clause arrives
              if (isTurnAudioDead()) return;
              const trimmed = partial.trim();
              if (trimmed.length >= 10 || /[.?!요다]$/.test(trimmed)) {
                setStreamingAiText(partial);
              }
            },
            onSentence: (sentence) => {
              if (!isTurnAudioDead()) activeSpeaker?.enqueue(sentence);
            },
          }
        );
        streamAbortRef.current = null;
        if (!result.reply && !result.newMemory && !result.addedCues?.length) {
          activeSpeaker.cancel();
          sentenceSpeakerRef.current = null;
          setStreamingAiText('');
          setIsAiSpeaking(false);
          return;
        }
      } else {
        result = await runConversationTurn({
          userText: text,
          relationshipLabel: withUser.relationshipLabel,
          orbs: withUser.orbs,
          focusedOrbId: activeFocusedId,
          history: priorMessages,
          config,
          locale,
        });
      }

      // Use latest ref state so concurrent updates are never clobbered
      const latestBase = currentSessionRef.current || withUser;
      let nextRelType = latestBase.relationshipType;
      let nextRelLabel = latestBase.relationshipLabel;
      let nextTitle = latestBase.title;

      if (result.identifiedPerson?.label) {
        nextRelType = result.identifiedPerson.type || nextRelType || 'other';
        nextRelLabel = result.identifiedPerson.label.trim();
        nextTitle = result.identifiedPerson.title?.trim() || `${nextRelLabel}의 기억`;
      }

      let nextOrbs = [...latestBase.orbs];
      let targetOrbId = focusedOrbIdRef.current || focusedOrbId;
      let createdPreviewCueId: string | null = null;

      // 1. Add new memory orb if LLM discovered a distinct scene
      if (result.newMemory && result.newMemory.title) {
        const minOrder = nextOrbs.length ? Math.min(...nextOrbs.map((o) => o.orderIndex)) : 1;
        const maxOrder = nextOrbs.length ? Math.max(...nextOrbs.map((o) => o.orderIndex)) : 0;
        const orderIndex =
          result.newMemory.orderHint === 'earlier'
            ? minOrder - 1
            : result.newMemory.orderHint === 'recent'
            ? maxOrder + 1
            : nextOrbs.length
            ? (minOrder + maxOrder) / 2
            : 0;

        const cues: SensoryCue[] = (result.newMemory.cues || []).map((c) => ({
          ...c,
          id: uid('cue'),
        }));

        const newOrb: MemoryOrb = {
          id: uid('orb'),
          title: String(result.newMemory.title).trim(),
          periodLabel: String(result.newMemory.periodLabel || '').trim(),
          orderIndex,
          valence: result.newMemory.valence === 'pain' ? 'pain' : 'good',
          summary: String(result.newMemory.summary || '').trim(),
          wordFragments: Array.isArray(result.newMemory.wordFragments) ? result.newMemory.wordFragments : [],
          cues,
          createdAt: Date.now(),
        };

        nextOrbs.push(newOrb);
        targetOrbId = newOrb.id;
        focusedOrbIdRef.current = newOrb.id;
        setFocusedOrbId(newOrb.id);
        createdPreviewCueId = cues.find((c) => c.category === 'sound' || c.soundKey)?.id || null;
      }

      // 2. Or enrich the focused orb with added cues & fragments
      if (targetOrbId && (result.addedCues?.length || result.addedFragments?.length)) {
        nextOrbs = nextOrbs.map((orb) => {
          if (orb.id !== targetOrbId) return orb;
          const newCues: SensoryCue[] = (result.addedCues || []).map((c) => ({
            ...c,
            id: uid('cue'),
          }));
          if (!createdPreviewCueId) {
            createdPreviewCueId = newCues.find((c) => c.category === 'sound' || c.soundKey)?.id || null;
          }
          const mergedFrags = Array.from(new Set([...orb.wordFragments, ...(result.addedFragments || [])])).slice(0, 8);
          return {
            ...orb,
            cues: [...orb.cues, ...newCues],
            wordFragments: mergedFrags,
          };
        });
      }

      // Apply natural verbal sound adjustments (e.g., "더 조용했어", "더 부드럽게", "더 멀리서", "왼쪽에서") if user is reacting to a preview
      const lastPreviewMsg = [...withUser.messages].reverse().find((m) => m.soundPreview);
      if (lastPreviewMsg?.soundPreview) {
        const prevSp = lastPreviewMsg.soundPreview.spatial;
        const patch: Partial<SoundSpatial> = {};
        if (/조용|잔잔|은은|작게|약하게|부드럽|부드러|quieter|softer|gentler/i.test(text)) {
          patch.volume = Math.max(0.18, Number((prevSp.volume - 0.18).toFixed(2)));
        } else if (/크게|세게|강하게|선명|louder|stronger/i.test(text)) {
          patch.volume = Math.min(1, Number((prevSp.volume + 0.2).toFixed(2)));
        }
        if (/멀리|저 멀리|먼|아득|far|distant/i.test(text)) patch.distance = 'far';
        else if (/가까|바로 옆|앞에서|near|close/i.test(text)) patch.distance = 'near';
        if (/왼쪽|좌측|left/i.test(text)) patch.direction = 'left';
        else if (/오른쪽|우측|right/i.test(text)) patch.direction = 'right';
        else if (/뒤|등 뒤|behind/i.test(text)) patch.direction = 'behind';

        const isTextureAdjust =
          /부드럽|부드러|잔잔|은은|먹먹|맑게|차갑|차가|따뜻|천천히|느리게|빠르게|유리|창문|조정|바꿔|다듬|softer|gentler|muffled|clearer|slower/i.test(
            text
          );

        if (Object.keys(patch).length > 0 || isTextureAdjust) {
          const mergedSpatial = { ...prevSp, ...patch };
          const refinedPrompt =
            result.suggestPreviewCue?.sfxPrompt ||
            `${lastPreviewMsg.soundPreview.sfxPrompt || `Gentle ambient ${lastPreviewMsg.soundPreview.soundKey} sound`}, refined to feel softer and match: ${text}`;
          nextOrbs = nextOrbs.map((o) =>
            o.id === lastPreviewMsg.soundPreview!.orbId
              ? {
                  ...o,
                  cues: o.cues.map((c) =>
                    c.id === lastPreviewMsg.soundPreview!.cueId
                      ? { ...c, spatial: mergedSpatial, sfxPrompt: refinedPrompt }
                      : c
                  ),
                }
              : o
          );
          if (!result.suggestPreviewCue) {
            result.suggestPreviewCue = {
              label: lastPreviewMsg.soundPreview.label,
              soundKey: lastPreviewMsg.soundPreview.soundKey,
              sfxPrompt: refinedPrompt,
              spatial: mergedSpatial,
            };
          } else {
            result.suggestPreviewCue = {
              ...result.suggestPreviewCue,
              sfxPrompt: refinedPrompt,
              spatial: { ...result.suggestPreviewCue.spatial, ...patch },
            };
          }
        }
      }

      // Safety net: if AI explicitly promised to play or adjust a sound in its spoken reply
      // but omitted suggestPreviewCue in JSON, infer the soundKey automatically so the sound ALWAYS plays!
      if (
        !result.suggestPreviewCue &&
        /들려드릴|들려 드릴|들어보실|들어 보실|들어보시겠|재생해|조정되|조정해|조절해|다듬어|바꿔.*볼|이런 느낌이었나요|이런 소리였나요|이제 비슷한가요|play a .*sound|feel like this|adjusted/i.test(
          result.reply
        )
      ) {
        const inferredKey =
          inferSoundKeyFromText(result.reply) ||
          inferSoundKeyFromText(text) ||
          result.newMemory?.cues?.find((c) => c.soundKey)?.soundKey ||
          result.addedCues?.find((c) => c.soundKey)?.soundKey ||
          (targetOrbId
            ? nextOrbs.find((o) => o.id === targetOrbId)?.cues.find((c) => c.soundKey)?.soundKey
            : undefined);
        if (inferredKey) {
          result.suggestPreviewCue = {
            label: inferredKey,
            soundKey: inferredKey,
            spatial: { direction: 'around', distance: 'mid', volume: 0.76, role: 'main' },
          };
        }
      }

      // Attach conversational sound preview metadata so the app automatically plays it after AI speaks
      let soundPreview: ChatMessage['soundPreview'] | undefined;
      if (result.suggestPreviewCue) {
        const orbRef = targetOrbId ? nextOrbs.find((o) => o.id === targetOrbId) : null;
        let cueId = createdPreviewCueId;
        if (!cueId && orbRef) {
          const matching = orbRef.cues.find((c) => c.soundKey === result.suggestPreviewCue!.soundKey);
          if (matching) {
            cueId = matching.id;
            // Refine the saved cue's bespoke sfxPrompt & spatial whenever the user adjusts it in conversation!
            if (result.suggestPreviewCue.sfxPrompt || result.suggestPreviewCue.spatial) {
              nextOrbs = nextOrbs.map((o) =>
                o.id === targetOrbId
                  ? {
                      ...o,
                      cues: o.cues.map((c) =>
                        c.id === matching.id
                          ? {
                              ...c,
                              label: result.suggestPreviewCue!.label || c.label,
                              sfxPrompt: result.suggestPreviewCue!.sfxPrompt || c.sfxPrompt,
                              spatial: result.suggestPreviewCue!.spatial || c.spatial,
                            }
                          : c
                      ),
                    }
                  : o
              );
            }
          } else {
            const addedCue: SensoryCue = {
              id: uid('cue'),
              category: 'sound',
              label: result.suggestPreviewCue.label,
              soundKey: result.suggestPreviewCue.soundKey,
              sfxPrompt: result.suggestPreviewCue.sfxPrompt,
              bridgeTag: result.suggestPreviewCue.soundKey,
              spatial: result.suggestPreviewCue.spatial,
              isMainTrigger: true,
              source: 'user',
            };
            cueId = addedCue.id;
            nextOrbs = nextOrbs.map((o) => (o.id === targetOrbId ? { ...o, cues: [...o.cues, addedCue] } : o));
          }
        }
        soundPreview = {
          cueId: cueId || `preview_${Date.now()}`,
          orbId: targetOrbId || '',
          label: result.suggestPreviewCue.label,
          soundKey: result.suggestPreviewCue.soundKey,
          sfxPrompt: result.suggestPreviewCue.sfxPrompt,
          spatial: result.suggestPreviewCue.spatial || { direction: 'around', distance: 'mid', volume: 0.72, role: 'main' },
        };
      }

      const aiMsg: ChatMessage = {
        id: uid('msg'),
        role: 'ai',
        text: result.reply,
        timestamp: Date.now(),
        orbId: targetOrbId || undefined,
        soundPreview,
      };

      const isFirstPersonReveal = !withUser.relationshipLabel && Boolean(nextRelLabel);

      if (isFirstPersonReveal) {
        // 1. Trigger chapter title transition FIRST over the clean 3D space (wait until animation fully finishes + calm breath!)
        const revealSession: MemoryMapSession = {
          ...withUser,
          relationshipType: nextRelType,
          relationshipLabel: nextRelLabel,
          title: nextTitle,
          orbs: nextOrbs,
        };
        setIsChapterTransitioning(true);
        currentSessionRef.current = revealSession;
        setCurrentSession(revealSession);
        await new Promise((r) => setTimeout(r, 2750));
        setIsChapterTransitioning(false);
      }

      const nextSession: MemoryMapSession = {
        ...latestBase,
        relationshipType: nextRelType,
        relationshipLabel: nextRelLabel,
        title: nextTitle,
        orbs: nextOrbs,
        messages: result.reply ? [...latestBase.messages, aiMsg] : latestBase.messages,
      };

      // Update UI & persist immediately (even if user interrupted speech, memory & cues are safely saved!)
      currentSessionRef.current = nextSession;
      setCurrentSession(nextSession);
      if (nextRelLabel) {
        persistCurrentSession(nextSession).catch(() => {});
      }

      // Experimental (Modality Lab toggle): auto-generate a soft-focus people-free trigger image in background
      if (config.visual.abstractGenEnabled && result.newMemory && targetOrbId) {
        const createdOrb = nextOrbs.find((o) => o.id === targetOrbId);
        if (createdOrb && !createdOrb.photo && !createdOrb.abstractImageUrl) {
          void handleGenerateAbstract(createdOrb);
        }
      }

      // If THIS turn was interrupted OR superseded by a newer user turn while streaming,
      // we already saved its memory/cues above — now exit silently without touching the new turn's UI or audio!
      if (isTurnAudioDead()) {
        activeSpeaker?.cancel();
        if (sentenceSpeakerRef.current === activeSpeaker) {
          sentenceSpeakerRef.current = null;
        }
        return;
      }

      // LLM response is ready & UI is updated -> clear isThinking BEFORE speaking so barge-in activates immediately!
      setIsThinking(false);
      setStreamingAiText('');

      // If a sound preview or user-requested recording playback will follow right after TTS,
      // set previewingSoundLabel BEFORE ending TTS so the mic listener never cuts in during the gap!
      const activeAudioOrb =
        nextOrbs.find((o) => o.id === targetOrbId && o.audio) ||
        [...nextOrbs].reverse().find((o) => o.audio) ||
        null;
      const wantsRecordingReplay =
        Boolean(activeAudioOrb?.audio) &&
        /(녹음|목소리|클립).*(들려|들어볼|들어봐|재생|틀어)|다시\s*들려|잠깐\s*들어|들어\s*볼|play.*recording|hear.*recording/i.test(
          text
        );
      if (soundPreview && !isTurnAudioDead()) {
        setPreviewingSoundLabel(soundPreview.label);
      } else if (wantsRecordingReplay && activeAudioOrb?.audio && !isTurnAudioDead()) {
        setPreviewingSoundLabel(
          activeAudioOrb.audio.snippetDescription || (locale === 'ko' ? '녹음 구간' : 'Recorded clip')
        );
      }

      if (activeSpeaker) {
        // Option 1: Sentence 1 is ALREADY playing! Wait for remaining pipelined sentences to finish cleanly
        try {
          await activeSpeaker.finish();
        } finally {
          if (sentenceSpeakerRef.current === activeSpeaker) {
            sentenceSpeakerRef.current = null;
          }
          if (speechTurnSeqRef.current === mySpeechToken) {
            setIsAiSpeaking(false);
          }
        }
      } else {
        // Baseline (or first chapter-reveal turn): gentle breathing floor if processing was super fast, zero extra wait if already slow
        const elapsedMs = performance.now() - turnStartMs;
        if (!isFirstPersonReveal && elapsedMs < 750) {
          await new Promise((r) => setTimeout(r, 750 - elapsedMs));
          if (isTurnAudioDead()) return;
        }
        if (!firstAudioMeasured) {
          firstAudioMeasured = true;
          setLastTurnLatencyMs(Math.round(performance.now() - turnStartMs));
        }
        await speakAi(result.reply);
      }

      // If user interrupted AI mid-sentence or started a new turn, yield immediately (skip sound preview!)
      if (isTurnAudioDead()) {
        if (speechTurnSeqRef.current === mySpeechToken) {
          setPreviewingSoundLabel(null);
        }
        return;
      }

      const lastAiBefore = [...withUser.messages].reverse().find((m) => m.role === 'ai')?.text || '';
      const lastAiInvited = /기억 속으로|눈을 감고|enter the memory|close your eyes/i.test(lastAiBefore);
      const userConfirmedVoiceEntry =
        Boolean(result.enterJourneyNow) ||
        (lastAiInvited &&
          /^(응+|네+|좋아|그래|그래요|할래|할게요|시작해|시작할게|들어가|해볼게|해볼래|yes|yeah|sure|okay|ok|let's go)[.!?\s~]*$/i.test(
            text.trim()
          ));

      if (userConfirmedVoiceEntry && nextOrbs.length > 0) {
        setPreviewingSoundLabel(null);
        const diveTarget = targetOrbId || nextOrbs[nextOrbs.length - 1].id;
        setDivingOrbId(diveTarget);
        await new Promise((r) => setTimeout(r, 760));
        setDivingOrbId(null);
        await handleStartJourney(nextSession);
        return;
      }

      if (soundPreview && !isTurnAudioDead()) {
        setPreviewingSoundLabel(soundPreview.label);
        try {
          await soundscapeEngine.previewCue(
            {
              id: soundPreview.cueId,
              category: 'sound',
              label: soundPreview.label,
              soundKey: soundPreview.soundKey,
              sfxPrompt: soundPreview.sfxPrompt,
              spatial: soundPreview.spatial,
              source: 'user',
            },
            config,
            3.8
          );
          const startPreview = Date.now();
          while (Date.now() - startPreview < 3900 && !isTurnAudioDead()) {
            await new Promise((r) => setTimeout(r, 120));
          }
        } finally {
          if (speechTurnSeqRef.current === mySpeechToken) {
            setPreviewingSoundLabel(null);
          }
        }
      } else if (wantsRecordingReplay && activeAudioOrb?.audio && !isTurnAudioDead()) {
        const recAudio = activeAudioOrb.audio;
        const recLabel = recAudio.snippetDescription || (locale === 'ko' ? '녹음 구간' : 'Recorded clip');
        setPreviewingSoundLabel(recLabel);
        try {
          if (recAudio.confirmed === false) {
            const confirmedOrbs = nextOrbs.map((o) =>
              o.id === activeAudioOrb.id && o.audio ? { ...o, audio: { ...o.audio, confirmed: true } } : o
            );
            const confirmedSession = { ...nextSession, orbs: confirmedOrbs };
            currentSessionRef.current = confirmedSession;
            setCurrentSession(confirmedSession);
            persistCurrentSession(confirmedSession).catch(() => {});
          }
          const prevRecStop = recordingPreviewStopRef.current as (() => void) | null;
          prevRecStop?.();
          const clipLenMs = Math.min(7500, Math.max(2000, (recAudio.trimEndSec - recAudio.trimStartSec) * 1000));
          const stopFn = await soundscapeEngine.playTrimmedRecording(
            recAudio,
            0.92,
            undefined,
            config.soundscape.spatialEnabled
          );
          if (isTurnAudioDead()) {
            stopFn();
            return;
          }
          recordingPreviewStopRef.current = stopFn;
          const startPreview = Date.now();
          while (Date.now() - startPreview < clipLenMs + 250 && !isTurnAudioDead()) {
            await new Promise((r) => setTimeout(r, 120));
          }
        } finally {
          if (speechTurnSeqRef.current === mySpeechToken) {
            setPreviewingSoundLabel(null);
          }
        }
      } else if (!isTurnAudioDead() && targetOrbId) {
        const addedNonSound = [
          ...(result.newMemory?.cues || []),
          ...(result.addedCues || []),
        ].some(
          (c) =>
            c &&
            (c.category === 'light' || c.category === 'smell' || c.category === 'weather' || c.category === 'touch')
        );
        const updatedOrb = nextOrbs.find((o) => o.id === targetOrbId);
        if (addedNonSound && updatedOrb && config.soundscape.masterVolume > 0) {
          const atmo = translateOrbSensoryAtmosphere(updatedOrb);
          soundscapeEngine.previewCrossmodalTone(atmo, 2.5).catch(() => {});
        }
      }
    } finally {
      if (speechTurnSeqRef.current === mySpeechToken) {
        setIsThinking(false);
        setStreamingAiText('');
      }
    }
  };

  // Persist user-dragged 3D Obsidian graph position (+ valence if moved across warm/shadow horizon)
  const handleMoveOrb3D = async (
    orbId: string,
    pos3d: { x: number; y: number; z: number },
    nextValence?: 'good' | 'pain'
  ) => {
    if (!currentSession) return;
    const nextOrbs = currentSession.orbs.map((orb) =>
      orb.id === orbId
        ? {
            ...orb,
            pos3d,
            ...(nextValence && nextValence !== orb.valence
              ? { valence: nextValence, userCorrectedValence: true }
              : {}),
          }
        : orb
    );
    await persistCurrentSession({ ...currentSession, orbs: nextOrbs });
  };

  // Set Good / Pain classification directly (e.g., vertical drag up = good, down = pain)
  const handleSetValence = async (orbId: string, valence: 'good' | 'pain') => {
    if (!currentSession) return;
    const existing = currentSession.orbs.find((o) => o.id === orbId);
    if (!existing || existing.valence === valence) return;
    const nextOrbs = currentSession.orbs.map((orb) =>
      orb.id === orbId
        ? {
            ...orb,
            valence,
            userCorrectedValence: true,
          }
        : orb
    );
    await persistCurrentSession({ ...currentSession, orbs: nextOrbs });
  };

  // Update cue spatial/volume from sound preview quick buttons
  const handleUpdateCueSpatial = async (orbId: string, cueId: string, patch: Partial<SoundSpatial>) => {
    if (!currentSession) return;
    const nextOrbs = currentSession.orbs.map((orb) => {
      if (orb.id !== orbId) return orb;
      return {
        ...orb,
        cues: orb.cues.map((c) => {
          if (c.id !== cueId) return c;
          const prevSpatial: SoundSpatial = c.spatial || {
            direction: 'around',
            distance: 'mid',
            volume: 0.65,
            role: 'main',
          };
          return { ...c, spatial: { ...prevSpatial, ...patch }, confirmed: true };
        }),
      };
    });

    const nextMessages = currentSession.messages.map((m) => {
      if (m.soundPreview && m.soundPreview.orbId === orbId && m.soundPreview.cueId === cueId) {
        return {
          ...m,
          soundPreview: {
            ...m.soundPreview,
            spatial: { ...m.soundPreview.spatial, ...patch },
          },
        };
      }
      return m;
    });

    await persistCurrentSession({ ...currentSession, orbs: nextOrbs, messages: nextMessages });
  };

  // Upload Photo -> Blur inside orb + multimodal AI empathy & follow-up
  const handleUploadPhoto = async (file: File) => {
    const baseSession = currentSessionRef.current;
    if (!baseSession) return;
    setIsThinking(true);
    try {
      const { dataUrl, mimeType: optimizedMime } = await optimizePhotoForVision(file);
      let nextOrbs = [...baseSession.orbs];
      let targetId = focusedOrbIdRef.current;

      if (!targetId) {
        if (nextOrbs.length > 0) {
          targetId = nextOrbs[nextOrbs.length - 1].id;
        } else {
          const freshOrb: MemoryOrb = {
            id: uid('orb'),
            title: locale === 'ko' ? '사진에 담긴 기억' : 'A Memory in Light',
            periodLabel: locale === 'ko' ? '어느 날' : 'A moment',
            orderIndex: 0,
            valence: 'good',
            summary: '',
            cues: [],
            wordFragments: [],
            createdAt: Date.now(),
          };
          nextOrbs.push(freshOrb);
          targetId = freshOrb.id;
        }
        setFocusedOrbId(targetId);
      }

      const targetOrb = nextOrbs.find((o) => o.id === targetId) || null;
      const photoId = uid('photo');

      // Immediately place blurred photo inside the orb
      nextOrbs = nextOrbs.map((o) =>
        o.id === targetId
          ? {
              ...o,
              photo: { id: photoId, name: file.name, dataUrl, mimeType: file.type || 'image/jpeg' },
            }
          : o
      );

      const userAttachMsg: ChatMessage = {
        id: uid('msg'),
        role: 'user',
        text: locale === 'ko' ? `사진을 올렸어요 (${file.name})` : `Shared a photo (${file.name})`,
        timestamp: Date.now(),
        orbId: targetId,
        attachmentType: 'photo',
        attachmentPreviewUrl: dataUrl,
        attachmentName: file.name,
      };

      const tempSession: MemoryMapSession = {
        ...baseSession,
        orbs: nextOrbs,
        messages: [...baseSession.messages, userAttachMsg],
      };
      currentSessionRef.current = tempSession;
      setCurrentSession(tempSession);

      const analysis = await analyzeUploadedPhoto({
        dataUrl,
        mimeType: optimizedMime,
        focusedOrb: targetOrb,
        relationshipLabel: baseSession.relationshipLabel,
        history: baseSession.messages,
        config,
        locale,
      });

      const finalOrbs = nextOrbs.map((o) => {
        if (o.id !== targetId) return o;
        const addedCues: SensoryCue[] = (analysis.extractedCues || []).map((c) => ({
          ...c,
          id: uid('cue'),
        }));
        return {
          ...o,
          photo: o.photo ? { ...o.photo, aiSummary: analysis.aiSummary } : undefined,
          cues: [...o.cues, ...addedCues],
          wordFragments: Array.from(new Set([...o.wordFragments, ...(analysis.wordFragments || [])])).slice(0, 8),
        };
      });

      const aiMsg: ChatMessage = {
        id: uid('msg'),
        role: 'ai',
        text: analysis.reply,
        timestamp: Date.now(),
        orbId: targetId,
      };

      const savedPhotoSession = {
        ...tempSession,
        orbs: finalOrbs,
        messages: [...tempSession.messages, aiMsg],
      };
      currentSessionRef.current = savedPhotoSession;
      await persistCurrentSession(savedPhotoSession);
      setIsThinking(false);
      await speakAi(analysis.reply);
    } finally {
      setIsThinking(false);
    }
  };

  // Upload Audio -> Analyze usable segment -> Ask in conversation
  const handleUploadAudio = async (file: File) => {
    const baseSession = currentSessionRef.current;
    if (!baseSession) return;
    setIsThinking(true);
    try {
      const dataUrl = await fileToDataUrl(file);
      const durationSec = await decodeAudioDuration(dataUrl);
      let nextOrbs = [...baseSession.orbs];
      let targetId = focusedOrbIdRef.current;

      if (!targetId) {
        if (nextOrbs.length > 0) {
          targetId = nextOrbs[nextOrbs.length - 1].id;
        } else {
          const freshOrb: MemoryOrb = {
            id: uid('orb'),
            title: locale === 'ko' ? '녹음에 남은 기억' : 'A Recorded Moment',
            periodLabel: locale === 'ko' ? '어느 날' : 'A moment',
            orderIndex: 0,
            valence: 'good',
            summary: '',
            cues: [],
            wordFragments: [],
            createdAt: Date.now(),
          };
          nextOrbs.push(freshOrb);
          targetId = freshOrb.id;
        }
        setFocusedOrbId(targetId);
      }

      const targetOrb = nextOrbs.find((o) => o.id === targetId) || null;
      const audioId = uid('audio');

      const userAttachMsg: ChatMessage = {
        id: uid('msg'),
        role: 'user',
        text:
          locale === 'ko'
            ? `녹음을 올렸어요 (${file.name}, ${durationSec.toFixed(1)}초)`
            : `Shared a recording (${file.name}, ${durationSec.toFixed(1)}s)`,
        timestamp: Date.now(),
        orbId: targetId,
        attachmentType: 'audio',
        attachmentName: file.name,
      };

      const analysis = await analyzeUploadedAudio({
        dataUrl,
        mimeType: file.type || 'audio/mpeg',
        durationSec,
        fileName: file.name,
        focusedOrb: targetOrb,
        history: baseSession.messages,
        config,
        locale,
      });

      const startSec = Math.max(0, Math.min(durationSec - 0.5, analysis.snippetStartSec));
      const endSec = Math.max(startSec + 0.5, Math.min(durationSec, analysis.snippetEndSec));
      const shouldAutoPlayClip = analysis.autoPlayPreview !== false;
      const uploadedAudioObj = {
        id: audioId,
        name: file.name,
        dataUrl,
        mimeType: file.type || 'audio/mpeg',
        durationSec,
        trimStartSec: startSec,
        trimEndSec: endSec,
        aiSummary: analysis.aiSummary,
        snippetDescription: analysis.snippetDescription,
        confirmed: shouldAutoPlayClip,
      };

      nextOrbs = nextOrbs.map((o) => {
        if (o.id !== targetId) return o;
        const addedCues: SensoryCue[] = (analysis.extractedCues || []).map((c) => ({
          ...c,
          id: uid('cue'),
        }));
        return {
          ...o,
          audio: uploadedAudioObj,
          cues: [...o.cues, ...addedCues],
          wordFragments: Array.from(new Set([...o.wordFragments, ...(analysis.wordFragments || [])])).slice(0, 8),
        };
      });

      const aiMsg: ChatMessage = {
        id: uid('msg'),
        role: 'ai',
        text: analysis.reply,
        timestamp: Date.now(),
        orbId: targetId,
      };

      const latestBeforeSave = currentSessionRef.current || baseSession;
      const savedAudioSession: MemoryMapSession = {
        ...latestBeforeSave,
        orbs: nextOrbs,
        messages: [...latestBeforeSave.messages, userAttachMsg, aiMsg],
      };
      await persistCurrentSession(savedAudioSession);

      const previewLabel = analysis.snippetDescription || (locale === 'ko' ? '녹음 구간' : 'Recorded clip');
      if (shouldAutoPlayClip) {
        setPreviewingSoundLabel(previewLabel);
      }
      setIsThinking(false);
      await speakAi(analysis.reply);

      // Automatically play ambient/music recording clips right after AI speaks.
      // If the recording is primarily another person's voice (autoPlayPreview === false),
      // avoid startling the user—play only if they ask in conversation!
      if (shouldAutoPlayClip && !aiInterruptedRef.current) {
        recordingPreviewStopRef.current?.();
        const clipLenMs = Math.min(7500, Math.max(2000, (endSec - startSec) * 1000));
        const stopFn = await soundscapeEngine.playTrimmedRecording(
          uploadedAudioObj,
          0.92,
          undefined,
          config.soundscape.spatialEnabled
        );
        recordingPreviewStopRef.current = stopFn;
        window.setTimeout(() => {
          setPreviewingSoundLabel((curr) => (curr === previewLabel ? null : curr));
        }, clipLenMs + 350);
      } else {
        setPreviewingSoundLabel(null);
      }
    } finally {
      setIsThinking(false);
    }
  };

  const autoGenAttemptedRef = useRef<Set<string>>(new Set());

  // Experimental: generate soft-focus scene-trigger image for orb without photo (safe against stale closures)
  const handleGenerateAbstract = async (orb: MemoryOrb) => {
    autoGenAttemptedRef.current.add(orb.id);
    setGeneratingAbstractForId(orb.id);
    try {
      const dataUrl = await generateAbstractImageForOrb(orb, config);
      if (!dataUrl) return;
      const latest = currentSessionRef.current;
      if (!latest) return;
      const nextOrbs = latest.orbs.map((o) =>
        o.id === orb.id && !o.photo ? { ...o, abstractImageUrl: dataUrl } : o
      );
      const updated = { ...latest, orbs: nextOrbs };
      currentSessionRef.current = updated;
      setCurrentSession(updated);
      if (updated.relationshipLabel) {
        await persistCurrentSession(updated);
      }
    } finally {
      setGeneratingAbstractForId((cur) => (cur === orb.id ? null : cur));
    }
  };

  // Remove uploaded photo or generated trigger image from a memory orb (without re-triggering auto-gen)
  const handleRemoveOrbImage = async (orb: MemoryOrb) => {
    autoGenAttemptedRef.current.add(orb.id);
    const latest = currentSessionRef.current;
    if (!latest) return;
    const nextOrbs = latest.orbs.map((o) =>
      o.id === orb.id ? { ...o, photo: undefined, abstractImageUrl: undefined } : o
    );
    const updated = { ...latest, orbs: nextOrbs };
    currentSessionRef.current = updated;
    setCurrentSession(updated);
    if (updated.relationshipLabel) {
      await persistCurrentSession(updated);
    }
  };

  // Automatically generate trigger images in the background for ANY photo-less orb when experimental toggle is ON
  useEffect(() => {
    if (screen !== 'workspace' || !config.visual.abstractGenEnabled || !currentSession) return;
    if (generatingAbstractForId) return;
    const nextMissing = currentSession.orbs.find(
      (o) => !o.photo && !o.abstractImageUrl && !autoGenAttemptedRef.current.has(o.id)
    );
    if (nextMissing) {
      void handleGenerateAbstract(nextMissing);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screen, config.visual.abstractGenEnabled, currentSession?.id, currentSession?.orbs, generatingAbstractForId]);

  // Enter Stage 3 (Eyes-closed reverse journey)
  const handleStartJourney = async (sessionOverride?: MemoryMapSession) => {
    const target = sessionOverride || currentSession;
    if (!target || target.orbs.length === 0) return;
    await soundscapeEngine.init(true);
    narrationEngine.stop();
    soundscapeEngine.stopPreview();
    if (sessionOverride) setCurrentSession(sessionOverride);
    setScreen('journey');
  };

  // Complete Stage 3 -> Enter Stage 4 (Review Map)
  const handleJourneyComplete = async () => {
    if (!currentSession) {
      setScreen('archive');
      return;
    }
    const updated: MemoryMapSession = {
      ...currentSession,
      journeyCompletedCount: (currentSession.journeyCompletedCount || 0) + 1,
    };
    await persistCurrentSession(updated);
    setScreen('review');
  };

  // Stage 4 Pain Disposition ("흐려진 채로 두기" vs "놓아주기")
  const handleChooseDisposition = async (disp: PainDisposition) => {
    if (!currentSession) return;
    const updated: MemoryMapSession = {
      ...currentSession,
      painDisposition: disp,
      orbs: currentSession.orbs.map((o) => (o.valence === 'pain' ? { ...o, painDisposition: disp } : o)),
    };
    await persistCurrentSession(updated);
  };

  // Always-available Safety: Rest (쉬기)
  const handleRest = () => {
    setIsResting(true);
    soundscapeEngine.suspend();
    narrationEngine.pause();
  };

  const handleResume = () => {
    setIsResting(false);
    soundscapeEngine.resume();
    narrationEngine.resume();
  };

  // Always-available Safety: Quit (그만하기) — smooth 1.5s fade out
  const handleQuit = async (alreadyFaded = false) => {
    setIsResting(false);
    if (!alreadyFaded) {
      setIsQuittingFade(true);
      await Promise.all([narrationEngine.fadeOutAndStop(1000), soundscapeEngine.fadeOutAllAndStop(1.5)]);
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setIsQuittingFade(false);
    }

    if (currentSession && currentSession.orbs.length > 0) {
      await persistCurrentSession(currentSession);
      setScreen('archive');
    } else {
      setScreen('start');
    }
  };

  const focusedOrb = useMemo(
    () => currentSession?.orbs.find((o) => o.id === focusedOrbId) || null,
    [currentSession, focusedOrbId]
  );

  // Determine atmospheric mood class
  const moodClass =
    screen === 'review'
      ? 'mood-afterglow'
      : focusedOrb?.valence === 'pain'
      ? 'mood-rain'
      : 'mood-warm';

  const stageLabel =
    screen === 'workspace'
      ? focusedOrb
        ? t.stages.sensory
        : t.stages.recall
      : screen === 'journey'
      ? t.stages.journey
      : screen === 'review'
      ? t.stages.review
      : screen === 'archive'
      ? t.stages.archive
      : undefined;

  const atmoPhotoUrl =
    screen === 'workspace' && focusedOrb?.photo?.dataUrl ? focusedOrb.photo.dataUrl : undefined;

  // Dynamic scene-reactive background gradient (smoothly morphs via CSS @property over 2.4s)
  const activeGradientOrb =
    screen === 'workspace'
      ? focusedOrb || currentSession?.orbs[currentSession.orbs.length - 1] || null
      : screen === 'review'
      ? currentSession?.orbs.find((o) => o.valence === 'good') || null
      : null;

  const { cssVars: sceneGradientVars, palette: scenePalette } = useMemo(
    () =>
      resolveSceneGradientVars({
        enabled: config.visual.dynamicSceneGradient,
        intensity: config.visual.sceneGradientIntensity,
        overrideMood: config.visual.sceneGradientPreview,
        focusedOrb: activeGradientOrb,
        recentMessages: screen === 'workspace' ? currentSession?.messages || [] : [],
      }),
    [
      config.visual.dynamicSceneGradient,
      config.visual.sceneGradientIntensity,
      config.visual.sceneGradientPreview,
      activeGradientOrb,
      screen,
      currentSession?.messages,
    ]
  );

  const workspaceAtmosphere = useMemo(() => {
    if (screen !== 'workspace' || !activeGradientOrb || activeGradientOrb.cues.length === 0) return null;
    return translateOrbSensoryAtmosphere(activeGradientOrb);
  }, [screen, activeGradientOrb]);

  const inPersonSpace = screen === 'workspace' && Boolean(currentSession?.relationshipLabel);

  return (
    <div className={`app-shell ${moodClass} ${inPersonSpace ? 'in-person-space' : ''}`} style={sceneGradientVars}>
      {/* Global SVG Anisotropic Horizontal Motion-Blur Filters (FERIO / NOIR / ATARA Slow-Shutter) */}
      <svg width="0" height="0" style={{ position: 'absolute', pointerEvents: 'none' }} aria-hidden="true">
        <defs>
          <filter id="motion-blur-soft" x="-40%" y="-25%" width="180%" height="150%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="24 2.2" />
          </filter>
          <filter id="motion-blur-focus" x="-35%" y="-25%" width="170%" height="150%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="14 1.4" />
          </filter>
          <filter id="motion-blur-strong" x="-50%" y="-30%" width="200%" height="160%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="38 3.2" />
          </filter>
          <filter id="motion-blur-photo" x="-30%" y="-20%" width="160%" height="140%">
            <feGaussianBlur
              in="SourceGraphic"
              stdDeviation={`${(config.visual.blurRadiusPx * 2.25).toFixed(1)} ${(config.visual.blurRadiusPx * 0.26).toFixed(1)}`}
            />
          </filter>
          <filter id="motion-blur-bg" x="-20%" y="-10%" width="140%" height="120%">
            <feGaussianBlur in="SourceGraphic" stdDeviation="44 5" />
          </filter>
        </defs>
      </svg>

      {/* Real-time Three.js 3D Spatial Scene with Custom GLSL Slow-Shutter Motion Blur */}
      <Relive3DScene
        screen={screen}
        palette={scenePalette}
        orbs={currentSession?.orbs || []}
        focusedOrbId={focusedOrbId}
        divingOrbId={divingOrbId}
        dragPreview={drag3DPreview}
        cameraOrbit={cameraOrbit}
        painDisposition={currentSession?.painDisposition || 'faded'}
        reviewSettled={reviewSettled}
        abstractGenEnabled={config.visual.abstractGenEnabled}
        blurRadiusPx={config.visual.blurRadiusPx}
        isWaiting={screen === 'workspace' && (isThinking || isTranscribing)}
        onProjectFrame={handleProjectFrame}
      />
      {workspaceAtmosphere && (
        <div
          aria-hidden="true"
          style={{
            position: 'fixed',
            inset: 0,
            pointerEvents: 'none',
            zIndex: 1,
            background: `radial-gradient(ellipse 72% 62% at 50% ${Math.round(50 - workspaceAtmosphere.elevationY * 18)}%, ${workspaceAtmosphere.primaryHex}44 0%, ${workspaceAtmosphere.secondaryHex}1c 46%, transparent 78%)`,
            opacity: Math.max(0.18, Math.min(0.42, workspaceAtmosphere.luminance * 0.45)),
            transition: 'background 1.8s ease, opacity 1.8s ease',
            mixBlendMode: 'screen',
          }}
        />
      )}
      {atmoPhotoUrl && (
        <div className="atmo-photo-wash" style={{ backgroundImage: `url(${atmoPhotoUrl})` }} />
      )}
      <div className="shutter-lines-layer" />
      <div className="veil-layer" />
      <div className="grain-layer" style={{ opacity: config.visual.grainOpacity }} />

      {/* Always-present Top Bar (hidden during Fullscreen Stage 3 which renders its own subtle safety bar) */}
      {screen !== 'journey' && (
        <TopBar
          screen={screen}
          stageLabel={stageLabel}
          showArchiveLink={sessions.length > 0}
          onOpenArchive={() => {
            narrationEngine.stop();
            soundscapeEngine.stopPreview();
            setScreen('archive');
          }}
          onOpenLab={() => setLabOpen(true)}
          onRest={handleRest}
          onQuit={handleQuit}
          onGoHome={() => {
            narrationEngine.stop();
            soundscapeEngine.stopPreview();
            setScreen('start');
          }}
        />
      )}

      {/* Subtle Toast */}
      {bannerToast && (
        <div
          className="glass-panel fade-in-blur"
          style={{
            position: 'fixed',
            top: '80px',
            left: 0,
            right: 0,
            margin: '0 auto',
            width: 'fit-content',
            zIndex: 180,
            padding: '9px 20px',
            borderRadius: '999px',
            fontSize: '12.5px',
          }}
        >
          {bannerToast}
        </div>
      )}

      {/* Screen 0: Start */}
      {screen === 'start' && (
        <StartScreen
          hasArchive={sessions.length > 0}
          onStartFresh={handleStartFresh}
          onStartDemo={handleStartDemo}
          onOpenArchive={() => setScreen('archive')}
        />
      )}

      {/* Stages 1 & 2: Full-Bleed Atmospheric Memory Map + Ephemeral Prototype Voice Overlay */}
      {screen === 'workspace' && currentSession && (
        <div
          style={{
            position: 'relative',
            zIndex: 10,
            width: '100%',
            height: '100%',
          }}
        >
          <MemoryMapCanvas
            relationshipLabel={currentSession.relationshipLabel}
            sessionTitle={currentSession.title}
            orbs={currentSession.orbs}
            focusedOrbId={focusedOrbId}
            config={config}
            generatingAbstractForId={generatingAbstractForId}
            onSelectOrb={(id) => setFocusedOrbId(id)}
            onSetValence={handleSetValence}
            onMoveOrb3D={handleMoveOrb3D}
            onStartJourney={() => handleStartJourney()}
            onGenerateAbstract={handleGenerateAbstract}
            onRemoveOrbImage={handleRemoveOrbImage}
            onDivingOrbChange={setDivingOrbId}
            onDrag3DPreviewChange={setDrag3DPreview}
            cameraOrbit={cameraOrbit}
            onCameraOrbitChange={setCameraOrbit}
            registerProjectedListener={registerProjectedListener}
          />

          <VoiceOverlayDock
            key={currentSession.id}
            relationshipSet={Boolean(currentSession.relationshipLabel)}
            onSelectRelationship={handleSelectRelationship}
            focusedOrb={focusedOrb}
            messages={currentSession.messages}
            isThinking={isThinking}
            isAiSpeaking={isAiSpeaking}
            isTransitioning={isChapterTransitioning}
            streamingAiText={streamingAiText}
            realtimeActive={config.voicePipeline.mode === 'realtime-webrtc' && realtimeStatus === 'connected'}
            realtimeUserTalking={realtimeUserTalking}
            realtimeUserTranscript={realtimeUserTranscript}
            previewingSoundLabel={previewingSoundLabel}
            initialOverlayDismissed={openWorkspaceInMapView}
            config={config}
            onInterruptAi={handleInterruptAi}
            onTranscribingChange={setIsTranscribing}
            onSendMessage={handleSendMessage}
            onUploadPhoto={handleUploadPhoto}
            onUploadAudio={handleUploadAudio}
            onUpdateCueSpatial={handleUpdateCueSpatial}
          />
        </div>
      )}

      {/* Stage 3: Fullscreen Eyes-Closed Reverse Journey */}
      {screen === 'journey' && currentSession && (
        <JourneyStage
          orbs={currentSession.orbs}
          config={config}
          isPaused={isResting}
          onRest={handleRest}
          onResume={handleResume}
          onQuit={handleQuit}
          onComplete={handleJourneyComplete}
        />
      )}

      {/* Stage 4: Revisiting the Memory Map */}
      {screen === 'review' && currentSession && (
        <ReviewMapScreen
          title={currentSession.title}
          orbs={currentSession.orbs}
          disposition={currentSession.painDisposition}
          config={config}
          onChooseDisposition={handleChooseDisposition}
          onReplayJourney={() => handleStartJourney()}
          onBackToEdit={() => setScreen('workspace')}
          onOpenArchive={() => setScreen('archive')}
          onSettledChange={setReviewSettled}
          registerProjectedListener={registerProjectedListener}
        />
      )}

      {/* Stage 5: Memory Archive & Revisit */}
      {screen === 'archive' && (
        <ArchiveScreen
          sessions={sessions}
          onOpenForEdit={(s) => {
            soundscapeEngine.init(false).catch(() => {});
            narrationEngine.stop();
            soundscapeEngine.stopPreview();
            setOpenWorkspaceInMapView(true);
            currentSessionRef.current = s;
            setCurrentSession(s);
            setFocusedOrbId(null);
            setScreen('workspace');
          }}
          onOpenForJourney={(s) => handleStartJourney(s)}
          onDeleteSession={async (id) => {
            await deleteSession(id);
            const all = await listSessions();
            setSessions(all);
            if (currentSession?.id === id) setCurrentSession(null);
          }}
          onDeleteAllSessions={async () => {
            await Promise.all(sessions.map((s) => deleteSession(s.id)));
            setSessions([]);
            setCurrentSession(null);
          }}
          onCreateNew={handleStartFresh}
          onLoadDemo={async () => {
            const demos = createArchiveDemoSessions(locale);
            for (const d of demos) {
              await saveSession(d);
            }
            const all = await listSessions();
            setSessions(all);
          }}
          onGoHome={() => setScreen('start')}
        />
      )}

      {/* Always-available Rest Overlay ("쉬기") — Stage 3 renders its own inside Fullscreen Top Layer */}
      {isResting && screen !== 'journey' && (
        <div className="rest-overlay">
          <div className="serif-italic" style={{ fontSize: '34px', lineHeight: 1.3 }}>
            {t.safety.restTitle}
          </div>
          <div style={{ fontSize: '15px', color: 'var(--ink-soft)' }}>{t.safety.restSub}</div>
          <button type="button" className="glass-pill primary" onClick={handleResume} style={{ padding: '12px 28px' }}>
            {t.safety.resume}
          </button>
        </div>
      )}

      {/* Smooth 1.5s Fade-Out Overlay ("그만하기") */}
      {isQuittingFade && (
        <div className="quit-fade-overlay">
          <div className="serif-italic" style={{ fontSize: '26px', lineHeight: 1.55, whiteSpace: 'pre-line' }}>
            {t.safety.quitFadeMsg}
          </div>
        </div>
      )}

      {/* Modality Experiment Lab Drawer */}
      <ModalityLabDrawer
        open={labOpen}
        config={config}
        lastTurnLatencyMs={lastTurnLatencyMs}
        realtimeStatus={realtimeStatus}
        onChange={handleConfigChange}
        onClose={() => setLabOpen(false)}
      />
    </div>
  );
};

export const App: React.FC = () => (
  <I18nProvider>
    <ReliveAppInner />
  </I18nProvider>
);

export default App;
