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
  /** Breathing rhythm in seconds (slower = calmer, slightly tighter = tense) */
  breathSec: number;
  /** Optional haptic pulse pattern description */
  hapticFlavor: 'none' | 'gentle-warmth' | 'rain-patter' | 'slow-breath' | 'quiet-distance';
  /** Human-readable explanation of which user cues drove this translation */
  appliedTranslations: string[];
}

interface KeywordRule {
  keywords: string[];
  hex?: string;
  secondaryHex?: string;
  luminanceDelta?: number;
  filterHz?: number;
  breathSec?: number;
  hapticFlavor?: TranslatedAtmosphere['hapticFlavor'];
  noteKo: string;
}

const TRANSLATION_RULES: KeywordRule[] = [
  // Light & Weather
  {
    keywords: ['노을', '석양', '해질녘', 'sunset', 'amber', '주황'],
    hex: '#f2a863',
    secondaryHex: '#fce0b0',
    luminanceDelta: 0.16,
    filterHz: 2600,
    breathSec: 7.5,
    hapticFlavor: 'gentle-warmth',
    noteKo: '노을빛 → 따뜻한 호박색 화면 빛 + 부드러운 저역',
  },
  {
    keywords: ['햇빛', '햇살', '맑', '오후', '봄', 'sun', 'warm light', '창빛'],
    hex: '#fae19c',
    secondaryHex: '#fff7de',
    luminanceDelta: 0.22,
    filterHz: 3200,
    breathSec: 7.0,
    hapticFlavor: 'gentle-warmth',
    noteKo: '햇살 → 밝은 버터빛 화면 광량 + 열린 공기감',
  },
  {
    keywords: ['가로등', '조명', '불빛', '카페', '전구', 'lamp', 'streetlamp'],
    hex: '#e7bd72',
    secondaryHex: '#b98f52',
    luminanceDelta: 0.08,
    filterHz: 2100,
    breathSec: 6.8,
    hapticFlavor: 'slow-breath',
    noteKo: '은은한 불빛 → 낮은 금빛 글로우',
  },
  {
    keywords: ['비', '빗소리', '우산', '장마', '젖', 'rain', 'drizzle'],
    hex: '#6d8299',
    secondaryHex: '#9eb4c9',
    luminanceDelta: -0.06,
    filterHz: 1850,
    breathSec: 6.0,
    hapticFlavor: 'rain-patter',
    noteKo: '비·습기 → 회청색 은은한 빛 + 미세 빗방울 햅틱',
  },
  {
    keywords: ['밤', '어두', '새벽', 'night', 'dark', '침묵'],
    hex: '#364150',
    secondaryHex: '#596778',
    luminanceDelta: -0.18,
    filterHz: 1100,
    breathSec: 8.0,
    hapticFlavor: 'quiet-distance',
    noteKo: '밤·침묵 → 낮은 조도 + 먹먹한 원거리 필터',
  },
  // Smell -> Acoustic & Light warmth translation
  {
    keywords: ['커피', '원두', '빵', 'coffee', '향', '향수', '비누', '섬유유연제'],
    hex: '#e4be8a',
    luminanceDelta: 0.08,
    filterHz: 2400,
    hapticFlavor: 'gentle-warmth',
    noteKo: '따뜻한 향기 단서 → 포근한 호박빛과 부드러운 중저역으로 번역',
  },
  {
    keywords: ['비 냄새', '흙냄새', '풀냄새', '바다 냄새', 'petrichor'],
    hex: '#8da493',
    luminanceDelta: 0.04,
    filterHz: 2300,
    hapticFlavor: 'slow-breath',
    noteKo: '자연 냄새 단서 → 초록빛 안개 톤과 느린 호흡 리듬으로 번역',
  },
  // Touch & Temperature -> Haptic & Luminance translation
  {
    keywords: ['따뜻', '포근', '온기', '손', '어깨', 'warm', 'cozy'],
    luminanceDelta: 0.14,
    breathSec: 7.5,
    hapticFlavor: 'gentle-warmth',
    noteKo: '따뜻한 촉감 → 느린 호흡형 빛 파동과 낮은 온기 햅틱',
  },
  {
    keywords: ['차갑', '추웠', '서늘', '겨울', '바람', 'cold', 'chilly'],
    hex: '#8ea8bf',
    luminanceDelta: -0.04,
    filterHz: 1700,
    hapticFlavor: 'quiet-distance',
    noteKo: '서늘한 공기 → 맑고 차가운 빛 온도와 잔잔한 거리감',
  },
  // Feeling / Emotion
  {
    keywords: ['웃', '설레', '편안', '행복', '좋았', '평온', 'laugh', 'calm', 'happy'],
    luminanceDelta: 0.15,
    breathSec: 7.2,
    hapticFlavor: 'gentle-warmth',
    noteKo: '좋은 감정 단서 → 빛의 확산과 느린 호흡',
  },
  {
    keywords: ['먹먹', '아프', '슬프', '공허', '눈물', '침묵', 'hurt', 'sad', 'silent'],
    luminanceDelta: -0.14,
    filterHz: 950,
    breathSec: 5.5,
    hapticFlavor: 'quiet-distance',
    noteKo: '아픈 감정 단서 → 짧고 흐린 저조도 + 멀리 먹먹한 소리',
  },
];

export function translateOrbSensoryAtmosphere(orb: MemoryOrb): TranslatedAtmosphere {
  const isPain = orb.valence === 'pain';

  // Neutral starting baseline based strictly on valence (no invented details)
  let primaryHex = isPain ? '#42505f' : '#e6c67c';
  let secondaryHex = isPain ? '#64768a' : '#fff3cf';
  let luminance = isPain ? 0.32 : 0.72;
  let filterWarmthHz = isPain ? 1150 : 2800;
  let breathSec = isPain ? 5.8 : 7.2;
  let hapticFlavor: TranslatedAtmosphere['hapticFlavor'] = isPain ? 'quiet-distance' : 'gentle-warmth';
  const appliedTranslations: string[] = [];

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
    filterWarmthHz = Math.min(filterWarmthHz, 1500);
    luminance = Math.min(luminance, 0.55);
  }

  return {
    primaryHex,
    secondaryHex,
    luminance,
    filterWarmthHz,
    breathSec,
    hapticFlavor,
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
