import React, { useEffect, useRef, useState } from 'react';
import { Pause, Square } from 'lucide-react';
import { useI18n } from '../i18n';
import type { MemoryOrb } from '../types/memory';
import type { ModalityConfig } from '../modalities/config';
import { buildLightSceneSpec, resolveSceneTransitionType, type LightTransitionType } from '../modalities/light';
import { ClosedEyeLightCanvas } from './ClosedEyeLightCanvas';
import { findCommonSensoryBridge, translateOrbSensoryAtmosphere } from '../modalities/sensoryTranslation';
import { buildApiHeaders } from '../modalities/config';
import { soundscapeEngine } from '../modalities/soundscape';
import { narrationEngine } from '../modalities/narration';
import { hapticEngine } from '../modalities/haptic';

interface JourneyStageProps {
  orbs: MemoryOrb[];
  config: ModalityConfig;
  isPaused: boolean;
  onRest: () => void;
  onResume: () => void;
  onQuit: (alreadyFaded?: boolean) => void;
  onComplete: () => void;
}

const STOP_KEYWORDS = /멈춰|멈춤|그만|잠깐|스톱|중단|stop|pause|quit/i;
const REACTION_ONLY = /^(아+|어+|음+|응+|맞아|그래|좋아|그랬지|그치|와|흐+|oh+|ah+|mm+|yeah|yes|right)[.!?\s…]*$/i;

