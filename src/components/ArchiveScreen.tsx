import React, { useMemo, useRef, useState } from 'react';
import { Plus, Sparkles, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import type { MemoryMapSession } from '../types/memory';

interface ArchiveScreenProps {
  sessions: MemoryMapSession[];
  onOpenForEdit: (session: MemoryMapSession) => void;
  onOpenForJourney: (session: MemoryMapSession) => void;
  onDeleteSession: (id: string) => void;
  onDeleteAllSessions: () => void;
  onCreateNew: () => void;
  onLoadDemo: () => void;
  onGoHome: () => void;
}

interface SkyNode {
  x: number;
  y: number;
  scale: number;
  depth: number;
  showTitleAlways: boolean;
}

function computeSinglePageSky(count: number): SkyNode[] {
  if (count === 0) return [];
  if (count === 1) {
    return [{ x: 50, y: 48, scale: 1.05, depth: 0, showTitleAlways: true }];
  }
  if (count === 2) {
    return [
      { x: 35, y: 45, scale: 1.0, depth: 0, showTitleAlways: true },
      { x: 64, y: 52, scale: 0.92, depth: 0.15, showTitleAlways: true },
    ];
  }
  if (count === 3) {
    return [
      { x: 26, y: 48, scale: 0.96, depth: 0, showTitleAlways: true },
      { x: 51, y: 39, scale: 1.02, depth: 0.05, showTitleAlways: true },
      { x: 74, y: 53, scale: 0.88, depth: 0.2, showTitleAlways: true },
    ];
  }

  const GOLDEN_ANGLE = 2.39996323;
  const nodes: SkyNode[] = [];

  for (let i = 0; i < count; i++) {
    const t = count <= 1 ? 0 : i / (count - 1);
    const angle = i * GOLDEN_ANGLE - 0.65;
    const r = Math.sqrt((i + 0.55) / (count + 0.25));
    const x = 48 + Math.cos(angle) * r * 38;
    const y = 48 + Math.sin(angle) * r * 33;

    const densityFactor = count <= 5 ? 0.92 : count <= 8 ? 0.82 : count <= 14 ? 0.72 : 0.6;
    const scale = Math.max(0.42, densityFactor * (1.06 - t * 0.42));
    const showTitleAlways = count <= 6 || i < 4;

    nodes.push({
      x: Math.max(11, Math.min(87, x)),
      y: Math.max(18, Math.min(82, y)),
      scale,
      depth: t,
      showTitleAlways,
    });
  }

  const minGapX = count <= 6 ? 19 : count <= 10 ? 15 : 12;
  const minGapY = count <= 6 ? 24 : count <= 10 ? 19 : 15;

  for (let iter = 0; iter < 18; iter++) {
    for (let i = 0; i < nodes.length; i++) {
      for (let j = i + 1; j < nodes.length; j++) {
        const dx = nodes[j].x - nodes[i].x;
        const dy = nodes[j].y - nodes[i].y;
        const nx = dx / minGapX;
        const ny = dy / minGapY;
        const dist = Math.hypot(nx, ny);
        if (dist < 1) {
          const push = (1 - dist) * 0.42;
          const angle = dist > 0.001 ? Math.atan2(ny, nx) : (i + j) * 1.1;
          const px = Math.cos(angle) * push * minGapX;
          const py = Math.sin(angle) * push * minGapY;
          nodes[i].x = Math.max(10, Math.min(86, nodes[i].x - px));
          nodes[i].y = Math.max(18, Math.min(82, nodes[i].y - py));
          nodes[j].x = Math.max(10, Math.min(86, nodes[j].x + px));
          nodes[j].y = Math.max(18, Math.min(82, nodes[j].y + py));
        }
      }
    }
  }

  return nodes;
}

export const ArchiveScreen: React.FC<ArchiveScreenProps> = ({
  sessions,
  onOpenForEdit,
  onDeleteSession,
  onDeleteAllSessions,
  onCreateNew,
  onLoadDemo,
}) => {
  const { t, locale } = useI18n();
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [parallax, setParallax] = useState({ x: 0, y: 0 });
  const [drag, setDrag] = useState<{
    sessionId: string;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    moved: boolean;
    overTrash: boolean;
  } | null>(null);

  const trashZoneRef = useRef<HTMLDivElement | null>(null);

  // Slot 0 near center is the label-less floating "+" orb
  const allNodes = useMemo(() => computeSinglePageSky(sessions.length + 1), [sessions.length]);
  const plusNode = allNodes[0] || { x: 50, y: 48, scale: 1, depth: 0, showTitleAlways: false };
  const sessionNodes = allNodes.slice(1);

  const handleMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const nx = e.clientX / window.innerWidth - 0.5;
    const ny = e.clientY / window.innerHeight - 0.5;
    setParallax({ x: nx, y: ny });
  };

  const isPointOverTrash = (clientX: number, clientY: number): boolean => {
    const el = trashZoneRef.current;
    if (!el) return false;
    const rect = el.getBoundingClientRect();
    const pad = 26;
    return (
      clientX >= rect.left - pad &&
      clientX <= rect.right + pad &&
      clientY >= rect.top - pad &&
      clientY <= rect.bottom + pad
    );
  };

  const handleClusterPointerDown = (e: React.PointerEvent, session: MemoryMapSession) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({
      sessionId: session.id,
      startX: e.clientX,
      startY: e.clientY,
      dx: 0,
      dy: 0,
      moved: false,
      overTrash: false,
    });
  };

  const handleClusterPointerMove = (e: React.PointerEvent, session: MemoryMapSession) => {
    if (!drag || drag.sessionId !== session.id) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const moved = drag.moved || Math.hypot(dx, dy) > 8;
    const overTrash = moved ? isPointOverTrash(e.clientX, e.clientY) : false;
    setDrag({ ...drag, dx, dy, moved, overTrash });
  };

  const handleClusterPointerUp = (e: React.PointerEvent, session: MemoryMapSession) => {
    if (!drag || drag.sessionId !== session.id) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch { }

    const currentDrag = drag;
    setDrag(null);

    if (!currentDrag.moved) {
      // Single click -> enter memory dialogue directly!
      onOpenForEdit(session);
      return;
    }

    if (currentDrag.overTrash) {
      onDeleteSession(session.id);
    }
  };

  const isDraggingAny = Boolean(drag?.moved);

  return (
    <main
      style={{
        position: 'relative',
        zIndex: 10,
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        padding: '96px 76px 44px',
        overflow: 'hidden',
      }}
      onMouseMove={handleMouseMove}
    >
      {/* Whisper Poetic Header */}
      <div
        className="fade-in-blur"
        style={{
          maxWidth: '1320px',
          width: '100%',
          margin: '0 auto',
          pointerEvents: 'none',
          flexShrink: 0,
        }}
      >
        <h1
          className="serif-italic"
          style={{
            margin: 0,
            fontSize: '30px',
            color: 'var(--ink)',
          }}
        >
          {t.archive.title}
        </h1>
        <p style={{ margin: '4px 0 0', fontSize: '12.5px', color: 'var(--ink-muted)' }}>
          {t.archive.subtitle}
        </p>
      </div>

      {/* Single-Page Living Depth Constellation Sky */}
      <div
        style={{
          position: 'relative',
          flex: 1,
          width: '100%',
          maxWidth: '1360px',
          margin: '0 auto',
        }}
      >
        {/* Whisper-thin constellation filament */}
        {sessionNodes.length >= 2 && (
          <svg
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none',
              opacity: isDraggingAny ? 0.08 : 0.18,
              transition: 'opacity 0.45s ease',
            }}
          >
            <path
              d={sessionNodes.map((n, i) => `${i === 0 ? 'M' : 'L'} ${n.x} ${n.y}`).join(' ')}
              fill="none"
              stroke="rgba(245, 240, 230, 0.24)"
              strokeWidth="0.16"
              strokeDasharray="0.9 1.8"
            />
          </svg>
        )}

        {/* Label-less Floating "+" Orb inside the constellation */}
        {(() => {
          const px = parallax.x * -14;
          const py = parallax.y * -10;
          const isPlusHover = hoveredId === '__plus__';
          return (
            <button
              type="button"
              aria-label={locale === 'ko' ? '새로운 기억 만들기' : 'Create new memory'}
              title={locale === 'ko' ? '새로운 기억 만들기' : 'Create new memory'}
              className="archive-cluster fade-in-blur"
              style={{
                all: 'unset',
                cursor: 'pointer',
                position: 'absolute',
                left: `calc(${plusNode.x}% + ${px.toFixed(1)}px)`,
                top: `calc(${plusNode.y}% + ${py.toFixed(1)}px)`,
                transform: `translate(-50%, -50%) scale(${isPlusHover ? 1.12 : Math.max(0.85, plusNode.scale)})`,
                opacity: isDraggingAny ? 0.32 : 0.96,
                zIndex: isPlusHover ? 35 : 22,
                transition: 'transform 0.45s cubic-bezier(0.3,1,0.4,1), opacity 0.4s ease',
              }}
              onMouseEnter={() => setHoveredId('__plus__')}
              onMouseLeave={() => setHoveredId((curr) => (curr === '__plus__' ? null : curr))}
              onClick={(e) => {
                e.stopPropagation();
                onCreateNew();
              }}
            >
              <span
                style={{
                  position: 'relative',
                  width: '74px',
                  height: '74px',
                  borderRadius: '2px',
                  display: 'grid',
                  placeItems: 'center',
                  color: 'var(--ink)',
                  background: 'rgba(20, 16, 13, 0.36)',
                  border: '1px solid rgba(245, 240, 230, 0.28)',
                  boxShadow: '0 0 40px 6px rgba(216, 190, 152, 0.16)',
                  backdropFilter: 'blur(12px)',
                  WebkitBackdropFilter: 'blur(12px)',
                }}
              >
                <Plus size={22} strokeWidth={1.4} />
              </span>
            </button>
          );
        })()}

        {/* Every Saved Memory Cluster: Click to Enter Dialogue · Drag to Trash to Delete */}
        {sessions.map((session, idx) => {
          const node = sessionNodes[idx];
          if (!node) return null;

          const goodOrbs = session.orbs.filter((o) => o.valence === 'good');
          const painOrbs = session.orbs.filter((o) => o.valence === 'pain');
          const isHovered = hoveredId === session.id;
          const isDraggingThis = drag?.sessionId === session.id && drag.moved;
          const overTrash = Boolean(isDraggingThis && drag?.overTrash);
          const sampleFrags = session.orbs.flatMap((o) => o.wordFragments).slice(0, 3);

          const depthFactor = 1 - node.depth * 0.65;
          const px = isDraggingThis ? 0 : parallax.x * -16 * depthFactor;
          const py = isDraggingThis ? 0 : parallax.y * -12 * depthFactor;
          const dragDx = isDraggingThis ? drag!.dx : 0;
          const dragDy = isDraggingThis ? drag!.dy : 0;

          const activeScale = overTrash
            ? 0.58
            : isDraggingThis
              ? Math.max(0.84, node.scale)
              : isHovered
                ? Math.max(node.scale * 1.12, 0.88)
                : node.scale;

          const depthOpacity = overTrash
            ? 0.65
            : isDraggingThis || isHovered
              ? 1
              : isDraggingAny
                ? 0.38
                : 1 - node.depth * 0.28;

          const depthBlur =
            isDraggingThis || isHovered ? 0 : node.depth > 0.65 ? (node.depth - 0.65) * 2.2 : 0;

          const titleVisible = !isDraggingThis && (node.showTitleAlways || isHovered);

          return (
            <div
              key={session.id}
              className="archive-cluster fade-in-blur"
              style={{
                position: 'absolute',
                left: `calc(${node.x}% + ${(px + dragDx).toFixed(1)}px)`,
                top: `calc(${node.y}% + ${(py + dragDy).toFixed(1)}px)`,
                transform: `translate(-50%, -50%) scale(${activeScale})`,
                opacity: depthOpacity,
                filter: depthBlur > 0.1 ? `blur(${depthBlur.toFixed(1)}px)` : 'none',
                zIndex: isDraggingThis ? 60 : isHovered ? 30 : Math.round(20 - node.depth * 10),
                cursor: isDraggingThis ? 'grabbing' : 'pointer',
                touchAction: 'none',
                userSelect: 'none',
                transition: isDraggingThis
                  ? 'transform 0.2s ease, opacity 0.2s ease'
                  : 'transform 0.55s cubic-bezier(0.3,1,0.4,1), opacity 0.5s ease, filter 0.5s ease',
                animation: isDraggingThis ? 'none' : undefined,
                animationDelay: `${(idx * 0.55) % 2.8}s`,
                animationDuration: `${7.2 + (idx % 4) * 0.7}s`,
              }}
              onMouseEnter={() => setHoveredId(session.id)}
              onMouseLeave={() => setHoveredId((curr) => (curr === session.id ? null : curr))}
              onPointerDown={(e) => handleClusterPointerDown(e, session)}
              onPointerMove={(e) => handleClusterPointerMove(e, session)}
              onPointerUp={(e) => handleClusterPointerUp(e, session)}
              onPointerCancel={(e) => handleClusterPointerUp(e, session)}
            >
              {/* Soft Translucent Orb Cluster Cloud */}
              <div className="archive-cluster-cloud" style={{ width: '196px', height: '148px' }}>
                <div className="archive-cluster-lobes" />

                {isHovered &&
                  !isDraggingThis &&
                  sampleFrags.map((frag, fi) => (
                    <span
                      key={fi}
                      className="orb-cue-fragment"
                      style={{
                        left: fi === 0 ? '2%' : fi === 1 ? '72%' : '18%',
                        top: fi === 0 ? '12%' : fi === 1 ? '16%' : '84%',
                        fontSize: '12px',
                        opacity: 0.92,
                        animationDelay: `${fi * 0.8}s`,
                      }}
                    >
                      {frag}
                    </span>
                  ))}

                {goodOrbs.slice(0, 3).map((orb, oi) => {
                  const p =
                    oi === 0
                      ? { x: 50, y: 42, w: 124, h: 72 }
                      : oi === 1
                        ? { x: 28, y: 66, w: 86, h: 52 }
                        : { x: 74, y: 60, w: 78, h: 48 };
                  return (
                    <div
                      key={orb.id}
                      className="memory-trace valence-good"
                      style={{
                        left: `${p.x}%`,
                        top: `${p.y}%`,
                        width: `${p.w}px`,
                        height: `${p.h}px`,
                        animation: 'none',
                      }}
                    >
                      <div className="trace-shutter-field">
                        <div className="trace-plane-primary" />
                        <div className="trace-plane-secondary" style={{ opacity: 0.72 }} />
                        <div className="trace-plane-core" style={{ opacity: 0.8 }} />
                      </div>
                      {orb.photo?.dataUrl && (
                        <div
                          className="trace-photo-smear"
                          style={{
                            backgroundImage: `url(${orb.photo.dataUrl})`,
                            opacity: 0.76,
                          }}
                        />
                      )}
                    </div>
                  );
                })}

                {goodOrbs.length === 0 && (
                  <div
                    className="memory-trace empty-seed"
                    style={{
                      left: '50%',
                      top: '48%',
                      width: '108px',
                      height: '76px',
                      animation: 'none',
                    }}
                  >
                    <div className="trace-shutter-field">
                      <div className="trace-plane-primary" />
                      <div className="trace-plane-core" style={{ opacity: 0.45 }} />
                    </div>
                  </div>
                )}

                {painOrbs.slice(0, 2).map((orb, pi) => {
                  const released = session.painDisposition === 'released';
                  return (
                    <div
                      key={orb.id}
                      className={`memory-trace valence-pain ${released ? 'after-released' : 'after-sink'}`}
                      style={{
                        left: `${72 - pi * 24}%`,
                        top: '76%',
                        width: released ? '28px' : '46px',
                        height: released ? '12px' : '58px',
                        animation: 'none',
                      }}
                    >
                      <div className="trace-shutter-field">
                        <div className="trace-plane-primary" />
                        {!released && <div className="trace-plane-core" style={{ opacity: 0.4 }} />}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Clean Title Only (zero sub-buttons!) */}
              <div
                style={{
                  textAlign: 'center',
                  marginTop: '4px',
                  maxWidth: '196px',
                  opacity: titleVisible ? 1 : 0,
                  transition: 'opacity 0.3s ease',
                  pointerEvents: 'none',
                }}
              >
                <div
                  className="serif-italic"
                  title={session.title}
                  style={{
                    fontSize: '19px',
                    color: 'var(--ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {session.title}
                </div>
                <div
                  style={{
                    fontSize: '11px',
                    letterSpacing: '0.16em',
                    fontVariantNumeric: 'tabular-nums',
                    color: 'var(--ink-muted)',
                    marginTop: '3px',
                  }}
                >
                  {session.orbs.length}
                </div>
              </div>
            </div>
          );
        })}

        {/* Bottom-Center Drag-to-Trash Drop Zone (rises gently when dragging any cluster) */}
        <div
          ref={trashZoneRef}
          style={{
            position: 'fixed',
            left: 0,
            right: 0,
            bottom: '34px',
            margin: '0 auto',
            width: 'fit-content',
            zIndex: 55,
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            gap: '8px',
            pointerEvents: 'none',
            opacity: isDraggingAny ? 1 : 0,
            transform: isDraggingAny
              ? drag?.overTrash
                ? 'translateY(0) scale(1.16)'
                : 'translateY(0) scale(1)'
              : 'translateY(18px) scale(0.88)',
            transition: 'opacity 0.3s ease, transform 0.3s cubic-bezier(0.3,1,0.4,1)',
          }}
        >
          <div
            style={{
              width: '58px',
              height: '58px',
              borderRadius: '2px',
              display: 'grid',
              placeItems: 'center',
              color: drag?.overTrash ? '#ffdcd3' : 'var(--ink)',
              background: drag?.overTrash ? 'rgba(226, 120, 96, 0.34)' : 'rgba(20, 16, 13, 0.58)',
              border: `1px solid ${
                drag?.overTrash ? 'rgba(226, 120, 96, 0.8)' : 'rgba(245, 240, 230, 0.24)'
              }`,
              boxShadow: drag?.overTrash
                ? '0 0 36px 8px rgba(226, 120, 96, 0.3)'
                : '0 12px 30px -10px rgba(0, 0, 0, 0.45)',
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
              transition: 'all 0.25s ease',
            }}
          >
            <Trash2 size={20} />
          </div>
          <span
            style={{
              fontSize: '11px',
              letterSpacing: '0.08em',
              color: drag?.overTrash ? '#ffdcd3' : 'var(--ink-soft)',
            }}
          >
          {drag?.overTrash
            ? locale === 'ko'
              ? '놓으면 삭제돼요'
              : 'Release to delete'
            : locale === 'ko'
              ? '여기로 끌어서 삭제'
              : 'Drag here to delete'}
        </span>
      </div>

      {/* Bottom-right subtle utility controls ("예시 채우기" & "모두 삭제") */}
      <div
        style={{
          position: 'fixed',
          right: '54px',
          bottom: '40px',
          zIndex: 35,
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          opacity: isDraggingAny ? 0.25 : 0.78,
          transition: 'opacity 0.3s ease',
        }}
      >
        <button
          type="button"
          className="glass-pill subtle fade-in-blur"
          onClick={(e) => {
            e.stopPropagation();
            onLoadDemo();
          }}
        >
          <Sparkles size={12} />
          {locale === 'ko' ? '예시 채우기' : 'Add samples'}
        </button>

        {sessions.length > 0 && (
          <button
            type="button"
            className="glass-pill subtle fade-in-blur"
            onClick={(e) => {
              e.stopPropagation();
              const msg =
                locale === 'ko'
                  ? `보관함의 모든 기억(${sessions.length}개)을 삭제할까요?`
                  : `Delete all ${sessions.length} saved memories?`;
              if (window.confirm(msg)) {
                onDeleteAllSessions();
              }
            }}
          >
            <Trash2 size={12} />
            {locale === 'ko' ? '모두 삭제' : 'Clear all'}
          </button>
        )}
      </div>
    </div>
    </main >
  );
};
