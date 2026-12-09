import type { MemoryOrb, SensoryCue } from '../types/memory';

/**
 * Sensory Translation Module (감각 번역)
 * --------------------------------------
 * Principle 2: Use ONLY senses the user mentioned. Ambiguous cues stay hazy.
 * Principle 3: Sound is primary; light & haptic are secondary.
 * Non-auditory senses (smell, touch, temperature, mood) are gently translated
 * into acoustic timbre (filter warmth/softness), closed-eye light temperature,
 * and subtle haptic rhythm—without ever inventing unmentioned details.
 */

export interface TranslatedAtmosphere {
  /** Primary & accent hex colors for closed-eye screen wash */
  primaryHex: string;
  secondaryHex: string;
  /** 0.0 - 1.0 luminance ceiling (pain stays dim, good warms up) */
  luminance: number;
  /** Lowpass filter warmth modifier in Hz (lower = hazier/muffled, higher = open) */
  filterWarmthHz: number;
  /** High-shelf airiness in dB (-6 muffled/humid .. +4 bright/crisp) — Spence (2011) */
  airShelfDb: number;
  /** Crossmodal pitch register in Hz (Spence 2011: bright/high ↔ higher clear pitch, dark/heavy ↔ lower warm pitch) */
  pitchRegisterHz: number;
  /** Crossmodal vertical elevation in 3D space (-0.5 low/grounded .. +1.0 elevated/bright) */
  elevationY: number;
  /** Crossmodal loudness-brightness multiplier (0.8 .. 1.15) */
  loudnessScale: number;
  /** Breathing rhythm in seconds (slower = calmer, slightly tighter = tense) */
  breathSec: number;
  /** Optional haptic pulse pattern description */
  hapticFlavor: 'none' | 'gentle-warmth' | 'rain-patter' | 'slow-breath' | 'quiet-distance';
  /** Exact user-mentioned smell cue for guided breathing anchor (never invented) */
  olfactoryCue?: string;
  /** Exact user-mentioned air/temperature/weather cue for guided breathing anchor */
  airCue?: string;
  /** Human-readable explanation of which user cues drove this translation */
  appliedTranslations: string[];
}

interface KeywordRule {
  keywords: string[];
  hex?: string;
  secondaryHex?: string;
  luminanceDelta?: number;
  filterHz?: number;
  airShelfDb?: number;
  pitchRegisterHz?: number;
  elevationY?: number;
  loudnessScale?: number;
  breathSec?: number;
  hapticFlavor?: TranslatedAtmosphere['hapticFlavor'];
  noteKo: string;
}

