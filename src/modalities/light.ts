import type { MemoryOrb } from '../types/memory';
import type { ModalityConfig } from './config';
import { translateOrbSensoryAtmosphere } from './sensoryTranslation';

/**
 * Closed-Eye Screen Light Engine (Stage 3 Fullscreen Light)
 * ---------------------------------------------------------
 * Optically tuned for a user sitting in front of a laptop with eyes CLOSED:
 *  - Closed eyelids transmit warm long-wavelength amber/coral/gold light (580–680nm)
 *    far more strongly than dim cool slate, creating unmistakable physical contrast
 *    between shaded painful moments and sunlit good memories.
 *  - Combines full-bleed Ganzfeld luminance breathing, slow left-to-right Komorebi
 *    window light drift (perceived as subtle left/right eye brightness shift),
 *    real-time audio-coupled luminance swells, and scene-matched transitions
 *    (Horizon Dawn Wipe, Curtain Drift, Warm Bloom, Mist Dissolve).
 */

export type LightMotionStyle =
  | 'komorebi-sun'
  | 'sunset-swell'
  | 'hearth-pulse'
  | 'rain-shimmer'
  | 'twilight-still'
  | 'dawn-return';

export type LightTransitionType =
  | 'dawn-rise'
  | 'curtain-drift'
  | 'warm-bloom'
  | 'mist-dissolve'
  | 'room-open';

export interface LightSceneSpec {
  backgroundCss: string;
  breathGlowCss: string;
  minOpacity: number;
  maxOpacity: number;
  breathCycleSec: number;
  primaryHex: string;
  secondaryHex: string;
  /** Full-bleed eyelid canvas fields */
  baseHex: string;
  midHex: string;
  peakHex: string;
  accentHex: string;
  minLuminance: number;
  maxLuminance: number;
  driftSpeed: number;
  audioReactivity: number;
  motionStyle: LightMotionStyle;
}

function detectMotionStyle(orb: MemoryOrb | null): {
  style: LightMotionStyle;
  baseHex: string;
  midHex: string;
  peakHex: string;
  accentHex: string;
  driftSpeed: number;
  audioReactivity: number;
} {
  if (!orb) {
    return {
      style: 'hearth-pulse',
      baseHex: '#7d4d27',
      midHex: '#e39b4f',
      peakHex: '#fff0c7',
      accentHex: '#ffd18a',
      driftSpeed: 0.14,
      audioReactivity: 0.25,
    };
  }

  const text = `${orb.title} ${orb.periodLabel} ${orb.summary} ${orb.wordFragments.join(' ')} ${orb.cues
    .map((c) => `${c.label} ${c.detail || ''} ${c.soundKey || ''}`)
    .join(' ')}`.toLowerCase();

  const isPain = orb.valence === 'pain';

  // Painful / heavy scenes stay intentionally dim & cool-shaded behind eyelids
  // so stepping backward into a warm good memory creates an unforgettable physical sunrise contrast.
  if (isPain) {
    if (/비|rain|빗소리|장마|우산/.test(text)) {
      return {
        style: 'rain-shimmer',
        baseHex: '#0d131c',
        midHex: '#233245',
        peakHex: '#526b85',
        accentHex: '#7892ad',
        driftSpeed: 0.18,
        audioReactivity: 0.22,
      };
    }
    return {
      style: 'twilight-still',
      baseHex: '#0e1118',
      midHex: '#252c3b',
      peakHex: '#4f5d75',
      accentHex: '#6c7b96',
      driftSpeed: 0.08,
      audioReactivity: 0.16,
    };
  }

  // Good / warm scenes — richly tuned to eyelid-transmitting long wavelengths (amber, peach, gold, cream)
  if (/노을|석양|바다|해변|파도|ocean|sunset|beach/.test(text)) {
    return {
      style: 'sunset-swell',
      baseHex: '#a84323',
      midHex: '#f58847',
      peakHex: '#ffe1a8',
      accentHex: '#ffad66',
      driftSpeed: 0.22,
      audioReactivity: 0.36,
    };
  }

  if (/비|봄비|rain|빗소리|우산/.test(text)) {
    // Warm nostalgic rain (e.g. rainy cafe, spring rain): golden amber lantern light through mist
    return {
      style: 'rain-shimmer',
      baseHex: '#6b4928',
      midHex: '#d9984c',
      peakHex: '#ffebba',
      accentHex: '#f2c179',
      driftSpeed: 0.2,
      audioReactivity: 0.34,
    };
  }

  if (/카페|커피|불빛|스탠드|부엌|저녁|난로|벽난로|cafe|coffee|lamp|fireplace|dinner/.test(text)) {
    return {
      style: 'hearth-pulse',
      baseHex: '#8a4c1d',
      midHex: '#eb9a44',
      peakHex: '#fff0c4',
      accentHex: '#ffc778',
      driftSpeed: 0.13,
      audioReactivity: 0.28,
    };
  }

  if (/여름|봄|햇살|매미|벚꽃|마루|바람|공원|새소리|산책|summer|spring|sun|cicada|birds|breeze/.test(text)) {
    return {
      style: 'komorebi-sun',
      baseHex: '#b8762c',
      midHex: '#f7c15e',
      peakHex: '#fff9e0',
      accentHex: '#ffe08f',
      driftSpeed: 0.24,
      audioReactivity: 0.32,
    };
  }

  // Default warm sunlit wash
  return {
    style: 'komorebi-sun',
    baseHex: '#9e6228',
    midHex: '#f0af54',
    peakHex: '#fff4d4',
    accentHex: '#ffd58a',
    driftSpeed: 0.18,
    audioReactivity: 0.3,
  };
}

