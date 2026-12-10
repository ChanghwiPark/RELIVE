import React, { useEffect, useState } from 'react';
import { X, RotateCcw, Volume2, Mic, Watch, KeyRound, CheckCircle2, AlertCircle } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  DEFAULT_MODALITY_CONFIG,
  ELEVENLABS_TTS_MODELS,
  ELEVENLABS_VOICE_PRESETS,
  getRuntimeKeyOverrides,
  setRuntimeKeyOverrides,
  type ModalityConfig,
} from '../modalities/config';
import { narrationEngine } from '../modalities/narration';
import { soundscapeEngine } from '../modalities/soundscape';
import { hapticEngine } from '../modalities/haptic';
import { SCENE_PALETTES, type SceneMoodId } from '../modalities/sceneGradient';

interface ModalityLabDrawerProps {
  open: boolean;
  config: ModalityConfig;
  lastTurnLatencyMs?: number | null;
  realtimeStatus?: 'disconnected' | 'connecting' | 'connected' | 'error';
  onChange: (next: ModalityConfig) => void;
  onClose: () => void;
}

interface HealthInfo {
  providers: { gemini: boolean; openai: boolean; elevenlabs: boolean };
  hapticBridge: { companionUrl: string; companionQrDataUrl: string; connectedCompanions: number };
}