const TRANSLATION_RULES: KeywordRule[] = [
  // Light & Weather (Spence 2011: bright/high light -> higher clear pitch, elevated Y, open brightness)
  {
    keywords: ['노을', '석양', '해질녘', 'sunset', 'amber', '주황'],
    hex: '#f2a863',
    secondaryHex: '#fce0b0',
    luminanceDelta: 0.16,
    filterHz: 2800,
    airShelfDb: 1.5,
    pitchRegisterHz: 440,
    elevationY: 0.45,
    loudnessScale: 1.06,
    breathSec: 7.5,
    hapticFlavor: 'gentle-warmth',
    noteKo: '노을빛 → 따뜻한 호박색 빛 + 중역 공명 + 부드러운 확산',
  },
  {
    keywords: ['햇빛', '햇살', '눈부', '맑', '오후', '봄', 'sun', 'warm light', '창빛', 'bright'],
    hex: '#fae19c',
    secondaryHex: '#fff7de',
    luminanceDelta: 0.24,
    filterHz: 4200,
    airShelfDb: 3.5,
    pitchRegisterHz: 659.25, // E5 — bright, elevated Spence (2011) correspondence
    elevationY: 0.9,
    loudnessScale: 1.12,
    breathSec: 7.2,
    hapticFlavor: 'gentle-warmth',
    noteKo: '눈부신 햇살 → 높고 맑은 음색(E5) + 상단 공간감 + 밝은 버터빛 광량 (Spence, 2011)',
  },
  {
    keywords: ['가로등', '조명', '불빛', '카페', '전구', 'lamp', 'streetlamp'],
    hex: '#e7bd72',
    secondaryHex: '#b98f52',
    luminanceDelta: 0.08,
    filterHz: 2200,
    airShelfDb: 0.2,
    pitchRegisterHz: 392,
    elevationY: 0.35,
    loudnessScale: 1.0,
    breathSec: 6.8,
    hapticFlavor: 'slow-breath',
    noteKo: '은은한 불빛 → 낮은 금빛 글로우 + 따뜻한 중역',
  },
  {
    keywords: ['비', '빗소리', '우산', '장마', '젖', '습', 'rain', 'drizzle', 'humid'],
    hex: '#6d8299',
    secondaryHex: '#9eb4c9',
    luminanceDelta: -0.06,
    filterHz: 1800,
    airShelfDb: -1.8,
    pitchRegisterHz: 293.66,
    elevationY: 0.1,
    loudnessScale: 0.94,
    breathSec: 6.2,
    hapticFlavor: 'rain-patter',
    noteKo: '비·습기 → 회청색 안개빛 + 포근한 저역 필터 + 미세 빗방울 햅틱',
  },
  {
    keywords: ['밤', '어두', '새벽', 'night', 'dark', '침묵'],
    hex: '#364150',
    secondaryHex: '#596778',
    luminanceDelta: -0.18,
    filterHz: 1150,
    airShelfDb: -3.5,
    pitchRegisterHz: 196, // G3 — lower, darker Spence (2011) correspondence
    elevationY: -0.35,
    loudnessScale: 0.84,
    breathSec: 8.0,
    hapticFlavor: 'quiet-distance',
    noteKo: '밤·어둠 → 낮은 음역(G3) + 낮은 조도 + 먹먹한 원거리 필터 (Spence, 2011)',
  },
  // Smell -> Crossmodal Acoustic, Color Temp & Breathing translation
  {
    keywords: ['커피', '원두', '빵', 'coffee', '향', '향수', '비누', '섬유유연제', '바닐라'],
    hex: '#e4be8a',
    luminanceDelta: 0.1,
    filterHz: 2500,
    airShelfDb: 0.8,
    pitchRegisterHz: 349.23, // F4 — warm rounded mid tone
    elevationY: 0.25,
    loudnessScale: 1.03,
    breathSec: 7.6,
    hapticFlavor: 'gentle-warmth',
    noteKo: '따뜻한 향기 → 둥근 중저역 펠트 음색 + 포근한 호박빛 + 깊은 들숨 리듬으로 전이',
  },
  {
    keywords: ['비 냄새', '흙냄새', '풀냄새', '바다 냄새', '숲', '상쾌', 'petrichor', 'fresh'],
    hex: '#8da493',
    luminanceDelta: 0.06,
    filterHz: 3300,
    airShelfDb: 2.6,
    pitchRegisterHz: 587.33, // D5 — clear airy upper harmonic
    elevationY: 0.65,
    loudnessScale: 1.04,
    breathSec: 7.4,
    hapticFlavor: 'slow-breath',
    noteKo: '자연·비 냄새 → 맑은 상단 배음(D5) + 세이지 안개 톤 + 열린 공기감으로 전이',
  },
  // Touch & Temperature -> Haptic, Air EQ & Luminance translation
  {
    keywords: ['따뜻', '포근', '온기', '손', '어깨', 'warm', 'cozy'],
    luminanceDelta: 0.14,
    filterHz: 2600,
    airShelfDb: 0.5,
    pitchRegisterHz: 329.63,
    elevationY: 0.15,
    loudnessScale: 1.05,
    breathSec: 7.5,
    hapticFlavor: 'gentle-warmth',
    noteKo: '따뜻한 촉감·온기 → 느린 호흡형 빛 파동 + 부드러운 온기 햅틱',
  },
  {
    keywords: ['차갑', '추웠', '서늘', '겨울', '바람', '시원', 'cold', 'chilly', 'cool'],
    hex: '#8ea8bf',
    luminanceDelta: -0.02,
    filterHz: 3400,
    airShelfDb: 3.0,
    pitchRegisterHz: 523.25, // C5 — crisp cool glass tone
    elevationY: 0.55,
    loudnessScale: 0.96,
    breathSec: 7.0,
    hapticFlavor: 'quiet-distance',
    noteKo: '서늘한 공기 → 맑고 투명한 고역 공기감(C5) + 차가운 청회빛으로 전이',
  },
  // Feeling / Emotion
  {
    keywords: ['웃', '설레', '편안', '행복', '좋았', '평온', 'laugh', 'calm', 'happy'],
    luminanceDelta: 0.15,
    airShelfDb: 1.4,
    pitchRegisterHz: 493.88,
    elevationY: 0.4,
    loudnessScale: 1.08,
    breathSec: 7.2,
    hapticFlavor: 'gentle-warmth',
    noteKo: '좋은 감정 단서 → 빛의 확산 + 밝고 열린 음색',
  },
  {
    keywords: ['먹먹', '아프', '슬프', '공허', '눈물', '침묵', 'hurt', 'sad', 'silent'],
    luminanceDelta: -0.14,
    filterHz: 950,
    airShelfDb: -4.5,
    pitchRegisterHz: 174.61,
    elevationY: -0.45,
    loudnessScale: 0.82,
    breathSec: 5.8,
    hapticFlavor: 'quiet-distance',
    noteKo: '아픈 감정 단서 → 저역으로 가라앉은 먹먹한 필터 + 낮은 조도',
  },
];

