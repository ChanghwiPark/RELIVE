import type { ChatMessage, MemoryOrb } from '../types/memory';
import { buildApiHeaders, type ModalityConfig } from './config';

/**
 * Option 2: Native Speech-to-Speech via OpenAI Realtime API (WebRTC)
 * ------------------------------------------------------------------
 * Implements all four pillars of Real-Time Multimodal Interaction:
 *  A. Streaming Input       — Direct mic audio track over WebRTC (zero Whisper roundtrip delay)
 *  B. Incremental Output    — Direct remote audio track (~300–600ms first-word latency)
 *  C. Turn-Taking / BargeIn — Server VAD with instant hardware-grade interruption
 *  D. Synchronization       — Live Function Calling spawns 3D memory traces & spatial audio in sync
 */

export type RealtimeStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface RealtimeCallbacks {
  onStatusChange?: (status: RealtimeStatus, errorMsg?: string) => void;
  onUserSpeechStart?: () => void;
  onUserSpeechStop?: () => void;
  onUserTranscriptDelta?: (fullTextSoFar: string) => void;
  onUserTranscript?: (text: string) => void;
  onAiSpeakingChange?: (speaking: boolean) => void;
  onAiTranscriptDelta?: (fullTextSoFar: string) => void;
  onAiTranscriptDone?: (finalText: string) => void;
  onLatencyMeasured?: (ms: number) => void;
  onToolCall?: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown> | void> | Record<string, unknown> | void;
}

class RealtimeVoiceEngine {
  private pc: RTCPeerConnection | null = null;
  private dc: RTCDataChannel | null = null;
  private remoteAudio: HTMLAudioElement | null = null;
  private micTrack: MediaStreamTrack | null = null;
  private callbacks: RealtimeCallbacks = {};
  private status: RealtimeStatus = 'disconnected';
  private userTranscriptBuf = '';
  private aiTranscriptBuf = '';
  private speechStoppedAt: number | null = null;
  private measuredThisTurn = false;

  getStatus(): RealtimeStatus {
    return this.status;
  }

  private setStatus(next: RealtimeStatus, errorMsg?: string) {
    this.status = next;
    this.callbacks.onStatusChange?.(next, errorMsg);
  }

