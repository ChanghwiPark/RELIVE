import { buildApiHeaders, type ModalityConfig } from './config';
import { soundscapeEngine } from './soundscape';

/**
 * Voice Narration / Guidance Modality (안내 소리)
 * -----------------------------------------------
 * Swappable providers:
 *  - 'elevenlabs': ElevenLabs TTS via /api/tts (supports model & voice switching)
 *  - 'openai': OpenAI TTS via /api/tts
 *  - 'browser': Web Speech API (zero-latency local fallback)
 *  - 'silent': Subtitle-only mode with reading-paced timer
 */

class NarrationEngine {
  private currentAudio: HTMLAudioElement | null = null;
  private currentBufferSource: AudioBufferSourceNode | null = null;
  private currentBufferGain: GainNode | null = null;
  private currentUrl: string | null = null;
  private abortController: AbortController | null = null;
  private activeResolve: (() => void) | null = null;
  private waitTimer: number | null = null;
  private paused = false;
  private speakSeq = 0;

  async speak(text: string, config: ModalityConfig, lang: 'ko' | 'en' = 'ko'): Promise<void> {
    this.stop();
    const token = ++this.speakSeq;
    const clean = text.replace(/\(.*?\)/g, '').trim();
    if (!clean) return;

    const { provider, speechRate, volume, elevenLabsModel, elevenLabsVoiceId, openaiVoice } = config.narration;

    if (provider === 'silent') {
      await this.waitReadingTime(clean);
      return;
    }

    if (provider === 'elevenlabs' || provider === 'openai') {
      try {
        const ctrl = new AbortController();
        this.abortController = ctrl;
        const res = await fetch('/api/tts', {
          method: 'POST',
          headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
          signal: ctrl.signal,
          body: JSON.stringify({
            provider,
            text: clean,
            elevenLabsModel,
            elevenLabsVoiceId,
            openaiVoice,
            lang,
          }),
        });
        if (token !== this.speakSeq) return;
        if (!res.ok) throw new Error(`TTS HTTP ${res.status}`);
        const blob = await res.blob();
        if (token !== this.speakSeq) return;
        await this.playBlob(blob, speechRate, volume, token);
        return;
      } catch (err) {
        if ((err as Error)?.name === 'AbortError' || token !== this.speakSeq) return;
        console.warn(`[Narration] ${provider} failed, falling back to browser TTS:`, err);
      }
    }

    if (token !== this.speakSeq) return;
    await this.speakBrowser(clean, speechRate, volume, lang);
  }

