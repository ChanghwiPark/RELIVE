export type MemoryValence = 'good' | 'pain';
export type PainDisposition = 'faded' | 'released';
export type SensoryCategory = 'sound' | 'light' | 'weather' | 'smell' | 'touch' | 'feeling';
export type SoundDirection = 'front' | 'left' | 'right' | 'behind' | 'around';
export type SoundDistance = 'near' | 'mid' | 'far';
export type SoundRole = 'main' | 'ambient' | 'point';

export interface SoundSpatial {
  direction: SoundDirection;
  distance: SoundDistance;
  /** 0.05 to 1.0 */
  volume: number;
  role: SoundRole;
}

export interface SensoryCue {
  id: string;
  category: SensoryCategory;
  /** Short Korean/English label, e.g. "창밖 빗소리", "노란 가로등" */
  label: string;
  /** Nuanced user phrasing, e.g. "멀리서 잔잔하게, 왼쪽 창문 쪽" */
  detail?: string;
  /** Semantic sound key for procedural / ElevenLabs mapping, e.g. "rain", "cafe", "wind", "footsteps", "clock", "cicada", "subway", "ocean", "fireplace", "birds", "custom" */
  soundKey?: string;
  /** Common-sense bridge tag: if two adjacent memories share the same bridgeTag, that sound persists seamlessly */
  bridgeTag?: string;
  spatial?: SoundSpatial;
  /** Optional light color/temperature hint (only if user mentioned light/weather/mood) */
  lightHex?: string;
  /** 0 to 1 */
  lightWarmth?: number;
  isMainTrigger?: boolean;
  source: 'user' | 'photo' | 'recording';
  confirmed?: boolean;
}

export interface UploadedPhoto {
  id: string;
  name: string;
  dataUrl: string;
  mimeType: string;
  aiSummary?: string;
  extractedCues?: string[];
}

export interface UploadedAudio {
  id: string;
  name: string;
  dataUrl: string;
  mimeType: string;
  durationSec: number;
  trimStartSec: number;
  trimEndSec: number;
  aiSummary?: string;
  snippetDescription?: string;
  confirmed?: boolean;
}

export interface MemoryOrb {
  id: string;
  title: string;
  /** Chronological period label, e.g. "처음 만난 봄", "마지막 가을" */
  periodLabel: string;
  /** 0 = earliest memory, larger = more recent memory */
  orderIndex: number;
  valence: MemoryValence;
  userCorrectedValence?: boolean;
  summary: string;
  cues: SensoryCue[];
  /** Short hazy word fragments floating around the orb */
  wordFragments: string[];
  photo?: UploadedPhoto;
  audio?: UploadedAudio;
  /** Optional experimental AI abstract wash image (only when enabled in Modality Lab) */
  abstractImageUrl?: string;
  /** Optional per-memory image blur override in px (0..18; falls back to Modality Lab blurRadiusPx) */
  imageBlurPx?: number;
  /** User-placed 3D graph coordinates in the spatial memory map */
  pos3d?: { x: number; y: number; z: number };
  painDisposition?: PainDisposition;
  createdAt: number;
}

export interface ChatMessage {
  id: string;
  role: 'ai' | 'user' | 'system';
  text: string;
  timestamp: number;
  orbId?: string;
  attachmentType?: 'photo' | 'audio';
  attachmentPreviewUrl?: string;
  attachmentName?: string;
  soundPreview?: {
    cueId: string;
    orbId: string;
    label: string;
    soundKey: string;
    spatial: SoundSpatial;
    accepted?: boolean;
  };
  recordingConfirm?: {
    orbId: string;
    audioId: string;
    startSec: number;
    endSec: number;
    description: string;
    confirmed?: boolean;
  };
}

export interface MemoryMapSession {
  id: string;
  relationshipType: 'ex-partner' | 'friend' | 'family' | 'other';
  relationshipLabel: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  journeyCompletedCount: number;
  painDisposition: PainDisposition;
  orbs: MemoryOrb[];
  messages: ChatMessage[];
}

export type AppScreen =
  | 'start'
  | 'workspace'   // Stages 1 & 2 (freely moving between memory recall and sensory filling)
  | 'journey'     // Stage 3 (Fullscreen eyes-closed reverse playback)
  | 'review'      // Stage 4 (Post-journey memory map transformation & disposition)
  | 'archive';    // Stage 5 (Memory Archive & revisit)