  async connect(params: {
    config: ModalityConfig;
    locale: 'ko' | 'en';
    relationshipLabel: string;
    orbs: MemoryOrb[];
    history?: ChatMessage[];
    micStream: MediaStream;
    callbacks: RealtimeCallbacks;
  }): Promise<boolean> {
    this.disconnect();
    this.callbacks = params.callbacks;
    this.setStatus('connecting');

    try {
      // 1. Mint short-lived ephemeral WebRTC session token from our local Express proxy
      const tokenRes = await fetch('/api/realtime/session', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          model: params.config.voicePipeline.realtimeModel,
          voice: params.config.voicePipeline.realtimeVoice,
          locale: params.locale,
          relationshipLabel: params.relationshipLabel,
          orbs: params.orbs.map((o) => ({
            id: o.id,
            title: o.title,
            valence: o.valence,
            summary: o.summary || '',
            photoSummary: o.photo?.aiSummary || '',
            audioSummary: o.audio?.aiSummary || o.audio?.snippetDescription || '',
            cues: o.cues.map((c) => `${c.category}:${c.label}`),
          })),
          history: (params.history || []).slice(-16).map((m) => ({
            role: m.role,
            text: m.text,
          })),
        }),
      });

      const sessionData = await tokenRes.json();
      const ephemeralKey: string = sessionData?.client_secret?.value || sessionData?.value || '';
      if (!tokenRes.ok || !ephemeralKey) {
        throw new Error(sessionData?.error || `Realtime token HTTP ${tokenRes.status}`);
      }

      // 2. Establish WebRTC PeerConnection with live audio tracks
      const pc = new RTCPeerConnection();
      this.pc = pc;

      const audioEl = document.createElement('audio');
      audioEl.autoplay = true;
      audioEl.volume = Math.max(0, Math.min(1, params.config.narration.volume));
      this.remoteAudio = audioEl;

      pc.ontrack = (e) => {
        if (audioEl && e.streams[0]) {
          audioEl.srcObject = e.streams[0];
          audioEl.play().catch(() => {});
        }
      };

      // Clone mic track so muting/stopping WebRTC never kills soundscapeEngine's shared mic stream
      const rawTrack = params.micStream.getAudioTracks()[0];
      if (!rawTrack) throw new Error('No microphone audio track available');
      const clonedTrack = rawTrack.clone();
      this.micTrack = clonedTrack;
      pc.addTrack(clonedTrack, new MediaStream([clonedTrack]));

      // 3. Create Realtime JSON Event DataChannel
      const dc = pc.createDataChannel('oai-events');
      this.dc = dc;

      dc.onmessage = (ev) => {
        this.handleServerEvent(ev.data);
      };

      dc.onopen = () => {
        this.setStatus('connected');
      };

      dc.onclose = () => {
        if (this.status !== 'disconnected') {
          this.setStatus('disconnected');
        }
      };

      pc.onconnectionstatechange = () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'disconnected') {
          this.setStatus('error', `WebRTC ${pc.connectionState}`);
        }
      };

      // 4. SDP Offer/Answer handshake directly with OpenAI Realtime GA WebRTC edge
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);

      const sdpRes = await fetch('https://api.openai.com/v1/realtime/calls', {
        method: 'POST',
        body: offer.sdp,
        headers: {
          Authorization: `Bearer ${ephemeralKey}`,
          'Content-Type': 'application/sdp',
        },
      });

      if (!sdpRes.ok) {
        const errTxt = await sdpRes.text().catch(() => '');
        throw new Error(`OpenAI WebRTC SDP HTTP ${sdpRes.status}: ${errTxt.slice(0, 160)}`);
      }

      const answerSdp = await sdpRes.text();
      await pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[RealtimeVoice] Connection failed:', msg);
      this.disconnect();
      this.setStatus('error', msg);
      return false;
    }
  }

  private sendEvent(evt: Record<string, unknown>) {
    if (this.dc && this.dc.readyState === 'open') {
      this.dc.send(JSON.stringify(evt));
    }
  }

  private async handleServerEvent(raw: string) {
    let evt: Record<string, unknown>;
    try {
      evt = JSON.parse(raw);
    } catch {
      return;
    }
    const type = String(evt.type || '');

    switch (type) {
      case 'input_audio_buffer.speech_started':
        // C. Instant Hardware-Grade Interruption (Barge-In): cut off any in-flight AI audio buffer immediately!
        this.userTranscriptBuf = '';
        this.aiTranscriptBuf = '';
        this.sendEvent({ type: 'response.cancel' });
        this.sendEvent({ type: 'output_audio_buffer.clear' });
        this.callbacks.onAiSpeakingChange?.(false);
        this.callbacks.onUserSpeechStart?.();
        break;

      case 'input_audio_buffer.speech_stopped':
        this.speechStoppedAt = performance.now();
        this.measuredThisTurn = false;
        this.callbacks.onUserSpeechStop?.();
        break;

      case 'conversation.item.input_audio_transcription.delta': {
        const delta = String(evt.delta || '');
        if (delta) {
          this.userTranscriptBuf += delta;
          this.callbacks.onUserTranscriptDelta?.(this.userTranscriptBuf);
        }
        break;
      }

      case 'conversation.item.input_audio_transcription.completed': {
        const transcript = String(evt.transcript || this.userTranscriptBuf || '').trim();
        this.userTranscriptBuf = '';
        if (transcript) {
          this.callbacks.onUserTranscript?.(transcript);
        }
        break;
      }

      case 'response.created':
        this.aiTranscriptBuf = '';
        break;

      case 'output_audio_buffer.started':
      case 'response.output_audio.delta':
      case 'response.audio.delta':
        if (!this.measuredThisTurn && this.speechStoppedAt !== null) {
          this.measuredThisTurn = true;
          const ms = Math.round(performance.now() - this.speechStoppedAt);
          this.callbacks.onLatencyMeasured?.(ms);
        }
        this.callbacks.onAiSpeakingChange?.(true);
        break;

      case 'response.output_audio_transcript.delta':
      case 'response.audio_transcript.delta': {
        const delta = String(evt.delta || '');
        if (delta) {
          this.aiTranscriptBuf += delta;
          this.callbacks.onAiTranscriptDelta?.(this.aiTranscriptBuf);
        }
        break;
      }

      case 'response.output_audio_transcript.done':
      case 'response.audio_transcript.done': {
        const finalText = String(evt.transcript || this.aiTranscriptBuf || '').trim();
        this.aiTranscriptBuf = '';
        if (finalText) {
          this.callbacks.onAiTranscriptDone?.(finalText);
        }
        break;
      }

      case 'output_audio_buffer.stopped':
        this.callbacks.onAiSpeakingChange?.(false);
        break;

      case 'response.done': {
        // Always clear any partial in-flight transcript if a response was cancelled/interrupted mid-sentence
        const resp = evt.response as { status?: string; output?: Array<{ type?: string }> } | undefined;
        const hasAudio = resp?.output?.some((o) => o.type === 'message');
        if (resp?.status === 'cancelled' || !hasAudio) {
          this.aiTranscriptBuf = '';
          this.callbacks.onAiTranscriptDelta?.('');
          this.callbacks.onAiSpeakingChange?.(false);
        }
        break;
      }

      case 'response.function_call_arguments.done': {
        // D. Synchronization — Execute 3D memory trace / spatial audio tool in real time!
        const callId = String(evt.call_id || '');
        const fnName = String(evt.name || '');
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(String(evt.arguments || '{}'));
        } catch {}

        try {
          const result = (await this.callbacks.onToolCall?.(fnName, args)) || { ok: true };
          if (callId) {
            this.sendEvent({
              type: 'conversation.item.create',
              item: {
                type: 'function_call_output',
                call_id: callId,
                output: JSON.stringify(result),
              },
            });
            // Continue spoken response naturally after tool completes (unless entering Stage 3 immediately)
            if (fnName !== 'enter_memory_journey') {
              this.sendEvent({ type: 'response.create' });
            }
          }
        } catch (err) {
          console.warn('[RealtimeVoice] Tool execution error:', fnName, err);
        }
        break;
      }

      default:
        break;
    }
  }

  setMicMuted(muted: boolean) {
    if (this.micTrack) {
      this.micTrack.enabled = !muted;
    }
  }

  sendTextTurn(text: string) {
    const clean = text.trim();
    if (!clean || !this.dc || this.dc.readyState !== 'open') return;
    this.speechStoppedAt = performance.now();
    this.measuredThisTurn = false;
    this.sendEvent({
      type: 'conversation.item.create',
      item: {
        type: 'message',
        role: 'user',
        content: [{ type: 'input_text', text: clean }],
      },
    });
    this.sendEvent({ type: 'response.create' });
  }

  interrupt() {
    this.sendEvent({ type: 'response.cancel' });
    this.sendEvent({ type: 'output_audio_buffer.clear' });
    this.callbacks.onAiSpeakingChange?.(false);
  }

  disconnect() {
    try {
      this.dc?.close();
    } catch {}
    try {
      this.pc?.close();
    } catch {}
    try {
      this.micTrack?.stop();
    } catch {}
    if (this.remoteAudio) {
      this.remoteAudio.pause();
      this.remoteAudio.srcObject = null;
    }
    this.dc = null;
    this.pc = null;
    this.micTrack = null;
    this.remoteAudio = null;
    this.aiTranscriptBuf = '';
    this.speechStoppedAt = null;
    if (this.status !== 'disconnected') {
      this.status = 'disconnected';
      this.callbacks.onStatusChange?.('disconnected');
    }
  }
}

export const realtimeVoiceEngine = new RealtimeVoiceEngine();