function getLastHangulBatchim(text: string): number {
  const clean = text.replace(/[\s.?!,~"'()[\]·…]+$/g, '');
  if (!clean) return -1;
  const code = clean.charCodeAt(clean.length - 1);
  if (code < 0xac00 || code > 0xd7a3) return -1;
  return (code - 0xac00) % 28;
}

function withKoCopula(text: string): string {
  const clean = text.trim().replace(/[.?!…]+$/g, '');
  if (!clean) return '';
  if (/[요다]$/.test(clean)) return `${clean}.`;
  const batchim = getLastHangulBatchim(clean);
  if (batchim === -1) return `${clean}.`;
  return batchim > 0 ? `${clean}이에요.` : `${clean}예요.`;
}

function buildStorylineFallback(params: {
  orb: MemoryOrb;
  prevOrb: MemoryOrb | null;
  index: number;
  total: number;
  locale: 'ko' | 'en';
}): string {
  const { orb, prevOrb, index, total, locale } = params;
  const isFirst = index === 0;
  const isLast = index === total - 1;
  const title = orb.title.trim();
  const period = (orb.periodLabel || '').replace(/\s*·\s*/g, ', ').trim();
  const summaryRaw = (orb.summary || '').trim();
  const includeSummary =
    orb.valence === 'good' &&
    summaryRaw.length > 0 &&
    summaryRaw.length <= 68 &&
    summaryRaw !== title;

  const smellOrAirCue =
    orb.valence === 'good'
      ? orb.cues.find((c) => c.category === 'smell')?.label ||
        orb.cues.find((c) => c.category === 'weather' || c.category === 'touch')?.label ||
        ''
      : '';

  if (locale === 'en') {
    const header = period ? `${period}, ${title}` : title;
    const summaryPart = includeSummary ? ` ${summaryRaw.replace(/\.$/, '')}.` : '';
    const breathAnchor = smellOrAirCue
      ? ` Take a slow breath in, letting that ${smellOrAirCue} linger around you.`
      : '';
    if (isFirst && orb.valence === 'pain') {
      return `First, we pass gently through what stayed closest—${header}. We will only stay here briefly.`;
    }
    if (prevOrb?.valence === 'pain' && orb.valence === 'good') {
      const tail = isLast ? ' Let yourself linger for a moment in the warmth of that day.' : '';
      return `As that heavy moment fades behind us, a warmer day opens ahead—${header}.${summaryPart}${breathAnchor}${tail}`;
    }
    if (isLast && orb.valence === 'good' && !isFirst) {
      return `And resting quietly beneath all that time is ${header}.${summaryPart}${breathAnchor} Linger for a moment in the warmth of that day.`;
    }
    if (isFirst) {
      return `We begin with ${header}.${summaryPart}${breathAnchor}`;
    }
    return `Leaving that moment softly behind, the story turns toward ${header}.${summaryPart}${breathAnchor}`;
  }

  // Korean natural emotional storyline (no forced "same sound" clichés)
  const header = period ? `${period}, ${title}` : title;
  const summaryPart = includeSummary ? ` ${withKoCopula(summaryRaw)}` : '';
  const breathAnchorKo = smellOrAirCue
    ? ` 천천히 숨을 들이마시며 그때의 ${smellOrAirCue} 느낌에 잠시 머물러 보세요.`
    : '';

  if (isFirst && orb.valence === 'pain') {
    return `먼저, 가장 가까이 남아 있던 시간부터 천천히 지나갈게요. ${withKoCopula(header)} 여기엔 오래 머물지 않고 잠시만 스쳐 지나갈게요.`;
  }

  if (prevOrb?.valence === 'pain' && orb.valence === 'good') {
    const tail = isLast ? ' 좋았던 그때의 온도에 잠시 머물러 보세요.' : '';
    return `무거웠던 시간이 서서히 멀어지고, 그 너머에 남아 있던 따뜻한 날이 다가와요. ${withKoCopula(header)}${summaryPart}${breathAnchorKo}${tail}`;
  }

  if (isLast && orb.valence === 'good' && !isFirst) {
    return `그리고 그 시간들의 끝에는 아직도 온기가 남아 있는 순간이 있어요. ${withKoCopula(header)}${summaryPart}${breathAnchorKo} 좋았던 그때의 온도에 천천히 머물러 보세요.`;
  }

  if (isFirst) {
    const tail = isLast ? ' 그때의 온도에 천천히 머물러 보세요.' : '';
    return `먼저, ${withKoCopula(header)}${summaryPart}${breathAnchorKo}${tail}`;
  }

  return `그날의 여운을 지나, 또 다른 온기가 남아 있는 시간으로 이어져요. ${withKoCopula(header)}${summaryPart}${breathAnchorKo}`;
}

async function fetchJourneyStoryline(
  queue: MemoryOrb[],
  locale: 'ko' | 'en'
): Promise<string[] | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 3400);
    const res = await fetch('/api/journey-script', {
      method: 'POST',
      headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
      signal: ctrl.signal,
      body: JSON.stringify({
        locale,
        orbs: queue.map((o) => ({
          title: o.title,
          periodLabel: o.periodLabel,
          valence: o.valence,
          summary: o.summary,
          cues: o.cues.map((c) => ({ label: c.label, category: c.category })),
        })),
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { narrations?: string[] };
    if (Array.isArray(data.narrations) && data.narrations.length === queue.length) {
      return data.narrations;
    }
    return null;
  } catch {
    return null;
  }
}

export const JourneyStage: React.FC<JourneyStageProps> = ({
  orbs,
  config,
  isPaused,
  onRest,
  onResume,
  onQuit,
  onComplete,
}) => {
  const { t, locale } = useI18n();

  // Reverse chronological order: most recent (pain) -> earliest (good)
  const reverseQueue = React.useMemo(() => {
    return [...orbs].sort((a, b) => {
      // Put recent pain memories first, then walk backward chronologically to earliest good memories
      if (a.orderIndex !== b.orderIndex) return b.orderIndex - a.orderIndex;
      if (a.valence !== b.valence) return a.valence === 'pain' ? -1 : 1;
      return 0;
    });
  }, [orbs]);

  const [phase, setPhase] = useState<'intro' | 'memory' | 'silence' | 'room-return'>('intro');
  const [activeIndex, setActiveIndex] = useState(0);
  const [caption, setCaption] = useState('');
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [lightTransitionType, setLightTransitionType] = useState<LightTransitionType>('mist-dissolve');
  const [lightTransitionKey, setLightTransitionKey] = useState<string>('intro');
  const [pulseBoost, setPulseBoost] = useState(0);

  const cancelledRef = useRef(false);
  const pausedRef = useRef(isPaused);
  const confirmOpenRef = useRef(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<unknown>(null);
  const completedRef = useRef(false);

  pausedRef.current = isPaused;
  confirmOpenRef.current = confirmStopOpen;

  const activeOrb = phase === 'memory' ? reverseQueue[activeIndex] || null : null;
  const lightSpec = buildLightSceneSpec(activeOrb, phase, config);

  // Visual micro-pulse listener for haptic visual-pulse mode
  useEffect(() => {
    return hapticEngine.onVisualPulse((strength) => {
      setPulseBoost(strength * 0.35);
      window.setTimeout(() => setPulseBoost(0), 420);
    });
  }, []);

  // Enter Fullscreen API on mount & exit gracefully on unmount
  useEffect(() => {
    let active = true;
    let enteredFullscreen = false;
    const fsTimer = window.setTimeout(() => {
      if (!active) return;
      const el = stageRef.current || document.documentElement;
      if (el.requestFullscreen && !document.fullscreenElement) {
        el.requestFullscreen()
          .then(() => {
            if (active) enteredFullscreen = true;
          })
          .catch(() => {});
      } else if (document.fullscreenElement) {
        enteredFullscreen = true;
      }
    }, 80);

    const onFullscreenChange = () => {
      if (document.fullscreenElement) {
        enteredFullscreen = true;
        return;
      }
      // User pressed Esc to exit fullscreen during active journey -> ask "정말 멈출까요?"
      if (enteredFullscreen && active && !cancelledRef.current && !completedRef.current && !confirmOpenRef.current) {
        triggerStopPrompt();
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !cancelledRef.current && !completedRef.current) {
        e.preventDefault();
        triggerStopPrompt();
      }
    };

    document.addEventListener('fullscreenchange', onFullscreenChange);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      active = false;
      clearTimeout(fsTimer);
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
      if (enteredFullscreen && document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Voice safety listener ("멈춰"/"그만" -> ask stop; ignore reactions like "아…", "맞아")
  useEffect(() => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) return;

    let active = true;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let rec: any = null;

    // Slight defer prevents React StrictMode double-mount from opening/closing mic SpeechRecognition at t=0ms
    const startTimer = window.setTimeout(() => {
      if (!active) return;
      rec = new SpeechRec();
      rec.lang = locale === 'ko' ? 'ko-KR' : 'en-US';
      rec.continuous = true;
      rec.interimResults = true;

      rec.onresult = (event: { resultIndex: number; results: ArrayLike<{ 0: { transcript: string } }> }) => {
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const transcript = event.results[i][0].transcript.trim();
          if (!transcript) continue;
          // Explicitly ignore soft reactions
          if (REACTION_ONLY.test(transcript)) continue;
          if (STOP_KEYWORDS.test(transcript) && !confirmOpenRef.current && !completedRef.current) {
            triggerStopPrompt();
          }
        }
      };

      rec.onend = () => {
        if (active && !cancelledRef.current && !completedRef.current) {
          try {
            rec.start();
          } catch {}
        }
      };

      recognitionRef.current = rec;
      try {
        rec.start();
      } catch {}
    }, 240);

    return () => {
      active = false;
      clearTimeout(startTimer);
      if (rec) {
        try {
          rec.onend = null;
          rec.stop();
        } catch {}
      }
      recognitionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

  // World-Locked Spatial Audio: track device orientation + allow Left/Right arrow head-turn testing on desktop
  useEffect(() => {
    if (!config.soundscape.spatialEnabled) return;
    soundscapeEngine.setHeadOrientation(0, 0);
    soundscapeEngine.startDeviceOrientationTracking();

    const onHeadKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') {
        const cur = soundscapeEngine.getHeadOrientation();
        soundscapeEngine.setHeadOrientation(Math.max(-135, cur.yawDeg - 15), cur.pitchDeg);
      } else if (e.key === 'ArrowRight') {
        const cur = soundscapeEngine.getHeadOrientation();
        soundscapeEngine.setHeadOrientation(Math.min(135, cur.yawDeg + 15), cur.pitchDeg);
      } else if (e.key === 'ArrowUp') {
        soundscapeEngine.setHeadOrientation(0, 0);
      }
    };
    window.addEventListener('keydown', onHeadKey);
    return () => {
      window.removeEventListener('keydown', onHeadKey);
      soundscapeEngine.stopDeviceOrientationTracking();
      soundscapeEngine.setHeadOrientation(0, 0);
      soundscapeEngine.resetAtmosphereFilter(0.8);
    };
  }, [config.soundscape.spatialEnabled]);

  const waitWhilePaused = async (ms: number) => {
    let remaining = ms;
    while (remaining > 0) {
      if (cancelledRef.current) return false;
      if (!pausedRef.current && !confirmOpenRef.current) {
        const slice = Math.min(200, remaining);
        await new Promise((r) => setTimeout(r, slice));
        remaining -= slice;
      } else {
        await new Promise((r) => setTimeout(r, 200));
      }
    }
    return !cancelledRef.current;
  };

  const triggerStopPrompt = () => {
    if (confirmOpenRef.current || completedRef.current) return;
    setConfirmStopOpen(true);
    soundscapeEngine.dimAll(0.18, 1.0);
    narrationEngine.speak(t.safety.stopAskTitle, config, locale).catch(() => {});
  };

  const handleContinueAfterPrompt = () => {
    setConfirmStopOpen(false);
    soundscapeEngine.restoreAll(1.4);
    if (!document.fullscreenElement && stageRef.current?.requestFullscreen) {
      stageRef.current.requestFullscreen().catch(() => {});
    }
  };

  const handleConfirmStop = async () => {
    if (isStopping) return;
    cancelledRef.current = true;
    setConfirmStopOpen(false);
    setIsStopping(true);
    await Promise.all([
      narrationEngine.fadeOutAndStop(1000),
      soundscapeEngine.fadeOutAllAndStop(1.5),
    ]);
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    onQuit(true);
  };

  // Main Stage 3 Reverse-Playback Director
  useEffect(() => {
    let disposed = false;
    let started = false;
    const isAborted = () => disposed || cancelledRef.current;

    const waitSafe = async (ms: number) => {
      let remaining = ms;
      while (remaining > 0) {
        if (isAborted()) return false;
        if (!pausedRef.current && !confirmOpenRef.current) {
          const slice = Math.min(200, remaining);
          await new Promise((r) => setTimeout(r, slice));
          remaining -= slice;
        } else {
          await new Promise((r) => setTimeout(r, 200));
        }
      }
      return !isAborted();
    };

    const run = async () => {
      started = true;
      cancelledRef.current = false;
      completedRef.current = false;

      await soundscapeEngine.init(false);
      if (isAborted()) return;
      // Stage 3 Layer 1: Optional BGM score (OFF by default — controlled in Modality Lab)
      if (config.soundscape.bgmEnabled) {
        await soundscapeEngine.startJourneyScore('intro', 2.4, config.soundscape.bgmVolume ?? 0.75);
        if (isAborted()) return;
      }

      // Stage 3 Layer 3: Narration helper respecting Modality Lab narrationEnabled + narrationVolume
      const speakJourneyLine = async (line: string) => {
        if (config.soundscape.narrationEnabled === false) {
          await waitSafe(1700);
          return;
        }
        const scaledConfig: ModalityConfig = {
          ...config,
          narration: {
            ...config.narration,
            volume: Math.max(0, Math.min(1, config.narration.volume * (config.soundscape.narrationVolume ?? 1.0))),
          },
        };
        await narrationEngine.speak(line, scaledConfig, locale);
      };

      // 1. Intro: "천천히 눈을 감아 주세요" while crafting the cohesive storyline script in the background
      const storylinePromise =
        config.llm.provider !== 'demo-local'
          ? fetchJourneyStoryline(reverseQueue, locale)
          : Promise.resolve(null);

      setPhase('intro');
      setCaption(t.journey.closeEyesGuide);
      hapticEngine.trigger('slow-breath', config);
      soundscapeEngine.duckJourneyScore(true);
      await speakJourneyLine(t.journey.closeEyesGuide);
      if (isAborted()) return;
      soundscapeEngine.duckJourneyScore(false);
      if (!(await waitSafe(2200))) return;
      setCaption('');

      const aiStoryline = await storylinePromise;
      if (isAborted()) return;

      // 2. Walk backward through memories along one cohesive emotional storyline
      for (let i = 0; i < reverseQueue.length; i++) {
        if (isAborted()) return;
        const orb = reverseQueue[i];
        const prevOrb = i > 0 ? reverseQueue[i - 1] : null;
        const nextOrb = i + 1 < reverseQueue.length ? reverseQueue[i + 1] : null;
        const atmo = translateOrbSensoryAtmosphere(orb);

        const incomingBridge = prevOrb ? findCommonSensoryBridge(prevOrb, orb) : null;

        setLightTransitionType(
          resolveSceneTransitionType({
            prevOrb,
            nextOrb: orb,
            phase: 'memory',
            hasBridge: Boolean(incomingBridge),
          })
        );
        setLightTransitionKey(`memory_${orb.id}_${i}`);
        setActiveIndex(i);
        setPhase('memory');

        // Synchronized Filter-to-Light Morphing (Spence, 2011):
        // Open/close master acoustic warmth & high-shelf airiness in exact lockstep with closed-eye light transition
        const sceneFadeSec = orb.valence === 'pain' ? 2.4 : 3.4;
        soundscapeEngine.setAtmosphereFilter(atmo.filterWarmthHz, atmo.airShelfDb, sceneFadeSec);
        if (atmo.olfactoryCue || orb.cues.some((c) => c.category === 'light' || c.category === 'weather')) {
          soundscapeEngine.previewCrossmodalTone(atmo, 3.0).catch(() => {});
        }

        const sceneNarration =
          (aiStoryline && aiStoryline[i]?.trim()) ||
          buildStorylineFallback({
            orb,
            prevOrb,
            index: i,
            total: reverseQueue.length,
            locale,
          });
        setCaption(sceneNarration);

        // Open pre-entered channels & smoothly swell ambient soundscape + emotional score concurrently beneath voice narration
        if (prevOrb && !incomingBridge) {
          soundscapeEngine.openPreEnteredChannels(orb);
        }
        soundscapeEngine.duckJourneyScore(true);
        await Promise.all([
          soundscapeEngine.transitionToOrb(orb, config, {
            bridgeKey: incomingBridge?.bridgeKey,
            fadeSec: orb.valence === 'pain' ? 2.4 : 3.4,
          }),
          speakJourneyLine(sceneNarration),
        ]);
        if (isAborted()) return;
        soundscapeEngine.duckJourneyScore(false);

        if (atmo.hapticFlavor !== 'none') {
          hapticEngine.trigger(atmo.hapticFlavor, config);
        }

        if (!(await waitSafe(1600))) return;
        setCaption('');

        const totalSec =
          orb.valence === 'pain'
            ? config.soundscape.painSceneDurationSec
            : config.soundscape.goodSceneDurationSec;

        const jCutSec = Math.min(config.soundscape.jCutOverlapSec, totalSec * 0.35);
        const silenceMidSec = orb.valence === 'good' ? Math.min(config.soundscape.silenceGapSec, totalSec * 0.18) : 0;

        // First portion of memory
        const firstHalfMs = Math.max(2500, (totalSec - jCutSec - silenceMidSec) * 500);
        if (!(await waitSafe(firstHalfMs))) return;

        // Intentional quiet breath dip inside good memories
        if (silenceMidSec > 0) {
          soundscapeEngine.dimAll(0.18, 1.8);
          if (!(await waitSafe(silenceMidSec * 1000))) return;
          soundscapeEngine.restoreAll(2.2);
          if (atmo.hapticFlavor !== 'none') {
            hapticEngine.trigger(atmo.hapticFlavor, config);
          }
        }

        // Second portion before J-cut
        if (!(await waitSafe(firstHalfMs))) return;

        // Prepare smooth sonic transition to the next chapter in the storyline
        if (nextOrb) {
          const outgoingBridge = findCommonSensoryBridge(orb, nextOrb);
          if (!outgoingBridge) {
            // Subtle J-cut: next memory's atmosphere drifts in softly from afar
            hapticEngine.trigger('transition', config);
            await soundscapeEngine.transitionToOrb(nextOrb, config, {
              isJCutPreEntry: true,
              fadeSec: jCutSec,
            });
            if (!(await waitSafe(jCutSec * 1000))) return;
          } else {
            hapticEngine.trigger('transition', config);
            if (!(await waitSafe(1600))) return;
          }
        }
      }

      // 3. Ending: layers disappear one by one -> silence -> live room mic fade-in -> "천천히 눈을 떠도 괜찮아요"
      if (isAborted()) return;
      setCaption(t.journey.fadingOut);
      await soundscapeEngine.fadeOutLayersSequentially(1.7);
      if (isAborted()) return;
      setCaption('');

      setLightTransitionType('mist-dissolve');
      setLightTransitionKey('silence');
      setPhase('silence');
      if (!(await waitSafe(Math.max(2000, config.soundscape.silenceGapSec * 1000)))) return;

      setLightTransitionType('room-open');
      setLightTransitionKey('room-return');
      setPhase('room-return');
      setCaption(t.journey.roomFadeIn);
      await soundscapeEngine.fadeInRoomAmbience(config, 2.8);
      if (isAborted()) return;
      hapticEngine.trigger('slow-breath', config);
      if (!(await waitSafe(2600))) return;

      setCaption(t.journey.openEyesGuide);
      await narrationEngine.speak(t.journey.openEyesGuide, config, locale);
      if (!(await waitSafe(2400))) return;

      soundscapeEngine.stopRoomAmbience(1.6);
      completedRef.current = true;
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      onComplete();
    };

    // Defer 60ms so React 18 StrictMode's synthetic mount-unmount cycle NEVER starts double TTS/BGM or triggers stray fadeOutAllAndStop!
    const startTimer = window.setTimeout(() => {
      if (!disposed) run();
    }, 60);

    return () => {
      disposed = true;
      clearTimeout(startTimer);
      if (started) {
        cancelledRef.current = true;
        narrationEngine.stop();
        soundscapeEngine.fadeOutAllAndStop(0.8);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={stageRef}
      className="journey-stage"
      style={{ background: '#090908' }}
    >
      {/* Full-bleed 60fps Closed-Eye Ganzfeld + Komorebi Drift + Sound-Coupled Light Engine */}
      <ClosedEyeLightCanvas
        spec={lightSpec}
        transitionType={lightTransitionType}
        transitionKey={lightTransitionKey}
        pulseBoost={pulseBoost}
        paused={isPaused || confirmStopOpen}
      />

      {/* Subtle film grain for organic light feel */}
      <div className="grain-layer" style={{ zIndex: 122, opacity: config.visual.grainOpacity * 0.55 }} />

      {/* Always-visible minimal safety controls in top right */}
      <div
        style={{
          position: 'fixed',
          top: '22px',
          right: '28px',
          zIndex: 140,
          display: 'flex',
          gap: '8px',
          opacity: 0.85,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="glass-pill subtle"
          style={
            phase === 'room-return'
              ? undefined
              : {
                  background: 'rgba(20, 22, 24, 0.36)',
                  borderColor: 'rgba(255, 255, 255, 0.22)',
                  color: 'rgba(255, 255, 255, 0.9)',
                }
          }
          onClick={onRest}
        >
          <Pause size={12} />
          {t.safety.rest}
        </button>
        <button
          type="button"
          className="glass-pill subtle"
          style={
            phase === 'room-return'
              ? undefined
              : {
                  background: 'rgba(20, 22, 24, 0.36)',
                  borderColor: 'rgba(255, 255, 255, 0.22)',
                  color: 'rgba(255, 255, 255, 0.9)',
                }
          }
          onClick={handleConfirmStop}
        >
          <Square size={11} />
          {t.safety.quit}
        </button>
      </div>

      {/* Center pure atmospheric light field & minimal poetic voice subtitle */}
      <div
        style={{
          position: 'relative',
          zIndex: 125,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '16px',
          pointerEvents: 'none',
          padding: '0 48px',
          maxWidth: '820px',
          textAlign: 'center',
        }}
      >
        <div
          className="serif-italic"
          style={{
            fontSize: 'clamp(24px, 2.8vw, 34px)',
            lineHeight: 1.5,
            minHeight: '46px',
            wordBreak: 'keep-all',
            color: phase === 'room-return' ? '#2a2a2c' : '#fffdf8',
            textShadow:
              phase === 'room-return'
                ? 'none'
                : '0 2px 26px rgba(24, 14, 6, 0.42), 0 1px 10px rgba(0, 0, 0, 0.28)',
            transition: 'color 1.5s ease',
          }}
        >
          {caption}
        </div>

        {phase === 'intro' && (
          <div
            className="fade-in-blur"
            style={{
              fontSize: '12.5px',
              letterSpacing: '0.02em',
              color: 'rgba(255, 244, 224, 0.74)',
              textShadow: '0 1px 12px rgba(0, 0, 0, 0.35)',
            }}
          >
            {locale === 'ko'
              ? '화면 밝기를 높여 두시면 눈을 감고도 빛의 온도가 더 잘 느껴져요'
              : 'Raise your screen brightness to feel the warmth of the light through closed eyes'}
          </div>
        )}
      </div>

      {/* Bottom Whisper Hint */}
      <div
        style={{
          position: 'fixed',
          bottom: '28px',
          left: 0,
          right: 0,
          textAlign: 'center',
          fontSize: '11.5px',
          color: phase === 'room-return' ? 'rgba(42,42,44,0.55)' : 'rgba(255,255,255,0.52)',
          zIndex: 130,
          pointerEvents: 'none',
        }}
      >
        {t.safety.escHint}
      </div>

      {/* In-Fullscreen Rest Overlay ("쉬기") so it stays visible above Browser Fullscreen Top Layer */}
      {isPaused && !isStopping && (
        <div
          className="rest-overlay"
          style={{ zIndex: 240 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="serif-italic" style={{ fontSize: '34px', lineHeight: 1.3 }}>
            {t.safety.restTitle}
          </div>
          <div style={{ fontSize: '15px', color: 'var(--ink-soft)' }}>{t.safety.restSub}</div>
          <button
            type="button"
            className="glass-pill primary"
            onClick={onResume}
            style={{ padding: '12px 28px' }}
          >
            {t.safety.resume}
          </button>
        </div>
      )}

      {/* Immediate Smooth Fade-Out Feedback ("그만하기") inside Fullscreen Top Layer */}
      {isStopping && (
        <div
          className="quit-fade-overlay"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="serif-italic" style={{ fontSize: '26px', lineHeight: 1.55, whiteSpace: 'pre-line' }}>
            {t.safety.quitFadeMsg}
          </div>
        </div>
      )}

      {/* Gentle Stop Confirmation Modal ("정말 멈출까요?") */}
      {confirmStopOpen && (
        <div
          className="rest-overlay"
          style={{ zIndex: 160 }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className="glass-panel stop-confirm-card"
            style={{
              borderRadius: '28px',
              padding: '32px 40px',
              maxWidth: '420px',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '16px',
            }}
          >
            <h3 className="serif-italic" style={{ margin: 0, fontSize: '28px', color: 'var(--ink)' }}>
              {t.safety.stopAskTitle}
            </h3>
            <p style={{ margin: 0, fontSize: '13.5px', color: 'var(--ink-soft)', lineHeight: 1.6 }}>
              {t.safety.stopAskSub}
            </p>
            <div style={{ display: 'flex', gap: '12px', marginTop: '10px' }}>
              <button type="button" className="glass-pill primary" onClick={handleContinueAfterPrompt}>
                {t.safety.stopContinue}
              </button>
              <button type="button" className="glass-pill danger" onClick={handleConfirmStop}>
                {t.safety.stopConfirm}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
