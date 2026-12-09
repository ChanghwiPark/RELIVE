import type { ModalityConfig } from './config';

/**
 * Haptic & Tactile Modality Experiment Engine
 * -------------------------------------------
 * Laptop web browsers cannot directly drive MacBook's Taptic Engine.
 * To let you genuinely experiment with tactile feedback on both laptop AND
 * wearable/watch setups, this module supports 4 swappable strategies:
 *
 *  1. `subbass`: Headphone/speaker low-frequency tactile resonance (38-52 Hz) via Web Audio.
 *  2. `companion-ws`: Real-time WebSocket relay to a paired smartphone / WearOS watch
 *     running `/companion` (uses `navigator.vibrate(pattern)`), PLUS optional
 *     Apple Watch Shortcuts webhook trigger.
 *  3. `gamepad`: Bluetooth haptic controller / wearable supporting Gamepad `vibrationActuator`.
 *  4. `visual-pulse`: Translates tactile beats into subtle closed-eye screen luminance micro-pulses.
 */

export type HapticPatternName = 'gentle-warmth' | 'rain-patter' | 'slow-breath' | 'quiet-distance' | 'transition';

const VIBRATION_PATTERNS: Record<HapticPatternName, number[]> = {
  'gentle-warmth': [140, 180, 220],
  'rain-patter': [35, 110, 25, 160, 40, 140],
  'slow-breath': [260, 240, 320],
  'quiet-distance': [60, 260, 60],
  transition: [90, 90, 180],
};

type VisualPulseListener = (strength: number) => void;
type StatusListener = (status: { connected: boolean; companionCount: number }) => void;

class HapticEngine {
  private ws: WebSocket | null = null;
  private companionCount = 0;
  private visualListeners = new Set<VisualPulseListener>();
  private statusListeners = new Set<StatusListener>();
  private audioCtx: AudioContext | null = null;

  attachAudioContext(ctx: AudioContext) {
    this.audioCtx = ctx;
  }

  onVisualPulse(fn: VisualPulseListener): () => void {
    this.visualListeners.add(fn);
    return () => {
      this.visualListeners.delete(fn);
    };
  }

  onStatusChange(fn: StatusListener): () => void {
    this.statusListeners.add(fn);
    fn({ connected: this.ws?.readyState === WebSocket.OPEN, companionCount: this.companionCount });
    return () => {
      this.statusListeners.delete(fn);
    };
  }

  private emitStatus() {
    const connected = this.ws?.readyState === WebSocket.OPEN;
    this.statusListeners.forEach((fn) => fn({ connected, companionCount: this.companionCount }));
  }

  connectRelay() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    try {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/haptic?role=host`;
      this.ws = new WebSocket(url);
      this.ws.onopen = () => this.emitStatus();
      this.ws.onclose = () => {
        this.companionCount = 0;
        this.emitStatus();
      };
      this.ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'status' && typeof msg.companions === 'number') {
            this.companionCount = msg.companions;
            this.emitStatus();
          }
        } catch {
          // ignore malformed messages
        }
      };
    } catch {
      // ignore if WS unavailable
    }
  }

  trigger(pattern: HapticPatternName, config: ModalityConfig) {
    const { mode, intensity, appleShortcutWebhookUrl } = config.haptic;
    if (mode === 'off') return;

    if (mode === 'subbass') {
      this.triggerSubBass(pattern, intensity);
    } else if (mode === 'companion-ws') {
      this.connectRelay();
      const vib = VIBRATION_PATTERNS[pattern].map((ms) => Math.max(15, Math.round(ms * (0.5 + intensity * 0.7))));
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'haptic', pattern, vibrate: vib, intensity }));
      }
      // Also trigger Apple Watch / iOS Shortcut webhook if configured
      if (appleShortcutWebhookUrl?.trim()) {
        fetch('/api/haptic/webhook', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: appleShortcutWebhookUrl.trim(), pattern, intensity }),
        }).catch(() => {});
      }
    } else if (mode === 'gamepad') {
      this.triggerGamepad(pattern, intensity);
    } else if (mode === 'visual-pulse') {
      this.visualListeners.forEach((fn) => fn(intensity));
    }
  }

  private triggerSubBass(pattern: HapticPatternName, intensity: number) {
    const ctx = this.audioCtx || new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
    if (!this.audioCtx) this.audioCtx = ctx;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';

    const freq =
      pattern === 'rain-patter' ? 54 : pattern === 'quiet-distance' ? 38 : pattern === 'transition' ? 48 : 42;
    const duration = pattern === 'slow-breath' ? 1.8 : pattern === 'rain-patter' ? 0.55 : 1.1;

    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.14 * intensity, now + duration * 0.35);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.05);
  }

  private triggerGamepad(pattern: HapticPatternName, intensity: number) {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    const duration = pattern === 'slow-breath' ? 650 : pattern === 'rain-patter' ? 180 : 350;
    for (const pad of pads) {
      const actuator = (pad as unknown as { vibrationActuator?: { playEffect: (t: string, opts: object) => Promise<void> } })
        ?.vibrationActuator;
      if (actuator && typeof actuator.playEffect === 'function') {
        actuator
          .playEffect('dual-rumble', {
            startDelay: 0,
            duration,
            weakMagnitude: intensity * 0.6,
            strongMagnitude: intensity * 0.45,
          })
          .catch(() => {});
      }
    }
  }
}

export const hapticEngine = new HapticEngine();
