import React, { useEffect, useMemo, useRef, useState } from 'react';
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

interface WorldNode {
  x: number; // world px relative to canvas center (0, 0)
  y: number; // world px relative to canvas center (0, 0)
  scale: number;
  depth: number;
  showTitleAlways: boolean;
}

/**
 * Infinite-canvas Obsidian-style constellation layout in world-space pixels.
 * Slot 0 is the center "+" node at (0, 0); saved sessions expand gracefully outward
 * with generous breathing room so clusters NEVER crowd or smear into each other.
 */
function computeInfiniteSky(count: number): WorldNode[] {
  if (count === 0) return [];
  if (count === 1) {
    return [{ x: 0, y: 0, scale: 1.0, depth: 0, showTitleAlways: false }];
  }
  if (count === 2) {
    return [
      { x: -102, y: -6, scale: 1.0, depth: 0, showTitleAlways: false },
      { x: 102, y: 10, scale: 0.98, depth: 0, showTitleAlways: true },
    ];
  }
  if (count === 3) {
    return [
      { x: 0, y: -14, scale: 0.96, depth: 0, showTitleAlways: false },
      { x: -162, y: 18, scale: 0.98, depth: 0.05, showTitleAlways: true },
      { x: 168, y: -12, scale: 0.94, depth: 0.12, showTitleAlways: true },
    ];
  }
  if (count === 4) {
    return [
      { x: 38, y: -22, scale: 0.94, depth: 0, showTitleAlways: false },
      { x: -178, y: -28, scale: 0.96, depth: 0.04, showTitleAlways: true },
      { x: -46, y: 132, scale: 0.94, depth: 0.1, showTitleAlways: true },
      { x: 168, y: 74, scale: 0.92, depth: 0.14, showTitleAlways: true },
    ];
  }

  const GOLDEN_ANGLE = 2.39996323;
  const nodes: WorldNode[] = [{ x: 0, y: -10, scale: 0.94, depth: 0, showTitleAlways: false }];

  for (let i = 1; i < count; i++) {
    const t = count <= 2 ? 0 : (i - 1) / (count - 2);
    const angle = i * GOLDEN_ANGLE - 0.55;
    const radius = 112 + Math.sqrt(i) * 116;
    const x = Math.cos(angle) * radius * 1.14;
    const y = Math.sin(angle) * radius * 0.84;
    const scale = Math.max(0.78, 0.98 - t * 0.16);

    nodes.push({
      x,
      y,
      scale,
      depth: t * 0.65,
      showTitleAlways: true,
    });
  }

  // Compact, intimate spacing at 100% — expands cleanly as you zoom in
  const minGapX = 172;
  const minGapY = 132;

  for (let iter = 0; iter < 20; iter++) {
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
          if (i === 0) {
            nodes[j].x += px * 1.4;
            nodes[j].y += py * 1.4;
          } else {
            nodes[i].x -= px;
            nodes[i].y -= py;
            nodes[j].x += px;
            nodes[j].y += py;
          }
        }
      }
    }
  }

  return nodes;
}

const MIN_ZOOM = 0.45;
const MAX_ZOOM = 2.8;
const POSITIONS_STORAGE_KEY = 'relive_archive_positions_v1';

