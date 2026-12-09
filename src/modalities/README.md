# Modality Experiment Architecture (`src/modalities/`)

Every sensory and AI modality is isolated in its own file so you can swap models, acoustic synthesis, lighting patterns, blur shaders, abstract image generation, and haptic bridges without touching the UI flow.

## Files Overview

| File | Responsibility | Key Swappable Options |
| --- | --- | --- |
| `config.ts` | Single source of truth for experiment parameters (`DEFAULT_MODALITY_CONFIG`) + session key override helpers | All provider toggles, model IDs, timing, spatial/light/haptic sliders |
| `llm.ts` | Cognitive interview dialogue + multimodal photo & audio clip analysis | `gemini` (`gemini-3.5-flash-lite`), `openai` (`gpt-4o-mini` / `gpt-4o`), `demo-local` |
| `narration.ts` | Voice guidance for Stages 1–3 (`천천히 눈을 감아 주세요`, etc.) | `elevenlabs` (`eleven_multilingual_v2`, `eleven_flash_v2_5`, voice presets), `openai` TTS, `browser` Web Speech, `silent` |
| `soundscape.ts` | Spatial sound engine (HRTF 3D panning, distance lowpass, J-cut, Common Sensory Bridge, live room mic fade-in) | `hybrid-elevenlabs` (ElevenLabs SFX + IndexedDB cache + procedural fallback), `procedural` (14 Web Audio synths), `elevenlabs-only` |
| `light.ts` | Stage 3 Fullscreen closed-eye screen illumination | `breathing-wash`, `solid-temp`, `gradient-drift`, `off`, max brightness & breath cycle |
| `visual.ts` | Orb photo blur treatment + experimental abstract mood image generation (OFF by default) | `dreamy-gaussian`, `frosted-glass`, `radial-veil`, `film-haze`; abstract gen via `procedural-canvas` / `openai` / `gemini` |
| `haptic.ts` | Laptop & watch/phone haptic experimentation | `subbass` (headphone 38–52Hz tactile resonance), `companion-ws` (WebSocket relay to `/companion` on phone/WearOS + Apple Shortcuts webhook), `gamepad`, `visual-pulse`, `off` |
| `sensoryTranslation.ts` | Transparent cross-modal translation rules (smell/touch/temperature/feeling → acoustic warmth, light color temperature, haptic flavor) | Edit `TRANSLATION_RULES` to tune cross-modal mappings |

## Testing Watch / Phone Haptics (`companion-ws`)

1. Ensure your laptop and phone/watch are on the same Wi-Fi network.
2. Open **Modality Lab** in the top bar (or press `Ctrl+Shift+L`), go to **Haptic**, and pick **Companion WebSocket (Phone / WearOS)**.
3. Scan the QR code shown in Modality Lab with your Android phone or WearOS watch browser (opens `/companion`), tap once to activate vibration permission, and test with **햅틱 펄스 테스트**.
4. **Apple Watch experiment note:** watchOS/Safari does not expose `navigator.vibrate`. You can either test **Audio Sub-bass Resonance** through AirPods/headphones, or paste an **Apple Shortcuts / Pushcut webhook URL** into Modality Lab to trigger a silent haptic notification on Apple Watch!
