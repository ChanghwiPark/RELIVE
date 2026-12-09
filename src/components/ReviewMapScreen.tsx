import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { MemoryOrb, PainDisposition } from '../types/memory';
import type { ModalityConfig } from '../modalities/config';
import type { Projected3DOrb } from './Relive3DScene';

interface ReviewMapScreenProps {
  title: string;
  orbs: MemoryOrb[];
  disposition: PainDisposition;
  config: ModalityConfig;
  onChooseDisposition: (disp: PainDisposition) => void;
  onReplayJourney?: () => void;
  onBackToEdit?: () => void;
  onOpenArchive?: () => void;
  onSettledChange?: (settled: boolean) => void;
  registerProjectedListener?: (fn: ((p: Record<string, Projected3DOrb>) => void) | null) => void;
}

export const ReviewMapScreen: React.FC<ReviewMapScreenProps> = ({
  title,
  orbs,
  disposition,
  onChooseDisposition,
  onSettledChange,
  registerProjectedListener,
}) => {
  const { t } = useI18n();
  const [settled, setSettled] = useState(false);

  const labelRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const fragRefs = useRef<Record<string, HTMLSpanElement | null>>({});

  // Trigger smooth 3D rise/sink transformation shortly after entering Stage 4
  useEffect(() => {
    onSettledChange?.(false);
    const id = window.setTimeout(() => {
      setSettled(true);
      onSettledChange?.(true);
    }, 220);
    return () => {
      clearTimeout(id);
      onSettledChange?.(false);
    };
  }, [onSettledChange]);

  // Project crisp labels & cue fragments 1:1 onto the real Three.js 3D memory planes
  useEffect(() => {
    if (!registerProjectedListener) return;
    registerProjectedListener((projected) => {
      for (const id of Object.keys(projected)) {
        const p = projected[id];
        const labelEl = labelRefs.current[id];
        if (labelEl) {
          const ly = p.y + p.height * 0.5 + 16;
          labelEl.style.transform = `translate3d(${p.x.toFixed(1)}px, ${ly.toFixed(1)}px, 0) translate(-50%, 0)`;
        }
        for (let fi = 0; fi < 3; fi++) {
          const fragEl = fragRefs.current[`${id}_rf_${fi}`];
          if (!fragEl) continue;
          const fx = p.x + (fi - 1) * (p.width * 0.42);
          const fy = p.y + (fi === 1 ? -(p.height * 0.58) : p.height * 0.54);
          fragEl.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      }
    });
    return () => registerProjectedListener(null);
  }, [registerProjectedListener]);

  const sorted = [...orbs].sort((a, b) => a.orderIndex - b.orderIndex);
  const hasPain = sorted.some((o) => o.valence === 'pain');

  return (
    <main
      style={{
        position: 'relative',
        zIndex: 10,
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: '84px 56px 32px',
        maxWidth: '1320px',
        margin: '0 auto',
      }}
    >
      {/* Header */}
      <div className="fade-in-blur" style={{ textAlign: 'center' }}>
        <div className="editorial-meta" style={{ marginBottom: '6px' }}>
          {title}
        </div>
        <h1 className="serif-italic" style={{ margin: 0, fontSize: '36px', color: 'var(--ink)' }}>
          {t.review.title}
        </h1>
        <p style={{ margin: '10px auto 0', maxWidth: '560px', fontSize: '14.5px', color: 'var(--ink-soft)' }}>
          {t.review.subtitle}
        </p>
      </div>

      {/* 3D-Projected Labels & Editorial Fragments (Visual Planes Render Directly in Three.js!) */}
      <div style={{ position: 'relative', flex: 1, minHeight: '300px', margin: '10px 0', pointerEvents: 'none' }}>
        {sorted.map((orb) => {
          const isPain = orb.valence === 'pain';
          const isReleased = isPain && disposition === 'released';

          return (
            <React.Fragment key={orb.id}>
              {!isPain &&
                orb.wordFragments.slice(0, 3).map((frag, fi) => (
                  <span
                    key={`${orb.id}_rf_${fi}`}
                    ref={(el) => {
                      fragRefs.current[`${orb.id}_rf_${fi}`] = el;
                    }}
                    className="orb-cue-fragment"
                    style={{
                      position: 'fixed',
                      left: 0,
                      top: 0,
                      opacity: settled ? 0.86 : 0,
                      animation: 'none',
                      willChange: 'transform',
                    }}
                  >
                    {frag}
                  </span>
                ))}

              <div
                ref={(el) => {
                  labelRefs.current[orb.id] = el;
                }}
                style={{
                  position: 'fixed',
                  left: 0,
                  top: 0,
                  textAlign: 'center',
                  opacity: isReleased ? 0 : isPain ? 0.56 : 1,
                  transition: 'opacity 0.8s ease',
                  pointerEvents: 'none',
                  willChange: 'transform',
                }}
              >
                <div className="orb-title" style={{ fontSize: isPain ? '11.5px' : '14px' }}>
                  {orb.title}
                </div>
              </div>
            </React.Fragment>
          );
        })}
      </div>

      {/* Bottom Disposition Prompt (Focused: Keep Faded / Let Go only) */}
      {hasPain && (
        <div
          className="glass-panel fade-in-blur"
          style={{
            borderRadius: '2px',
            padding: '22px 32px',
            width: 'fit-content',
            maxWidth: '100%',
            margin: '0 auto',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            textAlign: 'center',
            gap: '12px',
          }}
        >
          <div className="serif-italic" style={{ fontSize: '21px' }}>
            {t.review.dispositionPrompt}
          </div>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', justifyContent: 'center' }}>
            <button
              type="button"
              className={`glass-pill ${disposition === 'faded' ? 'primary' : ''}`}
              onClick={() => onChooseDisposition('faded')}
              title={t.review.keepFadedDesc}
            >
              {t.review.keepFaded}
            </button>
            <button
              type="button"
              className={`glass-pill ${disposition === 'released' ? 'primary' : ''}`}
              onClick={() => onChooseDisposition('released')}
              title={t.review.letGoDesc}
            >
              {t.review.letGo}
            </button>
          </div>
          <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>
            {disposition === 'released' ? t.review.letGoDesc : t.review.keepFadedDesc}
          </div>
        </div>
      )}
    </main>
  );
};
