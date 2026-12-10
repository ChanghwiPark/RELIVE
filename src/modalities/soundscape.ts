import type { MemoryOrb, SensoryCue, SoundDirection, SoundDistance, SoundSpatial, UploadedAudio } from '../types/memory';
import { buildApiHeaders, type ModalityConfig } from './config';
import { hapticEngine } from './haptic';
import { inferSoundKeyFromText, translateOrbSensoryAtmosphere, type TranslatedAtmosphere } from './sensoryTranslation';
import { getCachedSfx, putCachedSfx } from '../storage/db';

/**
 * Spatial Soundscape & Reverse-Journey Audio Engine
 * -------------------------------------------------
 * Supports:
 *  1. Procedural Web Audio synthesis (14 natural/everyday sound worlds)
 *  2. ElevenLabs Sound Effects generation (/api/sfx) cached in IndexedDB
 *  3. User uploaded & trimmed audio recordings
 *  4. Real-time HRTF 3D spatialization (direction + distance + lowpass muffling)
 *  5. J-cut pre-entry & Common Sensory Bridge transitions in Stage 3
 *  6. Live microphone room ambience fade-in at the end of Stage 3
 */

export interface ActiveChannel {
  id: string;
  bridgeKey?: string;
  gain: GainNode;
  filter: BiquadFilterNode;
  panner: PannerNode;
  targetGain: number;
  stop: () => void;
}

function spatialToCoords(
  direction: SoundDirection,
  distance: SoundDistance,
  elevationY = 0.2
): [number, number, number] {
  const d = distance === 'near' ? 1.2 : distance === 'mid' ? 3.2 : 7.5;
  const y = Math.max(-1.2, Math.min(2.2, elevationY));
  switch (direction) {
    case 'left':
      return [-d * 0.9, y, -d * 0.35];
    case 'right':
      return [d * 0.9, y, -d * 0.35];
    case 'behind':
      return [0, y, d * 0.85];
    case 'front':
      return [0, y, -d];
    case 'around':
    default:
      return [0, y + 0.2, -d * 0.45];
  }
}

function distanceToCutoff(distance: SoundDistance, baseHz = 3600): number {
  if (distance === 'far') return Math.min(baseHz, 950);
  if (distance === 'mid') return Math.min(baseHz, 2200);
  return Math.max(baseHz, 3400);
}

const ELEVENLABS_SFX_PROMPTS: Record<string, string> = {
  rain: 'Gentle steady rain falling outside a quiet window, soft natural ambience, no thunder, calm and seamless loop',
  cafe: 'Soft quiet distant cafe atmosphere, muffled warm room murmurs and occasional delicate ceramic cup clink, calm ambient',
  wind: 'Soft natural breeze rustling gently through leaves outdoors, warm calm atmospheric wind',
  cicada: 'Distant warm summer afternoon cicadas humming softly in trees, nostalgic calm ambience',
  ocean: 'Gentle distant calm ocean waves rolling softly onto shore at twilight, tranquil ambient',
  subway: 'Soft distant muffled rumble of a passing city train heard from far away, calm nostalgic ambience',
  traffic: 'Very quiet distant muffled city street ambience heard through a closed window at dusk',
  fireplace: 'Gentle soft warm hearth fire crackling quietly in a calm room',
  clock: 'Soft quiet analog wall clock ticking gently in a still afternoon room',
  birds: 'Soft distant morning birds chirping occasionally in a quiet park, serene ambient',
  footsteps: 'Soft occasional footsteps walking gently on a quiet wet pavement',
  fan: 'Gentle low steady hum of an electric room fan on a warm summer afternoon',
  chime: 'Very subtle warm distant ambient Rhodes piano harmonic pad, minimal dreamy texture',
  room: 'Subtle warm quiet indoor room air tone, peaceful silence ambience',
};

class SoundscapeEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private masterLowpass: BiquadFilterNode | null = null;
  private masterAirShelf: BiquadFilterNode | null = null;
  private masterAnalyser: AnalyserNode | null = null;
  private masterTimeBuf: Uint8Array<ArrayBuffer> | null = null;
  private headYawDeg = 0;
  private headPitchDeg = 0;
  private orientationListener: ((e: DeviceOrientationEvent) => void) | null = null;
  private orientationZeroAlpha: number | null = null;
  private whiteNoiseBuf: AudioBuffer | null = null;
  private pinkNoiseBuf: AudioBuffer | null = null;
  private micStream: MediaStream | null = null;
  private micPermissionState: 'idle' | 'granted' | 'denied' = 'idle';

  private activeChannels = new Map<string, ActiveChannel>();
  private previewChannel: ActiveChannel | null = null;
  private previewSeq = 0;
  private roomChannel: { stop: () => void; gain: GainNode } | null = null;
  private workspaceBed: { stop: () => void; gain: GainNode; baseGain: number } | null = null;
  private journeyScore: {
    gain: GainNode;
    filter: BiquadFilterNode;
    oscs: OscillatorNode[];
    baseGain: number;
    mood: 'intro' | 'pain' | 'good';
    chordIndex: number;
    isDucked: boolean;
    chordTimer: number | null;
    noteTimer: number | null;
    stopped: boolean;
    stop: () => void;
  } | null = null;
  private pointTimers: number[] = [];
  private elevenLabsQuotaExhausted = false;
  private isNarrationDucked = false;

  async init(requestMic = true): Promise<{ audioReady: boolean; micGranted: boolean }> {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = 0.85;
      this.masterLowpass = this.ctx.createBiquadFilter();
      this.masterLowpass.type = 'lowpass';
      this.masterLowpass.frequency.value = 18000;
      this.masterLowpass.Q.value = 0.5;
      this.masterAirShelf = this.ctx.createBiquadFilter();
      this.masterAirShelf.type = 'highshelf';
      this.masterAirShelf.frequency.value = 3400;
      this.masterAirShelf.gain.value = 0;
      this.masterGain.connect(this.masterLowpass);
      this.masterLowpass.connect(this.masterAirShelf);
      this.masterAirShelf.connect(this.ctx.destination);
      this.masterAnalyser = this.ctx.createAnalyser();
      this.masterAnalyser.fftSize = 256;
      this.masterAnalyser.smoothingTimeConstant = 0.82;
      this.masterAirShelf.connect(this.masterAnalyser);
      this.masterTimeBuf = new Uint8Array(new ArrayBuffer(this.masterAnalyser.fftSize));
      this.buildNoiseBuffers();
      this.applyListenerOrientation(this.headYawDeg, this.headPitchDeg, true);
      hapticEngine.attachAudioContext(this.ctx);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }

    if (requestMic && this.micPermissionState === 'idle' && navigator.mediaDevices?.getUserMedia) {
      try {
        this.micStream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        });
        this.micPermissionState = 'granted';
      } catch {
        this.micPermissionState = 'denied';
      }
    }

    return { audioReady: true, micGranted: this.micPermissionState === 'granted' };
  }

  getAudioContext(): AudioContext | null {
    return this.ctx;
  }

  /**
   * Returns real-time normalized soundscape energy (0..1) for Sound-Coupled Closed-Eye Light.
   */
  getLiveAmplitude(): number {
    if (!this.masterAnalyser || !this.masterTimeBuf || !this.ctx || this.ctx.state !== 'running') {
      return 0;
    }
    this.masterAnalyser.getByteTimeDomainData(this.masterTimeBuf);
    let sumSq = 0;
    for (let i = 0; i < this.masterTimeBuf.length; i++) {
      const v = (this.masterTimeBuf[i] - 128) / 128;
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / this.masterTimeBuf.length);
    return Math.min(1, rms * 5.2);
  }

  getMicStream(): MediaStream | null {
    return this.micStream;
  }

  getMicStatus() {
    return this.micPermissionState;
  }

  private buildNoiseBuffers() {
    if (!this.ctx) return;
    const len = this.ctx.sampleRate * 4;

    this.whiteNoiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const w = this.whiteNoiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) w[i] = Math.random() * 2 - 1;

    // Pink noise (warmer, far more natural for rain, wind, room air)
    this.pinkNoiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const p = this.pinkNoiseBuf.getChannelData(0);
    let b0 = 0,
      b1 = 0,
      b2 = 0,
      b3 = 0,
      b4 = 0,
      b5 = 0,
      b6 = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.34;
      b6 = white * 0.115926;
    }
  }

  setMasterVolume(vol: number) {
    if (!this.ctx || !this.masterGain) return;
    const t = this.ctx.currentTime;
    this.masterGain.gain.cancelScheduledValues(t);
    this.masterGain.gain.setTargetAtTime(Math.max(0, Math.min(1, vol)), t, 0.15);
  }

  private suspendTimer: number | null = null;
  private preSuspendMasterGain = 0.85;

  suspend(fadeSec = 0.85) {
    if (!this.ctx || !this.masterGain) return;
    if (this.suspendTimer !== null) {
      clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
    const cur = this.masterGain.gain.value;
    if (cur > 0.05) this.preSuspendMasterGain = cur;
    this.rampGain(this.masterGain, 0.0001, fadeSec);
    this.suspendTimer = window.setTimeout(() => {
      this.suspendTimer = null;
      this.ctx?.suspend().catch(() => {});
    }, Math.round(fadeSec * 1000) + 40);
  }

  resume(fadeSec = 1.0) {
    if (this.suspendTimer !== null) {
      clearTimeout(this.suspendTimer);
      this.suspendTimer = null;
    }
    if (!this.ctx || !this.masterGain) return;
    this.ctx
      .resume()
      .then(() => {
        if (this.masterGain) {
          this.rampGain(this.masterGain, this.preSuspendMasterGain || 0.85, fadeSec);
        }
      })
      .catch(() => {});
  }

  private rampGain(gain: GainNode, target: number, sec: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(Math.max(0.0001, target), t + Math.max(0.05, sec));
  }

  private rampFilter(filter: BiquadFilterNode, freq: number, sec: number) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    filter.frequency.cancelScheduledValues(t);
    filter.frequency.setValueAtTime(filter.frequency.value, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(120, Math.min(12000, freq)), t + Math.max(0.05, sec));
  }

  private createSpatialRig(spatial: SoundSpatial, spatialEnabled: boolean, baseCutoffHz = 3200) {
    const ctx = this.ctx!;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = distanceToCutoff(spatial.distance, baseCutoffHz);

    const gain = ctx.createGain();
    gain.gain.value = 0.0001;

    const panner = ctx.createPanner();
    panner.panningModel = spatialEnabled ? 'HRTF' : 'equalpower';
    panner.distanceModel = 'inverse';
    // Gentle distance rolloff so "far" sounds genuinely distant & soft rather than inaudible
    panner.refDistance = 2.6;
    panner.rolloffFactor = spatialEnabled ? 0.32 : 0.15;
    const [x, y, z] = spatialEnabled ? spatialToCoords(spatial.direction, spatial.distance) : [0, 0, -1.5];
    if (panner.positionX) {
      panner.positionX.value = x;
      panner.positionY.value = y;
      panner.positionZ.value = z;
    } else {
      panner.setPosition(x, y, z);
    }

    filter.connect(gain);
    gain.connect(panner);
    panner.connect(this.masterGain!);

    return { filter, gain, panner };
  }

  private hashPrompt(str: string): string {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  /**
   * Fetch or retrieve cached ElevenLabs sound effect buffer.
   * Uses the bespoke conversational `customPrompt` (sfxPrompt) whenever provided
   * so sounds are delicately crafted through dialogue instead of recycling static presets.
   */
  private async fetchElevenLabsBuffer(
    soundKey: string,
    label: string,
    durationSec: number,
    customPrompt?: string
  ): Promise<AudioBuffer | null> {
    if (!this.ctx) return null;
    const bespoke = (customPrompt || '').trim();
    const prompt =
      bespoke ||
      ELEVENLABS_SFX_PROMPTS[soundKey] ||
      `Subtle gentle ambient sound of ${label}, calm atmospheric background texture, soft and natural, no voices`;
    const cacheKey = bespoke
      ? `el_sfx_bespoke_${this.hashPrompt(bespoke)}_${durationSec}`
      : `el_sfx_${soundKey}_${durationSec}`;
    try {
      const cached = await getCachedSfx(cacheKey);
      if (cached) {
        return await this.ctx.decodeAudioData(cached.slice(0));
      }
    } catch {
      // cache miss or decode failure
    }

    if (this.elevenLabsQuotaExhausted) return null;

    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 6500);
      const res = await fetch('/api/sfx', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        signal: controller.signal,
        body: JSON.stringify({ prompt, durationSec }),
      });
      clearTimeout(timeoutId);
      if (res.status === 402 || res.status === 401) {
        this.elevenLabsQuotaExhausted = true;
        return null;
      }
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      await putCachedSfx(cacheKey, arr.slice(0));
      return await this.ctx.decodeAudioData(arr);
    } catch {
      return null;
    }
  }

  /**
   * Creates a rich procedural Web Audio generator for a given soundKey.
   */
  private attachProceduralSource(soundKey: string, destination: AudioNode): () => void {
    const ctx = this.ctx!;
    const nodes: AudioNode[] = [];
    const stops: (() => void)[] = [];
    const timers: number[] = [];

    const makeNoise = (pink = true) => {
      const src = ctx.createBufferSource();
      src.buffer = pink ? this.pinkNoiseBuf! : this.whiteNoiseBuf!;
      src.loop = true;
      src.start();
      stops.push(() => {
        try {
          src.stop();
        } catch {}
      });
      return src;
    };

    const makeLfo = (freq: number, depth: number, target: AudioParam, type: OscillatorType = 'sine') => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      const g = ctx.createGain();
      g.gain.value = depth;
      o.connect(g);
      g.connect(target);
      o.start();
      stops.push(() => {
        try {
          o.stop();
        } catch {}
      });
    };

    switch (soundKey) {
      case 'rain': {
        // Layered gentle rain sheet + soft window patter
        const sheet = makeNoise(true);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1450;
        bp.Q.value = 0.55;
        const g1 = ctx.createGain();
        g1.gain.value = 0.85;
        sheet.connect(bp);
        bp.connect(g1);
        g1.connect(destination);

        const drizzle = makeNoise(false);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 2800;
        const g2 = ctx.createGain();
        g2.gain.value = 0.09;
        makeLfo(0.18, 0.03, g2.gain);
        drizzle.connect(hp);
        hp.connect(g2);
        g2.connect(destination);

        // Occasional delicate raindrop ticks
        const dropTick = () => {
          const osc = ctx.createOscillator();
          const dg = ctx.createGain();
          osc.type = 'sine';
          const f = 900 + Math.random() * 1400;
          const now = ctx.currentTime;
          osc.frequency.setValueAtTime(f, now);
          osc.frequency.exponentialRampToValueAtTime(f * 0.45, now + 0.055);
          dg.gain.setValueAtTime(0.0001, now);
          dg.gain.linearRampToValueAtTime(0.025, now + 0.006);
          dg.gain.exponentialRampToValueAtTime(0.0001, now + 0.06);
          osc.connect(dg);
          dg.connect(destination);
          osc.start(now);
          osc.stop(now + 0.07);
          timers.push(window.setTimeout(dropTick, 240 + Math.random() * 780));
        };
        timers.push(window.setTimeout(dropTick, 350));
        nodes.push(bp, g1, hp, g2);
        break;
      }

      case 'cafe': {
        // Warm muffled room murmur + occasional soft cup clink
        const murmur = makeNoise(true);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 520;
        bp.Q.value = 0.9;
        const g = ctx.createGain();
        g.gain.value = 0.65;
        makeLfo(0.24, 0.14, g.gain);
        murmur.connect(bp);
        bp.connect(g);
        g.connect(destination);

        const clink = () => {
          const now = ctx.currentTime;
          const o = ctx.createOscillator();
          const cg = ctx.createGain();
          o.type = 'sine';
          o.frequency.value = 2500 + Math.random() * 800;
          cg.gain.setValueAtTime(0.0001, now);
          cg.gain.linearRampToValueAtTime(0.095, now + 0.008);
          cg.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
          o.connect(cg);
          cg.connect(destination);
          o.start(now);
          o.stop(now + 0.3);
          timers.push(window.setTimeout(clink, 1700 + Math.random() * 2400));
        };
        timers.push(window.setTimeout(clink, 650));
        break;
      }

      case 'wind': {
        const src = makeNoise(true);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 440;
        bp.Q.value = 1.6;
        makeLfo(0.11, 210, bp.frequency);
        const g = ctx.createGain();
        g.gain.value = 0.72;
        makeLfo(0.08, 0.28, g.gain);
        src.connect(bp);
        bp.connect(g);
        g.connect(destination);
        break;
      }

      case 'cicada': {
        const src = makeNoise(false);
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 4600;
        bp.Q.value = 5;
        const am = ctx.createGain();
        am.gain.value = 0.35;
        const swell = ctx.createGain();
        swell.gain.value = 0.45;
        makeLfo(40, 0.22, am.gain, 'square');
        makeLfo(0.14, 0.24, swell.gain);
        src.connect(bp);
        bp.connect(am);
        am.connect(swell);
        swell.connect(destination);
        break;
      }

      case 'ocean': {
        const src = makeNoise(true);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 650;
        makeLfo(0.12, 340, lp.frequency);
        const g = ctx.createGain();
        g.gain.value = 0.75;
        makeLfo(0.12, 0.42, g.gain);
        src.connect(lp);
        lp.connect(g);
        g.connect(destination);
        break;
      }

      case 'subway':
      case 'traffic': {
        const src = makeNoise(true);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = soundKey === 'subway' ? 240 : 420;
        const g = ctx.createGain();
        g.gain.value = 0.75;
        makeLfo(0.09, 0.22, g.gain);
        src.connect(lp);
        lp.connect(g);
        g.connect(destination);
        break;
      }

      case 'fan': {
        const src = makeNoise(true);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 460;
        const hum = ctx.createOscillator();
        hum.frequency.value = 96;
        const hg = ctx.createGain();
        hg.gain.value = 0.035;
        hum.start();
        stops.push(() => {
          try {
            hum.stop();
          } catch {}
        });
        const wob = ctx.createGain();
        wob.gain.value = 0.65;
        makeLfo(0.32, 0.14, wob.gain);
        src.connect(lp);
        lp.connect(wob);
        hum.connect(hg);
        hg.connect(wob);
        wob.connect(destination);
        break;
      }

      case 'clock': {
        let tick = true;
        const loop = () => {
          const now = ctx.currentTime;
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = 'triangle';
          o.frequency.value = tick ? 1180 : 900;
          tick = !tick;
          g.gain.setValueAtTime(0.0001, now);
          g.gain.linearRampToValueAtTime(0.22, now + 0.004);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.055);
          o.connect(g);
          g.connect(destination);
          o.start(now);
          o.stop(now + 0.06);
          timers.push(window.setTimeout(loop, 1000));
        };
        timers.push(window.setTimeout(loop, 120));
        break;
      }

      case 'birds': {
        const chirp = () => {
          const now = ctx.currentTime;
          const o = ctx.createOscillator();
          const g = ctx.createGain();
          o.type = 'sine';
          const base = 2300 + Math.random() * 1100;
          o.frequency.setValueAtTime(base, now);
          o.frequency.exponentialRampToValueAtTime(base * 1.28, now + 0.08);
          o.frequency.exponentialRampToValueAtTime(base * 0.9, now + 0.19);
          g.gain.setValueAtTime(0.0001, now);
          g.gain.linearRampToValueAtTime(0.13, now + 0.035);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.23);
          o.connect(g);
          g.connect(destination);
          o.start(now);
          o.stop(now + 0.25);
          timers.push(window.setTimeout(chirp, 950 + Math.random() * 1700));
        };
        timers.push(window.setTimeout(chirp, 240));
        break;
      }

      case 'footsteps': {
        const step = () => {
          const now = ctx.currentTime;
          const src = ctx.createBufferSource();
          src.buffer = this.pinkNoiseBuf!;
          const bp = ctx.createBiquadFilter();
          bp.type = 'bandpass';
          bp.frequency.value = 340 + Math.random() * 120;
          const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, now);
          g.gain.linearRampToValueAtTime(0.24, now + 0.025);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
          src.connect(bp);
          bp.connect(g);
          g.connect(destination);
          src.start(now, Math.random() * 2, 0.2);
          timers.push(window.setTimeout(step, 680 + Math.random() * 140));
        };
        step();
        break;
      }

      case 'fireplace': {
        const base = makeNoise(true);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 280;
        const g = ctx.createGain();
        g.gain.value = 0.55;
        base.connect(lp);
        lp.connect(g);
        g.connect(destination);

        const pop = () => {
          const now = ctx.currentTime;
          const s = ctx.createBufferSource();
          s.buffer = this.whiteNoiseBuf!;
          const hp = ctx.createBiquadFilter();
          hp.type = 'bandpass';
          hp.frequency.value = 2200 + Math.random() * 1800;
          const pg = ctx.createGain();
          pg.gain.setValueAtTime(0.0001, now);
          pg.gain.linearRampToValueAtTime(0.06, now + 0.005);
          pg.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
          s.connect(hp);
          hp.connect(pg);
          pg.connect(destination);
          s.start(now, Math.random() * 2, 0.06);
          timers.push(window.setTimeout(pop, 450 + Math.random() * 1600));
        };
        timers.push(window.setTimeout(pop, 600));
        break;
      }

      case 'chime': {
        // Warm, clearly audible distant felt-piano / Rhodes nostalgic harmonic notes
        const chord = [261.63, 329.63, 392.0, 493.88, 587.33]; // Cmaj9
        let stepIdx = 0;
        const playWarmNote = () => {
          const now = ctx.currentTime;
          const f = chord[stepIdx % chord.length];
          stepIdx++;
          const o1 = ctx.createOscillator();
          const o2 = ctx.createOscillator();
          const g = ctx.createGain();
          o1.type = 'sine';
          o2.type = 'triangle';
          o1.frequency.value = f;
          o2.frequency.value = f * 2;
          const g2 = ctx.createGain();
          g2.gain.value = 0.14;

          g.gain.setValueAtTime(0.0001, now);
          g.gain.linearRampToValueAtTime(0.18, now + 0.06);
          g.gain.exponentialRampToValueAtTime(0.0001, now + 2.4);

          o1.connect(g);
          o2.connect(g2);
          g2.connect(g);
          g.connect(destination);

          o1.start(now);
          o2.start(now);
          o1.stop(now + 2.5);
          o2.stop(now + 2.5);
          timers.push(window.setTimeout(playWarmNote, 760));
        };
        timers.push(window.setTimeout(playWarmNote, 120));
        break;
      }

      case 'room':
      default: {
        const src = makeNoise(true);
        const lp = ctx.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 240;
        const g = ctx.createGain();
        g.gain.value = 0.4;
        src.connect(lp);
        lp.connect(g);
        g.connect(destination);
        break;
      }
    }

    return () => {
      timers.forEach((id) => clearTimeout(id));
      stops.forEach((s) => s());
      nodes.forEach((n) => {
        try {
          n.disconnect();
        } catch {}
      });
    };
  }

  private sculptCutoffFromNuance(baseCutoff: number, nuanceText?: string): number {
    const t = (nuanceText || '').toLowerCase();
    if (!t) return baseCutoff;
    let hz = baseCutoff;
    if (/muffled|glass|window|indoor|behind|through|먹먹|창문|유리|실내|너머/.test(t)) {
      hz = Math.min(hz, 1250);
    } else if (/cold|crisp|dawn|winter|clear|차가|새벽|겨울|맑/.test(t)) {
      hz = Math.max(hz, 3900);
    } else if (/heavy|dense|humid|thick|장마|습|무거/.test(t)) {
      hz = Math.min(hz, 1750);
    }
    return hz;
  }

  /**
   * Starts a sound channel (either bespoke ElevenLabs SFX buffer or acoustically sculpted procedural synth).
   */
  private async startChannel(
    id: string,
    soundKey: string,
    label: string,
    spatial: SoundSpatial,
    config: ModalityConfig,
    options?: {
      fadeInSec?: number;
      startMuffled?: boolean;
      bridgeKey?: string;
      warmthHz?: number;
      sfxPrompt?: string;
      detail?: string;
      applyAmbientMixer?: boolean;
    }
  ): Promise<ActiveChannel> {
    await this.init(false);
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const baseCutoff = this.sculptCutoffFromNuance(
      options?.warmthHz ?? 3200,
      `${options?.sfxPrompt || ''} ${options?.detail || ''} ${label}`
    );
    const { filter, gain, panner } = this.createSpatialRig(spatial, config.soundscape.spatialEnabled, baseCutoff);
    if (options?.startMuffled) {
      filter.frequency.value = 340;
    }

    let stopFn: () => void = () => {};
    let usedElevenLabs = false;

    if (config.soundscape.provider !== 'procedural') {
      const buf = await this.fetchElevenLabsBuffer(
        soundKey,
        label,
        config.soundscape.elevenLabsDurationSec,
        options?.sfxPrompt
      );
      if (buf) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.connect(filter);
        src.start();
        stopFn = () => {
          try {
            src.stop();
            src.disconnect();
          } catch {}
        };
        usedElevenLabs = true;
      }
    }

    if (!usedElevenLabs) {
      stopFn = this.attachProceduralSource(soundKey, filter);
    }

    // Healthy, clearly audible target gain scaled by Layer 2 Ambient mixer when in Stage 3
    const makeup = usedElevenLabs ? 1.35 : 2.65;
    const ambientMult =
      options?.applyAmbientMixer === false
        ? 1.0
        : config.soundscape.ambientEnabled === false
          ? 0.0001
          : Math.max(0.0001, config.soundscape.ambientVolume ?? 0.95);
    const targetGain = Math.max(0.0001, Math.min(2.4, spatial.volume * makeup * ambientMult));
    this.rampGain(gain, targetGain, options?.fadeInSec ?? 2.2);

    const channel: ActiveChannel = {
      id,
      bridgeKey: options?.bridgeKey,
      gain,
      filter,
      panner,
      targetGain,
      stop: () => {
        stopFn();
        try {
          filter.disconnect();
          gain.disconnect();
          panner.disconnect();
        } catch {}
      },
    };

    return channel;
  }

  /**
   * Stage 2 live preview: "이런 느낌이었어?"
   */
  async previewCue(
    cue: SensoryCue,
    config: ModalityConfig,
    durationSec = 4.2
  ): Promise<void> {
    this.stopPreview();
    const token = this.previewSeq;
    await this.init(false);
    if (token !== this.previewSeq) return;
    const soundKey = cue.soundKey || inferSoundKeyFromText(cue.label) || 'room';
    const spatial: SoundSpatial = cue.spatial || {
      direction: 'around',
      distance: 'mid',
      volume: 0.65,
      role: 'main',
    };

    const ch = await this.startChannel(`preview_${cue.id}`, soundKey, cue.label, spatial, config, {
      fadeInSec: 0.7,
      sfxPrompt: cue.sfxPrompt,
      detail: cue.detail,
      applyAmbientMixer: false,
    });
    if (token !== this.previewSeq) {
      ch.stop();
      return;
    }
    this.previewChannel = ch;

    window.setTimeout(() => {
      if (this.previewChannel === ch) {
        this.rampGain(ch.gain, 0.0001, 0.8);
        window.setTimeout(() => {
          if (this.previewChannel === ch) {
            ch.stop();
            this.previewChannel = null;
          }
        }, 850);
      }
    }, durationSec * 1000);
  }

  stopPreview() {
    this.previewSeq++;
    if (this.previewChannel) {
      const ch = this.previewChannel;
      this.previewChannel = null;
      this.rampGain(ch.gain, 0.0001, 0.25);
      window.setTimeout(() => ch.stop(), 300);
    }
  }

  /**
   * Play a trimmed user recording clip (either in Stage 2 confirmation or Stage 3 point/ambient).
   */
  async playTrimmedRecording(
    audio: UploadedAudio,
    volume = 0.7,
    spatial?: SoundSpatial,
    spatialEnabled = true
  ): Promise<() => void> {
    await this.init(false);
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }
    try {
      const res = await fetch(audio.dataUrl);
      const arr = await res.arrayBuffer();
      const buf = await ctx.decodeAudioData(arr);

      const src = ctx.createBufferSource();
      src.buffer = buf;

      const { filter, gain } = this.createSpatialRig(
        spatial || { direction: 'around', distance: 'mid', volume, role: 'point' },
        spatialEnabled,
        2800
      );
      src.connect(filter);

      const start = Math.max(0, Math.min(audio.trimStartSec, Math.max(0, buf.duration - 0.5)));
      const end = Math.max(start + 0.5, Math.min(audio.trimEndSec || buf.duration, buf.duration));
      const dur = end - start;

      this.rampGain(gain, volume * 0.85, 0.5);
      src.start(0, start, dur);

      const fadeOutTimer = window.setTimeout(() => {
        this.rampGain(gain, 0.0001, 0.6);
      }, Math.max(100, (dur - 0.65) * 1000));

      return () => {
        clearTimeout(fadeOutTimer);
        try {
          src.stop();
          src.disconnect();
        } catch {}
      };
    } catch (err) {
      console.warn('[Soundscape] Could not decode user recording:', err);
      return () => {};
    }
  }

  /**
   * Stage 3: Enter a memory orb's soundscape with either Common-Sense Bridge or J-Cut!
   */
  async transitionToOrb(
    orb: MemoryOrb,
    config: ModalityConfig,
    options?: {
      bridgeKey?: string;
      isJCutPreEntry?: boolean;
      fadeSec?: number;
    }
  ) {
    await this.init(false);
    this.clearPointTimers();

    const atmo = translateOrbSensoryAtmosphere(orb);
    const soundCues = orb.cues.filter((c) => c.category === 'sound' || c.soundKey || inferSoundKeyFromText(c.label));
    const mainCues = soundCues.filter((c) => c.spatial?.role !== 'point');
    const pointCues = soundCues.filter((c) => c.spatial?.role === 'point');
    const hasExplicitSounds = soundCues.length > 0 || Boolean(orb.audio && orb.audio.confirmed !== false);

    // Stage 3 Layer 1: Optional BGM score (OFF by default — controlled in Modality Lab)
    const fadeSec = options?.fadeSec ?? 2.6;
    if (!options?.isJCutPreEntry) {
      if (config.soundscape.bgmEnabled) {
        const bgmVol = Math.max(0, Math.min(1, config.soundscape.bgmVolume ?? 0.75));
        if (!this.journeyScore) {
          await this.startJourneyScore(orb.valence === 'pain' ? 'pain' : 'good', fadeSec, bgmVol);
        }
        this.morphJourneyScore(orb.valence === 'pain' ? 'pain' : 'good', {
          boostForQuietScene: !hasExplicitSounds,
          fadeSec,
          volumeScale: bgmVol,
        });
      } else if (this.journeyScore) {
        this.stopJourneyScore(1.2);
      }
    }

    // Stage 3 Layer 2 (Main): Conversational bespoke spatial soundscape
    // If BGM is OFF and a memory has no explicit sound cue yet, gently craft a subtle scene-matched ambient bed from its title/summary
    const effectiveMain: SensoryCue[] =
      config.soundscape.ambientEnabled === false
        ? []
        : mainCues.length > 0
          ? mainCues
          : [
              {
                id: `auto_atmo_${orb.id}`,
                category: 'sound',
                label: orb.title,
                soundKey: inferSoundKeyFromText(`${orb.title} ${orb.summary}`) || 'room',
                sfxPrompt: `Delicate quiet natural ambience matching this memory: ${orb.title}${orb.summary ? `, ${orb.summary}` : ''}, soft atmospheric stillness, no voices, no music`,
                spatial: { direction: 'around', distance: 'far', volume: 0.48, role: 'ambient' },
                source: 'user',
              },
            ];

    const duckMult = this.isNarrationDucked ? 0.36 : 1;

    // 1. Fade out previous channels EXCEPT any shared common-sense bridge channel OR pre-entered channels for THIS orb!
    if (!options?.isJCutPreEntry) {
      for (const [key, ch] of this.activeChannels.entries()) {
        if (key.startsWith(`${orb.id}_`)) {
          // Already pre-entered via J-cut for this orb -> unmuffle & swell cleanly
          const fullVol = Math.min(1.2, ch.targetGain * 2.1);
          ch.targetGain = fullVol;
          this.rampFilter(ch.filter, atmo.filterWarmthHz, fadeSec);
          this.rampGain(ch.gain, fullVol * duckMult, fadeSec);
          continue;
        }
        if (options?.bridgeKey && ch.bridgeKey === options.bridgeKey) {
          // Keep bridge alive! Smoothly morph its warmth & volume to the new memory
          const matchingCue = effectiveMain.find(
            (c) => (c.bridgeTag || c.soundKey || inferSoundKeyFromText(c.label)) === options.bridgeKey
          );
          const nextVol = (matchingCue?.spatial?.volume ?? 0.65) * (orb.valence === 'pain' ? 0.55 : 0.85);
          ch.targetGain = nextVol;
          this.rampGain(ch.gain, nextVol * duckMult, fadeSec);
          this.rampFilter(ch.filter, atmo.filterWarmthHz, fadeSec);
          if (matchingCue?.spatial && config.soundscape.spatialEnabled) {
            const [x, y, z] = spatialToCoords(matchingCue.spatial.direction, matchingCue.spatial.distance);
            const t = this.ctx!.currentTime;
            ch.panner.positionX?.setTargetAtTime(x, t, 1.2);
            ch.panner.positionY?.setTargetAtTime(y, t, 1.2);
            ch.panner.positionZ?.setTargetAtTime(z, t, 1.2);
          }
          continue;
        }
        // J-cut muffle before disappearing: sweep lowpass down while fading out
        this.rampFilter(ch.filter, 260, fadeSec * 0.75);
        this.rampGain(ch.gain, 0.0001, fadeSec);
        this.activeChannels.delete(key);
        window.setTimeout(() => ch.stop(), fadeSec * 1000 + 200);
      }
    }

    // 2. Bring in new memory's main/ambient channels
    for (const cue of effectiveMain) {
      const soundKey = cue.soundKey || inferSoundKeyFromText(cue.label) || 'room';
      const bridgeKey = cue.bridgeTag || soundKey;
      const chanId = `${orb.id}_${cue.id}`;

      // Already pre-entered or kept alive via common sensory bridge?
      if (this.activeChannels.has(chanId)) continue;
      const existingBridge = Array.from(this.activeChannels.values()).find((c) => c.bridgeKey === bridgeKey);
      if (existingBridge) continue;

      const baseSpatial: SoundSpatial = cue.spatial || {
        direction: 'around',
        distance: orb.valence === 'pain' ? 'far' : 'mid',
        volume: orb.valence === 'pain' ? 0.45 : 0.7,
        role: 'main',
      };

      const spatial: SoundSpatial = options?.isJCutPreEntry
        ? { ...baseSpatial, distance: 'far', volume: baseSpatial.volume * 0.32 }
        : {
            ...baseSpatial,
            volume: baseSpatial.volume * (orb.valence === 'pain' ? 0.6 : 0.9),
          };

      const ch = await this.startChannel(chanId, soundKey, cue.label, spatial, config, {
        fadeInSec: options?.isJCutPreEntry ? config.soundscape.jCutOverlapSec : fadeSec,
        startMuffled: Boolean(options?.isJCutPreEntry || orb.valence === 'pain'),
        bridgeKey,
        warmthHz: atmo.filterWarmthHz,
        sfxPrompt: cue.sfxPrompt,
        detail: cue.detail,
        applyAmbientMixer: true,
      });

      // Open up filter once full scene arrives (and keep gain gently ducked if narration is currently speaking)
      if (!options?.isJCutPreEntry) {
        this.rampFilter(ch.filter, atmo.filterWarmthHz, fadeSec * 1.1);
        if (this.isNarrationDucked) {
          this.rampGain(ch.gain, Math.max(0.0001, ch.targetGain * 0.36), Math.min(0.6, fadeSec));
        }
      }

      this.activeChannels.set(chanId, ch);
    }

    // 3. Schedule occasional point sounds + user's confirmed trimmed recording (only on full entry)
    if (!options?.isJCutPreEntry && config.soundscape.ambientEnabled !== false) {
      pointCues.forEach((pc, idx) => {
        const schedulePoint = () => {
          const sk = pc.soundKey || inferSoundKeyFromText(pc.label) || 'chime';
          this.startChannel(`pt_${pc.id}_${Date.now()}`, sk, pc.label, pc.spatial || {
            direction: idx % 2 ? 'right' : 'left',
            distance: 'mid',
            volume: 0.42,
            role: 'point',
          }, config, { fadeInSec: 0.9, sfxPrompt: pc.sfxPrompt, detail: pc.detail, applyAmbientMixer: true }).then((ptCh) => {
            window.setTimeout(() => {
              this.rampGain(ptCh.gain, 0.0001, 1.1);
              window.setTimeout(() => ptCh.stop(), 1200);
            }, 3400);
          });
          this.pointTimers.push(window.setTimeout(schedulePoint, 8500 + Math.random() * 5500));
        };
        this.pointTimers.push(window.setTimeout(schedulePoint, 3500 + idx * 3200));
      });

      if (orb.audio && orb.audio.confirmed !== false) {
        this.pointTimers.push(
          window.setTimeout(() => {
            this.playTrimmedRecording(
              orb.audio!,
              orb.valence === 'pain' ? 0.4 : 0.68,
              { direction: 'around', distance: 'mid', volume: 0.65, role: 'point' },
              config.soundscape.spatialEnabled
            );
          }, 4200)
        );
      }
    }
  }

  /**
   * Unmuffle J-cut pre-entered channels once the scene becomes primary.
   */
  openPreEnteredChannels(orb: MemoryOrb) {
    const atmo = translateOrbSensoryAtmosphere(orb);
    for (const [id, ch] of this.activeChannels.entries()) {
      if (id.startsWith(`${orb.id}_`)) {
        this.rampFilter(ch.filter, atmo.filterWarmthHz, 2.2);
        this.rampGain(ch.gain, Math.min(0.85, ch.targetGain * 2.1), 2.2);
      }
    }
  }

  /**
   * Dim all active channels gently (used for silence dips or "정말 멈출까요?" confirmation).
   */
  dimAll(factor = 0.22, fadeSec = 1.4) {
    for (const ch of this.activeChannels.values()) {
      this.rampGain(ch.gain, Math.max(0.01, ch.targetGain * factor), fadeSec);
    }
    if (this.journeyScore) {
      this.rampGain(
        this.journeyScore.gain,
        Math.max(0.03, this.journeyScore.baseGain * Math.max(0.32, factor)),
        fadeSec
      );
    }
  }

  restoreAll(fadeSec = 1.6) {
    for (const ch of this.activeChannels.values()) {
      this.rampGain(ch.gain, ch.targetGain, fadeSec);
    }
    if (this.journeyScore) {
      this.rampGain(this.journeyScore.gain, this.journeyScore.baseGain, fadeSec);
    }
  }

  /**
   * Peel layers away one by one before silence & room-mic return.
   */
  async fadeOutLayersSequentially(stepSec = 1.8) {
    this.clearPointTimers();
    const entries = Array.from(this.activeChannels.entries());
    for (const [key, ch] of entries) {
      this.rampFilter(ch.filter, 300, stepSec);
      this.rampGain(ch.gain, 0.0001, stepSec);
      this.activeChannels.delete(key);
      await new Promise((r) => setTimeout(r, stepSec * 800));
      window.setTimeout(() => ch.stop(), 400);
    }
    if (this.journeyScore) {
      this.stopJourneyScore(stepSec * 1.15);
      await new Promise((r) => setTimeout(r, stepSec * 900));
    }
  }

  /**
   * Stage 3 Finale: Fade in real room sound from the laptop microphone
   * (with safe gentle bandpass & anti-feedback ceiling; falls back to warm room air if no mic).
   */
  async fadeInRoomAmbience(config: ModalityConfig, fadeSec = 2.8) {
    await this.init(false);
    this.stopRoomAmbience(0.3);
    const ctx = this.ctx!;
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;

    if (this.micStream && this.micStream.active) {
      const micSource = ctx.createMediaStreamSource(this.micStream);
      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.value = 160;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 2600;
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.ratio.value = 6;

      micSource.connect(hp);
      hp.connect(lp);
      lp.connect(compressor);
      compressor.connect(gain);
      gain.connect(this.masterGain!);

      const safeGain = Math.min(0.45, Math.max(0.1, config.soundscape.roomMicGain));
      this.rampGain(gain, safeGain, fadeSec);

      this.roomChannel = {
        gain,
        stop: () => {
          try {
            micSource.disconnect();
            hp.disconnect();
            lp.disconnect();
            compressor.disconnect();
            gain.disconnect();
          } catch {}
        },
      };
    } else {
      // Gentle synthetic room air fallback when microphone isn't granted
      const stopSynth = this.attachProceduralSource('room', gain);
      gain.connect(this.masterGain!);
      this.rampGain(gain, 0.28, fadeSec);
      this.roomChannel = {
        gain,
        stop: () => {
          stopSynth();
          try {
            gain.disconnect();
          } catch {}
        },
      };
    }
  }

  stopRoomAmbience(fadeSec = 1.4) {
    if (!this.roomChannel) return;
    const rc = this.roomChannel;
    this.roomChannel = null;
    this.rampGain(rc.gain, 0.0001, fadeSec);
    window.setTimeout(() => rc.stop(), fadeSec * 1000 + 150);
  }

  clearPointTimers() {
    this.pointTimers.forEach((t) => clearTimeout(t));
    this.pointTimers = [];
  }

  /**
   * Crystal-clean, zero-noise ambient harmonic pad during Stage 1 & 2 recall.
   * Uses pure breathing sine harmonics (no pink/white noise) so the space feels warm, calm, and spotless.
   */
  async startWorkspaceBed(fadeSec = 2.8) {
    if (this.workspaceBed) return;
    await this.init(false);
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const masterBedGain = ctx.createGain();
    masterBedGain.gain.value = 0.0001;
    masterBedGain.connect(this.masterGain!);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 520;
    lp.Q.value = 0.5;
    lp.connect(masterBedGain);

    const stops: (() => void)[] = [];

    // Pure silky sine voices (warm open Dmaj9 felt-pad voicing — zero hiss, zero buzz)
    const notes = [
      { freq: 73.42, gain: 0.2, detune: -2, lfoHz: 0.05 }, // D2 gentle foundation
      { freq: 146.83, gain: 0.24, detune: 2, lfoHz: 0.068 }, // D3 warm root
      { freq: 220.0, gain: 0.18, detune: -3, lfoHz: 0.082 }, // A3 open fifth
      { freq: 329.63, gain: 0.09, detune: 3, lfoHz: 0.043 }, // E4 airy ninth
      { freq: 369.99, gain: 0.055, detune: -1.5, lfoHz: 0.061 }, // F#4 soft shimmer
    ];

    notes.forEach((n) => {
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = n.freq;
      osc.detune.value = n.detune;
      og.gain.value = n.gain;

      // Independent slow breathing shimmer per voice so it never feels static
      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = n.lfoHz;
      lfoGain.gain.value = n.gain * 0.28;
      lfo.connect(lfoGain);
      lfoGain.connect(og.gain);
      lfo.start();

      osc.connect(og);
      og.connect(lp);
      osc.start();
      stops.push(() => {
        try {
          osc.stop();
          lfo.stop();
          osc.disconnect();
          lfo.disconnect();
          lfoGain.disconnect();
          og.disconnect();
        } catch {}
      });
    });

    const baseGain = 0.13;
    this.workspaceBed = {
      gain: masterBedGain,
      baseGain,
      stop: () => {
        stops.forEach((fn) => fn());
        try {
          lp.disconnect();
          masterBedGain.disconnect();
        } catch {}
      },
    };
    this.rampGain(masterBedGain, baseGain, fadeSec);
  }

  duckWorkspaceBed(ducked: boolean) {
    if (!this.workspaceBed) return;
    const target = ducked ? this.workspaceBed.baseGain * 0.36 : this.workspaceBed.baseGain;
    this.rampGain(this.workspaceBed.gain, target, ducked ? 0.55 : 1.4);
  }

  stopWorkspaceBed(fadeSec = 1.2) {
    if (!this.workspaceBed) return;
    const bed = this.workspaceBed;
    this.workspaceBed = null;
    this.rampGain(bed.gain, 0.0001, fadeSec);
    window.setTimeout(() => bed.stop(), fadeSec * 1000 + 160);
  }

  /**
   * Stage 3 Continuous Emotional Film-Score BGM (zero-noise felt-pad + sparse delicate felt-piano notes).
   * Guarantees Stage 3 is NEVER stark silence—even during intro or on memories with no explicit sound cues!
   */
  async startJourneyScore(mood: 'intro' | 'pain' | 'good' = 'intro', fadeSec = 2.6, volumeScale = 0.75) {
    if (this.journeyScore && !this.journeyScore.stopped) {
      this.morphJourneyScore(mood, { fadeSec, volumeScale });
      return;
    }
    await this.init(false);
    const ctx = this.ctx!;
    if (ctx.state === 'suspended') {
      await ctx.resume().catch(() => {});
    }

    const scoreGain = ctx.createGain();
    scoreGain.gain.value = 0.0001;
    scoreGain.connect(this.masterGain!);

    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = mood === 'good' ? 760 : mood === 'pain' ? 460 : 540;
    lp.Q.value = 0.55;
    lp.connect(scoreGain);

    // Evolving harmonic chord progressions per mood (ambient felt-piano film score, zero static repetition)
    const PROGRESSIONS: Record<'intro' | 'pain' | 'good', { pad: number[]; melody: number[] }[]> = {
      intro: [
        { pad: [73.42, 110.0, 164.81, 220.0, 293.66], melody: [293.66, 329.63, 440.0, 587.33] }, // Dsus2
        { pad: [69.3, 110.0, 164.81, 220.0, 277.18], melody: [277.18, 329.63, 440.0, 554.37] }, // Aadd9/C#
        { pad: [61.74, 123.47, 164.81, 220.0, 293.66], melody: [246.94, 293.66, 369.99, 440.0] }, // Bm7
        { pad: [98.0, 146.83, 185.0, 220.0, 293.66], melody: [293.66, 369.99, 440.0, 493.88] }, // Gmaj9
      ],
      pain: [
        { pad: [61.74, 123.47, 185.0, 220.0, 277.18], melody: [246.94, 277.18, 369.99, 440.0] }, // Bm9
        { pad: [61.74, 98.0, 146.83, 185.0, 246.94], melody: [246.94, 293.66, 369.99, 493.88] }, // Gmaj7/B
        { pad: [82.41, 123.47, 164.81, 196.0, 293.66], melody: [246.94, 293.66, 329.63, 392.0] }, // Em9
        { pad: [92.5, 138.59, 185.0, 220.0, 293.66], melody: [220.0, 277.18, 329.63, 369.99] }, // F#m7(11)
      ],
      good: [
        { pad: [73.42, 146.83, 185.0, 220.0, 329.63], melody: [293.66, 369.99, 440.0, 554.37, 659.25] }, // Dmaj9
        { pad: [98.0, 146.83, 185.0, 246.94, 329.63], melody: [293.66, 369.99, 493.88, 587.33, 659.25] }, // Gmaj9
        { pad: [61.74, 123.47, 164.81, 220.0, 369.99], melody: [293.66, 329.63, 440.0, 587.33] }, // Bm7(11)
        { pad: [110.0, 164.81, 220.0, 277.18, 369.99], melody: [329.63, 369.99, 440.0, 554.37] }, // A6/9
        { pad: [82.41, 146.83, 196.0, 246.94, 369.99], melody: [293.66, 369.99, 493.88, 587.33] }, // Em9
        { pad: [110.0, 146.83, 164.81, 220.0, 329.63], melody: [293.66, 329.63, 440.0, 587.33] }, // Asus4
      ],
    };

    const voiceGains = [0.19, 0.21, 0.15, 0.12, 0.08];
    const detunes = [-2.5, 2.0, -3.0, 2.5, -1.5];
    const lfoRates = [0.045, 0.062, 0.078, 0.053, 0.039];
    const oscs: OscillatorNode[] = [];
    const stops: (() => void)[] = [];

    // Subtle slow breathing LFO on the pad filter so warmth gently ebbs and flows
    const filterLfo = ctx.createOscillator();
    const filterLfoGain = ctx.createGain();
    filterLfo.type = 'sine';
    filterLfo.frequency.value = 0.068;
    filterLfoGain.gain.value = 95;
    filterLfo.connect(filterLfoGain);
    filterLfoGain.connect(lp.frequency);
    filterLfo.start();
    stops.push(() => {
      try {
        filterLfo.stop();
        filterLfo.disconnect();
        filterLfoGain.disconnect();
      } catch {}
    });

    PROGRESSIONS[mood][0].pad.forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const og = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      osc.detune.value = detunes[i];
      og.gain.value = voiceGains[i];

      const lfo = ctx.createOscillator();
      const lfoGain = ctx.createGain();
      lfo.type = 'sine';
      lfo.frequency.value = lfoRates[i];
      lfoGain.gain.value = voiceGains[i] * 0.28;
      lfo.connect(lfoGain);
      lfoGain.connect(og.gain);
      lfo.start();

      osc.connect(og);
      og.connect(lp);
      osc.start();
      oscs.push(osc);
      stops.push(() => {
        try {
          osc.stop();
          lfo.stop();
          osc.disconnect();
          lfo.disconnect();
          lfoGain.disconnect();
          og.disconnect();
        } catch {}
      });
    });

    const rawBase = mood === 'good' ? 0.14 : mood === 'pain' ? 0.11 : 0.115;
    const baseGain = Math.max(0.0001, rawBase * Math.max(0, Math.min(1, volumeScale)));
    const scoreObj = {
      gain: scoreGain,
      filter: lp,
      oscs,
      baseGain,
      mood,
      chordIndex: 0,
      isDucked: false,
      chordTimer: null as number | null,
      noteTimer: null as number | null,
      stopped: false,
      stop: () => {
        scoreObj.stopped = true;
        if (scoreObj.chordTimer !== null) {
          clearTimeout(scoreObj.chordTimer);
          scoreObj.chordTimer = null;
        }
        if (scoreObj.noteTimer !== null) {
          clearTimeout(scoreObj.noteTimer);
          scoreObj.noteTimer = null;
        }
        stops.forEach((fn) => fn());
        try {
          lp.disconnect();
          scoreGain.disconnect();
        } catch {}
      },
    };

    // Slowly progress through harmonic chords every 7.5–10.5s so the underscore breathes and evolves
    const advanceChord = () => {
      if (scoreObj.stopped || !this.ctx) return;
      const prog = PROGRESSIONS[scoreObj.mood];
      scoreObj.chordIndex = (scoreObj.chordIndex + 1) % prog.length;
      const targetPad = prog[scoreObj.chordIndex].pad;
      const now = this.ctx.currentTime;
      scoreObj.oscs.forEach((osc, i) => {
        if (targetPad[i]) {
          osc.frequency.setTargetAtTime(targetPad[i], now, 1.35);
        }
      });
      const holdMs = scoreObj.mood === 'good' ? 7500 + Math.random() * 2500 : 8800 + Math.random() * 2800;
      scoreObj.chordTimer = window.setTimeout(advanceChord, holdMs);
    };
    scoreObj.chordTimer = window.setTimeout(advanceChord, 7200);

    // Delicate felt-piano 2–3 note lyrical phrases aligned to the active chord, with natural rests & stereo spread
    const triggerSingleFeltKey = (freq: number, startOffsetSec: number, velocity: number, pan: number) => {
      if (!this.ctx || scoreObj.stopped) return;
      const t0 = this.ctx.currentTime + startOffsetSec;
      const o1 = this.ctx.createOscillator();
      const o2 = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      const g2 = this.ctx.createGain();
      const panner = this.ctx.createStereoPanner();
      panner.pan.value = pan;

      o1.type = 'sine';
      o2.type = 'triangle';
      o1.frequency.value = freq;
      o2.frequency.value = freq * 2;
      g2.gain.value = 0.06;

      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(velocity, t0 + 0.085);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 3.6);

      o1.connect(g);
      o2.connect(g2);
      g2.connect(g);
      g.connect(panner);
      panner.connect(lp);

      o1.start(t0);
      o2.start(t0);
      o1.stop(t0 + 3.75);
      o2.stop(t0 + 3.75);
    };

    const playSoftFeltPhrase = () => {
      if (scoreObj.stopped || !this.ctx) return;
      // Leave quiet breathing space ~22% of cycles, and keep phrases ultra-gentle while narration is speaking
      const shouldRest = Math.random() < 0.22;
      if (!shouldRest) {
        const prog = PROGRESSIONS[scoreObj.mood];
        const chord = prog[scoreObj.chordIndex % prog.length];
        const pool = chord.melody;
        const baseVel = (scoreObj.mood === 'good' ? 0.115 : scoreObj.mood === 'pain' ? 0.08 : 0.085) * (scoreObj.isDucked ? 0.45 : 1);
        const startIdx = Math.floor(Math.random() * pool.length);
        const panBase = (Math.random() - 0.5) * 0.7;

        // Choose a motif shape: 0 = 2-note gentle rise, 1 = 3-note lyrical arpeggio, 2 = soft 2-note sigh, 3 = single singing bell
        const shape = Math.floor(Math.random() * 4);
        if (shape === 0) {
          triggerSingleFeltKey(pool[startIdx], 0, baseVel, panBase);
          triggerSingleFeltKey(pool[(startIdx + 1) % pool.length], 0.55 + Math.random() * 0.25, baseVel * 0.78, panBase * 0.5);
        } else if (shape === 1) {
          triggerSingleFeltKey(pool[startIdx], 0, baseVel * 0.9, panBase);
          triggerSingleFeltKey(pool[(startIdx + 1) % pool.length], 0.45, baseVel * 0.8, 0);
          triggerSingleFeltKey(pool[(startIdx + 2) % pool.length], 1.05, baseVel * 0.68, -panBase * 0.6);
        } else if (shape === 2) {
          const hiIdx = Math.max(1, startIdx);
          triggerSingleFeltKey(pool[hiIdx % pool.length], 0, baseVel, panBase);
          triggerSingleFeltKey(pool[(hiIdx - 1) % pool.length], 0.7 + Math.random() * 0.2, baseVel * 0.72, -panBase * 0.4);
        } else {
          triggerSingleFeltKey(pool[startIdx], 0, baseVel * 0.95, panBase);
        }
      }

      const nextMs = scoreObj.mood === 'good' ? 3200 + Math.random() * 2400 : 4200 + Math.random() * 2800;
      scoreObj.noteTimer = window.setTimeout(playSoftFeltPhrase, nextMs);
    };
    scoreObj.noteTimer = window.setTimeout(playSoftFeltPhrase, 1400);

    this.journeyScore = scoreObj;
    this.rampGain(scoreGain, baseGain, fadeSec);
  }

  morphJourneyScore(
    mood: 'intro' | 'pain' | 'good',
    options?: { boostForQuietScene?: boolean; fadeSec?: number; volumeScale?: number }
  ) {
    const score = this.journeyScore;
    if (!score || score.stopped || !this.ctx) return;

    const FIRST_CHORDS: Record<'intro' | 'pain' | 'good', number[]> = {
      intro: [73.42, 110.0, 164.81, 220.0, 293.66],
      pain: [61.74, 123.47, 185.0, 220.0, 277.18],
      good: [73.42, 146.83, 185.0, 220.0, 329.63],
    };

    if (score.mood !== mood) {
      score.mood = mood;
      score.chordIndex = 0;
    }
    const now = this.ctx.currentTime;
    const fadeSec = options?.fadeSec ?? 2.8;
    const targetFreqs = FIRST_CHORDS[mood];
    score.oscs.forEach((osc, i) => {
      if (targetFreqs[i]) {
        osc.frequency.setTargetAtTime(targetFreqs[i], now, Math.max(0.8, fadeSec * 0.45));
      }
    });

    const targetFilterHz = mood === 'good' ? 760 : mood === 'pain' ? 440 : 520;
    this.rampFilter(score.filter, targetFilterHz, fadeSec);

    const volScale = typeof options?.volumeScale === 'number' ? Math.max(0, Math.min(1, options.volumeScale)) : 0.75;
    const rawGain = (mood === 'good' ? 0.14 : mood === 'pain' ? 0.11 : 0.115) * volScale;
    const finalGain = Math.max(0.0001, options?.boostForQuietScene ? rawGain * 1.18 : rawGain);
    score.baseGain = finalGain;
    // CRITICAL: Never override active voice-priority ducking while narration is speaking!
    const appliedGain = score.isDucked || this.isNarrationDucked ? finalGain * 0.2 : finalGain;
    this.rampGain(score.gain, appliedGain, fadeSec);
  }

  /**
   * Voice-Priority Ducking for Stage 3 Narration:
   * Smoothly dips BOTH Layer 1 BGM (to 20%) AND Layer 2 spatial ambient channels (to 36%)
   * while the guide voice speaks so narration is always 100% clear, then swells them back warmly.
   */
  duckJourneyScore(ducked: boolean) {
    this.isNarrationDucked = ducked;
    if (this.journeyScore && !this.journeyScore.stopped) {
      this.journeyScore.isDucked = ducked;
      const target = ducked ? this.journeyScore.baseGain * 0.2 : this.journeyScore.baseGain;
      this.rampGain(this.journeyScore.gain, target, ducked ? 0.35 : 2.0);
    }
    for (const ch of this.activeChannels.values()) {
      const target = ducked ? Math.max(0.0001, ch.targetGain * 0.36) : ch.targetGain;
      this.rampGain(ch.gain, target, ducked ? 0.35 : 1.8);
    }
  }

  stopJourneyScore(fadeSec = 2.0) {
    if (!this.journeyScore) return;
    const score = this.journeyScore;
    this.journeyScore = null;
    score.stopped = true;
    if (score.chordTimer !== null) {
      clearTimeout(score.chordTimer);
      score.chordTimer = null;
    }
    if (score.noteTimer !== null) {
      clearTimeout(score.noteTimer);
      score.noteTimer = null;
    }
    this.rampGain(score.gain, 0.0001, fadeSec);
    window.setTimeout(() => score.stop(), fadeSec * 1000 + 180);
  }

  /**
   * World-Locked 3D Spatial Audio (Head Orientation Tracking):
   * Rotates the Web Audio AudioListener in world space so every HRTF PannerNode
   * stays anchored at its real 3D position even when the user turns their head.
   */
  setHeadOrientation(yawDeg: number, pitchDeg = 0) {
    this.headYawDeg = Math.max(-180, Math.min(180, yawDeg));
    this.headPitchDeg = Math.max(-60, Math.min(60, pitchDeg));
    this.applyListenerOrientation(this.headYawDeg, this.headPitchDeg, false);
  }

  getHeadOrientation() {
    return { yawDeg: this.headYawDeg, pitchDeg: this.headPitchDeg };
  }

  private applyListenerOrientation(yawDeg: number, pitchDeg: number, immediate: boolean) {
    if (!this.ctx) return;
    const listener = this.ctx.listener;
    const yaw = (yawDeg * Math.PI) / 180;
    const pitch = (pitchDeg * Math.PI) / 180;
    // Default forward is (0, 0, -1). Turning head right (+yaw) turns forward toward +X.
    const fx = Math.sin(yaw) * Math.cos(pitch);
    const fy = Math.sin(pitch);
    const fz = -Math.cos(yaw) * Math.cos(pitch);
    const ux = -Math.sin(yaw) * Math.sin(pitch);
    const uy = Math.cos(pitch);
    const uz = Math.cos(yaw) * Math.sin(pitch);

    const now = this.ctx.currentTime;
    if ('forwardX' in listener && listener.forwardX) {
      if (immediate) {
        listener.forwardX.setValueAtTime(fx, now);
        listener.forwardY.setValueAtTime(fy, now);
        listener.forwardZ.setValueAtTime(fz, now);
        listener.upX.setValueAtTime(ux, now);
        listener.upY.setValueAtTime(uy, now);
        listener.upZ.setValueAtTime(uz, now);
      } else {
        listener.forwardX.setTargetAtTime(fx, now, 0.045);
        listener.forwardY.setTargetAtTime(fy, now, 0.045);
        listener.forwardZ.setTargetAtTime(fz, now, 0.045);
        listener.upX.setTargetAtTime(ux, now, 0.045);
        listener.upY.setTargetAtTime(uy, now, 0.045);
        listener.upZ.setTargetAtTime(uz, now, 0.045);
      }
    } else if (typeof (listener as AudioListener & { setOrientation?: (...a: number[]) => void }).setOrientation === 'function') {
      (listener as AudioListener & { setOrientation: (...a: number[]) => void }).setOrientation(fx, fy, fz, ux, uy, uz);
    }
  }

  startDeviceOrientationTracking() {
    if (this.orientationListener || typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) return;
    this.orientationZeroAlpha = null;
    this.orientationListener = (ev: DeviceOrientationEvent) => {
      if (typeof ev.alpha !== 'number') return;
      if (this.orientationZeroAlpha === null) {
        this.orientationZeroAlpha = ev.alpha;
      }
      let delta = this.orientationZeroAlpha - ev.alpha;
      if (delta > 180) delta -= 360;
      if (delta < -180) delta += 360;
      const pitch = typeof ev.beta === 'number' ? Math.max(-35, Math.min(35, (ev.beta - 45) * 0.5)) : 0;
      this.setHeadOrientation(delta, pitch);
    };
    window.addEventListener('deviceorientation', this.orientationListener, true);
  }

  stopDeviceOrientationTracking() {
    if (this.orientationListener) {
      window.removeEventListener('deviceorientation', this.orientationListener, true);
      this.orientationListener = null;
    }
    this.orientationZeroAlpha = null;
  }

  /**
   * Synchronized Filter-to-Light Morphing (Spence, 2011):
   * Smoothly opens/closes the master acoustic warmth & high-shelf airiness
   * in lockstep with Stage 3 closed-eye light transitions.
   */
  setAtmosphereFilter(filterWarmthHz: number, airShelfDb = 0, durationSec = 2.8) {
    if (!this.ctx || !this.masterLowpass || !this.masterAirShelf) return;
    const now = this.ctx.currentTime;
    const clampedLp = Math.max(900, Math.min(18000, filterWarmthHz * 2.2));
    const clampedAir = Math.max(-6, Math.min(4.5, airShelfDb));
    const tc = Math.max(0.25, durationSec * 0.42);
    this.masterLowpass.frequency.setTargetAtTime(clampedLp, now, tc);
    this.masterAirShelf.gain.setTargetAtTime(clampedAir, now, tc);
  }

  resetAtmosphereFilter(durationSec = 1.2) {
    if (!this.ctx || !this.masterLowpass || !this.masterAirShelf) return;
    const now = this.ctx.currentTime;
    const tc = Math.max(0.15, durationSec * 0.4);
    this.masterLowpass.frequency.setTargetAtTime(18000, now, tc);
    this.masterAirShelf.gain.setTargetAtTime(0, now, tc);
  }

  /**
   * Spence (2011) Crossmodal Acoustic Preview:
   * Translates a non-auditory cue (sunlight, sunset, cool air, coffee/rain smell)
   * into a delicate, elevated 3D harmonic timbre so the user can *feel* the cue
   * immediately during Stage 2 conversation.
   */
  async previewCrossmodalTone(atmosphere: TranslatedAtmosphere, durationSec = 2.6) {
    await this.init(false);
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;

    const baseHz = Math.max(150, Math.min(880, atmosphere.pitchRegisterHz || 440));
    const fifthHz = baseHz * 1.498; // pure fifth
    const upperHz = atmosphere.airShelfDb > 1 ? baseHz * 2.0 : baseHz * 1.25;

    const panner = this.ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.setPosition(0, Math.max(-0.8, Math.min(1.6, atmosphere.elevationY * 1.35)), -1.7);

    const lp = this.ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(Math.max(1200, Math.min(6200, atmosphere.filterWarmthHz * 1.4)), now);

    const env = this.ctx.createGain();
    const peak = Math.min(0.11, 0.075 * (atmosphere.loudnessScale || 1));
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(peak, now + 0.55);
    env.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

    const freqs = [baseHz, fifthHz, upperHz];
    const weights = [0.65, 0.25, atmosphere.airShelfDb > 1 ? 0.18 : 0.1];
    freqs.forEach((f, idx) => {
      if (!this.ctx) return;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now);
      const g = this.ctx.createGain();
      g.gain.value = weights[idx];
      osc.connect(g);
      g.connect(lp);
      osc.start(now);
      osc.stop(now + durationSec + 0.12);
    });

    lp.connect(env);
    env.connect(panner);
    panner.connect(this.masterGain);
  }

  /**
   * Safety "그만하기": smooth 1.5s fade-out of every active sound.
   */
  async fadeOutAllAndStop(fadeSec = 1.5) {
    this.stopDeviceOrientationTracking();
    this.resetAtmosphereFilter(fadeSec);
    this.clearPointTimers();
    this.stopPreview();
    this.stopWorkspaceBed(fadeSec);
    this.stopJourneyScore(fadeSec);
    for (const [key, ch] of this.activeChannels.entries()) {
      this.rampGain(ch.gain, 0.0001, fadeSec);
      this.activeChannels.delete(key);
      window.setTimeout(() => ch.stop(), fadeSec * 1000 + 150);
    }
    this.stopRoomAmbience(fadeSec);
    await new Promise((r) => setTimeout(r, fadeSec * 1000));
  }
}

export const soundscapeEngine = new SoundscapeEngine();