export function translateOrbSensoryAtmosphere(orb: MemoryOrb): TranslatedAtmosphere {
  const isPain = orb.valence === 'pain';

  // Neutral starting baseline based strictly on valence (no invented details)
  let primaryHex = isPain ? '#42505f' : '#e6c67c';
  let secondaryHex = isPain ? '#64768a' : '#fff3cf';
  let luminance = isPain ? 0.32 : 0.72;
  let filterWarmthHz = isPain ? 1150 : 2800;
  let airShelfDb = isPain ? -3.0 : 1.0;
  let pitchRegisterHz = isPain ? 220 : 440;
  let elevationY = isPain ? -0.25 : 0.3;
  let loudnessScale = isPain ? 0.86 : 1.04;
  let breathSec = isPain ? 5.8 : 7.2;
  let hapticFlavor: TranslatedAtmosphere['hapticFlavor'] = isPain ? 'quiet-distance' : 'gentle-warmth';
  const appliedTranslations: string[] = [];

  const smellCueObj = orb.cues.find((c) => c.category === 'smell');
  const airCueObj = orb.cues.find((c) => c.category === 'weather' || c.category === 'touch');

  // Only inspect cues & fragments the user explicitly provided
  const corpus = [
    ...orb.cues.map((c) => `${c.label} ${c.detail || ''}`),
    ...orb.wordFragments,
  ]
    .join(' ')
    .toLowerCase();

  // Check explicit lightHex from user cues first
  const explicitLightCue = orb.cues.find((c) => c.lightHex);
  if (explicitLightCue?.lightHex) {
    primaryHex = explicitLightCue.lightHex;
  }

  for (const rule of TRANSLATION_RULES) {
    if (rule.keywords.some((kw) => corpus.includes(kw.toLowerCase()))) {
      if (rule.hex && !explicitLightCue?.lightHex) {
        // Keep good memories gently warmer even when rain is shared
        primaryHex = !isPain && rule.hex === '#6d8299' ? '#9bb0a7' : rule.hex;
      }
      if (rule.secondaryHex) {
        secondaryHex = !isPain && rule.secondaryHex === '#9eb4c9' ? '#ece5c8' : rule.secondaryHex;
      }
      if (rule.luminanceDelta) {
        luminance = Math.max(0.18, Math.min(0.95, luminance + rule.luminanceDelta));
      }
      if (rule.filterHz) {
        filterWarmthHz = isPain ? Math.min(filterWarmthHz, rule.filterHz) : Math.max(1500, rule.filterHz);
      }
      if (typeof rule.airShelfDb === 'number') {
        airShelfDb = isPain ? Math.min(airShelfDb, rule.airShelfDb) : rule.airShelfDb;
      }
      if (typeof rule.pitchRegisterHz === 'number') {
        pitchRegisterHz = rule.pitchRegisterHz;
      }
      if (typeof rule.elevationY === 'number') {
        elevationY = rule.elevationY;
      }
      if (typeof rule.loudnessScale === 'number') {
        loudnessScale = rule.loudnessScale;
      }
      if (rule.breathSec) {
        breathSec = rule.breathSec;
      }
      if (rule.hapticFlavor) {
        hapticFlavor = rule.hapticFlavor;
      }
      appliedTranslations.push(rule.noteKo);
    }
  }

  // Ambiguous / sparse cues stay intentionally softer & hazier
  if (orb.cues.length <= 1) {
    filterWarmthHz = Math.min(filterWarmthHz, 1650);
    luminance = Math.min(luminance, 0.58);
  }

  return {
    primaryHex,
    secondaryHex,
    luminance,
    filterWarmthHz,
    airShelfDb,
    pitchRegisterHz,
    elevationY,
    loudnessScale,
    breathSec,
    hapticFlavor,
    olfactoryCue: smellCueObj?.label,
    airCue: airCueObj?.label,
    appliedTranslations,
  };
}