function loadSavedPositions(): Record<string, { x: number; y: number }> {
  try {
    const raw = localStorage.getItem(POSITIONS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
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
  const [customPositions, setCustomPositions] = useState<Record<string, { x: number; y: number }>>(loadSavedPositions);
  const [drag, setDrag] = useState<{
    sessionId: string;
    origX: number;
    origY: number;
    startX: number;
    startY: number;
    dx: number;
    dy: number;
    moved: boolean;
    overTrash: boolean;
  } | null>(null);

  // Infinite canvas camera (pan in screen px + zoom)
  const defaultZoom = sessions.length <= 4 ? 1 : sessions.length <= 8 ? 0.9 : 0.78;
  const [camera, setCamera] = useState<{ x: number; y: number; zoom: number }>({
    x: 0,
    y: 0,
    zoom: defaultZoom,
  });
  const [isPanning, setIsPanning] = useState(false);
  const [smoothCamera, setSmoothCamera] = useState(false);

  const skyRef = useRef<HTMLDivElement | null>(null);
  const trashZoneRef = useRef<HTMLDivElement | null>(null);
  const panStartRef = useRef<{ pointerId: number; startX: number; startY: number; camX: number; camY: number } | null>(
    null
  );
  const cameraRef = useRef(camera);
  cameraRef.current = camera;

  // Slot 0 near origin is the label-less floating "+" orb
  const allNodes = useMemo(() => computeInfiniteSky(sessions.length + 1), [sessions.length]);
  const plusNode = allNodes[0] || { x: 0, y: 0, scale: 1, depth: 0, showTitleAlways: false };
  const sessionNodes = allNodes.slice(1);

  // Non-passive wheel listener: wheel scroll & trackpad pinch smoothly zoom around cursor (up to 2.8x);
  // horizontal swipe or background drag pans cleanly across the canvas!
  useEffect(() => {
    const el = skyRef.current;
    if (!el) return;

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      setSmoothCamera(false);
      const cur = cameraRef.current;

      const isPinch = e.ctrlKey || e.metaKey;
      const isHorizontalPan = !isPinch && Math.abs(e.deltaX) > Math.abs(e.deltaY) * 1.25;

      if (isHorizontalPan) {
        setCamera({
          x: cur.x - e.deltaX,
          y: cur.y - e.deltaY,
          zoom: cur.zoom,
        });
      } else {
        // Cursor-anchored smooth zoom (both trackpad pinch and regular scroll wheel / two-finger vertical scroll!)
        const rect = el.getBoundingClientRect();
        const cx = e.clientX - (rect.left + rect.width / 2);
        const cy = e.clientY - (rect.top + rect.height / 2);
        const speed = isPinch ? 0.0095 : 0.0028;
        const factor = Math.exp(-e.deltaY * speed);
        const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, cur.zoom * factor));
        const ratio = nextZoom / cur.zoom;
        const nextX = cx - (cx - cur.x) * ratio;
        const nextY = cy - (cy - cur.y) * ratio;
        setCamera({ x: nextX, y: nextY, zoom: nextZoom });
      }
    };

    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLElement>) => {
    const nx = e.clientX / window.innerWidth - 0.5;
    const ny = e.clientY / window.innerHeight - 0.5;
    setParallax({ x: nx, y: ny });
  };

  const handleSkyPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    setSmoothCamera(false);
    setIsPanning(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {}
    panStartRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      camX: cameraRef.current.x,
      camY: cameraRef.current.y,
    };
  };

  const handleSkyPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const ps = panStartRef.current;
    if (!ps || ps.pointerId !== e.pointerId) return;
    setCamera((prev) => ({
      ...prev,
      x: ps.camX + (e.clientX - ps.startX),
      y: ps.camY + (e.clientY - ps.startY),
    }));
  };

  const handleSkyPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const ps = panStartRef.current;
    if (!ps || ps.pointerId !== e.pointerId) return;
    panStartRef.current = null;
    setIsPanning(false);
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {}
  };

  const handleRecenter = () => {
    setSmoothCamera(true);
    setCamera({ x: 0, y: 0, zoom: defaultZoom });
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

  const saveCustomPositions = (next: Record<string, { x: number; y: number }>) => {
    setCustomPositions(next);
    try {
      localStorage.setItem(POSITIONS_STORAGE_KEY, JSON.stringify(next));
    } catch {}
  };

  const handleClusterPointerDown = (
    e: React.PointerEvent,
    session: MemoryMapSession,
    origPos: { x: number; y: number }
  ) => {
    e.stopPropagation();
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    setDrag({
      sessionId: session.id,
      origX: origPos.x,
      origY: origPos.y,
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
      const next = { ...customPositions };
      delete next[session.id];
      saveCustomPositions(next);
      onDeleteSession(session.id);
      return;
    }

    // Drop anywhere on the canvas -> persist new freeform world position!
    const z = cameraRef.current.zoom || 1;
    const nextX = Math.round((currentDrag.origX + currentDrag.dx / z) * 10) / 10;
    const nextY = Math.round((currentDrag.origY + currentDrag.dy / z) * 10) / 10;
    saveCustomPositions({
      ...customPositions,
      [session.id]: { x: nextX, y: nextY },
    });
  };

  const isDraggingAny = Boolean(drag?.moved);
  const hasHoveredSession = Boolean(hoveredId && hoveredId !== '__plus__' && !isDraggingAny && !isPanning);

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

      {/* Infinite Pan & Zoom Living Constellation Canvas */}
      <div
        ref={skyRef}
        onPointerDown={handleSkyPointerDown}
        onPointerMove={handleSkyPointerMove}
        onPointerUp={handleSkyPointerUp}
        onPointerCancel={handleSkyPointerUp}
        onDoubleClick={handleRecenter}
        style={{
          position: 'relative',
          flex: 1,
          width: '100%',
          overflow: 'visible',
          cursor: isPanning ? 'grabbing' : 'grab',
          touchAction: 'none',
          userSelect: 'none',
        }}
      >
        {/* Transformed Infinite World Layer centered at (50%, 50%) */}
        <div
          style={{
            position: 'absolute',
            left: '50%',
            top: '50%',
            width: 0,
            height: 0,
            transform: `translate3d(${camera.x.toFixed(1)}px, ${camera.y.toFixed(1)}px, 0) scale(${camera.zoom.toFixed(3)})`,
            transformOrigin: '0 0',
            transition: smoothCamera ? 'transform 0.42s cubic-bezier(0.22, 1, 0.36, 1)' : 'none',
            willChange: 'transform',
          }}
        >
          {/* Label-less Floating "+" Orb inside the constellation */}
          {(() => {
            const px = isPanning ? 0 : parallax.x * -14;
            const py = isPanning ? 0 : parallax.y * -10;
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
                  left: `${(plusNode.x + px).toFixed(1)}px`,
                  top: `${(plusNode.y + py).toFixed(1)}px`,
                  transform: `translate(-50%, -50%) scale(${
                    isPlusHover ? 1.12 : hasHoveredSession ? 0.88 : Math.max(0.85, plusNode.scale)
                  })`,
                  opacity: isDraggingAny ? 0.28 : hasHoveredSession ? 0.24 : 0.96,
                  filter: hasHoveredSession ? 'blur(2.2px)' : 'none',
                  zIndex: isPlusHover ? 35 : 22,
                  transition: 'transform 0.45s cubic-bezier(0.3,1,0.4,1), opacity 0.45s ease, filter 0.45s ease',
                }}
                onPointerDown={(e) => e.stopPropagation()}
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

          {/* Every Saved Memory Cluster: Hover Focus Dimming + Inner Shard Unfold · Click to Enter · Drag to Move or Trash */}
          {sessions.map((session, idx) => {
            const node = sessionNodes[idx];
            if (!node) return null;

            const basePos = customPositions[session.id] || { x: node.x, y: node.y };
            const goodOrbs = session.orbs.filter((o) => o.valence === 'good');
            const painOrbs = session.orbs.filter((o) => o.valence === 'pain');
            const isHovered = hoveredId === session.id && !isPanning;
            const isDimmedByOtherHover = hasHoveredSession && !isHovered;
            const isDraggingThis = drag?.sessionId === session.id && drag.moved;
            const overTrash = Boolean(isDraggingThis && drag?.overTrash);
            const sampleFrags = session.orbs.flatMap((o) => o.wordFragments).slice(0, 3);

            const depthFactor = 1 - node.depth * 0.55;
            const px = isDraggingThis || isPanning ? 0 : parallax.x * -16 * depthFactor;
            const py = isDraggingThis || isPanning ? 0 : parallax.y * -12 * depthFactor;
            const dragDx = isDraggingThis ? drag!.dx / camera.zoom : 0;
            const dragDy = isDraggingThis ? drag!.dy / camera.zoom : 0;

            const activeScale = overTrash
              ? 0.58
              : isDraggingThis
                ? Math.max(0.86, node.scale)
                : isHovered
                  ? Math.max(node.scale * 1.14, 1.04)
                  : isDimmedByOtherHover
                    ? node.scale * 0.93
                    : node.scale;

            const depthOpacity = overTrash
              ? 0.65
              : isDraggingThis || isHovered
                ? 1
                : isDraggingAny
                  ? 0.34
                  : isDimmedByOtherHover
                    ? 0.2
                    : 1 - node.depth * 0.24;

            const depthBlur =
              isDraggingThis || isHovered
                ? 0
                : isDimmedByOtherHover
                  ? 2.8
                  : node.depth > 0.65
                    ? (node.depth - 0.65) * 2.0
                    : 0;

            const titleVisible = !isDraggingThis && (node.showTitleAlways || isHovered);

            return (
              <div
                key={session.id}
                className="archive-cluster fade-in-blur"
                style={{
                  position: 'absolute',
                  left: `${(basePos.x + px + dragDx).toFixed(1)}px`,
                  top: `${(basePos.y + py + dragDy).toFixed(1)}px`,
                  transform: `translate(-50%, -50%) scale(${activeScale})`,
                  opacity: depthOpacity,
                  filter: depthBlur > 0.1 ? `blur(${depthBlur.toFixed(1)}px)` : 'none',
                  zIndex: isDraggingThis ? 60 : isHovered ? 42 : Math.round(20 - node.depth * 10),
                  cursor: isDraggingThis ? 'grabbing' : 'pointer',
                  touchAction: 'none',
                  userSelect: 'none',
                  transition: isDraggingThis
                    ? 'transform 0.2s ease, opacity 0.2s ease'
                    : 'transform 0.52s cubic-bezier(0.22,1,0.36,1), opacity 0.45s ease, filter 0.45s ease',
                  animation: isDraggingThis ? 'none' : undefined,
                  animationDelay: `${(idx * 0.55) % 2.8}s`,
                  animationDuration: `${7.2 + (idx % 4) * 0.7}s`,
                }}
                onMouseEnter={() => setHoveredId(session.id)}
                onMouseLeave={() => setHoveredId((curr) => (curr === session.id ? null : curr))}
                onPointerDown={(e) => handleClusterPointerDown(e, session, basePos)}
                onPointerMove={(e) => handleClusterPointerMove(e, session)}
                onPointerUp={(e) => handleClusterPointerUp(e, session)}
                onPointerCancel={(e) => handleClusterPointerUp(e, session)}
              >
                {/* Soft Translucent Orb Cluster Cloud (inner shards gently unfold on hover!) */}
                <div className="archive-cluster-cloud" style={{ width: '196px', height: '148px' }}>
                  <div
                    className="archive-cluster-lobes"
                    style={{
                      opacity: isHovered ? 1 : 0.75,
                      transform: isHovered ? 'scale(1.12)' : 'scale(1)',
                      transition: 'transform 0.55s cubic-bezier(0.22,1,0.36,1), opacity 0.45s ease',
                    }}
                  />

                  {isHovered &&
                    !isDraggingThis &&
                    sampleFrags.map((frag, fi) => (
                      <span
                        key={fi}
                        className="orb-cue-fragment"
                        style={{
                          left: fi === 0 ? '-6%' : fi === 1 ? '76%' : '14%',
                          top: fi === 0 ? '4%' : fi === 1 ? '10%' : '90%',
                          fontSize: '12px',
                          opacity: 0.94,
                          animationDelay: `${fi * 0.6}s`,
                        }}
                      >
                        {frag}
                      </span>
                    ))}

                  {goodOrbs.slice(0, 3).map((orb, oi) => {
                    const rest =
                      oi === 0
                        ? { x: 50, y: 44, w: 118, h: 68 }
                        : oi === 1
                          ? { x: 30, y: 64, w: 82, h: 48 }
                          : { x: 72, y: 58, w: 74, h: 46 };
                    const unfolded =
                      oi === 0
                        ? { x: 50, y: 34, w: 128, h: 74 }
                        : oi === 1
                          ? { x: 16, y: 70, w: 90, h: 54 }
                          : { x: 86, y: 62, w: 82, h: 50 };
                    const p = isHovered && !isDraggingThis ? unfolded : rest;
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
                          transition:
                            'left 0.55s cubic-bezier(0.22,1,0.36,1), top 0.55s cubic-bezier(0.22,1,0.36,1), width 0.55s ease, height 0.55s ease',
                        }}
                      >
                        <div className="trace-shutter-field">
                          <div className="trace-plane-primary" />
                          <div className="trace-plane-secondary" style={{ opacity: 0.72 }} />
                          <div className="trace-plane-core" style={{ opacity: isHovered ? 0.92 : 0.76 }} />
                        </div>
                        {orb.photo?.dataUrl && (
                          <div
                            className="trace-photo-smear"
                            style={{
                              backgroundImage: `url(${orb.photo.dataUrl})`,
                              opacity: isHovered ? 0.88 : 0.72,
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
                    const painX = isHovered && !isDraggingThis ? 78 - pi * 34 : 72 - pi * 24;
                    const painY = isHovered && !isDraggingThis ? 84 : 76;
                    return (
                      <div
                        key={orb.id}
                        className={`memory-trace valence-pain ${released ? 'after-released' : 'after-sink'}`}
                        style={{
                          left: `${painX}%`,
                          top: `${painY}%`,
                          width: released ? '28px' : '46px',
                          height: released ? '12px' : '58px',
                          animation: 'none',
                          transition: 'left 0.55s cubic-bezier(0.22,1,0.36,1), top 0.55s cubic-bezier(0.22,1,0.36,1)',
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
                    marginTop: '6px',
                    maxWidth: isHovered ? '280px' : '210px',
                    opacity: titleVisible ? 1 : 0,
                    transition: 'opacity 0.3s ease, max-width 0.35s ease',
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
        </div>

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
        onPointerDown={(e) => e.stopPropagation()}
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
