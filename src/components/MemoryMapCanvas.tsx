import React, { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import type { MemoryOrb, MemoryValence } from '../types/memory';
import type { ModalityConfig } from '../modalities/config';
import type { CameraOrbit3D, Drag3DPreview, Projected3DOrb } from './Relive3DScene';

interface MemoryMapCanvasProps {
  relationshipLabel: string;
  sessionTitle?: string;
  orbs: MemoryOrb[];
  focusedOrbId: string | null;
  config: ModalityConfig;
  generatingAbstractForId: string | null;
  onSelectOrb: (orbId: string | null) => void;
  onSetValence: (orbId: string, valence: MemoryValence) => void;
  onMoveOrb3D?: (orbId: string, pos3d: { x: number; y: number; z: number }, nextValence?: MemoryValence) => void;
  onStartJourney: (fromOrb?: MemoryOrb) => void;
  onGenerateAbstract: (orb: MemoryOrb) => void;
  onRemoveOrbImage?: (orb: MemoryOrb) => void;
  onChangeOrbImageBlur?: (orbId: string, blurPx: number) => void;
  onDivingOrbChange?: (orbId: string | null) => void;
  onDrag3DPreviewChange?: (preview: Drag3DPreview | null) => void;
  cameraOrbit?: CameraOrbit3D;
  onCameraOrbitChange?: React.Dispatch<React.SetStateAction<CameraOrbit3D>>;
  registerProjectedListener?: (fn: ((p: Record<string, Projected3DOrb>) => void) | null) => void;
}

const FRAG_OFFSETS = [
  { angleDeg: -146, dist: 0.96 },
  { angleDeg: -34, dist: 0.96 },
  { angleDeg: 148, dist: 0.98 },
  { angleDeg: 32, dist: 0.98 },
];

export const MemoryMapCanvas: React.FC<MemoryMapCanvasProps> = ({
  relationshipLabel,
  sessionTitle,
  orbs,
  focusedOrbId,
  config,
  generatingAbstractForId,
  onSelectOrb,
  onSetValence,
  onMoveOrb3D,
  onStartJourney,
  onGenerateAbstract,
  onRemoveOrbImage,
  onChangeOrbImageBlur,
  onDivingOrbChange,
  onDrag3DPreviewChange,
  cameraOrbit,
  onCameraOrbitChange,
  registerProjectedListener,
}) => {
  const { t, locale } = useI18n();
  const [divingOrbId, setDivingOrbId] = useState<string | null>(null);
  const [blurSliderOrbId, setBlurSliderOrbId] = useState<string | null>(null);
  const [chapterBloomText, setChapterBloomText] = useState<string | null>(null);
  const [draggingOrbId, setDraggingOrbId] = useState<string | null>(null);
  const [isOrbiting, setIsOrbiting] = useState(false);

  const prevRelRef = useRef<string>(relationshipLabel);
  const suppressClickRef = useRef<boolean>(false);

  // Direct DOM refs updated at 60fps from Three.js 3D camera projection (zero React re-renders!)
  const hitboxRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const labelRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const fragRefs = useRef<Record<string, HTMLSpanElement | null>>({});
  const latestProjectedRef = useRef<Record<string, Projected3DOrb>>({});

  // Node drag tracking ref (Obsidian-style free 3D dragging!)
  const nodeDragRef = useRef<{
    orbId: string;
    startX: number;
    startY: number;
    startWorldPos: { x: number; y: number; z: number };
    moved: boolean;
  } | null>(null);

  // Empty-space 3D camera orbit tracking ref
  const orbitDragRef = useRef<{
    startX: number;
    startY: number;
    startYaw: number;
    startPitch: number;
    moved: boolean;
  } | null>(null);

  const displayChapterTitle = sessionTitle || (relationshipLabel ? `${relationshipLabel}의 기억` : '');

  // Trigger subtle slow-shutter chapter reveal when person is first identified
  useEffect(() => {
    if (!prevRelRef.current && relationshipLabel) {
      setChapterBloomText(displayChapterTitle || relationshipLabel);
      const timer = window.setTimeout(() => setChapterBloomText(null), 2400);
      prevRelRef.current = relationshipLabel;
      return () => clearTimeout(timer);
    }
    prevRelRef.current = relationshipLabel;
  }, [relationshipLabel, displayChapterTitle]);

  // Subscribe to Three.js 60fps 3D -> 2D screen projection
  useEffect(() => {
    if (!registerProjectedListener) return;
    registerProjectedListener((projected) => {
      latestProjectedRef.current = projected;
      for (const id of Object.keys(projected)) {
        const p = projected[id];
        const hitEl = hitboxRefs.current[id];
        if (hitEl) {
          hitEl.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%)`;
          hitEl.style.width = `${p.width.toFixed(0)}px`;
          hitEl.style.height = `${p.height.toFixed(0)}px`;
          hitEl.style.opacity = p.visible ? '1' : '0';
        }

        const labelEl = labelRefs.current[id];
        if (labelEl) {
          const ly = p.y + p.height * 0.5 + 18;
          labelEl.style.transform = `translate3d(${p.x.toFixed(1)}px, ${ly.toFixed(1)}px, 0) translate(-50%, 0)`;
          labelEl.style.opacity = p.visible ? '1' : '0';
        }

        for (let fi = 0; fi < 4; fi++) {
          const fragEl = fragRefs.current[`${id}_f_${fi}`];
          if (!fragEl) continue;
          const off = FRAG_OFFSETS[fi % FRAG_OFFSETS.length];
          const rad = (off.angleDeg * Math.PI) / 180;
          const fx = p.x + Math.cos(rad) * (p.width * 0.54 + 18) * off.dist;
          const fy = p.y + Math.sin(rad) * (p.height * 0.52 + 16) * off.dist;
          fragEl.style.transform = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      }
    });
    return () => registerProjectedListener(null);
  }, [registerProjectedListener]);

  useEffect(() => {
    return () => {
      onDivingOrbChange?.(null);
      onDrag3DPreviewChange?.(null);
    };
  }, [onDivingOrbChange, onDrag3DPreviewChange]);

  const sortedOrbs = [...orbs].sort((a, b) => a.orderIndex - b.orderIndex);

  const handleDiveIntoJourney = (orb: MemoryOrb) => {
    setDivingOrbId(orb.id);
    onDivingOrbChange?.(orb.id);
    window.setTimeout(() => {
      setDivingOrbId(null);
      onDivingOrbChange?.(null);
      onStartJourney(orb);
    }, 760);
  };

  // Free 3D Obsidian-style node dragging (moves freely in 3D space with neighbor spring physics!)
  const handleOrbPointerDown = (e: React.PointerEvent, orb: MemoryOrb) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    suppressClickRef.current = false;
    const proj = latestProjectedRef.current[orb.id];
    const startWorldPos = proj?.worldPos
      ? { ...proj.worldPos }
      : orb.pos3d
        ? { ...orb.pos3d }
        : { x: 0, y: 0, z: 0 };

    nodeDragRef.current = {
      orbId: orb.id,
      startX: e.clientX,
      startY: e.clientY,
      startWorldPos,
      moved: false,
    };
  };

  const handleOrbPointerMove = (e: React.PointerEvent, orb: MemoryOrb) => {
    const drag = nodeDragRef.current;
    if (!drag || drag.orbId !== orb.id) return;
    const dxPx = e.clientX - drag.startX;
    const dyPx = e.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dxPx, dyPx) > 6) {
      drag.moved = true;
      setDraggingOrbId(orb.id);
    }
    if (drag.moved) {
      onDrag3DPreviewChange?.({
        orbId: orb.id,
        startWorldPos: drag.startWorldPos,
        dxPx,
        dyPx,
      });
    }
  };

  const handleOrbPointerUp = (e: React.PointerEvent, orb: MemoryOrb) => {
    const drag = nodeDragRef.current;
    if (!drag || drag.orbId !== orb.id) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}

    nodeDragRef.current = null;
    setDraggingOrbId(null);
    onDrag3DPreviewChange?.(null);

    if (drag.moved) {
      suppressClickRef.current = true;
      const finalWorld = latestProjectedRef.current[orb.id]?.worldPos;
      if (finalWorld) {
        const nextValence: MemoryValence | undefined =
          finalWorld.y > 0.45 ? 'good' : finalWorld.y < -0.55 ? 'pain' : undefined;
        if (onMoveOrb3D) {
          onMoveOrb3D(orb.id, { ...finalWorld }, nextValence);
        } else if (nextValence && nextValence !== orb.valence) {
          onSetValence(orb.id, nextValence);
        }
      }
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 60);
    }
  };

  // Empty-space drag orbits the 3D camera around the memory constellation!
  const handleStagePointerDown = (e: React.PointerEvent) => {
    if (e.target !== e.currentTarget) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    const curr = cameraOrbit || { yaw: 0, pitch: 0, zoom: 1 };
    orbitDragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      startYaw: curr.yaw,
      startPitch: curr.pitch,
      moved: false,
    };
  };

  const handleStagePointerMove = (e: React.PointerEvent) => {
    const od = orbitDragRef.current;
    if (!od || !onCameraOrbitChange) return;
    const dx = e.clientX - od.startX;
    const dy = e.clientY - od.startY;
    if (!od.moved && Math.hypot(dx, dy) > 5) {
      od.moved = true;
      setIsOrbiting(true);
    }
    if (od.moved) {
      const nextYaw = Math.max(-0.85, Math.min(0.85, od.startYaw - dx * 0.0042));
      const nextPitch = Math.max(-0.34, Math.min(0.38, od.startPitch + dy * 0.0032));
      onCameraOrbitChange((prev) => ({ ...prev, yaw: nextYaw, pitch: nextPitch }));
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent) => {
    const od = orbitDragRef.current;
    if (!od) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {}
    orbitDragRef.current = null;
    setIsOrbiting(false);

    if (!od.moved) {
      onSelectOrb(null);
    }
  };

  const handleStageWheel = (e: React.WheelEvent) => {
    if (!onCameraOrbitChange) return;
    onCameraOrbitChange((prev) => ({
      ...prev,
      zoom: Math.max(0.7, Math.min(1.42, prev.zoom + e.deltaY * 0.00075)),
    }));
  };

  return (
    <section
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
      }}
    >
      {/* 1. Light Bloom Chapter Reveal (fires once when person is identified) */}
      {chapterBloomText && (
        <div className="chapter-bloom-veil">
          <div className="chapter-bloom-orb" />
          <div className="chapter-bloom-title">
            <div
              className="serif-italic"
              style={{
                fontSize: 'clamp(24px, 2.6vw, 34px)',
                color: 'var(--ink)',
              }}
            >
              {chapterBloomText}
            </div>
            <div
              style={{
                width: '56px',
                height: '1px',
                margin: '12px auto 0',
                background: 'linear-gradient(90deg, transparent, rgba(245, 240, 230, 0.42), transparent)',
              }}
            />
          </div>
        </div>
      )}

      {/* 2. Centered Editorial Chapter Title */}
      {relationshipLabel && (
        <div
          className="fade-in-blur"
          style={{
            position: 'fixed',
            top: '28px',
            left: 0,
            right: 0,
            margin: '0 auto',
            zIndex: 48,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '6px',
            pointerEvents: 'none',
            maxWidth: '420px',
            opacity: chapterBloomText ? 0 : 1,
            transition: 'opacity 1.3s ease',
          }}
        >
          <div
            className="serif-italic"
            style={{
              fontSize: '19px',
              color: 'var(--ink)',
              letterSpacing: '0.02em',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              maxWidth: '420px',
            }}
          >
            {displayChapterTitle}
          </div>
          <span
            style={{
              width: '48px',
              height: '1px',
              background: 'linear-gradient(90deg, transparent, rgba(245, 240, 230, 0.34), transparent)',
            }}
          />
        </div>
      )}

      {/* 3. Full-Viewport 3D-Projected Interactive Graph Layer (Empty Drag = 3D Orbit, Wheel = Zoom) */}
      <div
        style={{
          position: 'fixed',
          inset: 0,
          pointerEvents: 'auto',
          cursor: isOrbiting ? 'grabbing' : 'default',
          touchAction: 'none',
          transition: 'opacity 0.65s ease',
          opacity: divingOrbId ? 0 : 1,
        }}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onWheel={handleStageWheel}
      >
        {/* Empty seed hint (3D silhouette renders directly inside Three.js!) */}
        {sortedOrbs.length === 0 && (
          <div
            className="orb-label-wrap"
            style={{ left: '50%', top: 'calc(48% + 122px)', width: '320px', pointerEvents: 'none' }}
          >
            <div className="orb-title" style={{ opacity: 0.74, fontWeight: 300, whiteSpace: 'normal' }}>
              {t.workspace.mapEmptyHint}
            </div>
          </div>
        )}

        {/* Interactive 3D-Synced Graph Nodes (Obsidian free drag + neighbor elastic pull) */}
        {sortedOrbs.map((orb) => {
          const isSelected = orb.id === focusedOrbId;
          const isDraggingThis = draggingOrbId === orb.id;
          const sensoryCount = orb.cues.length + (orb.photo ? 1 : 0) + (orb.audio ? 1 : 0);
          const isRichlyFilled = sensoryCount >= 3;

          return (
            <React.Fragment key={orb.id}>
              {orb.wordFragments.slice(0, 4).map((frag, fi) => (
                <span
                  key={`${orb.id}_f_${fi}`}
                  ref={(el) => {
                    fragRefs.current[`${orb.id}_f_${fi}`] = el;
                  }}
                  className="orb-cue-fragment"
                  style={{
                    position: 'fixed',
                    left: 0,
                    top: 0,
                    opacity: isSelected || isDraggingThis ? 0.92 : 0.62,
                    animation: 'none',
                    willChange: 'transform',
                  }}
                >
                  {frag}
                </span>
              ))}

              <div
                ref={(el) => {
                  hitboxRefs.current[orb.id] = el;
                }}
                role="button"
                tabIndex={0}
                title={
                  locale === 'ko'
                    ? '드래그해서 3D 공간에서 자유롭게 옮길 수 있어요 (위=따뜻함, 아래=아픔 · 빈 공간 드래그=시점 회전)'
                    : 'Drag freely in 3D space (up=warm, down=pain · drag empty space to orbit)'
                }
                style={{
                  position: 'fixed',
                  left: 0,
                  top: 0,
                  width: '180px',
                  height: '140px',
                  touchAction: 'none',
                  cursor: isDraggingThis ? 'grabbing' : 'grab',
                  zIndex: isDraggingThis ? 30 : isSelected ? 18 : 10,
                  willChange: 'transform',
                }}
                onPointerDown={(e) => handleOrbPointerDown(e, orb)}
                onPointerMove={(e) => handleOrbPointerMove(e, orb)}
                onPointerUp={(e) => handleOrbPointerUp(e, orb)}
                onPointerCancel={(e) => handleOrbPointerUp(e, orb)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (suppressClickRef.current) return;
                  onSelectOrb(isSelected ? null : orb.id);
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  handleDiveIntoJourney(orb);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') onSelectOrb(isSelected ? null : orb.id);
                }}
              >
                {isRichlyFilled && (
                  <div className={`trace-complete-hairline ${orb.valence === 'pain' ? 'pain-line' : ''}`} />
                )}
                {!isDraggingThis && (
                  <div
                    style={{
                      position: 'absolute',
                      top: '8px',
                      right: '8px',
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '5px',
                      zIndex: 5,
                    }}
                  >
                    {config.visual.abstractGenEnabled &&
                      !orb.photo &&
                      (generatingAbstractForId === orb.id || (isSelected && Boolean(orb.abstractImageUrl))) && (
                        <button
                          type="button"
                          disabled={generatingAbstractForId === orb.id}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            onGenerateAbstract(orb);
                          }}
                          title={
                            generatingAbstractForId === orb.id
                              ? t.workspace.generatingAbstract
                              : '이미지 새로 만들기'
                          }
                          aria-label="이미지 새로 만들기"
                          style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '8px',
                            border: '1px solid rgba(255, 255, 255, 0.22)',
                            background: 'rgba(18, 16, 14, 0.6)',
                            backdropFilter: 'blur(6px)',
                            color: 'rgba(255, 255, 255, 0.88)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: 0,
                            cursor: generatingAbstractForId === orb.id ? 'default' : 'pointer',
                            opacity: generatingAbstractForId === orb.id ? 0.68 : 0.92,
                            transition: 'opacity 0.2s ease, transform 0.2s ease',
                          }}
                        >
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            {/* Picture frame (top-left & bottom-left) */}
                            <path d="M12 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v6" />
                            <circle cx="8.5" cy="8.5" r="1.5" />
                            <path d="M3 16l4.2-4.2a1.5 1.5 0 0 1 2.1 0L12 14.5" />
                            {/* Refresh arrow at bottom-right corner */}
                            <g
                              style={
                                generatingAbstractForId === orb.id
                                  ? {
                                      transformOrigin: '18.5px 18.5px',
                                      animation: 'spin 1.1s linear infinite',
                                    }
                                  : undefined
                              }
                            >
                              <path d="M21 15v3.5h-3.5" />
                              <path d="M21 18.5a3.5 3.5 0 1 1-1.1-2.55" />
                            </g>
                          </svg>
                        </button>
                      )}
                    {isSelected &&
                      onChangeOrbImageBlur &&
                      Boolean(orb.photo || (config.visual.abstractGenEnabled && orb.abstractImageUrl)) && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setBlurSliderOrbId((cur) => (cur === orb.id ? null : orb.id));
                          }}
                          title="이미지 블러 조절"
                          aria-label="이미지 블러 조절"
                          style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '8px',
                            border:
                              blurSliderOrbId === orb.id
                                ? '1px solid rgba(255, 240, 210, 0.55)'
                                : '1px solid rgba(255, 255, 255, 0.22)',
                            background:
                              blurSliderOrbId === orb.id
                                ? 'rgba(42, 34, 24, 0.78)'
                                : 'rgba(18, 16, 14, 0.6)',
                            backdropFilter: 'blur(6px)',
                            color: 'rgba(255, 255, 255, 0.88)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: 0,
                            cursor: 'pointer',
                            opacity: 0.92,
                            transition: 'opacity 0.2s ease, border-color 0.2s ease',
                          }}
                        >
                          <svg
                            width="14"
                            height="14"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.9"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M12 2.69l5.66 5.66a8 8 0 1 1-11.31 0z" />
                          </svg>
                        </button>
                      )}
                    {isSelected &&
                      onRemoveOrbImage &&
                      generatingAbstractForId !== orb.id &&
                      Boolean(orb.photo || (config.visual.abstractGenEnabled && orb.abstractImageUrl)) && (
                        <button
                          type="button"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            setBlurSliderOrbId(null);
                            onRemoveOrbImage(orb);
                          }}
                          title="이미지 지우기"
                          aria-label="이미지 지우기"
                          style={{
                            width: '28px',
                            height: '28px',
                            borderRadius: '8px',
                            border: '1px solid rgba(255, 255, 255, 0.22)',
                            background: 'rgba(18, 16, 14, 0.6)',
                            backdropFilter: 'blur(6px)',
                            color: 'rgba(255, 255, 255, 0.85)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            padding: 0,
                            cursor: 'pointer',
                            opacity: 0.9,
                            transition: 'opacity 0.2s ease',
                          }}
                        >
                          <svg
                            width="13"
                            height="13"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M18 6 6 18" />
                            <path d="m6 6 12 12" />
                          </svg>
                        </button>
                      )}
                  </div>
                )}
                {!isDraggingThis &&
                  isSelected &&
                  blurSliderOrbId === orb.id &&
                  onChangeOrbImageBlur &&
                  Boolean(orb.photo || (config.visual.abstractGenEnabled && orb.abstractImageUrl)) && (
                    <div
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                      style={{
                        position: 'absolute',
                        top: '42px',
                        right: '8px',
                        zIndex: 6,
                        padding: '6px 10px',
                        borderRadius: '8px',
                        border: '1px solid rgba(255, 255, 255, 0.18)',
                        background: 'rgba(16, 14, 12, 0.78)',
                        backdropFilter: 'blur(8px)',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        fontSize: '11px',
                        color: 'rgba(255, 255, 255, 0.85)',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      <span>흐림</span>
                      <input
                        type="range"
                        min={0}
                        max={18}
                        step={1}
                        value={typeof orb.imageBlurPx === 'number' ? orb.imageBlurPx : config.visual.blurRadiusPx}
                        onChange={(e) => onChangeOrbImageBlur(orb.id, Number(e.target.value))}
                        style={{ width: '78px', accentColor: '#e8d7bc', cursor: 'pointer' }}
                      />
                      <span style={{ minWidth: '24px', textAlign: 'right', opacity: 0.8 }}>
                        {typeof orb.imageBlurPx === 'number' ? orb.imageBlurPx : config.visual.blurRadiusPx}px
                      </span>
                    </div>
                  )}
              </div>

              <div
                ref={(el) => {
                  labelRefs.current[orb.id] = el;
                }}
                style={{
                  position: 'fixed',
                  left: 0,
                  top: 0,
                  textAlign: 'center',
                  pointerEvents: 'auto',
                  zIndex: isSelected ? 22 : 12,
                  willChange: 'transform',
                }}
              >
                <div className="orb-title">{orb.title}</div>
              </div>
            </React.Fragment>
          );
        })}
      </div>

      {/* 4. Centered Lower-Stage Editorial Portal Trigger ("— 이 기억들로 돌아가보기 —") */}
      {sortedOrbs.length > 0 && !divingOrbId && !chapterBloomText && (
        <div
          className="fade-in-blur"
          style={{
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: '148px',
            display: 'flex',
            justifyContent: 'center',
            zIndex: 24,
            pointerEvents: 'none',
          }}
        >
          <button
            type="button"
            className="editorial-dive-trigger"
            style={{ pointerEvents: 'auto' }}
            onClick={(e) => {
              e.stopPropagation();
              const target =
                sortedOrbs.find((o) => o.id === focusedOrbId) ||
                sortedOrbs[sortedOrbs.length - 1];
              if (target) handleDiveIntoJourney(target);
            }}
          >
            <span className="dive-hairline left" aria-hidden="true" />
            <span className="dive-dot" aria-hidden="true" />
            <span className="dive-label">{t.workspace.startJourneyBtn}</span>
            <span className="dive-dot" aria-hidden="true" />
            <span className="dive-hairline right" aria-hidden="true" />
          </button>
        </div>
      )}
    </section>
  );
};
