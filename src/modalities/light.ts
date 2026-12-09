import type { MemoryOrb } from '../types/memory';
import type { ModalityConfig } from './config';
import { translateOrbSensoryAtmosphere } from './sensoryTranslation';

/**
 * Closed-Eye Screen Light Engine (Stage 3 Fullscreen Light)
 * ---------------------------------------------------------
 * Designed for a user sitting in front of their laptop with eyes CLOSED.
 * Through closed eyelids, humans perceive broad color temperature shifts
 * (cool slate vs warm amber/gold) and slow rhythmic luminance breathing—not
 * sharp shapes or UI text.
 */

export interface LightSceneSpec {
  backgroundCss: string;
  breathGlowCss: string;
  minOpacity: number;
  maxOpacity: number;
  breathCycleSec: number;
  primaryHex: string;
  secondaryHex: string;
}

export function buildLightSceneSpec(
  orb: MemoryOrb | null,
  phase: 'intro' | 'memory' | 'silence' | 'room-return',
  config: ModalityConfig
): LightSceneSpec {
  const maxB = config.light.maxBrightness;

  if (config.light.mode === 'off') {
    return {
      backgroundCss: '#141513',
      breathGlowCss: 'transparent',
      minOpacity: 0,
      maxOpacity: 0,
      breathCycleSec: 8,
      primaryHex: '#141513',
      secondaryHex: '#141513',
    };
  }

  if (phase === 'intro') {
    return {
      backgroundCss: 'radial-gradient(80% 70% at 50% 48%, #4b5046 0%, #262925 68%, #161816 100%)',
      breathGlowCss: 'radial-gradient(65% 60% at 50% 45%, rgba(255,248,225,0.22), transparent 72%)',
      minOpacity: 0.12 * maxB,
      maxOpacity: 0.28 * maxB,
      breathCycleSec: config.light.breathCycleSec,
      primaryHex: '#4b5046',
      secondaryHex: '#262925',
    };
  }

  if (phase === 'silence') {
    return {
      backgroundCss: 'radial-gradient(85% 75% at 50% 50%, #2e3230 0%, #1a1d1c 75%, #111312 100%)',
      breathGlowCss: 'radial-gradient(60% 60% at 50% 50%, rgba(235,238,232,0.12), transparent 72%)',
      minOpacity: 0.05 * maxB,
      maxOpacity: 0.14 * maxB,
      breathCycleSec: 9,
      primaryHex: '#2e3230',
      secondaryHex: '#1a1d1c',
    };
  }

  if (phase === 'room-return') {
    return {
      backgroundCss: 'radial-gradient(85% 80% at 50% 45%, #f7f4eb 0%, #dcd8cb 58%, #b6b4a6 100%)',
      breathGlowCss: 'radial-gradient(75% 70% at 50% 45%, rgba(255,253,245,0.65), transparent 75%)',
      minOpacity: 0.35 * maxB,
      maxOpacity: 0.6 * maxB,
      breathCycleSec: 8,
      primaryHex: '#f7f4eb',
      secondaryHex: '#dcd8cb',
    };
  }

  // Active memory light derived strictly from user cues + valence
  const atmo = orb
    ? translateOrbSensoryAtmosphere(orb)
    : {
        primaryHex: config.light.goodBaseHex,
        secondaryHex: '#fff5d6',
        luminance: 0.7,
        breathSec: config.light.breathCycleSec,
      };

  const isPain = orb?.valence === 'pain';
  const basePrimary = isPain ? atmo.primaryHex || config.light.painBaseHex : atmo.primaryHex || config.light.goodBaseHex;
  const baseSecondary = atmo.secondaryHex;

  if (config.light.mode === 'solid-temp') {
    return {
      backgroundCss: basePrimary,
      breathGlowCss: `radial-gradient(85% 85% at 50% 50%, ${baseSecondary}, transparent 80%)`,
      minOpacity: (isPain ? 0.08 : 0.25) * maxB,
      maxOpacity: (isPain ? 0.18 : 0.45) * maxB,
      breathCycleSec: atmo.breathSec,
      primaryHex: basePrimary,
      secondaryHex: baseSecondary,
    };
  }

  if (config.light.mode === 'gradient-drift') {
    return {
      backgroundCss: `radial-gradient(70% 60% at 32% 28%, ${baseSecondary} 0%, ${basePrimary} 52%, ${
        isPain ? '#1d242c' : '#85774f'
      } 100%)`,
      breathGlowCss: `radial-gradient(75% 65% at 68% 60%, ${baseSecondary}, transparent 74%)`,
      minOpacity: (isPain ? 0.14 : 0.32) * maxB,
      maxOpacity: (isPain ? 0.32 : 0.78) * maxB,
      breathCycleSec: atmo.breathSec * 1.15,
      primaryHex: basePrimary,
      secondaryHex: baseSecondary,
    };
  }

  // Default: 'breathing-wash' — warm/cool eyelid wash with slow rhythmic breath
  return {
    backgroundCss: `radial-gradient(88% 80% at 50% 42%, ${baseSecondary} 0%, ${basePrimary} 55%, ${
      isPain ? '#1b222a' : '#6c6848'
    } 100%)`,
    breathGlowCss: `radial-gradient(78% 72% at 50% 45%, ${
      isPain ? 'rgba(195,215,235,0.34)' : 'rgba(255,248,214,0.78)'
    }, rgba(255,246,214,0.22) 55%, transparent 78%)`,
    minOpacity: (isPain ? 0.1 : 0.28) * atmo.luminance * maxB,
    maxOpacity: (isPain ? 0.28 : 0.92) * atmo.luminance * maxB,
    breathCycleSec: atmo.breathSec || config.light.breathCycleSec,
    primaryHex: basePrimary,
    secondaryHex: baseSecondary,
  };
}
