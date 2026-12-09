import React, { useEffect, useRef, useState } from 'react';
import { Pause, Square } from 'lucide-react';
import { useI18n } from '../i18n';
import type { MemoryOrb } from '../types/memory';
import type { ModalityConfig } from '../modalities/config';
import { buildLightSceneSpec } from '../modalities/light';
import { findCommonSensoryBridge, translateOrbSensoryAtmosphere } from '../modalities/sensoryTranslation';
import { soundscapeEngine } from '../modalities/soundscape';
import { narrationEngine } from '../modalities/narration';
import { hapticEngine } from '../modalities/haptic';

interface JourneyStageProps {
  orbs: MemoryOrb[];
  config: ModalityConfig;
  isPaused: boolean;
  onRest: () => void;
  onQuit: () => void;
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

function withKoDirectionRo(text: string): string {
  const clean = text.trim().replace(/[.?!…]+$/g, '');
  if (!clean) return '';
  const batchim = getLastHangulBatchim(clean);
  // No batchim (0) or rieul batchim (8) takes "로"; all other batchims take "으로"
  if (batchim <= 0 || batchim === 8) return `${clean}로`;
  return `${clean}으로`;
}

function buildSceneNarration(params: {
  orb: MemoryOrb;
  index: number;
  total: number;
  hasBridge: boolean;
  locale: 'ko' | 'en';
}): string {
  const { orb, index, total, hasBridge, locale } = params;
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

  if (locale === 'en') {
    const header = period ? `${period}, ${title}` : title;
    const summaryPart = includeSummary ? ` ${summaryRaw.replace(/\.$/, '')}.` : '';
    if (isFirst && orb.valence === 'pain') {
      return `First, ${header}. We will only pass through briefly.`;
    }
    if (hasBridge) {
      const tail = isLast && orb.valence === 'good' ? ' Linger for a moment in the warmth of that day.' : '';
      return `Following the same sound back to ${header}.${summaryPart}${tail}`;
    }
    if (isLast && orb.valence === 'good') {
      return `${isFirst ? 'First, ' : 'Moving further back to '}${header}.${summaryPart} Linger for a moment in the warmth of that day.`;
    }
    return `${isFirst ? 'First, ' : 'Stepping earlier in time to '}${header}.${summaryPart}`;
  }

  // Korean calm editorial narration
  const header = period ? `${period}, ${title}` : title;
  const summaryPart = includeSummary ? ` ${withKoCopula(summaryRaw)}` : '';

  if (isFirst && orb.valence === 'pain') {
    return `먼저, ${withKoCopula(header)} 잠시만 스쳐 지나갈게요.`;
  }

  if (hasBridge) {
    const tail = isLast && orb.valence === 'good' ? ' 좋았던 그때의 온도에 잠시 머물러 보세요.' : '';
    return `같은 소리를 따라, ${withKoDirectionRo(header)} 거슬러 가요.${summaryPart}${tail}`;
  }

  if (isLast && orb.valence === 'good') {
    const lead = isFirst ? '먼저, ' : '조금 더 앞선 시간, ';
    return `${lead}${withKoCopula(header)}${summaryPart} 좋았던 그때의 온도에 잠시 머물러 보세요.`;
  }

  if (isFirst) {
    return `먼저, ${withKoCopula(header)}${summaryPart}`;
  }

  return `조금 더 앞선 시간으로 옮겨가요. ${withKoCopula(header)}${summaryPart}`;
}

export const JourneyStage: React.FC<JourneyStageProps> = ({
  orbs,
  config,
  isPaused,
  onRest,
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
  const [transitionHint, setTransitionHint] = useState('');
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const [breathOpacity, setBreathOpacity] = useState(0.25);
  const [pulseBoost, setPulseBoost] = useState(0);
  const [fsNotice, setFsNotice] = useState(false);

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
    const el = stageRef.current || document.documentElement;
    if (el.requestFullscreen && !document.fullscreenElement) {
      el.requestFullscreen().catch(() => {
        setFsNotice(true);
      });
    }

    const onFullscreenChange = () => {
      // User pressed Esc to exit fullscreen during active journey -> ask "정말 멈출까요?"
      if (!document.fullscreenElement && !cancelledRef.current && !completedRef.current && !confirmOpenRef.current) {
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
      document.removeEventListener('fullscreenchange', onFullscreenChange);
      window.removeEventListener('keydown', onKeyDown);
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Continuous closed-eye breathing luminance animation
  useEffect(() => {
    let raf = 0;
    const t0 = performance.now();
    const tick = (now: number) => {
      const elapsedSec = (now - t0) / 1000;
      const cycle = Math.max(3, lightSpec.breathCycleSec);
      const wave = (Math.sin((elapsedSec * Math.PI * 2) / cycle - Math.PI / 2) + 1) / 2;
      const val = lightSpec.minOpacity + (lightSpec.maxOpacity - lightSpec.minOpacity) * wave;
      setBreathOpacity(Math.min(1, val + pulseBoost));
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [lightSpec.minOpacity, lightSpec.maxOpacity, lightSpec.breathCycleSec, pulseBoost]);

  // Voice safety listener ("멈춰"/"그만" -> ask stop; ignore reactions like "아…", "맞아")
  useEffect(() => {
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (!SpeechRec) return;

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const rec: any = new SpeechRec();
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
      if (!cancelledRef.current && !completedRef.current) {
        try {
          rec.start();
        } catch {}
      }
    };

    recognitionRef.current = rec;
    try {
      rec.start();
    } catch {}

    return () => {
      try {
        rec.onend = null;
        rec.stop();
      } catch {}
      recognitionRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locale]);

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
    cancelledRef.current = true;
    setConfirmStopOpen(false);
    await narrationEngine.fadeOutAndStop(800);
    await soundscapeEngine.fadeOutAllAndStop(1.5);
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    onQuit();
  };

  // Main Stage 3 Reverse-Playback Director
  useEffect(() => {
    cancelledRef.current = false;
    completedRef.current = false;

    const run = async () => {
      await soundscapeEngine.init(false);

      // 1. Intro: "천천히 눈을 감아 주세요"
      setPhase('intro');
      setCaption(t.journey.closeEyesGuide);
      hapticEngine.trigger('slow-breath', config);
      await narrationEngine.speak(t.journey.closeEyesGuide, config, locale);
      if (!(await waitWhilePaused(2200))) return;
      setCaption('');

      // 2. Walk backward through memories: recent pain (short, dim) -> earliest good (long, warm)
      for (let i = 0; i < reverseQueue.length; i++) {
        if (cancelledRef.current) return;
        const orb = reverseQueue[i];
        const prevOrb = i > 0 ? reverseQueue[i - 1] : null;
        const nextOrb = i + 1 < reverseQueue.length ? reverseQueue[i + 1] : null;
        const atmo = translateOrbSensoryAtmosphere(orb);

        const incomingBridge = prevOrb ? findCommonSensoryBridge(prevOrb, orb) : null;

        setActiveIndex(i);
        setPhase('memory');

        if (incomingBridge) {
          setTransitionHint(`${t.journey.commonSenseTag}: ${incomingBridge.fromCue.label}`);
        }

        const sceneNarration = buildSceneNarration({
          orb,
          index: i,
          total: reverseQueue.length,
          hasBridge: Boolean(incomingBridge),
          locale,
        });
        setCaption(sceneNarration);

        // Open pre-entered channels & smoothly swell ambient soundscape concurrently beneath the scene voice narration
        if (prevOrb && !incomingBridge) {
          soundscapeEngine.openPreEnteredChannels(orb);
        }
        await Promise.all([
          soundscapeEngine.transitionToOrb(orb, config, {
            bridgeKey: incomingBridge?.bridgeKey,
            fadeSec: orb.valence === 'pain' ? 2.4 : 3.4,
          }),
          narrationEngine.speak(sceneNarration, config, locale),
        ]);

        if (atmo.hapticFlavor !== 'none') {
          hapticEngine.trigger(atmo.hapticFlavor, config);
        }

        if (!(await waitWhilePaused(1600))) return;
        setCaption('');

        const totalSec =
          orb.valence === 'pain'
            ? config.soundscape.painSceneDurationSec
            : config.soundscape.goodSceneDurationSec;

        const jCutSec = Math.min(config.soundscape.jCutOverlapSec, totalSec * 0.35);
        const silenceMidSec = orb.valence === 'good' ? Math.min(config.soundscape.silenceGapSec, totalSec * 0.18) : 0;

        // First portion of memory
        const firstHalfMs = Math.max(2500, (totalSec - jCutSec - silenceMidSec) * 500);
        if (!(await waitWhilePaused(firstHalfMs))) return;

        // Intentional quiet breath dip inside good memories
        if (silenceMidSec > 0) {
          soundscapeEngine.dimAll(0.18, 1.8);
          if (!(await waitWhilePaused(silenceMidSec * 1000))) return;
          soundscapeEngine.restoreAll(2.2);
          if (atmo.hapticFlavor !== 'none') {
            hapticEngine.trigger(atmo.hapticFlavor, config);
          }
        }

        // Second portion before J-cut
        if (!(await waitWhilePaused(firstHalfMs))) return;

        // Prepare transition to next (earlier) orb
        if (nextOrb) {
          const outgoingBridge = findCommonSensoryBridge(orb, nextOrb);
          if (!outgoingBridge) {
            // J-cut: next memory's sound enters quietly from afar & muffled while current scene starts muffling
            setTransitionHint(t.journey.jCutTag);
            hapticEngine.trigger('transition', config);
            await soundscapeEngine.transitionToOrb(nextOrb, config, {
              isJCutPreEntry: true,
              fadeSec: jCutSec,
            });
            if (!(await waitWhilePaused(jCutSec * 1000))) return;
          } else {
            // Common-sense bridge: gentle pause before surrounding sounds shift
            setTransitionHint(`${t.journey.commonSenseTag}: ${outgoingBridge.fromCue.label}`);
            hapticEngine.trigger('transition', config);
            if (!(await waitWhilePaused(1800))) return;
          }
          setTransitionHint('');
        }
      }

      // 3. Ending: layers disappear one by one -> silence -> live room mic fade-in -> "천천히 눈을 떠도 괜찮아요"
      if (cancelledRef.current) return;
      setCaption(t.journey.fadingOut);
      await soundscapeEngine.fadeOutLayersSequentially(1.7);
      setCaption('');

      setPhase('silence');
      if (!(await waitWhilePaused(Math.max(2000, config.soundscape.silenceGapSec * 1000)))) return;

      setPhase('room-return');
      setCaption(t.journey.roomFadeIn);
      await soundscapeEngine.fadeInRoomAmbience(config, 2.8);
      hapticEngine.trigger('slow-breath', config);
      if (!(await waitWhilePaused(2600))) return;

      setCaption(t.journey.openEyesGuide);
      await narrationEngine.speak(t.journey.openEyesGuide, config, locale);
      if (!(await waitWhilePaused(2400))) return;

      soundscapeEngine.stopRoomAmbience(1.6);
      completedRef.current = true;
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      onComplete();
    };

    run();

    return () => {
      cancelledRef.current = true;
      narrationEngine.stop();
      soundscapeEngine.fadeOutAllAndStop(0.8);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div
      ref={stageRef}
      className="journey-stage"
      style={{ background: lightSpec.backgroundCss }}
    >
      {/* Closed-eye breathing light wash filling 100% of the laptop display */}
      <div
        className="journey-breath-glow"
        style={{
          background: lightSpec.breathGlowCss,
          opacity: breathOpacity,
        }}
      />

      {/* Subtle film grain for organic light feel */}
      <div className="grain-layer" style={{ opacity: config.visual.grainOpacity * 0.7 }} />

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

      {/* Subtle top-left status (barely noticeable if peeking) */}
      <div
        style={{
          position: 'fixed',
          top: '26px',
          left: '32px',
          zIndex: 130,
          fontSize: '12px',
          color: phase === 'room-return' ? 'rgba(42,42,44,0.68)' : 'rgba(255,255,255,0.62)',
          display: 'flex',
          flexDirection: 'column',
          gap: '4px',
        }}
      >
        <div>
          {phase === 'room-return'
            ? t.journey.phaseLabelRoom
            : phase === 'silence'
            ? t.journey.phaseLabelSilence
            : activeOrb?.valence === 'pain'
            ? t.journey.phaseLabelPain
            : activeOrb
            ? t.journey.phaseLabelGood
            : t.stages.journey}
        </div>
        {transitionHint && <div style={{ fontSize: '11px', opacity: 0.78 }}>{transitionHint}</div>}
      </div>

      {/* Center soft luminous orb & minimal poetic voice subtitle */}
      <div
        style={{
          position: 'relative',
          zIndex: 125,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '34px',
          pointerEvents: 'none',
          padding: '0 40px',
          textAlign: 'center',
        }}
      >
        <div
          style={{
            width: '320px',
            height: '140px',
            filter: 'url(#motion-blur-strong)',
            background:
              activeOrb?.valence === 'pain'
                ? 'linear-gradient(90deg, transparent, rgba(164, 184, 194, 0.52) 50%, transparent)'
                : 'linear-gradient(90deg, transparent, rgba(235, 198, 146, 0.85) 50%, transparent)',
            animation: 'pulseOrb 7.5s ease-in-out infinite',
            transition: 'all 2.2s ease',
            opacity: phase === 'silence' ? 0.24 : 0.86,
          }}
        />

        <div
          className="serif-italic"
          style={{
            fontSize: 'clamp(24px, 2.8vw, 34px)',
            minHeight: '46px',
            color: phase === 'room-return' ? '#2a2a2c' : '#ffffff',
            textShadow: phase === 'room-return' ? 'none' : '0 2px 24px rgba(0,0,0,0.22)',
            transition: 'color 1.5s ease',
          }}
        >
          {caption}
        </div>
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
        {fsNotice ? `${t.journey.fullscreenFailed} · ` : ''}
        {t.safety.escHint}
      </div>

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
