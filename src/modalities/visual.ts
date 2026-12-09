import type { MemoryOrb } from '../types/memory';
import { buildApiHeaders, type BlurStyle, type ModalityConfig } from './config';
import { translateOrbSensoryAtmosphere } from './sensoryTranslation';

/**
 * Visual Modality Module (Orb Blur, Texture & Optional Abstract Image Gen)
 * -----------------------------------------------------------------------
 * Principle 1: Atmosphere over information. Imperfect, low detail.
 * Principle 2: Uploaded photos are softened/blurred inside the orb.
 *              For memories without photos, pure light/gradient orb is default;
 *              experimental abstract image generation can be toggled in Modality Lab
 *              (strictly non-figurative: no faces, no people, no legible details).
 */

export function getOrbPhotoFilterStyle(
  blurStyle: BlurStyle,
  blurRadiusPx: number,
  valence: 'good' | 'pain',
  isAfterSink = false
): React.CSSProperties {
  const extraBlur = isAfterSink ? 4 : 0;
  const r = blurRadiusPx + extraBlur;

  switch (blurStyle) {
    case 'frosted-glass':
      return {
        filter: `blur(${Math.round(r * 1.15)}px) saturate(${valence === 'pain' ? 0.55 : 0.95}) brightness(1.06)`,
        opacity: isAfterSink ? 0.45 : 0.72,
      };
    case 'radial-veil':
      return {
        filter: `blur(${Math.round(r * 0.85)}px) saturate(${valence === 'pain' ? 0.6 : 0.9}) contrast(0.92)`,
        opacity: isAfterSink ? 0.42 : 0.76,
        maskImage: 'radial-gradient(circle, rgba(0,0,0,0.95) 38%, rgba(0,0,0,0.25) 74%, transparent 100%)',
        WebkitMaskImage:
          'radial-gradient(circle, rgba(0,0,0,0.95) 38%, rgba(0,0,0,0.25) 74%, transparent 100%)',
      };
    case 'film-haze':
      return {
        filter: `blur(${Math.round(r * 0.9)}px) sepia(${valence === 'good' ? 0.22 : 0.08}) saturate(${
          valence === 'pain' ? 0.52 : 1.05
        }) brightness(${valence === 'good' ? 1.06 : 0.92})`,
        opacity: isAfterSink ? 0.44 : 0.75,
      };
    case 'dreamy-gaussian':
    default:
      return {
        filter: `blur(${r}px) saturate(${valence === 'pain' ? 0.62 : 0.9})`,
        opacity: isAfterSink ? 0.45 : 0.74,
      };
  }
}

/**
 * Generates an abstract, painterly light-and-fog wash locally on an offscreen canvas.
 * Zero faces, zero objects — strictly derived from the orb's user-mentioned atmosphere.
 */
export function generateProceduralAbstractWash(orb: MemoryOrb): string {
  const atmo = translateOrbSensoryAtmosphere(orb);
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  // Base gradient
  const baseGrad = ctx.createLinearGradient(0, 0, 512, 512);
  baseGrad.addColorStop(0, atmo.secondaryHex);
  baseGrad.addColorStop(0.55, atmo.primaryHex);
  baseGrad.addColorStop(1, orb.valence === 'pain' ? '#2c3743' : '#73825c');
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, 512, 512);

  // Deterministic seed from orb id
  let seed = 0;
  for (let i = 0; i < orb.id.length; i++) seed = (seed * 31 + orb.id.charCodeAt(i)) >>> 0;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };

  // Soft bokeh light clouds
  for (let i = 0; i < 6; i++) {
    const x = 90 + rand() * 330;
    const y = 90 + rand() * 330;
    const rad = 110 + rand() * 170;
    const g = ctx.createRadialGradient(x, y, 8, x, y, rad);
    g.addColorStop(0, i % 2 === 0 ? 'rgba(255,252,240,0.62)' : `${atmo.secondaryHex}aa`);
    g.addColorStop(0.6, `${atmo.primaryHex}33`);
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rad, 0, Math.PI * 2);
    ctx.fill();
  }

  return canvas.toDataURL('image/jpeg', 0.86);
}

/**
 * Experimental: generates an abstract, detail-free atmospheric image via either
 * local procedural canvas or AI (OpenAI / Gemini) when enabled in Modality Lab.
 */
export async function generateAbstractImageForOrb(
  orb: MemoryOrb,
  config: ModalityConfig
): Promise<string> {
  if (config.visual.abstractGenProvider === 'procedural-canvas') {
    return generateProceduralAbstractWash(orb);
  }

  try {
    const cuesText = orb.cues.map((c) => `${c.label}${c.detail ? ` (${c.detail})` : ''}`).join(', ');
    const res = await fetch('/api/image/abstract', {
      method: 'POST',
      headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        provider: config.visual.abstractGenProvider,
        style: config.visual.abstractGenStyle || 'clue-object',
        valence: orb.valence,
        title: orb.title,
        summary: orb.summary,
        cuesText: cuesText || orb.title,
      }),
    });
    if (!res.ok) throw new Error(`Abstract image error ${res.status}`);
    const data = await res.json();
    if (data.dataUrl) return data.dataUrl;
  } catch (err) {
    console.warn('[Visual] Falling back to procedural abstract wash:', err);
  }

  return generateProceduralAbstractWash(orb);
}