export function resolveSceneTransitionType(params: {
  prevOrb: MemoryOrb | null;
  nextOrb: MemoryOrb | null;
  phase: 'intro' | 'memory' | 'silence' | 'room-return';
  hasBridge: boolean;
}): LightTransitionType {
  const { prevOrb, nextOrb, phase, hasBridge } = params;
  if (phase === 'room-return') return 'room-open';
  if (phase === 'silence' || phase === 'intro') return 'mist-dissolve';

  // Pain -> Good: Iconic Horizon Dawn Wipe rising warmly across closed eyelids!
  if (prevOrb?.valence === 'pain' && nextOrb?.valence === 'good') {
    return 'dawn-rise';
  }
  // Shared sensory bridge: seamless radial warm bloom keeping continuity alive
  if (hasBridge) {
    return 'warm-bloom';
  }
  // Good -> Good distinct scene: slow sunlit window curtain sweep left-to-right
  if (prevOrb && nextOrb?.valence === 'good') {
    return 'curtain-drift';
  }
  return 'mist-dissolve';
}

export function buildLightSceneSpec(
  orb: MemoryOrb | null,
  phase: 'intro' | 'memory' | 'silence' | 'room-return',
  config: ModalityConfig
): LightSceneSpec {
  const maxB = Math.max(0.2, Math.min(1, config.light.maxBrightness));

  if (config.light.mode === 'off') {
    return {
      backgroundCss: '#141513',
      breathGlowCss: 'transparent',
      minOpacity: 0,
      maxOpacity: 0,
      breathCycleSec: 8,
      primaryHex: '#141513',
      secondaryHex: '#141513',
      baseHex: '#121210',
      midHex: '#121210',
      peakHex: '#121210',
      accentHex: '#121210',
      minLuminance: 0,
      maxLuminance: 0,
      driftSpeed: 0,
      audioReactivity: 0,
      motionStyle: 'twilight-still',
    };
  }

  if (phase === 'intro') {
    return {
      backgroundCss: 'radial-gradient(85% 75% at 50% 50%, #403224 0%, #1c1612 70%, #0e0b09 100%)',
      breathGlowCss: 'radial-gradient(75% 70% at 50% 50%, rgba(255, 224, 174, 0.34), transparent 72%)',
      minOpacity: 0.14 * maxB,
      maxOpacity: 0.34 * maxB,
      breathCycleSec: Math.max(5.5, config.light.breathCycleSec),
      primaryHex: '#403224',
      secondaryHex: '#ffdca8',
      baseHex: '#14100d',
      midHex: '#4a3624',
      peakHex: '#b88551',
      accentHex: '#e3b276',
      minLuminance: 0.16 * maxB,
      maxLuminance: 0.34 * maxB,
      driftSpeed: 0.1,
      audioReactivity: 0.18,
      motionStyle: 'hearth-pulse',
    };
  }

  if (phase === 'silence') {
    return {
      backgroundCss: 'radial-gradient(85% 75% at 50% 50%, #1d1c1a 0%, #10100f 75%, #090908 100%)',
      breathGlowCss: 'radial-gradient(60% 60% at 50% 50%, rgba(220, 210, 195, 0.08), transparent 72%)',
      minOpacity: 0.03 * maxB,
      maxOpacity: 0.1 * maxB,
      breathCycleSec: 9,
      primaryHex: '#1d1c1a',
      secondaryHex: '#090908',
      baseHex: '#090908',
      midHex: '#171614',
      peakHex: '#2e2b27',
      accentHex: '#423e38',
      minLuminance: 0.04 * maxB,
      maxLuminance: 0.1 * maxB,
      driftSpeed: 0.05,
      audioReactivity: 0.05,
      motionStyle: 'twilight-still',
    };
  }

  if (phase === 'room-return') {
    return {
      backgroundCss: 'radial-gradient(95% 90% at 50% 45%, #fffdf7 0%, #f3ead8 58%, #d6cab4 100%)',
      breathGlowCss: 'radial-gradient(85% 80% at 50% 45%, rgba(255, 252, 242, 0.85), transparent 76%)',
      minOpacity: 0.72 * maxB,
      maxOpacity: 0.94 * maxB,
      breathCycleSec: 8,
      primaryHex: '#fffdf7',
      secondaryHex: '#e8dec8',
      baseHex: '#d8ccb4',
      midHex: '#f5eddc',
      peakHex: '#fffdf7',
      accentHex: '#fff7e6',
      minLuminance: 0.74 * maxB,
      maxLuminance: 0.96 * maxB,
      driftSpeed: 0.08,
      audioReactivity: 0.1,
      motionStyle: 'dawn-return',
    };
  }

  const atmo = orb
    ? translateOrbSensoryAtmosphere(orb)
    : {
        primaryHex: config.light.goodBaseHex,
        secondaryHex: '#fff5d6',
        luminance: 0.85,
        breathSec: config.light.breathCycleSec,
      };

  const isPain = orb?.valence === 'pain';
  const profile = detectMotionStyle(orb);
  const breathCycleSec = Math.max(4.5, atmo.breathSec || config.light.breathCycleSec);

  // High-contrast eyelid dynamic range:
  // Pain stays shaded & cool (0.10..0.24) while Good fills 100% of screen with sunlit breathing warmth (0.56..1.0)!
  const minLuminance = (isPain ? 0.1 : 0.56) * maxB;
  const maxLuminance = (isPain ? 0.26 : 1.0) * maxB;

  return {
    backgroundCss: `radial-gradient(95% 85% at 50% 50%, ${profile.midHex} 0%, ${profile.baseHex} 100%)`,
    breathGlowCss: `radial-gradient(90% 85% at 50% 50%, ${profile.peakHex}, transparent 78%)`,
    minOpacity: minLuminance,
    maxOpacity: maxLuminance,
    breathCycleSec,
    primaryHex: profile.midHex,
    secondaryHex: profile.peakHex,
    baseHex: profile.baseHex,
    midHex: profile.midHex,
    peakHex: profile.peakHex,
    accentHex: profile.accentHex,
    minLuminance,
    maxLuminance,
    driftSpeed: profile.driftSpeed,
    audioReactivity: profile.audioReactivity,
    motionStyle: profile.style,
  };
}
