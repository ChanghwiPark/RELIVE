import type { ChatMessage, MemoryOrb } from '../types/memory';

/**
 * Dynamic Scene-Reactive Atmospheric Gradient Modality
 * ----------------------------------------------------
 * Gently morphs the drifting background watercolor gradient in real time
 * based on the scene the user is currently describing or focusing on
 * (sunset, spring rain, ocean, cafe, winter streetlamp, summer afternoon, etc.).
 *
 * Uses CSS @property <color> custom properties for silky 2.4s liquid interpolation
 * in Chrome while preserving Relive's bright, dreamy, photographic film tone.
 */

export type SceneMoodId =
  | 'default'
  | 'sunset'
  | 'rain'
  | 'rain-warm'
  | 'ocean'
  | 'spring'
  | 'summer'
  | 'autumn'
  | 'winter'
  | 'night';

export interface ScenePalette {
  id: SceneMoodId;
  labelKo: string;
  labelEn: string;
  c1: string; // top-left highlight bloom
  c2: string; // top-right warm/accent bloom
  c3: string; // center atmospheric bloom
  c4: string; // lower-left body bloom
  c5: string; // lower-right depth bloom
  top: string; // linear base top
  mid: string; // linear base mid
  bot: string; // linear base bottom
}

export const SCENE_PALETTES: Record<SceneMoodId, ScenePalette> = {
  default: {
    id: 'default',
    labelKo: '아타라 시더 (Atara Cedar)',
    labelEn: 'Atara Cedar',
    c1: '#965e30', // warm toasted cedar
    c2: '#c48f58', // honey sand
    c3: '#ecc99a', // radiant architectural beam
    c4: '#f3e5cf', // fine bone streak
    c5: '#140d09', // deep espresso monolith
    top: '#38261a',
    mid: '#4d3524',
    bot: '#1f1610',
  },
  sunset: {
    id: 'sunset',
    labelKo: '테라코타 노을 (Terracotta Dusk)',
    labelEn: 'Terracotta Dusk',
    c1: '#ba583c', // burnt terracotta
    c2: '#dc855e', // apricot horizon
    c3: '#f2b488', // sunlit peach glow
    c4: '#f5d4bc', // warm film highlight
    c5: '#170d12', // plum-umber shadow
    top: '#4a2422',
    mid: '#68342d',
    bot: '#221417',
  },
  rain: {
    id: 'rain',
    labelKo: '페리오 모스 (Ferio Moss Rain)',
    labelEn: 'Ferio Moss Rain',
    c1: '#4e6b62', // architectural pine-moss
    c2: '#7a988e', // cool rain fog
    c3: '#c4d6ce', // pale mist beam
    c4: '#e2eae6', // silver rain streak
    c5: '#0e1412', // deep wet forest charcoal
    top: '#26342f',
    mid: '#354842',
    bot: '#18201d',
  },
  'rain-warm': {
    id: 'rain-warm',
    labelKo: '누아르 유리창과 불빛 (Noir Glass)',
    labelEn: 'Noir Rain & Lamp',
    c1: '#b57b3c', // warm indoor amber reflection
    c2: '#6f7c85', // cool steel rain glass
    c3: '#e8cfa6', // sweeping golden pane light
    c4: '#d9dfe2', // cool glass glint
    c5: '#11151a', // obsidian wet slate
    top: '#283038',
    mid: '#3b3733',
    bot: '#171b20',
  },
  ocean: {
    id: 'ocean',
    labelKo: '새벽 바다 · 딥 틸 (Coastal Mist)',
    labelEn: 'Deep Coastal Mist',
    c1: '#346b78', // deep aegean teal
    c2: '#5f99a3', // misty sea haze
    c3: '#a8d4d6', // sea-foam silver beam
    c4: '#d8eceb', // crisp horizon sheen
    c5: '#091318', // abyssal navy shadow
    top: '#1a333c',
    mid: '#254a54',
    bot: '#101e24',
  },
  spring: {
    id: 'spring',
    labelKo: '더스티 로즈 필름 (Dusty Rose)',
    labelEn: 'Dusty Rose Film',
    c1: '#9e656f', // Kodak Portra muted rose
    c2: '#c99396', // soft petal haze
    c3: '#ebc8c4', // warm cream blush light
    c4: '#f4e3df', // bone silk streak
    c5: '#171013', // deep plum-brown shadow
    top: '#3f2930',
    mid: '#573b42',
    bot: '#23191d',
  },
  summer: {
    id: 'summer',
    labelKo: '올리브 오후 햇살 (Golden Olive)',
    labelEn: 'Golden Olive Sun',
    c1: '#7d8740', // sunlit olive-sage
    c2: '#b3b568', // warm meadow gold
    c3: '#e8dea2', // bright afternoon beam
    c4: '#f3eed0', // sunlit dust glow
    c5: '#11160c', // shaded leaf shadow
    top: '#353d22',
    mid: '#4b542f',
    bot: '#1b2114',
  },
  autumn: {
    id: 'autumn',
    labelKo: '로스티드 메이플 (Roasted Maple)',
    labelEn: 'Roasted Maple',
    c1: '#a85424', // cinnamon copper
    c2: '#cf8246', // toasted maple
    c3: '#eab078', // amber hearth glow
    c4: '#f3d4b2', // warm biscuit streak
    c5: '#140b07', // dark roasted espresso
    top: '#402114',
    mid: '#5c311c',
    bot: '#1e120c',
  },
  winter: {
    id: 'winter',
    labelKo: '몬톡 코발트 설원 (Cobalt Frost)',
    labelEn: 'Cobalt Frost',
    c1: '#4c628a', // Eternal Sunshine Montauk slate-blue
    c2: '#8096bd', // winter twilight mist
    c3: '#cfdcf0', // pale snowlight beam
    c4: '#e9eff7', // crisp frost shimmer
    c5: '#0d111a', // midnight cobalt shadow
    top: '#252f42',
    mid: '#34425c',
    bot: '#151a26',
  },
  night: {
    id: 'night',
    labelKo: '미드나잇 벨벳 & 가로등 (Midnight)',
    labelEn: 'Midnight Streetlamp',
    c1: '#6b527a', // deep velvet twilight violet
    c2: '#b58a4c', // distant sodium streetlamp
    c3: '#e2be82', // warm lamp halo
    c4: '#d2cadb', // cool moonlight mist
    c5: '#08090e', // pure night shadow
    top: '#1b1a29',
    mid: '#282334',
    bot: '#0f1018',
  },
};

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [(num >> 16) & 255, (num >> 8) & 255, num & 255];
}

