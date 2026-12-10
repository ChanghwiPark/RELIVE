/**
 * Central Modality Experiment Configuration
 * -----------------------------------------
 * Edit DEFAULT_MODALITY_CONFIG or use the in-app Modality Lab drawer
 * to experiment with different combinations of AI models, narration voices,
 * soundscape engines, closed-eye screen lighting, orb blur/abstract generation,
 * and laptop/watch haptic bridges.
 */

export type VoicePipelineMode = 'realtime-webrtc' | 'streaming-pipeline' | 'batch-cascaded';
export type LlmProvider = 'gemini' | 'openai' | 'demo-local';
export type NarrationProvider = 'elevenlabs' | 'openai' | 'browser' | 'silent';
export type SoundscapeProvider = 'hybrid-elevenlabs' | 'procedural' | 'elevenlabs-only';
export type LightMode = 'breathing-wash' | 'solid-temp' | 'gradient-drift' | 'off';
export type BlurStyle = 'dreamy-gaussian' | 'frosted-glass' | 'radial-veil' | 'film-haze';
export type AbstractGenProvider = 'procedural-canvas' | 'openai' | 'gemini';
export type HapticMode = 'off' | 'subbass' | 'companion-ws' | 'gamepad' | 'visual-pulse';

export interface ModalityConfig {
  voicePipeline: {
    mode: VoicePipelineMode;
    realtimeModel: string;
    realtimeVoice: 'shimmer' | 'alloy' | 'ash' | 'ballad' | 'coral' | 'echo' | 'sage' | 'verse';
    turnSilenceMs: number;
  };
  llm: {
    provider: LlmProvider;
    geminiModel: string;
    openaiModel: string;
  };
  narration: {
    provider: NarrationProvider;
    elevenLabsModel: string;
    elevenLabsVoiceId: string;
    openaiVoice: 'shimmer' | 'nova' | 'alloy' | 'echo' | 'sage';
    speechRate: number;
    volume: number;
  };
  soundscape: {
    provider: SoundscapeProvider;
    elevenLabsDurationSec: number;
    masterVolume: number;
    spatialEnabled: boolean;
    /** Stage 3 Layer 1: Optional evolving ambient BGM score (OFF by default) */
    bgmEnabled: boolean;
    bgmVolume: number;
    /** Stage 3 Layer 2 (Main): Conversational bespoke spatial ambient soundscape */
    ambientEnabled: boolean;
    ambientVolume: number;
    /** Stage 3 Layer 3: Guide narration voice */
    narrationEnabled: boolean;
    narrationVolume: number;
    /** Duration (s) for painful memories — intentionally brief & hazy */
    painSceneDurationSec: number;
    /** Duration (s) for good memories — intentionally longer & warm */
    goodSceneDurationSec: number;
    /** J-cut pre-entry overlap in seconds */
    jCutOverlapSec: number;
    /** Intentional silence breath between cues */
    silenceGapSec: number;
    /** Live room microphone fade-in gain (kept safe against feedback) */
    roomMicGain: number;
  };
  light: {
    mode: LightMode;
    maxBrightness: number;
    breathCycleSec: number;
    painBaseHex: string;
    goodBaseHex: string;
  };
  visual: {
    blurStyle: BlurStyle;
    blurRadiusPx: number;
    grainOpacity: number;
    /** Experiment: smoothly shift background gradient palette based on the described scene */
    dynamicSceneGradient: boolean;
    /** 0.2 to 1.0 strength of scene palette tint */
    sceneGradientIntensity: number;
    /** 'auto' or force a specific scene palette in Modality Lab for A/B preview */
    sceneGradientPreview: 'auto' | 'default' | 'sunset' | 'rain' | 'rain-warm' | 'ocean' | 'spring' | 'summer' | 'autumn' | 'winter' | 'night';
    /** Experimental: generate trigger image for memories without photos (OFF by default) */
    abstractGenEnabled: boolean;
    abstractGenProvider: AbstractGenProvider;
    abstractGenStyle: 'clue-object' | 'impressionistic-scene' | 'abstract-light';
  };
  haptic: {
    mode: HapticMode;
    intensity: number;
    /** Optional Apple Shortcuts / Pushcut webhook URL for Apple Watch experiments */
    appleShortcutWebhookUrl: string;
  };
}

export const ELEVENLABS_VOICE_PRESETS = [
  { id: 'EXAVITQu4vr4xnSDxMaL', label: 'Sarah (Soft, Calm Female)' },
  { id: '21m00Tcm4TlvDq8ikWAM', label: 'Rachel (Warm Narrative Female)' },
  { id: 'XrExE9yKIg1WjnnlVkGX', label: 'Matilda (Gentle Warm Female)' },
  { id: 'onwK4e9ZLuTAKqWW03F9', label: 'Daniel (Calm Low Male)' },
  { id: 'pFZP5JQG7iQjIQuC4Bku', label: 'Lily (Velvety Soft Female)' },
] as const;

