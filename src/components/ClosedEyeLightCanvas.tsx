import React, { useEffect, useRef } from 'react';
import type { LightSceneSpec, LightTransitionType } from '../modalities/light';
import { soundscapeEngine } from '../modalities/soundscape';

interface ClosedEyeLightCanvasProps {
  spec: LightSceneSpec;
  transitionType: LightTransitionType;
  transitionKey: string;
  pulseBoost: number;
  paused?: boolean;
}

interface RGB {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string): RGB {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean.padEnd(6, '0').slice(0, 6);
  const n = parseInt(full, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

function rgba(c: RGB, a: number): string {
  return `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Math.max(0, Math.min(1, a)).toFixed(3)})`;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Draws a complete single light scene onto the target 2D canvas context:
 *  - Full-bleed Ganzfeld luminance base (100% display coverage for closed-eyelid perception)
 *  - Scene-specific directional drift (Komorebi sunbeams, sunset wave swell, hearth pulse, rain shimmer)
 *  - Real-time audio-coupled warmth swell
 */
function renderSceneLayer(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  spec: LightSceneSpec,
  tSec: number,
  audioAmp: number,
  pulseBoost: number
) {
  const base = hexToRgb(spec.baseHex);
  const mid = hexToRgb(spec.midHex);
  const peak = hexToRgb(spec.peakHex);
  const accent = hexToRgb(spec.accentHex);

  const cycle = Math.max(4, spec.breathCycleSec);
  const breath = (Math.sin((tSec * Math.PI * 2) / cycle - Math.PI / 2) + 1) * 0.5; // 0..1
  const audioLift = audioAmp * spec.audioReactivity * 0.42;
  const lum = Math.min(1, spec.minLuminance + (spec.maxLuminance - spec.minLuminance) * breath + audioLift + pulseBoost);

  // 1. Full-bleed Ganzfeld base wash (ensures 100% of screen emits physical light)
  const bgGrad = ctx.createRadialGradient(
    w * (0.5 + Math.sin(tSec * 0.14) * 0.08),
    h * (0.48 + Math.cos(tSec * 0.11) * 0.06),
    Math.min(w, h) * 0.05,
    w * 0.5,
    h * 0.5,
    Math.max(w, h) * 0.92
  );
  bgGrad.addColorStop(0, rgba(mid, 0.42 + lum * 0.58));
  bgGrad.addColorStop(0.58, rgba(base, 0.72 + lum * 0.28));
  bgGrad.addColorStop(1, rgba(base, 0.96));

  ctx.fillStyle = '#090908';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. Full-screen eyelid Ganzfeld luminance breathing sheet (broad color-temperature flood)
  if (lum > 0.02) {
    ctx.globalCompositeOperation = 'screen';
    const floodAlpha = Math.max(0, Math.min(0.95, lum * 0.78));
    const flood = ctx.createRadialGradient(
      w * 0.5,
      h * 0.46,
      0,
      w * 0.5,
      h * 0.5,
      Math.max(w, h) * 0.88
    );
    flood.addColorStop(0, rgba(peak, floodAlpha));
    flood.addColorStop(0.55, rgba(mid, floodAlpha * 0.76));
    flood.addColorStop(1, rgba(base, floodAlpha * 0.35));
    ctx.fillStyle = flood;
    ctx.fillRect(0, 0, w, h);
  }

  // 3. Scene-specific directional motion (perceived as left/right & spatial warmth shifts behind closed eyelids)
  ctx.globalCompositeOperation = 'screen';
  const speed = spec.driftSpeed;

  if (spec.motionStyle === 'komorebi-sun') {
    // 3 slow drifting sunlit window shafts sweeping left <-> right across your face
    for (let i = 0; i < 3; i++) {
      const phase = tSec * speed * (0.52 + i * 0.14) + i * 2.15;
      const cx = w * (0.14 + ((Math.sin(phase) + 1) * 0.5) * 0.72);
      const cy = h * (0.36 + Math.cos(phase * 0.7) * 0.16);
      const rx = w * (0.36 + i * 0.08);
      const ry = h * (0.72 + i * 0.08);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(-0.26 + Math.sin(phase * 0.5) * 0.06);
      const beam = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(rx, ry));
      const a = Math.min(0.85, (0.32 + lum * 0.48) * (1 - i * 0.15));
      beam.addColorStop(0, rgba(peak, a));
      beam.addColorStop(0.45, rgba(accent, a * 0.55));
      beam.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.scale(rx / Math.max(rx, ry), ry / Math.max(rx, ry));
      ctx.fillStyle = beam;
      ctx.beginPath();
      ctx.arc(0, 0, Math.max(rx, ry), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  } else if (spec.motionStyle === 'sunset-swell') {
    // Horizontal horizon coral-amber wave swell coupled to ocean/sunset audio rhythm
    const swell = (Math.sin(tSec * speed * 1.6) + 1) * 0.5;
    const horizonY = h * (0.64 - swell * 0.14 - audioAmp * 0.08);
    const waveGrad = ctx.createLinearGradient(0, h, 0, h * 0.06);
    waveGrad.addColorStop(0, rgba(base, 0.42 + lum * 0.45));
    waveGrad.addColorStop(0.38, rgba(mid, 0.52 + lum * 0.42));
    waveGrad.addColorStop(0.72, rgba(peak, 0.36 + (lum + audioAmp * 0.3) * 0.48));
    waveGrad.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = waveGrad;
    ctx.fillRect(0, 0, w, h);

    // Moving sunlit reflection band across left/right eye field
    const sunX = w * (0.5 + Math.sin(tSec * speed * 0.85) * 0.28);
    const sunOrb = ctx.createRadialGradient(sunX, horizonY, 0, sunX, horizonY, Math.max(w, h) * 0.62);
    sunOrb.addColorStop(0, rgba(peak, Math.min(0.92, 0.48 + lum * 0.42)));
    sunOrb.addColorStop(0.5, rgba(accent, 0.35 + lum * 0.26));
    sunOrb.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = sunOrb;
    ctx.fillRect(0, 0, w, h);
  } else if (spec.motionStyle === 'hearth-pulse') {
    // Deep, enveloping warm honey-gold tungsten breathing glow
    const radius = Math.max(w, h) * (0.52 + breath * 0.3 + audioAmp * 0.14);
    const ox = w * (0.5 + Math.sin(tSec * 0.16) * 0.07);
    const oy = h * (0.52 + Math.cos(tSec * 0.13) * 0.05);
    const hearth = ctx.createRadialGradient(ox, oy, 0, ox, oy, radius);
    hearth.addColorStop(0, rgba(peak, Math.min(0.95, 0.42 + lum * 0.52)));
    hearth.addColorStop(0.46, rgba(accent, 0.34 + lum * 0.38));
    hearth.addColorStop(0.82, rgba(mid, 0.16 + lum * 0.22));
    hearth.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = hearth;
    ctx.fillRect(0, 0, w, h);
  } else if (spec.motionStyle === 'rain-shimmer') {
    // Soft vertical/diagonal mist veils that ripple gently with rain sound energy
    for (let i = 0; i < 4; i++) {
      const p = tSec * speed * (0.9 + i * 0.22) + i * 1.7;
      const cx = w * (0.12 + i * 0.25 + Math.sin(p * 0.6) * 0.08);
      const cy = h * (0.25 + ((p * 0.16) % 0.65));
      const shimmer = ctx.createRadialGradient(cx, cy, 0, cx, cy, Math.max(w, h) * 0.46);
      const a = Math.min(0.75, (0.16 + lum * 0.44 + audioAmp * 0.22) * (i % 2 === 0 ? 1 : 0.72));
      shimmer.addColorStop(0, rgba(peak, a));
      shimmer.addColorStop(0.5, rgba(accent, a * 0.45));
      shimmer.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = shimmer;
      ctx.fillRect(0, 0, w, h);
    }
  } else if (spec.motionStyle === 'dawn-return') {
    // Open morning daylight wash evenly warming the whole display
    const morning = ctx.createRadialGradient(w * 0.5, h * 0.38, 0, w * 0.5, h * 0.48, Math.max(w, h) * 0.92);
    morning.addColorStop(0, rgba(peak, 0.72 + lum * 0.26));
    morning.addColorStop(0.65, rgba(mid, 0.55 + lum * 0.3));
    morning.addColorStop(1, rgba(base, 0.4));
    ctx.fillStyle = morning;
    ctx.fillRect(0, 0, w, h);
  } else {
    // twilight-still: quiet shaded cool breath (intentionally dim for painful/silence scenes)
    const still = ctx.createRadialGradient(w * 0.5, h * 0.5, 0, w * 0.5, h * 0.5, Math.max(w, h) * 0.72);
    still.addColorStop(0, rgba(peak, lum * 0.42));
    still.addColorStop(0.6, rgba(mid, lum * 0.26));
    still.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = still;
    ctx.fillRect(0, 0, w, h);
  }

  ctx.globalCompositeOperation = 'source-over';
}

export const ClosedEyeLightCanvas: React.FC<ClosedEyeLightCanvasProps> = ({
  spec,
  transitionType,
  transitionKey,
  pulseBoost,
  paused = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const offPrevRef = useRef<HTMLCanvasElement | null>(null);
  const offNextRef = useRef<HTMLCanvasElement | null>(null);

  const curSpecRef = useRef<LightSceneSpec>(spec);
  const prevSpecRef = useRef<LightSceneSpec | null>(null);
  const transTypeRef = useRef<LightTransitionType>(transitionType);
  const transStartRef = useRef<number>(0);
  const transDurRef = useRef<number>(3.4);
  const lastKeyRef = useRef<string>(transitionKey);
  const pulseRef = useRef<number>(pulseBoost);
  const pausedRef = useRef<boolean>(paused);

  pulseRef.current = pulseBoost;
  pausedRef.current = paused;

  // Trigger scene-matched transition whenever transitionKey changes
  useEffect(() => {
    if (transitionKey !== lastKeyRef.current) {
      prevSpecRef.current = curSpecRef.current;
      curSpecRef.current = spec;
      transTypeRef.current = transitionType;
      transStartRef.current = performance.now();
      transDurRef.current =
        transitionType === 'dawn-rise'
          ? 3.8
          : transitionType === 'curtain-drift'
            ? 3.2
            : transitionType === 'warm-bloom'
              ? 3.0
              : transitionType === 'room-open'
                ? 3.4
                : 2.6;
      lastKeyRef.current = transitionKey;
    } else {
      curSpecRef.current = spec;
    }
  }, [spec, transitionType, transitionKey]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!offPrevRef.current) offPrevRef.current = document.createElement('canvas');
    if (!offNextRef.current) offNextRef.current = document.createElement('canvas');
    const offPrev = offPrevRef.current;
    const offNext = offNextRef.current;
    const prevCtx = offPrev.getContext('2d')!;
    const nextCtx = offNext.getContext('2d')!;

    // Render at crisp half-resolution (smooth blur + effortless 60fps across full 4K/Retina laptop displays)
    const resize = () => {
      const w = Math.max(320, Math.round(window.innerWidth * 0.5));
      const h = Math.max(200, Math.round(window.innerHeight * 0.5));
      canvas.width = w;
      canvas.height = h;
      offPrev.width = w;
      offPrev.height = h;
      offNext.width = w;
      offNext.height = h;
    };
    resize();
    window.addEventListener('resize', resize);

    let raf = 0;
    let tSec = 0;
    let lastNow = performance.now();
    let smoothAudio = 0;

    const frame = (now: number) => {
      const dt = Math.min(0.08, (now - lastNow) / 1000);
      lastNow = now;
      if (!pausedRef.current) {
        tSec += dt;
      }

      // Smooth audio envelope for organic sound-coupled light swells
      const rawAudio = soundscapeEngine.getLiveAmplitude();
      const coeff = rawAudio > smoothAudio ? 0.085 : 0.032;
      smoothAudio += (rawAudio - smoothAudio) * coeff;

      const w = canvas.width;
      const h = canvas.height;
      const activeSpec = curSpecRef.current;
      const prevSpec = prevSpecRef.current;
      const elapsedTrans = (now - transStartRef.current) / 1000;
      const rawP = prevSpec ? Math.min(1, Math.max(0, elapsedTrans / transDurRef.current)) : 1;
      const p = smoothstep(0, 1, rawP);

      if (rawP >= 1 || !prevSpec) {
        prevSpecRef.current = null;
        renderSceneLayer(ctx, w, h, activeSpec, tSec, smoothAudio, pulseRef.current);
      } else {
        // Render previous & incoming scenes and composite with scene-matched optical transition!
        renderSceneLayer(prevCtx, w, h, prevSpec, tSec, smoothAudio, 0);
        renderSceneLayer(nextCtx, w, h, activeSpec, tSec, smoothAudio, pulseRef.current);

        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = 1;
        ctx.drawImage(offPrev, 0, 0);

        const tType = transTypeRef.current;

        if (tType === 'dawn-rise') {
          // Horizon Dawn Wipe: warm light rises steadily from bottom to top, pushing darkness upward!
          const frontY = h * (1.25 - p * 1.5);
          const feather = h * 0.42;

          nextCtx.save();
          nextCtx.globalCompositeOperation = 'destination-in';
          const mask = nextCtx.createLinearGradient(0, frontY - feather, 0, frontY + feather);
          mask.addColorStop(0, 'rgba(0,0,0,0)');
          mask.addColorStop(1, 'rgba(0,0,0,1)');
          nextCtx.fillStyle = mask;
          nextCtx.fillRect(0, 0, w, h);
          nextCtx.restore();

          ctx.drawImage(offNext, 0, 0);

          // Luminous golden horizon edge gliding upward across the eyelids
          const edgeAlpha = Math.sin(p * Math.PI) * 0.58;
          if (edgeAlpha > 0.01) {
            const peakRgb = hexToRgb(activeSpec.peakHex);
            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            const band = ctx.createLinearGradient(0, frontY - feather * 0.7, 0, frontY + feather * 0.7);
            band.addColorStop(0, 'rgba(0,0,0,0)');
            band.addColorStop(0.5, rgba(peakRgb, edgeAlpha));
            band.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = band;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
          }
        } else if (tType === 'curtain-drift') {
          // Sunlit Curtain Drift: directional light sweeps left-to-right across the display
          const frontX = w * (-0.25 + p * 1.5);
          const feather = w * 0.42;

          nextCtx.save();
          nextCtx.globalCompositeOperation = 'destination-in';
          const mask = nextCtx.createLinearGradient(frontX - feather, 0, frontX + feather, 0);
          mask.addColorStop(0, 'rgba(0,0,0,1)');
          mask.addColorStop(1, 'rgba(0,0,0,0)');
          nextCtx.fillStyle = mask;
          nextCtx.fillRect(0, 0, w, h);
          nextCtx.restore();

          ctx.drawImage(offNext, 0, 0);

          const edgeAlpha = Math.sin(p * Math.PI) * 0.44;
          if (edgeAlpha > 0.01) {
            const peakRgb = hexToRgb(activeSpec.peakHex);
            ctx.save();
            ctx.globalCompositeOperation = 'screen';
            const band = ctx.createLinearGradient(frontX - feather * 0.65, 0, frontX + feather * 0.65, 0);
            band.addColorStop(0, 'rgba(0,0,0,0)');
            band.addColorStop(0.5, rgba(peakRgb, edgeAlpha));
            band.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = band;
            ctx.fillRect(0, 0, w, h);
            ctx.restore();
          }
        } else if (tType === 'warm-bloom' || tType === 'room-open') {
          // Radial Warm Bloom: new scene expands smoothly from the center outward
          const maxR = Math.hypot(w, h) * 0.78;
          const curR = maxR * (0.12 + p * 1.15);

          nextCtx.save();
          nextCtx.globalCompositeOperation = 'destination-in';
          const mask = nextCtx.createRadialGradient(w * 0.5, h * 0.48, curR * 0.35, w * 0.5, h * 0.48, curR);
          mask.addColorStop(0, 'rgba(0,0,0,1)');
          mask.addColorStop(1, 'rgba(0,0,0,0)');
          nextCtx.fillStyle = mask;
          nextCtx.fillRect(0, 0, w, h);
          nextCtx.restore();

          ctx.drawImage(offNext, 0, 0);
        } else {
          // Mist Dissolve: smooth full-bleed crossfade
          ctx.save();
          ctx.globalAlpha = p;
          ctx.drawImage(offNext, 0, 0);
          ctx.restore();
        }
      }

      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', resize);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 121,
        pointerEvents: 'none',
        filter: 'blur(18px) saturate(1.12)',
        transform: 'scale(1.06)',
      }}
    />
  );
};