/**
 * Helper to infer a soundKey from Korean/English cue text without inventing unmentioned sounds.
 */
export function inferSoundKeyFromText(text: string): string | undefined {
  const t = text.toLowerCase();
  if (/비|빗소리|소나기|장마|우산|rain|drizzle/.test(t)) return 'rain';
  if (/카페|커피|머신|웅성|접시|잔|그릇|식당|사람들|시끌|주방|요리|cafe|coffee|restaurant/.test(t)) return 'cafe';
  if (/바람|강바람|산들바람|나뭇잎|wind|breeze/.test(t)) return 'wind';
  if (/매미|풀벌레|귀뚜라미|벌레|cicada|cricket/.test(t)) return 'cicada';
  if (/파도|바다|해변|물결|물소리|계곡|강물|시냇물|ocean|wave|sea|water/.test(t)) return 'ocean';
  if (/지하철|전철|기차|열차|철로|subway|train/.test(t)) return 'subway';
  if (/차 소리|자동차|차량|경적|도로|버스|신호등|거리|길거리|시내|traffic|street|car/.test(t)) return 'traffic';
  if (/시계|초침|똑딱|clock|tick/.test(t)) return 'clock';
  if (/발소리|발걸음|걷|걸음|눈 밟|사각|footstep|walk/.test(t)) return 'footsteps';
  if (/새소리|새가|지저|bird|chirp/.test(t)) return 'birds';
  if (/선풍기|에어컨|환풍기|fan|hum/.test(t)) return 'fan';
  if (/모닥불|장작|벽난로|타닥|fire/.test(t)) return 'fireplace';
  if (/음악|노래|기타|피아노|멜로디|선율|재즈|클래식|라디오|bgm|music|piano|guitar|radio|song/.test(t)) return 'chime';
  if (/침묵|조용|정적|방 안|숨|공기|silence|quiet|room/.test(t)) return 'room';
  return undefined;
}

/**
 * Finds if two adjacent memories share a common sensory bridge cue (공통 감각 연결).
 */
export function findCommonSensoryBridge(
  fromOrb: MemoryOrb,
  toOrb: MemoryOrb
): { fromCue: SensoryCue; toCue: SensoryCue; bridgeKey: string } | null {
  const fromSounds = fromOrb.cues.filter((c) => c.category === 'sound' || c.soundKey);
  const toSounds = toOrb.cues.filter((c) => c.category === 'sound' || c.soundKey);

  for (const fc of fromSounds) {
    const fKey = fc.bridgeTag || fc.soundKey || inferSoundKeyFromText(fc.label);
    if (!fKey) continue;
    for (const tc of toSounds) {
      const tKey = tc.bridgeTag || tc.soundKey || inferSoundKeyFromText(tc.label);
      if (tKey && fKey === tKey) {
        return { fromCue: fc, toCue: tc, bridgeKey: fKey };
      }
    }
  }
  return null;
}