export const ModalityLabDrawer: React.FC<ModalityLabDrawerProps> = ({
  open,
  config,
  lastTurnLatencyMs = null,
  realtimeStatus = 'disconnected',
  onChange,
  onClose,
}) => {
  const { t, locale } = useI18n();
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [companionCount, setCompanionCount] = useState(0);
  const [keys, setKeys] = useState(getRuntimeKeyOverrides());
  const [headYaw, setHeadYaw] = useState(0);

  useEffect(() => {
    if (!open) return;
    fetch('/api/health')
      .then((r) => r.json())
      .then((d: HealthInfo) => {
        setHealth(d);
        setCompanionCount(d.hapticBridge?.connectedCompanions || 0);
      })
      .catch(() => {});

    hapticEngine.connectRelay();
    return hapticEngine.onStatusChange((st) => setCompanionCount(st.companionCount));
  }, [open]);

  if (!open) return null;

  const update = <K extends keyof ModalityConfig>(section: K, patch: Partial<ModalityConfig[K]>) => {
    onChange({
      ...config,
      [section]: { ...config[section], ...patch },
    });
  };

  const applyKeyOverride = (field: 'geminiKey' | 'openaiKey' | 'elevenLabsKey', val: string) => {
    const next = { ...keys, [field]: val };
    setKeys(next);
    setRuntimeKeyOverrides(next);
  };

  const sectionCard: React.CSSProperties = {
    background: 'rgba(245, 240, 230, 0.04)',
    border: '1px solid rgba(245, 240, 230, 0.12)',
    borderRadius: '2px',
    padding: '16px',
    display: 'flex',
    flexDirection: 'column',
    gap: '12px',
  };

  const selectStyle: React.CSSProperties = {
    width: '100%',
    padding: '8px 12px',
    borderRadius: '2px',
    border: '1px solid rgba(245, 240, 230, 0.2)',
    background: 'rgba(18, 14, 11, 0.72)',
    color: '#f5f0e6',
    fontSize: '12.5px',
    outline: 'none',
  };

  const labelRow: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: '5px',
    fontSize: '12px',
    color: 'var(--ink-soft)',
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 250,
        background: 'rgba(12, 9, 7, 0.5)',
        backdropFilter: 'blur(8px)',
        display: 'flex',
        justifyContent: 'flex-end',
      }}
      onClick={onClose}
    >
      <aside
        className="glass-panel soft-scroll"
        style={{
          width: 'min(480px, 94vw)',
          height: '100%',
          background: 'rgba(22, 18, 14, 0.94)',
          borderLeft: '1px solid rgba(245, 240, 230, 0.14)',
          padding: '24px',
          overflowY: 'auto',
          display: 'flex',
          flexDirection: 'column',
          gap: '16px',
          color: 'var(--ink)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px' }}>
          <div>
            <h2 className="serif-italic" style={{ margin: 0, fontSize: '24px', color: 'var(--ink)' }}>
              {t.lab.title}
            </h2>
            <p style={{ margin: '4px 0 0', fontSize: '12px', color: 'var(--ink-muted)', lineHeight: 1.5 }}>
              {t.lab.subtitle}
            </p>
          </div>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button
              type="button"
              className="glass-pill subtle"
              onClick={() => onChange(structuredClone(DEFAULT_MODALITY_CONFIG))}
              title={t.lab.reset}
            >
              <RotateCcw size={13} />
            </button>
            <button type="button" className="glass-pill subtle" onClick={onClose} aria-label={t.lab.close}>
              <X size={14} />
            </button>
          </div>
        </div>

        {/* 0. Real-Time Multimodal Voice Architecture (A/B/C Latency Lab) */}
        <div style={sectionCard}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '13px', fontWeight: 600 }}>
              {locale === 'ko' ? '실시간 음성 상호작용 아키텍처 (Delay Lab)' : 'Real-Time Voice Architecture (Delay Lab)'}
            </span>
            {lastTurnLatencyMs != null && (
              <span
                style={{
                  fontSize: '10.5px',
                  padding: '2px 8px',
                  borderRadius: '2px',
                  background: 'rgba(216, 190, 152, 0.16)',
                  border: '1px solid rgba(216, 190, 152, 0.4)',
                  color: '#f2dfc2',
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                First Audio: {lastTurnLatencyMs}ms
              </span>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '7px' }}>
            {(
              [
                {
                  id: 'realtime-webrtc',
                  title: '안 2 · Native Speech-to-Speech (OpenAI Realtime WebRTC)',
                  desc: '~0.3–0.6s · 오디오 직접 입출력 + 서버 VAD 즉시 끼어들기 + Tool Calling 3D 동기화',
                },
                {
                  id: 'streaming-pipeline',
                  title: '안 1 · Full Streaming Pipeline (SSE LLM + 문장별 병렬 TTS)',
                  desc: '~1.2–1.6s · 첫 문장 도착 즉시 ElevenLabs/OpenAI 음성 재생 (보이스 유지)',
                },
                {
                  id: 'batch-cascaded',
                  title: 'Baseline · Classic Cascaded Batch (STT → 전체 JSON → TTS)',
                  desc: '~3.5–4.5s · 기존 순차 처리 방식 (지연 비교용 대조군)',
                },
              ] as const
            ).map((opt) => {
              const active = config.voicePipeline.mode === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => update('voicePipeline', { mode: opt.id })}
                  style={{
                    all: 'unset',
                    cursor: 'pointer',
                    padding: '10px 12px',
                    borderRadius: '2px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '3px',
                    background: active ? 'rgba(245, 240, 230, 0.13)' : 'rgba(18, 14, 11, 0.45)',
                    border: `1px solid ${active ? 'rgba(216, 190, 152, 0.72)' : 'rgba(245, 240, 230, 0.12)'}`,
                    transition: 'border-color 0.2s ease, background 0.2s ease',
                  }}
                >
                  <span style={{ fontSize: '12px', fontWeight: 500, color: active ? '#f5f0e6' : 'var(--ink-soft)' }}>
                    {opt.title}
                  </span>
                  <span style={{ fontSize: '10.5px', color: 'var(--ink-muted)', lineHeight: 1.45 }}>{opt.desc}</span>
                </button>
              );
            })}
          </div>

          {config.voicePipeline.mode === 'realtime-webrtc' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '4px' }}>
              <div style={{ fontSize: '11px', color: 'var(--ink-muted)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>WebRTC Status:</span>
                <strong
                  style={{
                    color:
                      realtimeStatus === 'connected'
                        ? '#c9ebce'
                        : realtimeStatus === 'error'
                          ? '#ffdcd3'
                          : '#f2dfc2',
                  }}
                >
                  {realtimeStatus.toUpperCase()}
                </strong>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <label style={labelRow}>
                  <span>Realtime Model</span>
                  <select
                    style={selectStyle}
                    value={config.voicePipeline.realtimeModel}
                    onChange={(e) => update('voicePipeline', { realtimeModel: e.target.value })}
                  >
                    <option value="gpt-realtime-mini">gpt-realtime-mini (Fast GA)</option>
                    <option value="gpt-realtime">gpt-realtime (Full GA)</option>
                  </select>
                </label>
                <label style={labelRow}>
                  <span>Realtime Voice</span>
                  <select
                    style={selectStyle}
                    value={config.voicePipeline.realtimeVoice}
                    onChange={(e) =>
                      update('voicePipeline', {
                        realtimeVoice: e.target.value as ModalityConfig['voicePipeline']['realtimeVoice'],
                      })
                    }
                  >
                    <option value="shimmer">Shimmer (Soft)</option>
                    <option value="sage">Sage (Calm)</option>
                    <option value="coral">Coral (Warm)</option>
                    <option value="alloy">Alloy (Neutral)</option>
                    <option value="ash">Ash (Deep)</option>
                    <option value="ballad">Ballad (Gentle)</option>
                    <option value="verse">Verse (Expressive)</option>
                  </select>
                </label>
              </div>
            </div>
          )}

          {config.voicePipeline.mode !== 'realtime-webrtc' && (
            <label style={labelRow}>
              <span>End-of-Turn Silence Hold: {config.voicePipeline.turnSilenceMs}ms</span>
              <input
                type="range"
                min={450}
                max={1200}
                step={50}
                value={config.voicePipeline.turnSilenceMs}
                onChange={(e) => update('voicePipeline', { turnSilenceMs: Number(e.target.value) })}
              />
            </label>
          )}
        </div>

        {/* 1. LLM */}
        <div style={sectionCard}>
          <div style={{ fontSize: '13px', fontWeight: 600 }}>{t.lab.llmSection}</div>
          <label style={labelRow}>
            <span>Provider</span>
            <select
              style={selectStyle}
              value={config.llm.provider}
              onChange={(e) => update('llm', { provider: e.target.value as ModalityConfig['llm']['provider'] })}
            >
              <option value="gemini">Gemini (Text + Photo + Audio Native)</option>
              <option value="openai">OpenAI (Text + Photo)</option>
              <option value="demo-local">Local Cognitive Interview Fallback (No API)</option>
            </select>
          </label>
          {config.llm.provider === 'gemini' && (
            <label style={labelRow}>
              <span>Gemini Model</span>
              <input
                style={selectStyle}
                value={config.llm.geminiModel}
                onChange={(e) => update('llm', { geminiModel: e.target.value })}
              />
            </label>
          )}
          {config.llm.provider === 'openai' && (
            <label style={labelRow}>
              <span>OpenAI Model</span>
              <input
                style={selectStyle}
                value={config.llm.openaiModel}
                onChange={(e) => update('llm', { openaiModel: e.target.value })}
              />
            </label>
          )}
        </div>

        {/* 2. Narration (TTS) */}
        <div style={sectionCard}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', fontWeight: 600 }}>{t.lab.narrationSection}</span>
            <button
              type="button"
              className="glass-pill subtle"
              onClick={() =>
                narrationEngine.speak(
                  locale === 'ko' ? '천천히 눈을 감아 주세요.' : 'Gently close your eyes.',
                  config,
                  locale
                )
              }
            >
              <Mic size={12} />
              {t.lab.testVoice}
            </button>
          </div>

          <label style={labelRow}>
            <span>TTS Engine</span>
            <select
              style={selectStyle}
              value={config.narration.provider}
              onChange={(e) =>
                update('narration', { provider: e.target.value as ModalityConfig['narration']['provider'] })
              }
            >
              <option value="elevenlabs">ElevenLabs TTS</option>
              <option value="openai">OpenAI TTS</option>
              <option value="browser">Browser Web Speech (Local)</option>
              <option value="silent">Silent (Subtitles only)</option>
            </select>
          </label>

          {config.narration.provider === 'elevenlabs' && (
            <>
              <label style={labelRow}>
                <span>ElevenLabs Model</span>
                <select
                  style={selectStyle}
                  value={config.narration.elevenLabsModel}
                  onChange={(e) => update('narration', { elevenLabsModel: e.target.value })}
                >
                  {ELEVENLABS_TTS_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <label style={labelRow}>
                <span>ElevenLabs Voice</span>
                <select
                  style={selectStyle}
                  value={config.narration.elevenLabsVoiceId}
                  onChange={(e) => update('narration', { elevenLabsVoiceId: e.target.value })}
                >
                  {ELEVENLABS_VOICE_PRESETS.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          )}

          {config.narration.provider === 'openai' && (
            <label style={labelRow}>
              <span>OpenAI Voice</span>
              <select
                style={selectStyle}
                value={config.narration.openaiVoice}
                onChange={(e) =>
                  update('narration', { openaiVoice: e.target.value as ModalityConfig['narration']['openaiVoice'] })
                }
              >
                <option value="shimmer">Shimmer (Soft)</option>
                <option value="nova">Nova (Warm)</option>
                <option value="sage">Sage (Calm)</option>
                <option value="alloy">Alloy (Neutral)</option>
                <option value="echo">Echo (Deep)</option>
              </select>
            </label>
          )}

          <label style={labelRow}>
            <span>Speech Rate: {config.narration.speechRate.toFixed(2)}x</span>
            <input
              type="range"
              min={0.75}
              max={1.15}
              step={0.05}
              value={config.narration.speechRate}
              onChange={(e) => update('narration', { speechRate: Number(e.target.value) })}
            />
          </label>
        </div>

        {/* 3. Soundscape */}
        <div style={sectionCard}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', fontWeight: 600 }}>{t.lab.soundSection}</span>
            <button
              type="button"
              className="glass-pill subtle"
              onClick={() =>
                soundscapeEngine.previewCue(
                  {
                    id: 'lab_test',
                    category: 'sound',
                    label: 'Gentle Rain',
                    soundKey: 'rain',
                    spatial: { direction: 'left', distance: 'mid', volume: 0.7, role: 'main' },
                    source: 'user',
                  },
                  config,
                  3.5
                )
              }
            >
              <Volume2 size={12} />
              {t.lab.testSound}
            </button>
          </div>

          <label style={labelRow}>
            <span>Sound Source Strategy</span>
            <select
              style={selectStyle}
              value={config.soundscape.provider}
              onChange={(e) =>
                update('soundscape', { provider: e.target.value as ModalityConfig['soundscape']['provider'] })
              }
            >
              <option value="hybrid-elevenlabs">Hybrid: ElevenLabs SFX (cached) + Web Audio fallback</option>
              <option value="procedural">Procedural Web Audio Only (Instant, zero API cost)</option>
              <option value="elevenlabs-only">ElevenLabs Sound Generation Priority</option>
            </select>
          </label>

          {/* Stage 3 Audio Layer Mixer (1. BGM / 2. Spatial Ambient Main / 3. Narration) */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              border: '1px solid rgba(255,255,255,0.09)',
              background: 'rgba(255,255,255,0.03)',
              display: 'flex',
              flexDirection: 'column',
              gap: '9px',
            }}
          >
            <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--ink)' }}>
              Stage 3 오디오 레이어 믹서 (1 · 2 · 3 개별 실험)
            </div>

            {/* Layer 1: BGM (OFF by default) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11.5px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={Boolean(config.soundscape.bgmEnabled)}
                    onChange={(e) => update('soundscape', { bgmEnabled: e.target.checked })}
                  />
                  1. 배경음악 BGM (기본 OFF · 코드 진행 + 펠트 피아노)
                </span>
                <span style={{ opacity: 0.7 }}>{Math.round((config.soundscape.bgmVolume ?? 0.75) * 100)}%</span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                disabled={!config.soundscape.bgmEnabled}
                value={config.soundscape.bgmVolume ?? 0.75}
                onChange={(e) => update('soundscape', { bgmVolume: Number(e.target.value) })}
              />
            </div>

            {/* Layer 2: Bespoke Spatial Ambient Soundscape (Main) */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11.5px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={config.soundscape.ambientEnabled !== false}
                    onChange={(e) => update('soundscape', { ambientEnabled: e.target.checked })}
                  />
                  2. 공간 환경음 (메인 · 대화 기반 맞춤 생성 사운드)
                </span>
                <span style={{ opacity: 0.7 }}>{Math.round((config.soundscape.ambientVolume ?? 0.95) * 100)}%</span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                disabled={config.soundscape.ambientEnabled === false}
                value={config.soundscape.ambientVolume ?? 0.95}
                onChange={(e) => update('soundscape', { ambientVolume: Number(e.target.value) })}
              />
            </div>

            {/* Layer 3: Guide Narration */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11.5px' }}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <input
                    type="checkbox"
                    checked={config.soundscape.narrationEnabled !== false}
                    onChange={(e) => update('soundscape', { narrationEnabled: e.target.checked })}
                  />
                  3. 안내 보이스 (Narration)
                </span>
                <span style={{ opacity: 0.7 }}>{Math.round((config.soundscape.narrationVolume ?? 1.0) * 100)}%</span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                disabled={config.soundscape.narrationEnabled === false}
                value={config.soundscape.narrationVolume ?? 1.0}
                onChange={(e) => update('soundscape', { narrationVolume: Number(e.target.value) })}
              />
            </div>
          </div>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
            <input
              type="checkbox"
              checked={config.soundscape.spatialEnabled}
              onChange={(e) => update('soundscape', { spatialEnabled: e.target.checked })}
            />
            HRTF 3D Spatial Audio (Direction & Distance Panning)
          </label>

          {config.soundscape.spatialEnabled && (
            <div
              style={{
                padding: '10px 12px',
                borderRadius: '10px',
                border: '1px solid rgba(255,255,255,0.08)',
                background: 'rgba(255,255,255,0.03)',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}
            >
              <label style={labelRow}>
                <span>
                  Head-Turn World-Lock Test ({headYaw > 0 ? `+${headYaw}° R` : headYaw < 0 ? `${headYaw}° L` : '0° Center'})
                </span>
                <input
                  type="range"
                  min={-90}
                  max={90}
                  step={5}
                  value={headYaw}
                  onChange={(e) => {
                    const deg = Number(e.target.value);
                    setHeadYaw(deg);
                    soundscapeEngine.setHeadOrientation(deg, 0);
                  }}
                />
              </label>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button
                  className="btn-ghost"
                  style={{ padding: '4px 10px', fontSize: '11px' }}
                  onClick={() => {
                    soundscapeEngine.previewCue(
                      {
                        id: 'lab_spatial_left',
                        category: 'sound',
                        label: '왼쪽 창가 빗소리',
                        soundKey: 'rain',
                        spatial: { direction: 'left', distance: 'near', volume: 0.85, role: 'main' },
                        source: 'user',
                      },
                      config,
                      6.5
                    );
                  }}
                >
                  <Volume2 size={12} /> 왼쪽 고정 빗소리 테스트 (6.5s)
                </button>
                <button
                  className="btn-ghost"
                  style={{ padding: '4px 10px', fontSize: '11px' }}
                  onClick={() => {
                    setHeadYaw(0);
                    soundscapeEngine.setHeadOrientation(0, 0);
                  }}
                >
                  0° 초기화
                </button>
              </div>
              <p style={{ margin: 0, fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                왼쪽에 고정된 소리를 틀고 슬라이더(또는 Stage 3에서 좌/우 방향키·모바일 자이로)로 고개를 돌리면 소리가 공간의 제자리에 고정됩니다.
              </p>
            </div>
          )}

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <label style={labelRow}>
              <span>Pain Scene: {config.soundscape.painSceneDurationSec}s</span>
              <input
                type="range"
                min={8}
                max={24}
                step={2}
                value={config.soundscape.painSceneDurationSec}
                onChange={(e) => update('soundscape', { painSceneDurationSec: Number(e.target.value) })}
              />
            </label>
            <label style={labelRow}>
              <span>Good Scene: {config.soundscape.goodSceneDurationSec}s</span>
              <input
                type="range"
                min={14}
                max={48}
                step={2}
                value={config.soundscape.goodSceneDurationSec}
                onChange={(e) => update('soundscape', { goodSceneDurationSec: Number(e.target.value) })}
              />
            </label>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <label style={labelRow}>
              <span>J-cut Overlap: {config.soundscape.jCutOverlapSec}s</span>
              <input
                type="range"
                min={1.5}
                max={6}
                step={0.5}
                value={config.soundscape.jCutOverlapSec}
                onChange={(e) => update('soundscape', { jCutOverlapSec: Number(e.target.value) })}
              />
            </label>
            <label style={labelRow}>
              <span>Room Mic Gain: {Math.round(config.soundscape.roomMicGain * 100)}%</span>
              <input
                type="range"
                min={0.1}
                max={0.45}
                step={0.05}
                value={config.soundscape.roomMicGain}
                onChange={(e) => update('soundscape', { roomMicGain: Number(e.target.value) })}
              />
            </label>
          </div>
        </div>

        {/* 4. Light */}
        <div style={sectionCard}>
          <div style={{ fontSize: '13px', fontWeight: 600 }}>{t.lab.lightSection}</div>
          <label style={labelRow}>
            <span>Closed-Eye Light Pattern</span>
            <select
              style={selectStyle}
              value={config.light.mode}
              onChange={(e) => update('light', { mode: e.target.value as ModalityConfig['light']['mode'] })}
            >
              <option value="breathing-wash">Breathing Luminance Wash (Recommended)</option>
              <option value="gradient-drift">Soft Drifting Color Field</option>
              <option value="solid-temp">Solid Color Temperature</option>
              <option value="off">Off (Dark Screen)</option>
            </select>
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
            <label style={labelRow}>
              <span>Max Brightness: {Math.round(config.light.maxBrightness * 100)}%</span>
              <input
                type="range"
                min={0.25}
                max={1}
                step={0.05}
                value={config.light.maxBrightness}
                onChange={(e) => update('light', { maxBrightness: Number(e.target.value) })}
              />
            </label>
            <label style={labelRow}>
              <span>Breath Cycle: {config.light.breathCycleSec}s</span>
              <input
                type="range"
                min={4}
                max={11}
                step={0.5}
                value={config.light.breathCycleSec}
                onChange={(e) => update('light', { breathCycleSec: Number(e.target.value) })}
              />
            </label>
          </div>
        </div>

        {/* 5. Visual (Blur & Optional Abstract Image Gen) */}
        <div style={sectionCard}>
          <div style={{ fontSize: '13px', fontWeight: 600 }}>{t.lab.visualSection}</div>
          <label style={labelRow}>
            <span>Photo Blur Treatment</span>
            <select
              style={selectStyle}
              value={config.visual.blurStyle}
              onChange={(e) => update('visual', { blurStyle: e.target.value as ModalityConfig['visual']['blurStyle'] })}
            >
              <option value="dreamy-gaussian">Dreamy Gaussian (Default)</option>
              <option value="frosted-glass">Frosted Glass</option>
              <option value="radial-veil">Radial Vignette Veil</option>
              <option value="film-haze">Warm 35mm Film Haze</option>
            </select>
          </label>

          <label style={labelRow}>
            <span>Blur Radius: {config.visual.blurRadiusPx}px</span>
            <input
              type="range"
              min={0}
              max={18}
              step={1}
              value={config.visual.blurRadiusPx}
              onChange={(e) => update('visual', { blurRadiusPx: Number(e.target.value) })}
            />
          </label>

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
            <input
              type="checkbox"
              checked={config.visual.dynamicSceneGradient}
              onChange={(e) => update('visual', { dynamicSceneGradient: e.target.checked })}
            />
            Scene-Reactive Background Gradient (장면에 따라 배경 그라데이션 자동 전이)
          </label>

          {config.visual.dynamicSceneGradient && (
            <>
              <label style={labelRow}>
                <span>Scene Gradient Intensity: {Math.round(config.visual.sceneGradientIntensity * 100)}%</span>
                <input
                  type="range"
                  min={0.2}
                  max={1}
                  step={0.05}
                  value={config.visual.sceneGradientIntensity}
                  onChange={(e) => update('visual', { sceneGradientIntensity: Number(e.target.value) })}
                />
              </label>
              <div style={labelRow}>
                <span>Preview Scene Palette</span>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '7px', marginTop: '2px' }}>
                  <button
                    type="button"
                    onClick={() => update('visual', { sceneGradientPreview: 'auto' })}
                    style={{
                      all: 'unset',
                      cursor: 'pointer',
                      gridColumn: '1 / -1',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      padding: '7px 10px',
                      borderRadius: '2px',
                      fontSize: '11.5px',
                      color: config.visual.sceneGradientPreview === 'auto' ? '#f5f0e6' : 'var(--ink-soft)',
                      background:
                        config.visual.sceneGradientPreview === 'auto'
                          ? 'rgba(245, 240, 230, 0.14)'
                          : 'rgba(18, 14, 11, 0.55)',
                      border: `1px solid ${
                        config.visual.sceneGradientPreview === 'auto'
                          ? 'rgba(245, 240, 230, 0.52)'
                          : 'rgba(245, 240, 230, 0.14)'
                      }`,
                    }}
                  >
                    <span>Auto · 대화/장면 자동 감지</span>
                    <span style={{ fontSize: '10px', opacity: 0.7 }}>AUTO</span>
                  </button>
                  {Object.values(SCENE_PALETTES).map((p) => {
                    const active = config.visual.sceneGradientPreview === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => update('visual', { sceneGradientPreview: p.id as SceneMoodId })}
                        style={{
                          all: 'unset',
                          cursor: 'pointer',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '6px',
                          padding: '7px 8px',
                          borderRadius: '2px',
                          background: active ? 'rgba(245, 240, 230, 0.12)' : 'rgba(18, 14, 11, 0.45)',
                          border: `1px solid ${
                            active ? 'rgba(245, 240, 230, 0.58)' : 'rgba(245, 240, 230, 0.12)'
                          }`,
                          transition: 'border-color 0.2s ease, background 0.2s ease',
                        }}
                      >
                        <div
                          style={{
                            width: '100%',
                            height: '16px',
                            borderRadius: '1px',
                            background: `linear-gradient(90deg, ${p.bot} 0%, ${p.c1} 45%, ${p.c3} 78%, ${p.c5} 100%)`,
                          }}
                        />
                        <span
                          style={{
                            fontSize: '10.5px',
                            color: active ? '#f5f0e6' : 'var(--ink-soft)',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {p.labelKo}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px' }}>
            <input
              type="checkbox"
              checked={config.visual.abstractGenEnabled}
              onChange={(e) => update('visual', { abstractGenEnabled: e.target.checked })}
            />
            [실험] 사진 없는 기억에 장면 트리거 이미지 자동 생성 (OFF 기본)
          </label>

          {config.visual.abstractGenEnabled && (
            <>
              <label style={labelRow}>
                <span>Trigger Image Style (단서 강도 실험)</span>
                <select
                  style={selectStyle}
                  value={config.visual.abstractGenStyle || 'clue-object'}
                  onChange={(e) =>
                    update('visual', {
                      abstractGenStyle: e.target.value as ModalityConfig['visual']['abstractGenStyle'],
                    })
                  }
                >
                  <option value="clue-object">구체적 사물·공간 단서 (추천 · 빈 벤치/창가 빗방울/잔 등 35mm 필름 스틸)</option>
                  <option value="impressionistic-scene">인상주의적 흐린 풍경 (슬로우 셔터 잔상)</option>
                  <option value="abstract-light">순수 추상 빛·안개 (사물 없음)</option>
                </select>
              </label>
              <label style={labelRow}>
                <span>Trigger Image Generator Provider</span>
                <select
                  style={selectStyle}
                  value={config.visual.abstractGenProvider}
                  onChange={(e) =>
                    update('visual', {
                      abstractGenProvider: e.target.value as ModalityConfig['visual']['abstractGenProvider'],
                    })
                  }
                >
                  <option value="openai">OpenAI gpt-image-2 (권장)</option>
                  <option value="gemini">Gemini 2.5 Flash Image (할당량 초과 시 OpenAI 자동 폴백)</option>
                  <option value="procedural-canvas">Local Procedural Light Canvas (즉시 생성, API 비용 0)</option>
                </select>
              </label>
              <p style={{ margin: 0, fontSize: '11px', color: 'var(--text-muted)', lineHeight: 1.45 }}>
                사진을 올리지 않은 기억이 생성되면, 인물·얼굴·실루엣 없이 대화 속 장소와 구체적 단서를 선택한 스타일로 백그라운드 자동 생성합니다. (3D 기억 카드를 선택해 다시 생성할 수도 있습니다.)
              </p>
            </>
          )}
        </div>

        {/* 6. Haptic & Watch Companion */}
        <div style={sectionCard}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '13px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
              <Watch size={14} />
              {t.lab.hapticSection}
            </span>
            <button
              type="button"
              className="glass-pill subtle"
              onClick={() => hapticEngine.trigger('gentle-warmth', config)}
            >
              {t.lab.testHaptic}
            </button>
          </div>

          <label style={labelRow}>
            <span>Haptic Mode</span>
            <select
              style={selectStyle}
              value={config.haptic.mode}
              onChange={(e) => update('haptic', { mode: e.target.value as ModalityConfig['haptic']['mode'] })}
            >
              <option value="subbass">Audio Sub-bass Resonance (Laptop / Headphones 42Hz)</option>
              <option value="companion-ws">Companion Watch / Phone Bridge (WebSocket + Vibrate)</option>
              <option value="gamepad">Bluetooth Haptic Controller / Wearable (Gamepad API)</option>
              <option value="visual-pulse">Visual Micro-Pulse (Closed-eye light translation)</option>
              <option value="off">Off</option>
            </select>
          </label>

          <label style={labelRow}>
            <span>Intensity: {Math.round(config.haptic.intensity * 100)}%</span>
            <input
              type="range"
              min={0.15}
              max={1}
              step={0.05}
              value={config.haptic.intensity}
              onChange={(e) => update('haptic', { intensity: Number(e.target.value) })}
            />
          </label>

          {config.haptic.mode === 'companion-ws' && (
            <div
              style={{
                borderRadius: '2px',
                padding: '12px',
                background: 'rgba(245, 240, 230, 0.05)',
                border: '1px solid rgba(245, 240, 230, 0.1)',
                display: 'flex',
                flexDirection: 'column',
                gap: '10px',
              }}
            >
              <div style={{ fontSize: '11.5px', color: 'var(--ink-soft)', lineHeight: 1.5 }}>
                {t.lab.companionOpenHint}
              </div>

              <div style={{ display: 'flex', gap: '14px', alignItems: 'center' }}>
                {health?.hapticBridge?.companionQrDataUrl && (
                  <img
                    src={health.hapticBridge.companionQrDataUrl}
                    alt="Companion QR"
                    style={{
                      width: '96px',
                      height: '96px',
                      borderRadius: '10px',
                      background: '#fff',
                      padding: '4px',
                      border: '1px solid rgba(36, 35, 32, 0.1)',
                    }}
                  />
                )}
                <div style={{ fontSize: '11.5px', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div>
                    {t.lab.connectedCompanions}: <strong>{companionCount}</strong>
                  </div>
                  <code style={{ fontSize: '10.5px', wordBreak: 'break-all', opacity: 0.85 }}>
                    {health?.hapticBridge?.companionUrl || 'http://localhost:3001/companion'}
                  </code>
                </div>
              </div>

              <label style={labelRow}>
                <span>Optional Apple Shortcuts / Pushcut Webhook URL</span>
                <input
                  style={selectStyle}
                  placeholder="https://api.pushcut.io/..."
                  value={config.haptic.appleShortcutWebhookUrl}
                  onChange={(e) => update('haptic', { appleShortcutWebhookUrl: e.target.value })}
                />
              </label>
              <div style={{ fontSize: '11px', color: 'var(--ink-muted)', lineHeight: 1.5 }}>
                {t.lab.appleWatchHint}
              </div>
            </div>
          )}
        </div>

        {/* 7. API Status & Session Key Overrides */}
        <div style={sectionCard}>
          <div style={{ fontSize: '13px', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            <KeyRound size={14} />
            {t.lab.apiStatusSection}
          </div>
          <div style={{ fontSize: '11.5px', color: 'var(--ink-muted)', lineHeight: 1.5 }}>{t.lab.apiStatusHint}</div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', fontSize: '11.5px' }}>
            {(['gemini', 'openai', 'elevenlabs'] as const).map((p) => {
              const ready = Boolean(health?.providers?.[p]);
              return (
                <span
                  key={p}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    padding: '4px 10px',
                    borderRadius: '999px',
                    background: ready ? 'rgba(138, 196, 146, 0.16)' : 'rgba(245, 240, 230, 0.06)',
                    border: `1px solid ${ready ? 'rgba(154, 214, 162, 0.42)' : 'rgba(245, 240, 230, 0.16)'}`,
                    color: ready ? '#c9ebce' : 'var(--ink-muted)',
                  }}
                >
                  {ready ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
                  {p.toUpperCase()}
                </span>
              );
            })}
          </div>

          <label style={labelRow}>
            <span>Session Override · Gemini Key</span>
            <input
              type="password"
              style={selectStyle}
              placeholder="(using .env key)"
              value={keys.geminiKey || ''}
              onChange={(e) => applyKeyOverride('geminiKey', e.target.value)}
            />
          </label>
          <label style={labelRow}>
            <span>Session Override · OpenAI Key</span>
            <input
              type="password"
              style={selectStyle}
              placeholder="(using .env key)"
              value={keys.openaiKey || ''}
              onChange={(e) => applyKeyOverride('openaiKey', e.target.value)}
            />
          </label>
          <label style={labelRow}>
            <span>Session Override · ElevenLabs Key</span>
            <input
              type="password"
              style={selectStyle}
              placeholder="(using .env key)"
              value={keys.elevenLabsKey || ''}
              onChange={(e) => applyKeyOverride('elevenLabsKey', e.target.value)}
            />
          </label>
        </div>
      </aside>
    </div>
  );
};
