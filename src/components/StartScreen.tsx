import React, { useState } from 'react';
import { Headphones, ShieldAlert, ArrowRight } from 'lucide-react';
import { useI18n } from '../i18n';

interface StartScreenProps {
  hasArchive: boolean;
  onStartFresh: () => Promise<void>;
  onStartDemo: () => Promise<void>;
  onOpenArchive: () => void;
}

export const StartScreen: React.FC<StartScreenProps> = ({
  hasArchive,
  onStartFresh,
  onStartDemo,
  onOpenArchive,
}) => {
  const { t } = useI18n();
  const [starting, setStarting] = useState(false);

  const handleStart = async (demo: boolean) => {
    setStarting(true);
    try {
      if (demo) await onStartDemo();
      else await onStartFresh();
    } finally {
      setStarting(false);
    }
  };

  return (
    <main
      style={{
        position: 'relative',
        zIndex: 10,
        width: '100%',
        height: '100%',
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1.15fr) minmax(360px, 460px)',
        alignItems: 'center',
        gap: '56px',
        padding: '90px 72px 56px',
        maxWidth: '1320px',
        margin: '0 auto',
      }}
    >
      {/* Left Poetic Opening */}
      <section className="fade-in-blur" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        <h1
          className="serif-italic"
          style={{
            fontSize: 'clamp(38px, 4.4vw, 58px)',
            lineHeight: 1.16,
            margin: 0,
            color: 'var(--ink)',
            fontWeight: 400,
          }}
        >
          {t.start.titleLine1}
          <br />
          <span style={{ paddingLeft: '36px', display: 'inline-block' }}>{t.start.titleLine2}</span>
        </h1>

        <p
          style={{
            fontSize: '15px',
            lineHeight: 1.78,
            color: 'var(--ink-soft)',
            maxWidth: '520px',
            margin: 0,
            fontWeight: 300,
          }}
        >
          {t.start.purpose}
        </p>

        {t.start.principles.length > 0 && (
          <ul
            style={{
              listStyle: 'none',
              padding: 0,
              margin: '4px 0 0',
              display: 'flex',
              flexDirection: 'column',
              gap: '8px',
              maxWidth: '540px',
            }}
          >
            {t.start.principles.map((line, i) => (
              <li
                key={i}
                style={{
                  fontSize: '13.5px',
                  lineHeight: 1.6,
                  color: 'var(--ink-soft)',
                  display: 'flex',
                  gap: '10px',
                  alignItems: 'flex-start',
                }}
              >
                <span style={{ opacity: 0.65 }}>·</span>
                <span>{line}</span>
              </li>
            ))}
          </ul>
        )}

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px', alignItems: 'center', marginTop: '14px' }}>
          <button
            type="button"
            className="glass-pill primary"
            disabled={starting}
            onClick={() => handleStart(false)}
            style={{ padding: '13px 28px', fontSize: '13.5px' }}
          >
            {t.start.startButton}
            <ArrowRight size={15} />
          </button>
        </div>

        {t.start.startHint && (
          <div style={{ fontSize: '12px', color: 'var(--ink-muted)' }}>{t.start.startHint}</div>
        )}
      </section>

      {/* Right Slow-Shutter Monolith Silhouette + Minimal Hairline Info Card */}
      <aside
        className="fade-in-blur"
        style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: '32px',
          animationDelay: '0.15s',
        }}
      >
        <div
          style={{
            position: 'relative',
            width: '100%',
            maxWidth: '420px',
            height: '220px',
            display: 'grid',
            placeItems: 'center',
            pointerEvents: 'none',
          }}
        >
          {/* Real Three.js 3D slow-shutter sculpture floats directly behind this viewport window */}
          <span
            className="editorial-meta"
            style={{ position: 'absolute', left: '0px', top: '16px', opacity: 0.68, whiteSpace: 'nowrap' }}
          >
            WE RECALL WITH OUR FEELINGS
          </span>
          <span
            className="editorial-meta"
            style={{ position: 'absolute', right: '0px', bottom: '16px', opacity: 0.68, whiteSpace: 'nowrap' }}
          >
            ANYTHING REAL SHOULD BE A MESS
          </span>
        </div>

        <div
          className="glass-panel"
          style={{
            borderRadius: '2px',
            padding: '22px 24px',
            width: '100%',
            display: 'flex',
            flexDirection: 'column',
            gap: '16px',
          }}
        >
          <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
            <Headphones size={16} style={{ flexShrink: 0, marginTop: '3px', color: 'var(--ink-soft)' }} />
            <div style={{ fontSize: '12.5px', lineHeight: 1.65, color: 'var(--ink-soft)', fontWeight: 300 }}>
              {t.start.headphoneNotice}
            </div>
          </div>

          <div
            style={{
              height: '1px',
              background: 'rgba(245, 240, 230, 0.14)',
              width: '100%',
            }}
          />

          <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
            <ShieldAlert size={16} style={{ flexShrink: 0, marginTop: '3px', color: 'var(--ink-muted)' }} />
            <div style={{ fontSize: '12px', lineHeight: 1.65, color: 'var(--ink-muted)', fontWeight: 300 }}>
              {t.start.disclaimerBody}
            </div>
          </div>
        </div>
      </aside>
    </main>
  );
};