export const ELEVENLABS_TTS_MODELS = [
  { id: 'eleven_multilingual_v2', label: 'Multilingual v2 (Natural Korean)' },
  { id: 'eleven_flash_v2_5', label: 'Flash v2.5 (Low Latency)' },
  { id: 'eleven_turbo_v2_5', label: 'Turbo v2.5 (Balanced)' },
] as const;

export const DEFAULT_MODALITY_CONFIG: ModalityConfig = {
  voicePipeline: {
    mode: 'streaming-pipeline',
    realtimeModel: 'gpt-realtime-mini',
    realtimeVoice: 'shimmer',
    turnSilenceMs: 920,
  },
  llm: {
    provider: 'openai',
    geminiModel: 'gemini-3.5-flash-lite',
    openaiModel: 'gpt-4o-mini',
  },
  narration: {
    provider: 'elevenlabs',
    elevenLabsModel: 'eleven_flash_v2_5',
    elevenLabsVoiceId: 'EXAVITQu4vr4xnSDxMaL',
    openaiVoice: 'shimmer',
    speechRate: 0.9,
    volume: 0.9,
  },
  soundscape: {
    provider: 'hybrid-elevenlabs',
    elevenLabsDurationSec: 8,
    masterVolume: 0.85,
    spatialEnabled: true,
    bgmEnabled: false,
    bgmVolume: 0.75,
    ambientEnabled: true,
    ambientVolume: 0.95,
    narrationEnabled: true,
    narrationVolume: 1.0,
    painSceneDurationSec: 12,
    goodSceneDurationSec: 26,
    jCutOverlapSec: 3.5,
    silenceGapSec: 2.5,
    roomMicGain: 0.35,
  },
  light: {
    mode: 'breathing-wash',
    maxBrightness: 0.85,
    breathCycleSec: 6.5,
    painBaseHex: '#3f4f61',
    goodBaseHex: '#f6d282',
  },
  visual: {
    blurStyle: 'dreamy-gaussian',
    blurRadiusPx: 7,
    grainOpacity: 0.22,
    dynamicSceneGradient: true,
    sceneGradientIntensity: 0.85,
    sceneGradientPreview: 'auto',
    abstractGenEnabled: false,
    abstractGenProvider: 'openai',
    abstractGenStyle: 'clue-object',
  },
  haptic: {
    mode: 'subbass',
    intensity: 0.55,
    appleShortcutWebhookUrl: '',
  },
};

const CONFIG_STORAGE_KEY = 'relive_modality_config_v2';

export function loadModalityConfig(): ModalityConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return structuredClone(DEFAULT_MODALITY_CONFIG);
    const parsed = JSON.parse(raw);
    const mergedLlm = { ...DEFAULT_MODALITY_CONFIG.llm, ...parsed.llm };
    if (mergedLlm.geminiModel === 'gemini-2.5-flash') {
      mergedLlm.geminiModel = 'gemini-3.5-flash-lite';
    }
    const mergedVoice = { ...DEFAULT_MODALITY_CONFIG.voicePipeline, ...parsed.voicePipeline };
    if (mergedVoice.realtimeModel === 'gpt-4o-mini-realtime-preview') {
      mergedVoice.realtimeModel = 'gpt-realtime-mini';
    } else if (mergedVoice.realtimeModel === 'gpt-4o-realtime-preview') {
      mergedVoice.realtimeModel = 'gpt-realtime';
    }
    return {
      voicePipeline: mergedVoice,
      llm: mergedLlm,
      narration: { ...DEFAULT_MODALITY_CONFIG.narration, ...parsed.narration },
      soundscape: { ...DEFAULT_MODALITY_CONFIG.soundscape, ...parsed.soundscape },
      light: { ...DEFAULT_MODALITY_CONFIG.light, ...parsed.light },
      visual: { ...DEFAULT_MODALITY_CONFIG.visual, ...parsed.visual },
      haptic: { ...DEFAULT_MODALITY_CONFIG.haptic, ...parsed.haptic },
    };
  } catch {
    return structuredClone(DEFAULT_MODALITY_CONFIG);
  }
}

export function saveModalityConfig(cfg: ModalityConfig): void {
  try {
    localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore quota issues
  }
}

/**
 * Optional runtime API key overrides (kept strictly in memory for the current tab,
 * never written to disk or committed to git). Server .env keys are used by default.
 */
export interface RuntimeKeyOverrides {
  geminiKey?: string;
  openaiKey?: string;
  elevenLabsKey?: string;
}

let runtimeKeys: RuntimeKeyOverrides = {};

export function getRuntimeKeyOverrides(): RuntimeKeyOverrides {
  return runtimeKeys;
}

export function setRuntimeKeyOverrides(keys: RuntimeKeyOverrides): void {
  runtimeKeys = { ...keys };
}

export function buildApiHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...extra };
  if (runtimeKeys.geminiKey?.trim()) headers['x-gemini-key'] = runtimeKeys.geminiKey.trim();
  if (runtimeKeys.openaiKey?.trim()) headers['x-openai-key'] = runtimeKeys.openaiKey.trim();
  if (runtimeKeys.elevenLabsKey?.trim()) headers['x-elevenlabs-key'] = runtimeKeys.elevenLabsKey.trim();
  return headers;
}