function mixHex(a: string, b: string, t: number): string {
  const clamped = Math.max(0, Math.min(1, t));
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  const r = Math.round(r1 + (r2 - r1) * clamped);
  const g = Math.round(g1 + (g2 - g1) * clamped);
  const bl = Math.round(b1 + (b2 - b1) * clamped);
  return `#${((1 << 24) + (r << 16) + (g << 8) + bl).toString(16).slice(1)}`;
}

function blendPalettes(base: ScenePalette, target: ScenePalette, amount: number): ScenePalette {
  if (amount >= 0.99 || base.id === target.id) return target;
  if (amount <= 0.01) return base;
  return {
    ...target,
    c1: mixHex(base.c1, target.c1, amount),
    c2: mixHex(base.c2, target.c2, amount),
    c3: mixHex(base.c3, target.c3, amount),
    c4: mixHex(base.c4, target.c4, amount),
    c5: mixHex(base.c5, target.c5, amount),
    top: mixHex(base.top, target.top, amount),
    mid: mixHex(base.mid, target.mid, amount),
    bot: mixHex(base.bot, target.bot, amount),
  };
}

/**
 * Infers the most fitting subtle atmospheric mood from the active memory orb
 * and recent user dialogue (Principle 2: responds strictly to what the user described).
 */
export function detectSceneMood(
  focusedOrb: MemoryOrb | null,
  recentMessages: ChatMessage[]
): SceneMoodId {
  const orbText = focusedOrb
    ? [
        focusedOrb.title,
        focusedOrb.periodLabel,
        focusedOrb.summary,
        ...focusedOrb.wordFragments,
        ...focusedOrb.cues.map((c) => `${c.label} ${c.detail || ''}`),
      ].join(' ')
    : '';

  const recentUserText = recentMessages
    .filter((m) => m.role === 'user')
    .slice(-2)
    .map((m) => m.text)
    .join(' ');

  const corpus = `${orbText} ${recentUserText}`.toLowerCase();
  if (!corpus.trim()) return 'default';

  const hasRain = /비|빗소리|소나기|장마|우산|젖|rain|drizzle/.test(corpus);
  const hasWarmLight = /노란|불빛|가로등|카페|커피|따뜻|봄비|햇살|lamp|cafe|warm/.test(corpus);

  if (/노을|석양|해질녘|붉은\s*하늘|저녁놀|sunset|golden hour/.test(corpus)) return 'sunset';
  if (/바다|파도|해변|바닷가|모래사장|ocean|beach|sea|wave/.test(corpus)) return 'ocean';
  if (hasRain && (hasWarmLight || focusedOrb?.valence === 'good')) return 'rain-warm';
  if (hasRain) return 'rain';
  if (/겨울|눈\s*오|함박눈|첫눈|찬\s*바람|추웠|winter|snow/.test(corpus)) return 'winter';
  if (/밤|새벽|가로등|별|달빛|어둑|어두|침묵|night|midnight|streetlamp/.test(corpus)) return 'night';
  if (/벚꽃|봄|꽃|꽃잎|개나리|spring|blossom|cherry/.test(corpus)) return 'spring';
  if (/가을|단풍|낙엽|카페|커피|빵|원두|autumn|fall|cafe|coffee/.test(corpus)) return 'autumn';
  if (/여름|매미|선풍기|수박|햇빛|햇살|마루|summer|cicada|sunlight/.test(corpus)) return 'summer';

  if (focusedOrb?.valence === 'pain') return 'rain';
  return 'default';
}

export function resolveSceneGradientVars(params: {
  enabled: boolean;
  intensity: number;
  overrideMood?: SceneMoodId | 'auto';
  focusedOrb: MemoryOrb | null;
  recentMessages: ChatMessage[];
}): { moodId: SceneMoodId; palette: ScenePalette; cssVars: React.CSSProperties } {
  const { enabled, intensity, overrideMood = 'auto', focusedOrb, recentMessages } = params;
  if (!enabled) {
    const p = SCENE_PALETTES.default;
    return { moodId: 'default', palette: p, cssVars: paletteToCssVars(p) };
  }

  const moodId = overrideMood !== 'auto' ? overrideMood : detectSceneMood(focusedOrb, recentMessages);
  const blended = blendPalettes(SCENE_PALETTES.default, SCENE_PALETTES[moodId], intensity);
  return { moodId, palette: blended, cssVars: paletteToCssVars(blended) };
}

function paletteToCssVars(p: ScenePalette): React.CSSProperties {
  return {
    ['--scene-c1' as string]: p.c1,
    ['--scene-c2' as string]: p.c2,
    ['--scene-c3' as string]: p.c3,
    ['--scene-c4' as string]: p.c4,
    ['--scene-c5' as string]: p.c5,
    ['--scene-top' as string]: p.top,
    ['--scene-mid' as string]: p.mid,
    ['--scene-bot' as string]: p.bot,
  };
}
