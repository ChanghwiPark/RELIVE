# Relive — Memory Sensory Recall Web App

A desktop (laptop) web application inspired by *Eternal Sunshine*, designed for people whose once-good relationship ended painfully and feels overshadowed by the final hurt. By traveling backward from the most recent painful memory to earlier good memories through quiet sensory recall (sound, closed-eye light, subtle tactile cues), good memories become tangible again while painful memories soften and settle beside them.

## Quick Start

```bash
npm install
cp .env.example .env   # Fill in your API keys locally (.env is gitignored)
npm run dev
```

Open **http://localhost:5173** in **Chrome** (macOS/desktop recommended, with headphones).

## Security & Git Safety

- `.env` is explicitly excluded in `.gitignore` so API keys are never pushed to GitHub.
- All external API calls (`Gemini`, `OpenAI`, `ElevenLabs`) go through the local Express proxy (`server/index.js`), keeping keys server-side.
- You can also test temporary session key overrides inside **Modality Lab** (`Ctrl+Shift+L`); overrides remain strictly in browser memory.

## Architecture

- `src/theme/tokens.ts` & `src/theme/theme.css` — Dreamy photographic design tokens & orb visual language extracted from the W14 prototype and adapted to a spacious laptop layout.
- `src/i18n/` — Complete UI text separation (`ko` default, `en`).
- `src/modalities/` — Isolated, swappable modality experiment engines (see [`src/modalities/README.md`](src/modalities/README.md)):
  - `config.ts` · `llm.ts` · `narration.ts` · `soundscape.ts` · `light.ts` · `visual.ts` · `haptic.ts` · `sensoryTranslation.ts`
- `server/index.js` — Secure API proxy (Gemini, OpenAI, ElevenLabs TTS & SFX, optional abstract image gen) + WebSocket Haptic Companion Relay (`/companion`).
- `src/storage/db.ts` — Local-only IndexedDB persistence for memory maps, photos, trimmed recordings, and cached ElevenLabs SFX.