  private stopCurrentOutputOnly() {
    if (this.currentBufferSource) {
      try {
        this.currentBufferSource.onended = null;
        this.currentBufferSource.stop();
        this.currentBufferSource.disconnect();
      } catch {}
      this.currentBufferSource = null;
    }
    if (this.currentBufferGain) {
      try {
        this.currentBufferGain.disconnect();
      } catch {}
      this.currentBufferGain = null;
    }
    if (this.currentAudio) {
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      this.currentAudio.pause();
      this.currentAudio.src = '';
      this.currentAudio = null;
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  }

  private async playBlob(blob: Blob, rate: number, volume: number, token?: number): Promise<void> {
    const safeRate = Math.max(0.7, Math.min(1.25, rate));
    const safeVol = Math.max(0, Math.min(1, volume));

    // Primary path: play via the already-unlocked Web AudioContext so browser autoplay policy
    // NEVER silently blocks the opening greeting after mic permission / TTS network latency!
    try {
      await soundscapeEngine.init(false);
      if (token !== undefined && token !== this.speakSeq) return;
      const ctx = soundscapeEngine.getAudioContext();
      if (ctx) {
        if (ctx.state === 'suspended') {
          await ctx.resume().catch(() => {});
        }
        if (token !== undefined && token !== this.speakSeq) return;
        if (ctx.state === 'running') {
          const arr = await blob.arrayBuffer();
          const audioBuf = await ctx.decodeAudioData(arr.slice(0));
          if (token !== undefined && token !== this.speakSeq) return;
          // Exclusive single-voice lock: guarantee NO previous narration audio node is still playing!
          this.stopCurrentOutputOnly();
          return await new Promise<void>((resolve) => {
            const src = ctx.createBufferSource();
            const gain = ctx.createGain();
            src.buffer = audioBuf;
            src.playbackRate.value = safeRate;
            gain.gain.value = safeVol;
            src.connect(gain);
            gain.connect(ctx.destination);

            this.currentBufferSource = src;
            this.currentBufferGain = gain;

            let settled = false;
            const cleanup = () => {
              if (settled) return;
              settled = true;
              if (this.activeResolve === cleanup) this.activeResolve = null;
              if (this.currentBufferSource === src) {
                try {
                  src.onended = null;
                  src.stop();
                } catch {}
                try {
                  src.disconnect();
                } catch {}
                this.currentBufferSource = null;
              }
              if (this.currentBufferGain === gain) {
                try {
                  gain.disconnect();
                } catch {}
                this.currentBufferGain = null;
              }
              resolve();
            };

            this.activeResolve = cleanup;
            src.onended = cleanup;
            src.start(0);
          });
        }
      }
    } catch (err) {
      console.warn('[Narration] Web Audio decode/play fallback to HTMLAudioElement:', err);
    }

    // Fallback: standard HTMLAudioElement
    if (token !== undefined && token !== this.speakSeq) return;
    this.stopCurrentOutputOnly();
    return new Promise((resolve) => {
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      audio.playbackRate = safeRate;
      audio.volume = safeVol;
      this.currentAudio = audio;
      this.currentUrl = url;

      let settled = false;
      const cleanup = () => {
        if (settled) return;
        settled = true;
        if (this.activeResolve === cleanup) this.activeResolve = null;
        if (this.currentUrl === url) {
          URL.revokeObjectURL(url);
          this.currentUrl = null;
        }
        if (this.currentAudio === audio) {
          this.currentAudio = null;
        }
        resolve();
      };

      this.activeResolve = cleanup;
      audio.onended = cleanup;
      audio.onerror = cleanup;
      audio.play().catch(cleanup);
    });
  }

  private pickBrowserVoice(lang: 'ko' | 'en'): SpeechSynthesisVoice | null {
    if (typeof window === 'undefined' || !window.speechSynthesis) return null;
    const voices = window.speechSynthesis.getVoices() || [];
    if (!voices.length) return null;
    const prefix = lang === 'en' ? 'en' : 'ko';
    const matching = voices.filter((v) => (v.lang || '').toLowerCase().startsWith(prefix));
    if (!matching.length) return null;
    const preferredNames =
      lang === 'en'
        ? ['samantha', 'karen', 'ava', 'allison', 'google us english', 'daniel', 'moira']
        : ['yuna', 'sora', 'google 한국의'];
    for (const pref of preferredNames) {
      const hit = matching.find((v) => v.name.toLowerCase().includes(pref));
      if (hit) return hit;
    }
    return matching.find((v) => (lang === 'en' ? /en[-_]us/i.test(v.lang) : /ko[-_]kr/i.test(v.lang))) || matching[0];
  }

  private speakBrowser(text: string, rate: number, volume: number, lang: 'ko' | 'en'): Promise<void> {
    if (typeof window === 'undefined' || !window.speechSynthesis) {
      return this.waitReadingTime(text);
    }
    return new Promise((resolve) => {
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = lang === 'ko' ? 'ko-KR' : 'en-US';
      const chosenVoice = this.pickBrowserVoice(lang);
      if (chosenVoice) utter.voice = chosenVoice;
      utter.rate = rate;
      utter.volume = volume;

      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          clearTimeout(guard);
          if (this.activeResolve === done) this.activeResolve = null;
          resolve();
        }
      };
      this.activeResolve = done;
      const guard = setTimeout(done, 1800 + text.length * 165 + 4000);
      utter.onend = done;
      utter.onerror = done;

      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    });
  }

  private waitReadingTime(text: string): Promise<void> {
    const ms = Math.min(5500, 900 + text.length * 75);
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        if (this.waitTimer !== null) {
          clearTimeout(this.waitTimer);
          this.waitTimer = null;
        }
        if (this.activeResolve === done) this.activeResolve = null;
        resolve();
      };
      this.activeResolve = done;
      this.waitTimer = window.setTimeout(done, ms);
    });
  }

  pause() {
    this.paused = true;
    if (this.currentAudio && !this.currentAudio.paused) {
      this.currentAudio.pause();
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.pause();
    }
  }

  resume() {
    if (!this.paused) return;
    this.paused = false;
    if (this.currentAudio && this.currentAudio.paused) {
      this.currentAudio.play().catch(() => {});
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.resume();
    }
  }

  async fadeOutAndStop(durationMs = 900) {
    if (this.currentBufferGain) {
      const g = this.currentBufferGain;
      const ctx = soundscapeEngine.getAudioContext();
      if (ctx) {
        const now = ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setValueAtTime(g.gain.value, now);
        g.gain.linearRampToValueAtTime(0.0001, now + durationMs / 1000);
        await new Promise((r) => setTimeout(r, durationMs));
      }
    } else if (this.currentAudio) {
      const audio = this.currentAudio;
      const startVol = audio.volume;
      const steps = 12;
      for (let i = 1; i <= steps; i++) {
        if (this.currentAudio !== audio) break;
        audio.volume = Math.max(0, startVol * (1 - i / steps));
        await new Promise((r) => setTimeout(r, durationMs / steps));
      }
    }
    this.stop();
  }

  stop() {
    this.speakSeq++;
    this.paused = false;
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    if (this.waitTimer !== null) {
      clearTimeout(this.waitTimer);
      this.waitTimer = null;
    }
    if (this.currentBufferSource) {
      try {
        this.currentBufferSource.onended = null;
        this.currentBufferSource.stop();
        this.currentBufferSource.disconnect();
      } catch {}
      this.currentBufferSource = null;
    }
    if (this.currentBufferGain) {
      try {
        this.currentBufferGain.disconnect();
      } catch {}
      this.currentBufferGain = null;
    }
    if (this.currentAudio) {
      this.currentAudio.onended = null;
      this.currentAudio.onerror = null;
      this.currentAudio.pause();
      this.currentAudio.src = '';
      this.currentAudio = null;
    }
    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
      this.currentUrl = null;
    }
    if (typeof window !== 'undefined' && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
    // Synchronously resolve any awaiting speak() promise so barge-in never hangs!
    const done = this.activeResolve;
    this.activeResolve = null;
    done?.();
  }

  /**
   * Option 1 (Incremental Output): Sentence-Pipelined TTS Queue
   * Prefetches each incoming sentence from /api/tts in parallel while the
   * previous sentence plays, slashing first-audio delay from ~4s to ~1.2s
   * while preserving ElevenLabs / OpenAI voice quality.
   */
  createSentenceSpeaker(
    config: ModalityConfig,
    lang: 'ko' | 'en' = 'ko',
    onFirstAudioStart?: () => void
  ): {
    enqueue: (sentence: string) => void;
    finish: () => Promise<void>;
    cancel: () => void;
  } {
    this.stop();
    const sessionToken = ++this.speakSeq;
    const { provider, speechRate, volume, elevenLabsModel, elevenLabsVoiceId, openaiVoice } = config.narration;

    type QueueItem = {
      text: string;
      blobPromise: Promise<Blob | null>;
    };

    const queue: QueueItem[] = [];
    const controllers: AbortController[] = [];
    let cancelled = false;
    let finishedInput = false;
    let pumping = false;
    let firedFirst = false;
    let finishResolve: (() => void) | null = null;
    const finishPromise = new Promise<void>((resolve) => {
      finishResolve = resolve;
    });

    const fetchSentenceBlob = (clean: string): Promise<Blob | null> => {
      if (provider !== 'elevenlabs' && provider !== 'openai') {
        return Promise.resolve(null);
      }
      const ctrl = new AbortController();
      controllers.push(ctrl);
      return fetch('/api/tts', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        signal: ctrl.signal,
        body: JSON.stringify({
          provider,
          text: clean,
          elevenLabsModel,
          elevenLabsVoiceId,
          openaiVoice,
          lang,
        }),
      })
        .then((res) => (res.ok ? res.blob() : null))
        .catch(() => null);
    };

    const maybeDone = () => {
      if ((cancelled || (finishedInput && queue.length === 0)) && !pumping) {
        finishResolve?.();
        finishResolve = null;
      }
    };

    const pump = async () => {
      if (pumping || cancelled || sessionToken !== this.speakSeq) return;
      pumping = true;
      try {
        while (!cancelled && sessionToken === this.speakSeq && queue.length > 0) {
          const item = queue.shift()!;
          if (provider === 'silent') {
            if (!firedFirst) {
              firedFirst = true;
              onFirstAudioStart?.();
            }
            await this.waitReadingTime(item.text);
            continue;
          }

          const blob = await item.blobPromise;
          if (cancelled || sessionToken !== this.speakSeq) break;

          if (!firedFirst) {
            firedFirst = true;
            onFirstAudioStart?.();
          }

          if (blob) {
            await this.playBlob(blob, speechRate, volume, sessionToken);
          } else {
            await this.speakBrowser(item.text, speechRate, volume, lang);
          }
        }
      } finally {
        pumping = false;
        maybeDone();
      }
    };

    return {
      enqueue: (sentence: string) => {
        if (cancelled || sessionToken !== this.speakSeq) return;
        const clean = sentence.replace(/\(.*?\)/g, '').trim();
        if (!clean) return;
        // Start fetching TTS immediately in parallel!
        const blobPromise = fetchSentenceBlob(clean);
        queue.push({ text: clean, blobPromise });
        pump();
      },
      finish: () => {
        finishedInput = true;
        maybeDone();
        return finishPromise;
      },
      cancel: () => {
        cancelled = true;
        queue.length = 0;
        for (const c of controllers) {
          try {
            c.abort();
          } catch {}
        }
        controllers.length = 0;
        this.stop();
        finishResolve?.();
        finishResolve = null;
      },
    };
  }
}

export const narrationEngine = new NarrationEngine();
