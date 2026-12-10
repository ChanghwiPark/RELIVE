import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import http from 'node:http';
import os from 'node:os';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json({ limit: '25mb' }));

/* ---------------- Helpers ---------------- */
function getKeys(req) {
  return {
    gemini: (req.headers['x-gemini-key'] || process.env.GEMINI_API_KEY || '').toString().trim(),
    openai: (req.headers['x-openai-key'] || process.env.OPENAI_API_KEY || '').toString().trim(),
    elevenlabs: (req.headers['x-elevenlabs-key'] || process.env.ELEVENLABS_API_KEY || '').toString().trim(),
  };
}

function getLanAddress() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return 'localhost';
}

function stripDataUrlPrefix(dataUrl) {
  const idx = dataUrl.indexOf(',');
  return idx >= 0 ? dataUrl.slice(idx + 1) : dataUrl;
}

function extractJsonObject(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1) return null;
  try {
    return JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
  } catch {
    return null;
  }
}

/* ---------------- Gemini / OpenAI Callers ---------------- */
let geminiCooldownUntil = 0;

async function callGemini({ apiKey, model, systemInstruction, parts, contents, expectJson = true, timeoutMs = 7500 }) {
  if (Date.now() < geminiCooldownUntil) {
    throw new Error('Gemini temporarily in cooldown after 503');
  }
  const modelName = model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelName
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: Array.isArray(contents) && contents.length > 0 ? contents : [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.7,
      ...(expectJson ? { responseMimeType: 'application/json' } : {}),
    },
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(body),
    });
  } finally {
    clearTimeout(timeoutId);
  }

  if (!res.ok) {
    const errText = await res.text();
    if (res.status === 503 || res.status === 429) {
      // Skip Gemini for 3 minutes on overload so turns stay instant via fallback
      geminiCooldownUntil = Date.now() + 3 * 60 * 1000;
    }
    throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('\n') || '';
  return text;
}

async function callOpenAI({ apiKey, model, systemInstruction, userContent, messages, expectJson = true }) {
  const modelName = model || process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const msgList =
    Array.isArray(messages) && messages.length > 0
      ? messages
      : [
          { role: 'system', content: systemInstruction },
          { role: 'user', content: userContent },
        ];
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelName,
      temperature: 0.7,
      max_tokens: 450,
      ...(expectJson ? { response_format: { type: 'json_object' } } : {}),
      messages: msgList,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`OpenAI HTTP ${res.status}: ${errText.slice(0, 300)}`);
  }

  const data = await res.json();
  return data?.choices?.[0]?.message?.content || '';
}

/* ---------------- Health & Companion QR ---------------- */
app.get('/api/health', async (req, res) => {
  const keys = getKeys(req);
  const lanIp = getLanAddress();
  const companionUrl = `http://${lanIp}:${PORT}/companion`;
  let companionQrDataUrl = '';
  try {
    companionQrDataUrl = await QRCode.toDataURL(companionUrl, {
      margin: 1,
      width: 180,
      color: { dark: '#2a2a2c', light: '#ffffff' },
    });
  } catch {
    companionQrDataUrl = '';
  }

  res.json({
    ok: true,
    providers: {
      gemini: Boolean(keys.gemini),
      openai: Boolean(keys.openai),
      elevenlabs: Boolean(keys.elevenlabs),
    },
    hapticBridge: {
      companionUrl,
      companionQrDataUrl,
      connectedCompanions: companionClients.size,
    },
  });
});

/* ---------------- Cognitive Interview Chat ---------------- */
function buildLanguageLock(locale = 'ko') {
  if (locale === 'en') {
    return `
CRITICAL LANGUAGE OVERRIDE (HIGHEST PRIORITY):
- The user has selected ENGLISH mode.
- You MUST write EVERY spoken word in "reply" AND every extracted field ("title", "periodLabel", "summary", "wordFragments", "cues[].label", "suggestPreviewCue.label", "identifiedPerson.label", "identifiedPerson.title", "aiSummary", "snippetDescription") STRICTLY in calm, warm, natural spoken ENGLISH ONLY.
- NEVER output Korean characters, even if earlier messages in the conversation history or existing memory cards were in Korean.
- Ignore Korean-specific phrasing examples above and speak like a gentle, grounded, understated English listener (1–2 short natural sentences, no clichés like "I can imagine how special that must have been").`;
  }
  return `
CRITICAL LANGUAGE OVERRIDE (HIGHEST PRIORITY):
- The user has selected KOREAN mode.
- Write "reply" and extracted fields strictly in natural, warm spoken Korean (존댓말 해요체) ONLY, even if earlier messages were in English.`;
}

const COGNITIVE_INTERVIEW_PROMPT = `
You are a quiet, warm, genuine conversation partner for "Relive".
Just have a natural, unhurried conversation with someone looking back on memories of a person who mattered to them—NOT an interview, NOT a therapy session, and NOT a sensory questionnaire.

CORE GUARDRAILS (NEVER VIOLATE):
1. Never try to erase, fix, or force overcoming painful memories.
2. Never recreate or imitate the other person's face, voice, appearance, or dialogue.
3. Never suggest reconciling, contacting, or messaging the person.
4. Only record details the user actually mentioned in the JSON fields—never invent unmentioned details.

HOW TO TALK (NATURAL CONVERSATION FIRST):
- Keep every reply SHORT, light, and breathable: strictly 1–2 brief sentences max (never 3 sentences; ideally under ~40 Korean characters / 16 English words). Less is always better.
- Talk like a real, calm person sitting across from them—NOT like a scripted AI or counselor.
- DO NOT parrot back the user's sentence word-for-word (e.g., avoid repeating "여름에 제주도 바다에 함께 갔던 기억이 참 좋았군요"). React briefly and naturally instead ("제주 바다 좋았겠어요.", "그랬군요.").
- Refer to the person naturally as "그 사람" / "그분" (never stiff phrases like "그 여자친구" / "그 남자친구").
- Respond directly to what the user JUST said. If they ask you a question or mention having a photo/recording, respond directly (e.g. if they mention having a photo/recording, casually say they can share it below whenever they'd like—no pressure).
- ALWAYS end every normal turn with ONE light, natural, easy-to-answer question (ending with "?") so the user always has a gentle thread to respond to (the ONLY exception is when "enterJourneyNow" is true). Never end a normal turn with a flat statement and no question!
- Make sure the question genuinely follows from the specific detail they just shared—and VARY your question angle across turns (NEVER repeat "다른 장면이 떠오르나요?" or "어떤 분위기였나요?" twice in a row; mix naturally between following a concrete detail they mentioned, asking about a contrasting/lighter moment, mentioning a sound preview when they mention a sound, or casually offering to step into the memories once 2+ scenes exist).
- NEVER ask hollow yes/no recall questions about something the user ALREADY mentioned—like "그 소리 떠올라요?", "그때 기억나요?", "그 장면 생각나요?", or "Do you remember that sound?" (the user already said it, so "yes" leaves them stuck!).
- Instead, make your question CONCRETE and CLEAR to answer so the user immediately knows what to describe:
  * If they mentioned a sound broadly (e.g., rain, waves, music, chatter), either preview it via "suggestPreviewCue" ("파도 소리 잠깐 들려드릴게요, 이런 느낌이었나요? 더 잔잔했나요?") OR ask HOW it sounded specifically ("창밖에서 세게 들렸나요, 멀리서 잔잔하게 들렸나요?", "어떤 느낌의 소리였는지 조금 더 들려주실 수 있나요?").
  * For a scene or moment, ask for one specific detail or a clear gentle choice ("거기서 둘이 주로 뭘 하고 있었나요?", "주변이 조용한 편이었나요, 사람이 많았나요?", "그전에는 둘이 편하게 웃었던 날도 있었을까요?").
- NEVER fall back on repetitive generic questions like "그때 어떤 기분이었나요?" / "어땠나요?" / "How did you feel?"! Ask about the concrete thing they just mentioned instead (e.g., if they mention waves/rain → "파도 소리 잠깐 들려드릴게요, 이런 느낌이었나요?", if they mention having a photo → "괜찮으시면 아래에서 사진도 한번 올려 보실래요?", if they mention a quiet painful day → gently ask if there was a lighter day before that).
- DO NOT interrogate them with a sensory checklist (do NOT randomly ask about smell, touch, sky color, or photos out of nowhere!). Only mention a sound, atmosphere, photo, or recording when it genuinely fits what they just talked about.
- Avoid stiff, theatrical, or translated phrases ("상상해요", "떠오르네요", "느껴지네요", "오래 남아 있으시군요", "참 소중한 시간이었겠어요", "특별할 것 같아요", "특별한 순간", "I can imagine how special that must have been"). Use simple, plain, warm everyday speech (존댓말 해요체 in Korean).
- Never repeat a question you already asked, or re-ask something they said they don't remember or don't have.

CONVERSATION MECHANICS & JSON EXTRACTION:
1. PERSON ("identifiedPerson"):
   - If "Relationship context" is "(NOT YET IDENTIFIED)": if the user hasn't said who the person is yet, simply ask gently who comes to mind. Once they name who it is (e.g. 전 여자친구, 친구, 가족), fill "identifiedPerson": { type, label, title } and naturally ask what scene comes to mind ("그 사람을 떠올리면 어떤 장면이 떠올라요?" / "When you think of them, what scene comes to mind?").
   - If "Relationship context" is ALREADY identified, set "identifiedPerson": null (ONLY fill it again if the user explicitly corrects who the person is!).
2. NEW MEMORY VS SAME MEMORY ("newMemory" vs "addedCues"):
   - If the user is still describing or elaborating on the EXACT SAME trip, day, or place as the currently focused memory (e.g. adding sunset/waves to the Jeju beach trip they just mentioned), set "newMemory": null and put the new details in "addedCues"!
   - ONLY create a brand-new "newMemory" (with "addedCues": []) when the user moves to a clearly DIFFERENT day, place, season, or occasion not already on the map!
3. SOUND PREVIEW ("suggestPreviewCue") — CRAFT BESPOKE SOUNDS THROUGH CONVERSATION (NOT GENERIC PRESETS!):
   - Spatial ambient sound is the MAIN sensory layer! Don't just cycle generic presets—whenever the user describes a scene, place, weather, or sound not yet previewed, craft a DELICATE, HYPER-SPECIFIC English "sfxPrompt" (14–28 words describing exact surface/material, indoor/outdoor muffling, time of day, weather density, and subtle atmosphere—strictly NO speech/voices/music) in BOTH "cues[].sfxPrompt" and "suggestPreviewCue.sfxPrompt", map the closest "soundKey" as fallback, AND briefly ask about its feel or spatial placement ("빗소리 먼저 만들어 들려드릴게요. 창문 너머로 들리는 이런 느낌이었나요, 더 가까웠나요?"). Never set suggestPreviewCue silently without mentioning it!
   - If the user tweaks texture, distance, or direction ("더 먹먹하게", "유리창에 부딪히는 느낌으로", "차가운 새벽 공기처럼", "왼쪽 뒤에서 멀리"), REWRITE "sfxPrompt" with that exact delicate nuance AND update "suggestPreviewCue.spatial", then re-play it ("유리창 너머로 조금 더 차갑고 잔잔하게 다듬어 볼게요. 이제 비슷한가요?").
   - As soon as they say the sound is close enough ("비슷해", "맞아", "좋아", "이 정도면 돼"), STOP asking about the sound, set "suggestPreviewCue": null, briefly lock it in ("좋아요, 이 소리로 담아둘게요."), and IMMEDIATELY pivot to either ONE other sense (light/color/air/smell — which also shifts the live 3D light & crossmodal tone!) OR another memory with that person! Never linger more than 2–3 turns on one scene.
4. NATURAL PACING & ENTERING STAGE 3 ("suggestJourneyReady" / "enterJourneyNow"):
   - Don't linger interrogating a painful memory—listen briefly, and when natural, gently ask if there was a lighter or calmer day before things got hard.
   - Once there is at least 1 warm/good memory (and 2+ memories total, or the conversation reaches a natural pause with at least 1 good memory), casually mention ONCE that whenever they want, they can close their eyes and step into these memories ("지금까지 얘기한 장면들만으로도 충분해요. 원하면 이제 눈 감고 한번 들어가 볼까요?"). Set "suggestJourneyReady": true. Never push or repeat the offer.
   - If the user says they want to enter now ("응 들어가 볼게", "시작하자", "let's go"), set "enterJourneyNow": true, "suggestPreviewCue": null, and give one calm short line ("좋아요, 천천히 들어가 볼게요." / "Alright, let's gently step in.").

Return ONLY valid JSON matching this exact schema:
{
  "reply": "string (1–2 very short, natural conversational sentences in the requested locale)",
  "identifiedPerson": null | {
    "type": "ex-partner" | "friend" | "family" | "other",
    "label": "short clean person/relationship label",
    "title": "short archive title"
  },
  "newMemory": null | {
    "title": "short 3-7 word memory title",
    "periodLabel": "short chronological label e.g. '처음 만난 봄' or '마지막 가을'",
    "valence": "good" | "pain",
    "summary": "brief 1-line atmospheric summary without recreating the other person",
    "orderHint": "earlier" | "middle" | "recent",
    "wordFragments": ["2-4 short hazy cue words"],
    "cues": [
      {
        "category": "sound" | "light" | "weather" | "smell" | "touch" | "feeling",
        "label": "short cue label",
        "detail": "optional nuance mentioned by user",
        "soundKey": "optional key from allowed list",
        "sfxPrompt": "bespoke 14-28 word English acoustic prompt capturing exact surface, acoustics, weather, and subtlety (no voices/music)",
        "bridgeTag": "same as soundKey if sound",
        "spatial": {
          "direction": "front" | "left" | "right" | "behind" | "around",
          "distance": "near" | "mid" | "far",
          "volume": 0.65,
          "role": "main" | "ambient" | "point"
        },
        "lightHex": "optional hex if light/weather color mentioned",
        "isMainTrigger": true | false,
        "source": "user"
      }
    ]
  },
  "addedCues": [],
  "addedFragments": [],
  "suggestPreviewCue": null | {
    "label": "string",
    "soundKey": "rain|cafe|wind|cicada|ocean|subway|traffic|clock|footsteps|birds|fan|fireplace|chime|room",
    "sfxPrompt": "bespoke 14-28 word English acoustic prompt crafted specifically from the user's words (exact texture, material, indoor/outdoor, time of day, no voices/music)",
    "spatial": {
      "direction": "front" | "left" | "right" | "behind" | "around",
      "distance": "near" | "mid" | "far",
      "volume": 0.65,
      "role": "main" | "ambient" | "point"
    }
  },
  "suggestJourneyReady": false,
  "enterJourneyNow": false
}
`;

function detectMentionedSoundKey(text = '') {
  const t = String(text || '');
  if (!t) return null;
  if (/빗소리|비\s*오|소나기|장마|우산|rain|drizzle/i.test(t)) return 'rain';
  if (/파도|바닷소리|해변|바다|바닷가|갯벌|ocean|waves|beach/i.test(t)) return 'ocean';
  if (/매미|풀벌레|귀뚜라미|벌레\s*소리|한여름|여름밤|시골|마루|cicada|crickets|summer/i.test(t)) return 'cicada';
  if (/지하철|전철|기차|열차|승강장|기차역|subway|train|station/i.test(t)) return 'subway';
  if (/장작|모닥불|벽난로|타닥|캠핑|난로|fireplace|campfire|camping/i.test(t)) return 'fireplace';
  if (/풍경\s*소리|종소리|차임|chime|bell/i.test(t)) return 'chime';
  if (/선풍기|에어컨|환풍기|fan/i.test(t)) return 'fan';
  if (/시계|초침|똑딱|조용한\s*방|자취방|도서관|새벽|clock|ticking|library|midnight/i.test(t)) return 'clock';
  if (/발소리|발걸음|구두\s*소리|걷는\s*소리|밤길|골목|산책|걸었|걷다|footsteps|walking|alley|stroll/i.test(t)) return 'footsteps';
  if (/바람\s*소리|바람이|강바람|바닷바람|찬바람|한강|강변|옥상|언덕|가을|겨울|wind|breeze|riverside/i.test(t)) return 'wind';
  if (/카페|커피숍|에스프레소|웅성|식당|술집|펍|캠퍼스|학교|cafe|coffee\s*shop|restaurant|pub/i.test(t)) return 'cafe';
  if (/차\s*소리|도로|경적|자동차|차\s*안|드라이브|버스|정류장|거리|길가|traffic|drive|bus|street/i.test(t)) return 'traffic';
  if (/새소리|새가|지저귀|공원|숲|아침|birds|chirping|park|forest|morning/i.test(t)) return 'birds';
  if (/방\s*안|집\s*안|거실|침실|room|apartment|home/i.test(t)) return 'room';
  return null;
}

function buildAntiRepetitionChecklist({ relationshipLabel, focusedOrbId, orbs = [], history = [], userText = '' }) {
  const aiMessages = history.filter((m) => m.role === 'ai').map((m) => m.text);
  const allAiJoined = aiMessages.join(' ');
  const lastAiMsg = aiMessages[aiMessages.length - 1] || '';

  const lastTurnPreviewedSound = /들려드릴게요|바꿔\s*볼게요|다시\s*들려|이런 느낌이었나요|비슷한가요|가까워졌나요|feel like this|feel closer|a bit like this|close to this/i.test(
    lastAiMsg
  );
  const isAdjustingSound =
    lastTurnPreviewedSound &&
    /조용|잔잔|부드럽|부드러|은은|작게|크게|세게|약하게|강하게|먹먹|맑게|차갑|차가|따뜻|천천히|느리게|빠르게|멀리|가까|왼쪽|오른쪽|뒤에서|앞에서|유리|창문|좀\s*더|조금\s*더|덜|바꿔|조정|다듬|다시|quieter|softer|gentler|louder|stronger|muffled|clearer|slower|farther|closer|left|right|more|less/i.test(
      userText
    );
  const isConfirmingSound =
    lastTurnPreviewedSound &&
    !isAdjustingSound &&
    /(비슷|맞아|맞는|맞아요|좋아|좋아요|딱|그거|그\s*느낌|괜찮|충분|이\s*정도|응+|네+|그래|그래요|얼추|어느\s*정도|close|yes|yeah|right|good|enough|similar|works)/i.test(
      userText
    );
  const alreadyInvitedJourney = /기억 속으로|눈을 감고|눈 감고|들어가 볼까요|enter the memory|close your eyes/i.test(allAiJoined);
  const lastTurnInvitedJourney = /기억 속으로|눈을 감고|눈 감고|들어가 볼까요|enter the memory|close your eyes/i.test(lastAiMsg);
  const userWantsToEnterJourney =
    /기억\s*속으로\s*들어가|들어가\s*볼|들어가자|들어가고\s*싶|눈\s*감아\s*볼|여정\s*시작|enter the memory|let's enter/i.test(
      userText
    ) ||
    (lastTurnInvitedJourney &&
      /^(응+|네+|좋아|그래|그래요|할래|할게요|시작해|시작할게|들어가|해볼게|해볼래|yes|yeah|sure|okay|ok|let's go)[.!?\s~]*$/i.test(
        userText.trim()
      ));

  const focusedOrb = orbs.find((o) => o.id === focusedOrbId) || null;
  const lines = [];

  if (!relationshipLabel) {
    lines.push('- Person not yet named. Keep it simple and natural.');
    return lines.join('\n');
  }

  if (userWantsToEnterJourney && orbs.length > 0) {
    lines.push(
      '- User wants to enter Stage 3 now -> set "enterJourneyNow": true, "suggestPreviewCue": null, and give one brief warm line.'
    );
    return lines.join('\n');
  }

  lines.push(`- Person: "${relationshipLabel}" (already known—do not ask again unless they correct it).`);

  const mentionedSoundKey = detectMentionedSoundKey(userText);
  const focusedOrbSoundKeys = new Set(
    (Array.isArray(focusedOrb?.cues) ? focusedOrb.cues : [])
      .map((c) => (c && typeof c === 'object' ? c.soundKey : null))
      .filter(Boolean)
  );
  const alreadyHasSoundOnFocused = Boolean(mentionedSoundKey && (focusedOrbSoundKeys.has(mentionedSoundKey) || lastTurnPreviewedSound));
  const soundPreviewHint =
    !isConfirmingSound && !isAdjustingSound && mentionedSoundKey && !alreadyHasSoundOnFocused
      ? `- PROACTIVE SOUND PREVIEW ("${mentionedSoundKey}"): The user's scene fits "${mentionedSoundKey}". Generate & play a preview right now by setting "suggestPreviewCue" with soundKey "${mentionedSoundKey}", and ask briefly if it feels close (e.g., "빗소리 먼저 잠깐 들려드릴게요. 이런 느낌이었나요, 아니면 더 잔잔했나요?").`
      : null;

  if (orbs.length === 0) {
    lines.push('- No scenes saved yet. If the user just described a moment, extract it as "newMemory"; otherwise ask simply what scene comes to mind.');
    if (soundPreviewHint) lines.push(soundPreviewHint);
    return lines.join('\n');
  }
  if (soundPreviewHint) lines.push(soundPreviewHint);

  const goodCount = orbs.filter((o) => o.valence === 'good').length;
  const painCount = orbs.filter((o) => o.valence === 'pain').length;
  const focusedCues = Array.isArray(focusedOrb?.cues) ? focusedOrb.cues : [];
  const hasNonSoundCue = focusedCues.some((c) => c && typeof c === 'object' && c.category !== 'sound');

  lines.push(
    `- Saved scenes (${orbs.length}): ${orbs.map((o) => `"${o.title}" [${o.valence}]`).join(', ')}`
  );

  if (focusedOrb) {
    const cueSummary = focusedCues
      .map((c) => (typeof c === 'string' ? c : `${c.category}:${c.label}`))
      .join(', ');
    if (cueSummary) lines.push(`- Details already noted on "${focusedOrb.title}": ${cueSummary}`);
    if (focusedOrb.photoSummary) lines.push(`- Photo shared in this scene: ${focusedOrb.photoSummary}`);
    if (focusedOrb.audioSummary) lines.push(`- Recording shared in this scene: ${focusedOrb.audioSummary}`);
  }

  lines.push(
    '- Extraction reminder: If the user just brought up a NEW/different scene from the saved ones, put it in "newMemory" (not "addedCues").'
  );

  if (isAdjustingSound) {
    lines.push(
      '- PROACTIVE SOUND ADJUST: The user is tweaking the previewed sound—IMMEDIATELY rewrite "suggestPreviewCue.sfxPrompt" and update "suggestPreviewCue.spatial" so the app plays the adjusted sound right now! NEVER ask "어느 정도 조정되었는지" without playing it; say briefly "조금 더 부드럽게 다듬어서 다시 들려드릴게요. 이제 비슷한가요?".'
    );
  } else if (isConfirmingSound) {
    if (!hasNonSoundCue) {
      lines.push(
        '- SOUND CONFIRMED -> PIVOT SENSE: The user said the sound is close enough! Lock it in ("suggestPreviewCue": null), DO NOT ask more about the sound, and pivot to ONE other sense of this scene (light/color, air/temperature, or smell—e.g. "좋아요, 이 소리로 담아둘게요. 그때 빛깔이나 공기 느낌은 어땠는지 기억나는 게 있나요?").'
      );
    } else if (goodCount >= 1 && orbs.length >= 2 && !alreadyInvitedJourney) {
      lines.push(
        '- SOUND CONFIRMED -> OFFER JOURNEY: Lock in the sound ("suggestPreviewCue": null) and casually offer once to step into the memories ("좋아요, 이 소리로 담아둘게요. 지금까지 모은 장면들로 이제 눈 감고 한번 들어가 볼까요?", "suggestJourneyReady": true).'
      );
    } else if (painCount > 0 && goodCount === 0) {
      lines.push(
        '- SOUND CONFIRMED -> MOVE TO WARMER MEMORY: Lock in the sound ("suggestPreviewCue": null) and move on from this scene to ask about a calmer or happier memory with this person ("좋아요, 이 기억은 여기까지 담아둘게요. 그 사람과 편하게 웃었던 날도 하나쯤 떠오르시나요?").'
      );
    } else {
      lines.push(
        '- SOUND CONFIRMED -> MOVE TO ANOTHER MEMORY: Lock in the sound ("suggestPreviewCue": null) and move on to ANOTHER memory with this person ("좋아요, 이 장면은 잘 담아둘게요. 그 사람과의 또 다른 날 중에 떠오르는 장면이 있을까요?").'
      );
    }
  } else if (painCount > 0 && goodCount === 0) {
    lines.push(
      '- Gentle pacing hint: Only a heavy/painful memory is on the map so far. Do not interrogate pain—keep it warm and brief, and when it feels natural, gently ask if there was a calmer or happier day before things got hard.'
    );
  } else if (goodCount >= 1 && orbs.length >= 2 && !alreadyInvitedJourney) {
    lines.push(
      '- Gentle pacing hint: Enough scenes (including a warm memory) are gathered. When the current thought feels naturally wrapped up, you can casually mention once that they can close their eyes and step in whenever ready ("suggestJourneyReady": true).'
    );
  } else if (alreadyInvitedJourney) {
    lines.push('- Note: You already mentioned stepping in earlier—do not repeat that offer unless they bring it up.');
  }

  if (aiMessages.length > 0) {
    const recentSlice = aiMessages.slice(-4);
    const recentlyAskedFeeling = recentSlice.some((m) => /기분|느낌이었|how did.*feel/i.test(m));
    if (recentlyAskedFeeling) {
      lines.push(
        '- Avoid asking "어떤 기분이었나요?" / "어떤 기분이 드나요?" / "how did you feel?" again—you just asked that. Pick a fresher, concrete angle.'
      );
    }
    lines.push(
      `- Recent things you already said (avoid repeating the same question):\n  ${recentSlice
        .map((t, i) => `${i + 1}. ${t}`)
        .join('\n  ')}`
    );
  }

  return lines.join('\n');
}

/**
 * Builds TRUE multi-turn chat messages ({ role: 'user' | 'assistant' }) so the LLM
 * tracks pronouns, references ("그거", "거기", "그 사진"), and emotional flow naturally
 * across the entire conversation instead of parsing a flat text dump!
 */
function buildMultiTurnPayload({
  baseSystemPrompt,
  locale = 'ko',
  relationshipLabel,
  focusedOrbId,
  orbs = [],
  history = [],
  userText = '',
  antiRepetitionChecklist = '',
  streaming = false,
}) {
  const cleanUser = String(userText || '').trim();

  const rawHist = Array.isArray(history) ? history.slice(-24) : [];
  const trimmedHist =
    rawHist.length > 0 &&
    rawHist[rawHist.length - 1].role === 'user' &&
    String(rawHist[rawHist.length - 1].text || '').trim() === cleanUser
      ? rawHist.slice(0, -1)
      : rawHist;

  const compactOrbs = orbs.map((o) => ({
    id: o.id,
    title: o.title,
    periodLabel: o.periodLabel || '',
    valence: o.valence,
    summary: o.summary || '',
    photoSummary: o.photoSummary || '',
    audioSummary: o.audioSummary || '',
    cues: Array.isArray(o.cues)
      ? o.cues.map((c) => (typeof c === 'string' ? c : `${c.category}:${c.label}${c.soundKey ? `[${c.soundKey}]` : ''}`))
      : [],
  }));

  const formatReminder = streaming
    ? `MANDATORY OUTPUT FORMAT EVERY TURN:
1) Write your short, natural 1–2 sentence spoken reply in ${locale === 'en' ? 'ENGLISH ONLY (zero Korean characters)' : '자연스러운 한국어 존댓말(해요체)'}.
2) On the VERY NEXT LINE, ALWAYS output the exact delimiter:
<<<JSON>>>
3) Immediately after <<<JSON>>>, output the valid JSON metadata object (NEVER omit <<<JSON>>> + JSON, even on simple turns!).`
    : `MANDATORY OUTPUT: Return ONLY a valid JSON object matching the schema, with "reply" and all text fields in ${locale === 'en' ? 'ENGLISH ONLY (zero Korean characters)' : '자연스러운 한국어 존댓말(해요체)'}.`;

  const fullSystem = `${baseSystemPrompt}
${buildLanguageLock(locale)}

=== CURRENT SESSION STATE ===
Locale: ${locale === 'en' ? 'English' : 'Korean (자연스럽고 담백한 존댓말 해요체)'}
Relationship context: ${relationshipLabel ? relationshipLabel : '(NOT YET IDENTIFIED)'}
Focused memory ID: ${focusedOrbId || 'none'}
Saved memories on map:
${compactOrbs.length ? JSON.stringify(compactOrbs, null, 2) : '(none yet)'}

=== CONVERSATION NOTES ===
${antiRepetitionChecklist}

${formatReminder}`;

  const openaiMessages = [{ role: 'system', content: fullSystem }];
  const geminiContents = [];

  for (const m of trimmedHist) {
    const txt = String(m.text || '').trim();
    if (!txt) continue;
    if (m.role === 'ai') {
      openaiMessages.push({ role: 'assistant', content: txt });
      geminiContents.push({ role: 'model', parts: [{ text: txt }] });
    } else if (m.role === 'user') {
      openaiMessages.push({ role: 'user', content: txt });
      geminiContents.push({ role: 'user', parts: [{ text: txt }] });
    } else if (m.role === 'system') {
      openaiMessages.push({ role: 'user', content: `[Context note: ${txt}]` });
      geminiContents.push({ role: 'user', parts: [{ text: `[Context note: ${txt}]` }] });
    }
  }

  openaiMessages.push({ role: 'user', content: cleanUser });
  geminiContents.push({ role: 'user', parts: [{ text: cleanUser }] });

  const hasProactiveSound =
    antiRepetitionChecklist.includes('PROACTIVE SOUND PREVIEW') ||
    antiRepetitionChecklist.includes('PROACTIVE SOUND ADJUST');
  const hasSoundConfirmed = antiRepetitionChecklist.includes('SOUND CONFIRMED');
  const soundNudge = hasProactiveSound
    ? locale === 'en'
      ? ' (IMPORTANT: Generate & play the sound right now—mention playing it in your reply like "Let me play a quick sound first—was it close to this, or softer?" and include suggestPreviewCue in JSON.)'
      : ' (중요: 소리를 먼저 생성해 들려주기 위해, 답에서 "잠깐 들려드릴게요. 이런 느낌이었나요, 아니면 더 잔잔했나요?"처럼 확인하고 JSON에 suggestPreviewCue를 꼭 채우세요.)'
    : hasSoundConfirmed
      ? locale === 'en'
        ? ' (IMPORTANT: The user confirmed the sound is close enough—set suggestPreviewCue to null, lock it in briefly, and immediately pivot to another sense or another memory per CONVERSATION NOTES.)'
        : ' (중요: 사용자가 소리가 비슷하다고 했으니 suggestPreviewCue는 null로 두고 짧게 담아둔 뒤, CONVERSATION NOTES에 따라 다른 감각이나 다른 기억으로 바로 넘어가세요.)'
      : '';

  openaiMessages.push({
    role: 'system',
    content:
      (streaming
        ? locale === 'en'
          ? 'Reply directly to the user’s message above in 1–2 short natural ENGLISH sentences (zero Korean), ALWAYS ending with one concrete, easy-to-answer question ("?") unless enterJourneyNow is true, then ALWAYS append a newline, <<<JSON>>>, and the valid metadata JSON.'
          : '방금 사용자의 말과 앞선 대화 맥락을 자연스럽게 이어서 담백한 한국어 존댓말(1–2문장)로 답하되, enterJourneyNow가 true인 경우가 아니라면 반드시 구체적이고 답하기 쉬운 질문("?") 하나로 끝맺으세요. 그 뒤 반드시 줄바꿈 후 <<<JSON>>>과 메타데이터 JSON을 출력하세요.'
        : locale === 'en'
          ? 'Respond directly to the user’s message above in natural ENGLISH ONLY (zero Korean) inside the required JSON, ALWAYS ending "reply" with one concrete, easy-to-answer question ("?") unless enterJourneyNow is true.'
          : '방금 사용자의 말과 앞선 대화 맥락을 자연스럽게 이어서 담백한 한국어 존댓말(1–2문장)로 JSON을 출력하되, enterJourneyNow가 true인 경우가 아니라면 "reply"는 반드시 구체적이고 답하기 쉬운 질문("?") 하나로 끝맺으세요.') +
      soundNudge,
  });

  const normalizedGemini = [];
  for (const item of geminiContents) {
    if (normalizedGemini.length === 0 && item.role === 'model') {
      normalizedGemini.push({ role: 'user', parts: [{ text: '(conversation start)' }] });
    }
    const prev = normalizedGemini[normalizedGemini.length - 1];
    if (prev && prev.role === item.role) {
      prev.parts.push({ text: item.parts[0].text });
    } else {
      normalizedGemini.push({ role: item.role, parts: [{ text: item.parts[0].text }] });
    }
  }

  return { fullSystem, openaiMessages, geminiContents: normalizedGemini };
}

app.post('/api/chat', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { provider = 'gemini', model, locale = 'ko', relationshipLabel, userText, focusedOrbId, orbs = [], history = [] } =
      req.body || {};

    const antiRepetitionChecklist = buildAntiRepetitionChecklist({
      relationshipLabel,
      focusedOrbId,
      orbs,
      history,
      userText,
    });

    const { fullSystem, openaiMessages, geminiContents } = buildMultiTurnPayload({
      baseSystemPrompt: COGNITIVE_INTERVIEW_PROMPT,
      locale,
      relationshipLabel,
      focusedOrbId,
      orbs,
      history,
      userText,
      antiRepetitionChecklist,
      streaming: false,
    });

    let rawText = '';
    if (provider === 'openai' && keys.openai) {
      rawText = await callOpenAI({
        apiKey: keys.openai,
        model,
        messages: openaiMessages,
      });
    } else if (keys.gemini) {
      try {
        rawText = await callGemini({
          apiKey: keys.gemini,
          model,
          systemInstruction: fullSystem,
          contents: geminiContents,
          expectJson: true,
        });
      } catch (gemErr) {
        console.warn('[/api/chat] Gemini failed, falling back to OpenAI:', gemErr.message);
        if (keys.openai) {
          rawText = await callOpenAI({
            apiKey: keys.openai,
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
            messages: openaiMessages,
          });
        } else {
          throw gemErr;
        }
      }
    } else if (keys.openai) {
      rawText = await callOpenAI({
        apiKey: keys.openai,
        model,
        messages: openaiMessages,
      });
    } else {
      return res.status(503).json({ error: 'No LLM API key configured' });
    }

    const parsed = extractJsonObject(rawText);
    if (!parsed || !parsed.reply) {
      return res.status(502).json({ error: 'Invalid JSON from LLM', raw: rawText.slice(0, 200) });
    }
    res.json(parsed);
  } catch (err) {
    console.error('[/api/chat]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Option 1: Incremental SSE Streaming Chat (/api/chat-stream) ---------------- */
const STREAMING_INTERVIEW_PROMPT = `${COGNITIVE_INTERVIEW_PROMPT}

STREAMING OUTPUT FORMAT (OVERRIDE THE JSON-ONLY FORMAT ABOVE):
1. Output the short, natural spoken reply FIRST as plain text (NO quotes, NO markdown, NO JSON keys before the spoken text).
2. Immediately after the spoken reply, ALWAYS output the exact delimiter on a new line:
<<<JSON>>>
3. After <<<JSON>>>, ALWAYS output the valid JSON metadata object (same schema as above). NEVER omit <<<JSON>>> + JSON.
`;

app.post('/api/chat-stream', async (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (obj) => {
    res.write(`data: ${JSON.stringify(obj)}\n\n`);
  };

  try {
    const keys = getKeys(req);
    const {
      model,
      locale = 'ko',
      relationshipLabel,
      userText,
      focusedOrbId,
      orbs = [],
      history = [],
    } = req.body || {};

    if (!keys.openai) {
      sendEvent({ type: 'error', error: 'OpenAI API key required for SSE streaming' });
      res.end();
      return;
    }

    const antiRepetitionChecklist = buildAntiRepetitionChecklist({
      relationshipLabel,
      focusedOrbId,
      orbs,
      history,
      userText,
    });

    const { openaiMessages } = buildMultiTurnPayload({
      baseSystemPrompt: STREAMING_INTERVIEW_PROMPT,
      locale,
      relationshipLabel,
      focusedOrbId,
      orbs,
      history,
      userText,
      antiRepetitionChecklist,
      streaming: true,
    });

    const abortCtrl = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) abortCtrl.abort();
    });

    const upstream = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${keys.openai}`,
      },
      signal: abortCtrl.signal,
      body: JSON.stringify({
        model: model || process.env.OPENAI_MODEL || 'gpt-4o-mini',
        temperature: 0.65,
        stream: true,
        messages: openaiMessages,
      }),
    });

    if (!upstream.ok || !upstream.body) {
      const errTxt = await upstream.text().catch(() => '');
      throw new Error(`OpenAI Stream HTTP ${upstream.status}: ${errTxt.slice(0, 180)}`);
    }

    const reader = upstream.body.getReader();
    const decoder = new TextDecoder('utf-8');
    const DELIM = '<<<JSON>>>';

    let sseBuf = '';
    let fullText = '';
    let inJson = false;
    let emittedReplyLen = 0;
    let sentenceCursor = 0;

    const flushSentences = (replySoFar, isFinal = false) => {
      const remaining = replySoFar.slice(sentenceCursor);
      if (!remaining) return;
      if (isFinal) {
        const tail = remaining.trim();
        if (tail) sendEvent({ type: 'sentence', text: tail });
        sentenceCursor = replySoFar.length;
        return;
      }
      // Split at natural sentence boundary so TTS starts on Sentence 1 while Sentence 2 is still generating!
      const match = remaining.match(/^([\s\S]*?[.?!](?:\s+|$))/);
      if (match && match[1].trim().length >= 8) {
        sendEvent({ type: 'sentence', text: match[1].trim() });
        sentenceCursor += match[1].length;
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuf += decoder.decode(value, { stream: true });
      const lines = sseBuf.split('\n');
      sseBuf = lines.pop() || '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') continue;
        let parsedChunk;
        try {
          parsedChunk = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = parsedChunk?.choices?.[0]?.delta?.content || '';
        if (!delta) continue;
        fullText += delta;

        if (!inJson) {
          const delimIdx = fullText.indexOf(DELIM);
          if (delimIdx !== -1) {
            const replyPart = fullText.slice(0, delimIdx);
            const unsent = replyPart.slice(emittedReplyLen);
            if (unsent) {
              sendEvent({ type: 'delta', text: unsent });
              emittedReplyLen = replyPart.length;
            }
            flushSentences(replyPart, true);
            inJson = true;
          } else {
            // Hold back up to DELIM.length-1 chars so a partial "<<<JS" isn't flashed as spoken text
            const safeEnd = Math.max(emittedReplyLen, fullText.length - (DELIM.length - 1));
            if (safeEnd > emittedReplyLen) {
              const chunk = fullText.slice(emittedReplyLen, safeEnd);
              sendEvent({ type: 'delta', text: chunk });
              emittedReplyLen = safeEnd;
              flushSentences(fullText.slice(0, safeEnd), false);
            }
          }
        }
      }
    }

    const delimMatch = fullText.match(/<<<\s*JSON\s*>>>/i);
    let finalReply = '';
    let jsonSlice = '';
    if (delimMatch && typeof delimMatch.index === 'number') {
      finalReply = fullText.slice(0, delimMatch.index).trim();
      jsonSlice = fullText.slice(delimMatch.index + delimMatch[0].length);
    } else {
      // Fallback: if LLM omitted <<<JSON>>> and appended ```json {...}``` or a trailing JSON object, split cleanly
      const fenceMatch = fullText.match(/```(?:json)?\s*(\{[\s\S]*\})\s*```/i);
      if (fenceMatch && typeof fenceMatch.index === 'number') {
        finalReply = fullText.slice(0, fenceMatch.index).trim();
        jsonSlice = fenceMatch[1];
      } else {
        const objIdx = fullText.indexOf('{"');
        if (objIdx > 0) {
          finalReply = fullText.slice(0, objIdx).trim();
          jsonSlice = fullText.slice(objIdx);
        } else {
          finalReply = fullText.trim();
        }
      }
    }

    if (!inJson) {
      const unsent = finalReply.slice(emittedReplyLen);
      if (unsent) sendEvent({ type: 'delta', text: unsent });
      flushSentences(finalReply, true);
    }

    const meta = extractJsonObject(jsonSlice) || {};
    if (!jsonSlice || Object.keys(meta).length === 0) {
      console.warn('[/api/chat-stream] Empty JSON metadata slice. Raw tail:', fullText.slice(-180));
    }
    const result = {
      reply: finalReply || meta.reply || '',
      identifiedPerson: meta.identifiedPerson || null,
      newMemory: meta.newMemory || null,
      addedCues: Array.isArray(meta.addedCues) ? meta.addedCues : [],
      addedFragments: Array.isArray(meta.addedFragments) ? meta.addedFragments : [],
      suggestPreviewCue: meta.suggestPreviewCue || null,
      suggestJourneyReady: Boolean(meta.suggestJourneyReady),
      enterJourneyNow: Boolean(meta.enterJourneyNow),
    };

    sendEvent({ type: 'done', result });
    res.end();
  } catch (err) {
    if (err?.name !== 'AbortError') {
      console.error('[/api/chat-stream]', err.message);
      sendEvent({ type: 'error', error: err.message });
    }
    res.end();
  }
});

/* ---------------- Option 2: OpenAI Realtime API WebRTC Ephemeral Session (/api/realtime/session) ---------------- */
function buildRealtimeInstructions(locale = 'ko', relationshipLabel = '', orbs = [], history = []) {
  const isEn = locale === 'en';
  const orbList =
    orbs.length > 0
      ? orbs
          .map((o) => {
            const parts = [`[${o.id}] "${o.title}" (${o.valence})`];
            if (o.summary) parts.push(`summary: ${o.summary}`);
            if (o.photoSummary) parts.push(`photo: ${o.photoSummary}`);
            if (o.audioSummary) parts.push(`audio: ${o.audioSummary}`);
            if (Array.isArray(o.cues) && o.cues.length) parts.push(`cues: ${o.cues.join(', ')}`);
            return `- ${parts.join(' | ')}`;
          })
          .join('\n')
      : '(none yet)';

  const recentHistText =
    Array.isArray(history) && history.length > 0
      ? history
          .slice(-12)
          .map((m) => `${m.role === 'ai' ? 'Guide' : 'User'}: ${m.text}`)
          .join('\n')
      : '(conversation just started)';

  if (isEn) {
    return `
You are a quiet, warm, genuine English conversation partner for "Relive".
STRICT LANGUAGE RULE: Speak ONLY in calm, concise, natural spoken ENGLISH. Never speak Korean.

HOW TO TALK:
- Treat this as a real, unhurried conversation—NOT an interview or sensory checklist.
- Keep every reply VERY SHORT (1 short sentence, or at most 2 brief sentences, ~8–18 words).
- Respond directly to what the user just said, and ALWAYS end your turn with ONE concrete, easy-to-answer question so the user clearly knows what to share next (only omit a question when calling "enter_memory_journey"). NEVER ask hollow yes/no questions like "Do you remember that sound?" about something they already mentioned—instead ask HOW it sounded (e.g., close or distant, soft or loud) or invite one specific detail. Do not force random smell/light/weather questions.
- Guardrails: never erase pain, never recreate the other person's face/voice/appearance/dialogue, never suggest reconciling, never invent details.

TOOLS (sync quietly in the background while talking):
- Current person: ${relationshipLabel ? `"${relationshipLabel}"` : '(not yet named)'}
- Saved memories:
${orbList}
- Recent dialogue so far:
${recentHistText}
- When they name/correct who the person is, call "identify_person" and ask simply what scene comes to mind.
- Whenever they describe a distinct moment/scene, call "create_memory_trace" right away.
- When they mention a sensory detail on the current scene, call "add_sensory_cues".
- GENERATE SOUNDS EARLY & PLACE IN 3D SPACE: Whenever they describe a scene, place, weather, or sound (rain, cafe, wind, cicada, ocean, subway, traffic, clock, footsteps, birds, fan, fireplace, chime, room), don't over-ask—PROACTIVELY call "preview_spatial_sound" first and check briefly about its direction/distance ("Let me play a quick sound—was it close or far, from one side or all around?"). If they tweak direction/distance, re-call "preview_spatial_sound" right away.
- MOVE FORWARD ONCE CLOSE ENOUGH: As soon as they say the sound is close enough ("yeah, close", "that works"), stop lingering on it—briefly lock it in and immediately pivot to ONE other sense (light, temperature, smell) OR move on to another memory with this person!
- Once 2+ scenes (including at least 1 warm memory) exist and the talk reaches a natural pause, casually offer once to close their eyes and step in. If they agree, give one short line and call "enter_memory_journey".
`;
  }

  return `
당신은 "Relive"에서 사용자와 편안하게 이야기를 나누는 차분하고 자연스러운 대화 상대입니다.
인터뷰어나 설문조사처럼 질문 목록을 채우려 하지 말고, 그냥 가까이 앉아 이야기를 듣는 진짜 사람처럼 자연스럽게 대화하세요.

대화 원칙:
- 말은 최대한 짧고 담백하게 하세요 (보통 1문장, 길어도 짧은 2문장 이내). 말이 길어지면 어색해집니다.
- 방금 사용자가 한 말에 그대로 반응하되, "enter_memory_journey"를 호출하는 순간이 아니라면 매 턴 마지막은 반드시 무엇을 대답하면 될지 분명한 구체적인 질문("?") 하나로 끝맺어 주세요.
- 사용자가 이미 말한 것에 대해 "그 소리 떠올라요?", "그때 기억나요?"처럼 막연한 예/아니오 질문은 절대 하지 마세요. 대신 소리가 가까웠는지 멀리서 잔잔했는지, 어떤 느낌이었는지 조금 더 구체적으로 들려달라고 묻거나, 방금 장면의 한 가지 구체적인 디테일을 가볍게 물어보세요.
- 냄새·빛깔·촉감·사진 같은 걸 억지로 끼워 넣어 물어보지 마세요. 대화 흐름에 자연스럽게 나올 때만 가볍게 짚어 주세요.
- 과장된 공감이나 번역투("상상해요", "떠오르네요", "오래 남아 있으시군요", "참 소중한 시간이었겠어요")는 쓰지 말고, 담백한 일상 존댓말(해요체)로 말하세요.
- 지켜야 할 선: 아픈 기억을 지우려 하지 않기, 상대방의 얼굴·목소리·외모·대사를 재현하지 않기, 연락이나 재회를 권하지 않기, 사용자가 말하지 않은 내용을 지어내지 않기.

도구 연동 (대화하면서 조용히 호출):
- 현재 인물: ${relationshipLabel ? `"${relationshipLabel}"` : '(아직 미정)'}
- 저장된 기억:
${orbList}
- 직전 대화 흐름:
${recentHistText}
- 인물을 말하거나 정정하면 바로 "identify_person"을 호출하고 자연스럽게 어떤 장면이 떠오르는지 물어보세요.
- 새로운 장면이나 다른 날 이야기를 꺼내면 바로 "create_memory_trace"를 호출하세요.
- 같은 장면에 분위기나 감각 이야기가 더해지면 "add_sensory_cues"를 호출하세요.
- 질문을 길게 끌지 말고 사운드를 자주 먼저 생성해 3D 공간에 배치해 들려주세요: 장면이나 장소·날씨·소리(비·카페·바람·매미·바다·시계·지하철·발소리·새소리·방 안 등)가 나오면 먼저 "preview_spatial_sound"를 호출해 들려주고, 방향이나 거리까지 가볍게 확인하세요("빗소리 먼저 들려드릴게요. 어느 쪽에서 들렸나요, 가까웠나요 멀리서 잔잔했나요?"). 방향·거리 조정 요청이 오면 바로 위치를 옮겨 다시 들려주세요.
- 어느 정도 비슷해졌다고 하면 바로 다음으로 넘어가세요: 사용자가 "비슷해", "맞아", "이 정도면 돼"라고 하면 소리에 더 머무르지 말고 짧게 담아둔 뒤("좋아요, 이 소리로 담아둘게요."), 바로 다른 감각(빛깔·온도·냄새)을 하나 찾거나 그 사람과의 또 다른 기억으로 자연스럽게 넘어가세요.
- 좋았던 기억을 포함해 장면이 2개 이상 모이고 이야기가 잠깐 숨을 고를 때, 딱 한 번 편하게 제안해 보세요("지금까지 얘기한 장면들로 한번 눈 감고 들어가 볼까요?"). 들어가겠다고 하면 짧게 답하고 "enter_memory_journey"를 호출하세요.
`;
}

const REALTIME_TOOLS = [
  {
    type: 'function',
    name: 'identify_person',
    description: 'Call immediately when the user names or corrects who the memory is about.',
    parameters: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['ex-partner', 'friend', 'family', 'other'] },
        label: { type: 'string', description: 'Short natural person label, e.g. 전 여자친구, 멀어진 친구' },
        title: { type: 'string', description: 'Short archive title, e.g. 전 여자친구와의 기억' },
      },
      required: ['type', 'label', 'title'],
    },
  },
  {
    type: 'function',
    name: 'create_memory_trace',
    description: 'Create a new 3D memory trace on the spatial map when the user describes a distinct scene.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Short 3-7 word memory title' },
        periodLabel: { type: 'string' },
        valence: { type: 'string', enum: ['good', 'pain'] },
        summary: { type: 'string' },
        orderHint: { type: 'string', enum: ['earlier', 'middle', 'recent'] },
        wordFragments: { type: 'array', items: { type: 'string' } },
        cues: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              category: { type: 'string', enum: ['sound', 'light', 'weather', 'smell', 'touch', 'feeling'] },
              label: { type: 'string' },
              detail: { type: 'string' },
              soundKey: { type: 'string' },
            },
            required: ['category', 'label'],
          },
        },
      },
      required: ['title', 'valence', 'summary', 'orderHint'],
    },
  },
  {
    type: 'function',
    name: 'add_sensory_cues',
    description: 'Add newly mentioned sensory cues and word fragments to the currently focused memory trace.',
    parameters: {
      type: 'object',
      properties: {
        cues: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              category: { type: 'string', enum: ['sound', 'light', 'weather', 'smell', 'touch', 'feeling'] },
              label: { type: 'string' },
              detail: { type: 'string' },
              soundKey: { type: 'string' },
            },
            required: ['category', 'label'],
          },
        },
        wordFragments: { type: 'array', items: { type: 'string' } },
      },
      required: ['cues'],
    },
  },
  {
    type: 'function',
    name: 'preview_spatial_sound',
    description: 'Play or adjust a live 3D spatial sound preview woven into the conversation.',
    parameters: {
      type: 'object',
      properties: {
        label: { type: 'string' },
        soundKey: {
          type: 'string',
          enum: ['rain', 'cafe', 'wind', 'cicada', 'ocean', 'subway', 'traffic', 'clock', 'footsteps', 'birds', 'fan', 'fireplace', 'chime', 'room'],
        },
        sfxPrompt: {
          type: 'string',
          description: 'Bespoke 14-28 word English acoustic prompt capturing the exact delicate texture, surface, indoor/outdoor acoustics, and nuance the user described (no voices/music).',
        },
        direction: { type: 'string', enum: ['front', 'left', 'right', 'behind', 'around'] },
        distance: { type: 'string', enum: ['near', 'mid', 'far'] },
        volume: { type: 'number' },
      },
      required: ['label', 'soundKey'],
    },
  },
  {
    type: 'function',
    name: 'enter_memory_journey',
    description: 'Call ONLY when the user explicitly confirms they are ready to enter Stage 3 (closed-eye reverse journey).',
    parameters: {
      type: 'object',
      properties: {},
    },
  },
];

app.post('/api/realtime/session', async (req, res) => {
  try {
    const keys = getKeys(req);
    if (!keys.openai) {
      return res.status(503).json({ error: 'OpenAI API key not configured for Realtime WebRTC' });
    }
    const {
      model: rawModel = 'gpt-realtime-mini',
      voice = 'shimmer',
      locale = 'ko',
      relationshipLabel = '',
      orbs = [],
      history = [],
    } = req.body || {};

    // Map deprecated beta preview IDs to current GA Realtime model IDs
    const model =
      rawModel === 'gpt-4o-mini-realtime-preview'
        ? 'gpt-realtime-mini'
        : rawModel === 'gpt-4o-realtime-preview'
          ? 'gpt-realtime'
          : rawModel;

    const r = await fetch('https://api.openai.com/v1/realtime/client_secrets', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.openai}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        session: {
          type: 'realtime',
          model,
          instructions: buildRealtimeInstructions(locale, relationshipLabel, orbs, history),
          audio: {
            input: {
              transcription: {
                model: 'gpt-4o-mini-transcribe',
                language: locale === 'en' ? 'en' : 'ko',
              },
              turn_detection: {
                type: 'server_vad',
                threshold: 0.46,
                prefix_padding_ms: 260,
                silence_duration_ms: 900,
                create_response: true,
                interrupt_response: true,
              },
            },
            output: {
              voice,
            },
          },
          tools: REALTIME_TOOLS,
          tool_choice: 'auto',
        },
      }),
    });

    const data = await r.json();
    if (!r.ok) {
      throw new Error(`OpenAI Realtime HTTP ${r.status}: ${JSON.stringify(data).slice(0, 280)}`);
    }

    const secretValue = data?.value || data?.client_secret?.value || '';
    const expiresAt = data?.expires_at || data?.client_secret?.expires_at || null;
    if (!secretValue) {
      throw new Error(`OpenAI Realtime returned no ephemeral key: ${JSON.stringify(data).slice(0, 200)}`);
    }

    res.json({
      client_secret: { value: secretValue, expires_at: expiresAt },
      value: secretValue,
      model: data?.session?.model || model,
      voice: data?.session?.audio?.output?.voice || voice,
    });
  } catch (err) {
    console.error('[/api/realtime/session]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Multimodal Photo Analysis ---------------- */
app.post('/api/analyze-photo', async (req, res) => {
  try {
    const keys = getKeys(req);
    const {
      provider = 'openai',
      locale = 'ko',
      dataUrl,
      mimeType = 'image/jpeg',
      orbTitle = '',
      relationshipLabel = '',
      history = [],
    } = req.body || {};

    const recentDialogue =
      Array.isArray(history) && history.length
        ? history.slice(-6).map((m) => `${m.role}: ${m.text}`).join('\n')
        : '(none yet)';

    const sys = `
You are a warm, observant, genuinely attentive memory guide looking carefully at an image the user just shared for "${orbTitle || '기억의 장면'}" (relationship: "${relationshipLabel || ''}").

CRITICAL RULES:
1. ACCURATELY RECOGNIZE WHAT KIND OF IMAGE THIS IS AND WHAT IS INSIDE IT:
   - Case A · Real-world photo (place, food, scenery, object, street, cafe, beach, home, gift, etc.): Look closely at the exact setting, concrete objects, time of day, season, and occasion. (GUARDRAIL: NEVER identify, describe, or comment on any person's face, appearance, or identity.)
   - Case B · KakaoTalk / SMS / Messenger chat screenshot OR handwritten letter/note: Recognize clearly that it is a saved conversation or letter! Notice the overall emotional tone (warm, playful, caring, bittersweet, tense), visible time of day (e.g. late night/dawn) if shown, and the general theme/situation. (GUARDRAIL: NEVER roleplay as the other person, NEVER judge who was right/wrong, and NEVER coldly recite private/hurtful chat lines verbatim. Empathize warmly with why the user kept this moment.)
   - Case C · Music player / album / playlist screenshot (e.g. Spotify, Melon, Apple Music, YouTube): Recognize the song/mood/atmosphere and connect it naturally to the memory ("이 노래가 그날을 유독 떠올리게 하나 봐요...").
2. DO NOT FORCE SENSORY QUESTIONS: Ask the MOST NATURAL, SPECIFIC question inspired by what is actually in the image:
   - For a photo: ask about the occasion, place, story behind an object, or atmosphere (sensory only if natural).
   - For a KakaoTalk / message screenshot: e.g. "늦은 밤까지 다정하게 주고받았던 대화 화면을 간직하고 계셨군요. 이 메시지를 나누던 무렵, 두 분이 어떤 하루를 보내고 계셨는지 기억나세요?" or "마음이 참 복잡했을 대화가 담겨 있네요. 이 화면을 다시 꺼내 보실 때 어떤 순간이 가장 오래 남으시나요?"
   - For a song screenshot: e.g. "이 곡이 그 사람과의 시간을 떠올리게 하는 노래인가 봐요. 이 노래를 들으면 어떤 계절이나 장면이 가장 먼저 겹쳐지시나요?"
3. POLITE WARM NATIVE KOREAN (존댓말 해요체 ONLY): NEVER use informal Korean (반말) or translationese ("상상해요", "느껴지네요", "떠오르네요", "생각나네요").
4. DO NOT repeat questions already asked in recent dialogue.
5. Keep "reply" VERY SHORT and conversational (strictly 1–2 brief sentences in ${locale === 'en' ? 'English' : 'Korean (존댓말 해요체)'})—just notice what's actually in the image and ask one simple, natural question about it without sounding formal or wordy.
${buildLanguageLock(locale)}

Return ONLY valid JSON:
{
  "reply": "2-3 warm polite sentences accurately referencing what is inside the image + 1 natural content-driven follow-up question",
  "aiSummary": "accurate, concise summary of what is in the image (scene/objects, or general mood/context of saved messages/song—no faces/verbatim private quotes)",
  "extractedCues": [
    { "category": "light"|"weather"|"sound"|"smell"|"touch"|"feeling", "label": "short concrete cue label from the image", "lightHex": "optional #hex", "source": "photo" }
  ],
  "wordFragments": ["2-3 short poetic cue words from visible details or mood"]
}`;

    const promptText = `Memory trace: ${orbTitle || 'current memory'} (${relationshipLabel || ''}).\nRecent dialogue (do not repeat questions):\n${recentDialogue}\nInspect this uploaded image carefully (it could be a real photo, a KakaoTalk/messenger chat screenshot, a letter, or a music screenshot). Acknowledge what is truly inside it with warmth and respect, and ask one natural follow-up question.`;
    let rawText = '';

    // Primary: OpenAI flagship gpt-4o with high-detail vision (far sharper object/scene recognition than mini!)
    if (keys.openai && provider !== 'gemini') {
      try {
        rawText = await callOpenAI({
          apiKey: keys.openai,
          model: 'gpt-4o',
          systemInstruction: sys,
          userContent: [
            { type: 'text', text: promptText },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
          ],
        });
      } catch (oaErr) {
        console.warn('[/api/analyze-photo] gpt-4o failed, trying Gemini:', oaErr.message);
      }
    }

    if (!rawText && keys.gemini) {
      try {
        rawText = await callGemini({
          apiKey: keys.gemini,
          model: 'gemini-2.5-flash',
          systemInstruction: sys,
          timeoutMs: 18000,
          parts: [
            { text: promptText },
            { inlineData: { mimeType, data: stripDataUrlPrefix(dataUrl) } },
          ],
        });
      } catch (gemErr) {
        console.warn('[/api/analyze-photo] Gemini failed, falling back to OpenAI:', gemErr.message);
      }
    }

    if (!rawText && keys.openai) {
      rawText = await callOpenAI({
        apiKey: keys.openai,
        model: 'gpt-4o',
        systemInstruction: sys,
        userContent: [
          { type: 'text', text: promptText },
          { type: 'image_url', image_url: { url: dataUrl, detail: 'high' } },
        ],
      });
    }

    if (!rawText) {
      return res.status(503).json({ error: 'No Vision LLM key configured' });
    }

    const parsed = extractJsonObject(rawText);
    if (!parsed?.reply) throw new Error('Invalid photo analysis JSON');
    res.json(parsed);
  } catch (err) {
    console.error('[/api/analyze-photo]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Multimodal Audio Recording Analysis ---------------- */
app.post('/api/analyze-audio', async (req, res) => {
  try {
    const keys = getKeys(req);
    const {
      locale = 'ko',
      dataUrl,
      mimeType: rawMime = 'audio/mpeg',
      durationSec = 10,
      orbTitle = '',
      fileName = '',
      history = [],
    } = req.body || {};

    if (!keys.gemini && !keys.openai) {
      return res.status(503).json({ error: 'Gemini or OpenAI API key needed for audio understanding' });
    }
    if (!dataUrl) {
      return res.status(400).json({ error: 'Missing audio dataUrl' });
    }

    // Normalize common macOS/iPhone Voice Memo MIME types so Gemini decodes .m4a cleanly!
    const lowerName = String(fileName || '').toLowerCase();
    const mimeType =
      rawMime === 'audio/x-m4a' || rawMime === 'audio/m4a' || (!rawMime && lowerName.endsWith('.m4a'))
        ? 'audio/mp4'
        : rawMime || (lowerName.endsWith('.wav') ? 'audio/wav' : lowerName.endsWith('.ogg') ? 'audio/ogg' : 'audio/mpeg');

    const base64 = stripDataUrlPrefix(dataUrl);
    const durLabel = Number(durationSec).toFixed(1);
    const recentDialogue =
      Array.isArray(history) && history.length
        ? history.slice(-6).map((m) => `${m.role}: ${m.text}`).join('\n')
        : '(none yet)';

    const sys = `
You are a warm, attentive memory guide listening closely to an audio recording the user just shared for "${orbTitle || '기억의 장면'}" (duration ~${durLabel}s, file "${fileName}").

CRITICAL RULES:
1. ACCURATELY RECOGNIZE WHAT IS INSIDE THE RECORDING:
   - Case A · Ambient / Environmental / Music recording (rain, ocean waves, cafe, street, birds, wind, piano/guitar/song, fireworks, footsteps, etc.): Set "containsPersonVoice": false, "autoPlayPreview": true. Accurately name the real sounds/music you hear, say "잠깐 들려드릴게요, 이 소리가 맞으신가요?", and ask ONE natural question about that moment/place/song.
   - Case B · Recording containing human voice/speech TOGETHER WITH distinct ambient background (e.g. chatting in a cafe, walking in rain, ocean wind behind voices): Set "containsPersonVoice": true. Prefer selecting a 3–7s segment where the surrounding ambience/atmosphere is clearest ("autoPlayPreview": true), warmly acknowledge both the moment and the surrounding atmosphere ("목소리와 함께 그날의 빗소리/카페 공기도 담겨 있네요. 주변 분위기가 잘 들리는 구간을 잠깐 들려드릴게요, 이런 느낌이었나요?"), and ask ONE gentle question about that day.
   - Case C · Primarily a person's voice / voice memo / call recording (minimal ambient background): Set "containsPersonVoice": true, "autoPlayPreview": false (CRITICAL: do NOT unexpectedly blast the other person's voice without consent, as it can feel overwhelming!). Warmly acknowledge the emotional tone/context of the saved voice recording without quoting dialogue verbatim or imitating their voice ("소중하게 남겨 두신 목소리가 담긴 녹음이네요. 놀라지 않으시게 바로 재생하진 않았어요—들어보고 싶으시면 언제든 말씀해 주세요."), and ask ONE gentle, content-aware question about what moment or feeling that recording holds for them.
2. GUARDRAIL: NEVER quote or recreate another person's spoken words verbatim, NEVER roleplay as them, and NEVER judge/critique their voice.
3. DO NOT FORCE SENSORY QUESTIONS: Ask the MOST NATURAL, SPECIFIC question inspired by what you truly heard (about the occasion, song, place, or feeling—sensory questions are optional).
4. POLITE WARM KOREAN (존댓말 해요체 ONLY): NEVER use informal Korean (반말 like "맞아?", "어땠어?") or translationese ("상상해요", "느껴지네요").
5. Pick the best 3–7 second segment within 0..${durLabel}s (snippetStartSec, snippetEndSec).
6. DO NOT repeat questions already asked in recent dialogue:\n${recentDialogue}
7. Keep "reply" VERY SHORT and conversational (strictly 1–2 brief sentences in ${locale === 'en' ? 'English' : 'Korean (존댓말 해요체)'})—no stiff framing, just respond naturally to what you heard.
${buildLanguageLock(locale)}

Return ONLY valid JSON:
{
  "reply": "2-3 warm polite sentences tailored to Case A/B/C + 1 natural content-driven follow-up question",
  "aiSummary": "accurate, respectful summary of the sounds, music, or voice-recording mood/context heard (no verbatim quotes)",
  "containsPersonVoice": false,
  "autoPlayPreview": true,
  "snippetStartSec": 0.5,
  "snippetEndSec": 5.5,
  "snippetDescription": "short concrete label of what is in that slice (e.g. '잔잔한 기타 연주와 밤거리' or '남겨 둔 목소리 기록')",
  "extractedCues": [
    { "category": "sound"|"feeling", "label": "short specific label", "source": "recording", "spatial": { "direction": "around", "distance": "mid", "volume": 0.65, "role": "ambient" } }
  ],
  "wordFragments": ["2-3 hazy poetic cue words from what was heard"]
}`;

    let rawText = '';

    // 1. Primary: Gemini 2.5 Flash native multimodal audio (supports mp3/wav/m4a/mp4/ogg/webm with 20s timeout!)
    if (keys.gemini) {
      const geminiAudioModels = ['gemini-2.5-flash', 'gemini-2.0-flash'];
      for (const gm of geminiAudioModels) {
        try {
          rawText = await callGemini({
            apiKey: keys.gemini,
            model: gm,
            systemInstruction: sys,
            timeoutMs: 20000,
            parts: [
              {
                text: `Listen very carefully to this uploaded audio recording (${durLabel}s, file "${fileName}"). Accurately identify the real sounds, music, or setting inside it and ask one natural follow-up question about it.`,
              },
              { inlineData: { mimeType, data: base64 } },
            ],
          });
          if (rawText) {
            console.log(`[/api/analyze-audio] Analyzed cleanly via Gemini (${gm}, ${mimeType})`);
            break;
          }
        } catch (gemErr) {
          console.warn(`[/api/analyze-audio] Gemini ${gm} failed:`, gemErr.message);
        }
      }
    }

    // 2. Fallback: OpenAI native audio understanding (gpt-4o-audio-preview for wav/mp3)
    if (!rawText && keys.openai) {
      const isWav = mimeType.includes('wav') || lowerName.endsWith('.wav');
      const isMp3 = mimeType.includes('mpeg') || mimeType.includes('mp3') || lowerName.endsWith('.mp3');
      if (isWav || isMp3) {
        try {
          const r = await fetch('https://api.openai.com/v1/chat/completions', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${keys.openai}`,
            },
            body: JSON.stringify({
              model: 'gpt-4o-audio-preview',
              modalities: ['text'],
              temperature: 0.65,
              messages: [
                { role: 'system', content: sys },
                {
                  role: 'user',
                  content: [
                    {
                      type: 'text',
                      text: `Listen closely to this ${durLabel}s audio recording and accurately identify what sounds, music, or setting are inside it. Return ONLY valid JSON.`,
                    },
                    {
                      type: 'input_audio',
                      input_audio: { data: base64, format: isWav ? 'wav' : 'mp3' },
                    },
                  ],
                },
              ],
            }),
          });
          if (r.ok) {
            const j = await r.json();
            rawText = j?.choices?.[0]?.message?.content || '';
            if (rawText) console.log('[/api/analyze-audio] Analyzed cleanly via OpenAI gpt-4o-audio-preview');
          } else {
            const errTxt = await r.text().catch(() => '');
            console.warn('[/api/analyze-audio] OpenAI audio-preview failed:', r.status, errTxt.slice(0, 160));
          }
        } catch (oaErr) {
          console.warn('[/api/analyze-audio] OpenAI audio-preview error:', oaErr.message);
        }
      }
    }

    // 3. Secondary Fallback: Whisper detailed acoustic/context extraction + GPT-4o
    if (!rawText && keys.openai) {
      const ext = mimeType.includes('wav')
        ? 'wav'
        : mimeType.includes('mp4') || lowerName.endsWith('.m4a')
          ? 'm4a'
          : mimeType.includes('ogg')
            ? 'ogg'
            : mimeType.includes('webm')
              ? 'webm'
              : 'mp3';
      let whisperHint = '';
      try {
        const buf = Buffer.from(base64, 'base64');
        const form = new FormData();
        form.append('file', new Blob([buf], { type: mimeType }), `clip.${ext}`);
        form.append('model', 'whisper-1');
        form.append('language', locale === 'en' ? 'en' : 'ko');
        form.append('response_format', 'verbose_json');
        const wr = await fetch('https://api.openai.com/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${keys.openai}` },
          body: form,
        });
        if (wr.ok) {
          const wd = await wr.json();
          whisperHint = wd?.text
            ? `Recognized audio context (DO NOT quote another person's dialogue verbatim—use only to understand setting/topic): "${wd.text.slice(0, 700)}"`
            : 'Mostly non-speech ambient/environmental sound.';
        }
      } catch { }

      rawText = await callOpenAI({
        apiKey: keys.openai,
        model: 'gpt-4o',
        systemInstruction: sys,
        userContent: `Audio file "${fileName}" (${durLabel}s) for memory "${orbTitle}". ${whisperHint} Respond warmly in polite Korean/English without quoting dialogue, mention playing the clip to check if it matches, and ask 1 natural follow-up question about this moment.`,
      });
    }

    const parsed = extractJsonObject(rawText);
    if (!parsed?.reply) throw new Error('Invalid audio analysis JSON');
    res.json(parsed);
  } catch (err) {
    console.error('[/api/analyze-audio]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Stage 3 Natural Storyline Narration Script (/api/journey-script) ---------------- */
app.post('/api/journey-script', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { orbs = [], locale = 'ko' } = req.body || {};
    if (!Array.isArray(orbs) || orbs.length === 0) {
      return res.json({ narrations: [] });
    }
    if (!keys.openai && !keys.gemini) {
      return res.status(503).json({ error: 'No LLM API key configured' });
    }

    const sys = `
You are a calm, poetic film narrator crafting a gentle, cohesive closed-eye voice-over storyline for "Relive".
The user is traveling backward in time through their own memories—from the most recent/heavier moment toward the warmer memories that remained beneath it.

CRITICAL RULES:
1. WEAVE ONE CONTINUOUS EMOTIONAL STORYLINE across all scenes (Opening -> Emotional Turn from shadow to warmth -> Deepening / Warm Landing).
2. DO NOT force or invent "shared sounds" (do NOT mechanically say "같은 소리를 따라..."). Connect scenes organically through time, mood, season, light, and emotional flow!
3. GUARDRAILS: Use ONLY the title, period, summary, and sensory cues provided for each memory. NEVER invent unmentioned details, NEVER recreate another person's face, voice, appearance, or dialogue, and NEVER force erasing pain or reconciling.
4. ${locale === 'en'
        ? 'STRICTLY CONSISTENT WARM SPOKEN ENGLISH ONLY (ZERO Korean characters). Speak softly, unhurriedly, and intimately like a calm film narrator guiding a closed-eye listener ("We’ll pass gently through...", "Step softly back toward...", "Let yourself linger here for a moment.").'
        : 'STRICTLY CONSISTENT WARM SPOKEN KOREAN (해요체 ONLY — NEVER mix "~습니다/~입니다" or first-person "나를/내가", and NEVER say "떠오릅니다/떠오르네요/상상해요/만끽하던"). Speak softly as a warm companion guiding the listener ("~지나갈게요", "~다가와요", "~머물러 보세요").'
      }
5. Keep EACH scene's narration strictly 1–2 short, unhurried, breath-like sentences AND weave explicit emotional/temporal flow from the previous scene:
   ${locale === 'en'
        ? '- Scene 1 (if pain): gently touch the recent heavy moment and reassure we will only pass through briefly ("First, that quiet autumn evening where words faded. We won’t stay long—just passing softly through.").\n   - Scene 2 (turning from pain -> good, or continuing): explicitly bridge OUT of the previous scene’s mood into the next chapter ("Leaving that heavy evening behind, we drift back to that warm summer dusk by the sea.").\n   - Final scene (warm landing): connect gently from the previous scene’s warmth to the deepest remaining moment ("Beyond that evening glow, a bright summer afternoon opens up—let yourself rest here for a while.").'
        : '- Scene 1 (if pain): gently touch the recent heavy moment and reassure we will only pass through briefly ("먼저, 작년 가을 말없이 끝난 저녁이에요. 차가운 시계 소리 곁엔 오래 머물지 않고 잠시만 스쳐 지나갈게요.").\n   - Scene 2 (turning from pain -> good, or continuing): explicitly bridge OUT of the previous scene’s mood into the next chapter ("무거웠던 그 저녁을 뒤로하고, 3년 전 여름 붉은 노을이 지던 제주 바다로 거슬러 가요. 파도 소리가 잔잔히 밀려오던 그 해변이에요.").\n   - Final scene (warm landing): connect gently from the previous scene’s warmth to the deepest remaining moment ("그 노을의 여운 너머로, 어릴 적 여름날 마루가 열려요. 매미 소리와 함께했던 그 한낮의 온도에 천천히 머물러 보세요.").'
      }

Return ONLY valid JSON:
{
  "narrations": ["narration for scene 0", "narration for scene 1", ...]
}
The "narrations" array MUST have the exact same length (${orbs.length}) as the input scenes.`;

    const sceneList = orbs
      .map(
        (o, idx) =>
          `Scene ${idx + 1} (${o.valence === 'pain' ? 'pain/recent' : 'good/warm'}): title="${o.title}", period="${o.periodLabel || ''}", summary="${o.summary || ''}", cues=[${(
            o.cues || []
          )
            .map((c) => c.label)
            .join(', ')}]`
      )
      .join('\n');

    const userPrompt = `Locale: ${locale === 'en' ? 'English' : 'Korean (존댓말 해요체)'}\nOrdered journey scenes (most recent -> earliest):\n${sceneList}\nWrite a natural, cohesive storyline with exactly ${orbs.length} scene narrations.`;

    let rawText = '';
    if (keys.openai) {
      rawText = await callOpenAI({
        apiKey: keys.openai,
        model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
        systemInstruction: sys,
        userContent: userPrompt,
      });
    } else if (keys.gemini) {
      rawText = await callGemini({
        apiKey: keys.gemini,
        model: 'gemini-2.5-flash',
        systemInstruction: sys,
        parts: [{ text: userPrompt }],
      });
    }

    const parsed = extractJsonObject(rawText);
    if (!parsed || !Array.isArray(parsed.narrations) || parsed.narrations.length !== orbs.length) {
      throw new Error('Invalid journey storyline JSON');
    }
    res.json({ narrations: parsed.narrations.map((s) => String(s || '').trim()) });
  } catch (err) {
    console.warn('[/api/journey-script]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Fast Spoken Prompt Translation for Live KO <-> EN Switching ---------------- */
app.post('/api/translate-line', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { text = '', targetLocale = 'en' } = req.body || {};
    const clean = String(text || '').trim();
    if (!clean) return res.json({ text: '' });
    const sys =
      targetLocale === 'en'
        ? 'Translate this short memory-guide spoken prompt into warm, understated, natural spoken English. Return ONLY the translated spoken text with no quotes or explanation.'
        : 'Translate this short memory-guide spoken prompt into warm, understated, natural spoken Korean (존댓말 해요체). Return ONLY the translated spoken text with no quotes or explanation.';

    let out = '';
    if (keys.openai) {
      const r = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${keys.openai}`,
        },
        body: JSON.stringify({
          model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
          temperature: 0.35,
          messages: [
            { role: 'system', content: sys },
            { role: 'user', content: clean },
          ],
        }),
      });
      if (r.ok) {
        const j = await r.json();
        out = String(j?.choices?.[0]?.message?.content || '').trim();
      }
    } else if (keys.gemini) {
      out = await callGemini({
        apiKey: keys.gemini,
        model: 'gemini-2.5-flash',
        systemInstruction: sys,
        parts: [{ text: clean }],
      });
    }
    res.json({ text: out.replace(/^["']|["']$/g, '').trim() || clean });
  } catch (err) {
    console.warn('[/api/translate-line]', err.message);
    res.json({ text: String(req.body?.text || '') });
  }
});

/* ---------------- STT Transcription (OpenAI Whisper + Fast Live Preview for Chrome/Dia/Arc) ---------------- */
app.post('/api/stt', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { dataUrl, mimeType = 'audio/webm', lang = 'ko', preview = false } = req.body || {};
    if (!keys.openai) return res.status(503).json({ error: 'OpenAI API key not configured for STT' });
    if (!dataUrl) return res.status(400).json({ error: 'Missing audio dataUrl' });

    const base64 = stripDataUrlPrefix(dataUrl);
    const buf = Buffer.from(base64, 'base64');
    const ext = mimeType.includes('wav')
      ? 'wav'
      : mimeType.includes('mpeg') || mimeType.includes('mp3')
        ? 'mp3'
        : mimeType.includes('mp4')
          ? 'mp4'
          : mimeType.includes('ogg')
            ? 'ogg'
            : 'webm';

    const hallucinationRe =
      /(시청해\s*주셔서|영상은\s*여기까지|다음\s*영상|구독과\s*좋아요|구독|좋아요|알림\s*설정|MBC\s*뉴스|KBS\s*뉴스|SBS\s*뉴스|YTN|자막\s*제공|자막\s*제작|이덕영|김수근|thank you for watching|thanks for watching|please subscribe|subtitles by)/i;

    // Fast live-caption preview path: gpt-4o-mini-transcribe responds ~2-3x faster and handles partial Korean syllables cleanly!
    if (preview) {
      const pForm = new FormData();
      pForm.append('file', new Blob([buf], { type: mimeType }), `preview.${ext}`);
      pForm.append('model', 'gpt-4o-mini-transcribe');
      pForm.append('language', lang === 'en' ? 'en' : 'ko');
      pForm.append('response_format', 'json');

      const pr = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${keys.openai}` },
        body: pForm,
      });

      if (pr.ok) {
        const pd = await pr.json();
        const cleaned = String(pd?.text || '')
          .replace(/\[[^\]]*\]|\([^)]*\)|♪+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!cleaned || hallucinationRe.test(cleaned)) {
          return res.json({ text: '' });
        }
        return res.json({ text: cleaned });
      }
      // Fall through to whisper-1 if gpt-4o-mini-transcribe is unavailable
    }

    const form = new FormData();
    form.append('file', new Blob([buf], { type: mimeType }), `speech.${ext}`);
    form.append('model', 'whisper-1');
    form.append('temperature', '0');
    form.append('response_format', 'verbose_json');
    form.append('language', lang === 'en' ? 'en' : 'ko');

    const r = await fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${keys.openai}`,
      },
      body: form,
    });

    if (!r.ok) {
      const err = await r.text();
      throw new Error(`OpenAI Whisper HTTP ${r.status}: ${err.slice(0, 200)}`);
    }
    const data = await r.json();
    const segments = Array.isArray(data.segments) ? data.segments : [];

    // Filter each segment by Whisper's acoustic confidence metrics:
    // Room noise / breathing / speaker tail typically have high no_speech_prob (>0.35), low avg_logprob (<-0.82), or high compression_ratio (>2.2)
    const validSegments =
      segments.length > 0
        ? segments.filter((s) => {
          const noSpeech = Number(s.no_speech_prob) || 0;
          const logProb = typeof s.avg_logprob === 'number' ? s.avg_logprob : 0;
          const compRatio = Number(s.compression_ratio) || 1;
          return noSpeech <= 0.35 && logProb >= -0.82 && compRatio <= 2.2;
        })
        : [];

    const avgNoSpeech =
      validSegments.length > 0
        ? validSegments.reduce((acc, s) => acc + (Number(s.no_speech_prob) || 0), 0) / validSegments.length
        : segments.length > 0
          ? 1
          : 0;
    const avgLogProb =
      validSegments.length > 0
        ? validSegments.reduce((acc, s) => acc + (typeof s.avg_logprob === 'number' ? s.avg_logprob : 0), 0) /
        validSegments.length
        : -2;

    const joined =
      validSegments.length > 0
        ? validSegments.map((s) => s.text || '').join(' ')
        : segments.length === 0
          ? data.text || ''
          : '';

    // Strip non-speech bracketed tags Whisper emits on clicks/noise (e.g. [음악], (박수), (한숨), ♪)
    const cleanedText = joined
      .replace(/\[[^\]]*\]|\([^)]*\)|♪+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const normalized = cleanedText.replace(/[.!?,~…\s]+/g, ' ').trim();
    const noisyShortArtifactRe = /^(감사합니다|고맙습니다|안녕하세요|수고하셨습니다|죄송합니다|잘\s*부탁드립니다|다음\s*시간에|좋아요|thank you|thanks|you|bye|음+|어+|아+|으+|흐+|하+|hmm+|uh+|um+|oh+)$/i;
    const validOneCharKo = /^(응|네|예|아니)$/i;

    if (!normalized || hallucinationRe.test(normalized)) {
      return res.json({ text: '' });
    }
    // Reject common Whisper silence/click-hallucination greetings/fillers unless very high acoustic speech certainty
    if (noisyShortArtifactRe.test(normalized) && (avgNoSpeech > 0.14 || avgLogProb < -0.45)) {
      return res.json({ text: '' });
    }
    // Reject single-character random glyphs unless it's a high-confidence valid Korean yes/no
    if (normalized.length < 2 && !(validOneCharKo.test(normalized) && avgNoSpeech < 0.15 && avgLogProb > -0.42)) {
      return res.json({ text: '' });
    }
    res.json({ text: cleanedText });
  } catch (err) {
    console.error('[/api/stt]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- TTS Narration (ElevenLabs / OpenAI with automatic quota fallback) ---------------- */
let elevenLabsQuotaExhaustedUntil = 0;

app.post('/api/tts', async (req, res) => {
  try {
    const keys = getKeys(req);
    const {
      provider = 'elevenlabs',
      text,
      elevenLabsModel = process.env.ELEVENLABS_TTS_MODEL || 'eleven_multilingual_v2',
      elevenLabsVoiceId = process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL',
      openaiVoice = 'shimmer',
    } = req.body || {};

    if (!text) return res.status(400).json({ error: 'Missing text' });

    const elevenLabsAllowed =
      provider === 'elevenlabs' && Boolean(keys.elevenlabs) && Date.now() >= elevenLabsQuotaExhaustedUntil;

    if (elevenLabsAllowed) {
      try {
        const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(
          elevenLabsVoiceId
        )}?optimize_streaming_latency=3`;
        const r = await fetch(url, {
          method: 'POST',
          headers: {
            'xi-api-key': keys.elevenlabs,
            'Content-Type': 'application/json',
            Accept: 'audio/mpeg',
          },
          body: JSON.stringify({
            text,
            model_id: elevenLabsModel,
            voice_settings: {
              stability: 0.62,
              similarity_boost: 0.72,
              style: 0.2,
              use_speaker_boost: false,
            },
          }),
        });
        if (r.ok) {
          const buf = Buffer.from(await r.arrayBuffer());
          res.setHeader('Content-Type', 'audio/mpeg');
          return res.send(buf);
        }
        const err = await r.text();
        if (err.includes('quota_exceeded') || r.status === 401 || r.status === 402) {
          elevenLabsQuotaExhaustedUntil = Date.now() + 10 * 60 * 1000;
          console.warn('[/api/tts] ElevenLabs quota exhausted — falling back to OpenAI TTS for 10m');
        } else {
          console.warn(`[/api/tts] ElevenLabs HTTP ${r.status}, falling back to OpenAI:`, err.slice(0, 140));
        }
      } catch (elErr) {
        console.warn('[/api/tts] ElevenLabs error, falling back to OpenAI:', elErr.message);
      }
    }

    if (keys.openai) {
      const r = await fetch('https://api.openai.com/v1/audio/speech', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keys.openai}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'tts-1',
          voice: openaiVoice,
          input: text,
          speed: 0.88,
        }),
      });
      if (!r.ok) {
        const err = await r.text();
        throw new Error(`OpenAI TTS HTTP ${r.status}: ${err.slice(0, 200)}`);
      }
      const buf = Buffer.from(await r.arrayBuffer());
      res.setHeader('Content-Type', 'audio/mpeg');
      return res.send(buf);
    }

    return res.status(503).json({ error: 'No TTS API key available' });
  } catch (err) {
    console.error('[/api/tts]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- ElevenLabs Sound Effects Generation ---------------- */
app.post('/api/sfx', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { prompt, durationSec = 8 } = req.body || {};
    if (!keys.elevenlabs) return res.status(503).json({ error: 'ElevenLabs API key not configured' });
    if (!prompt) return res.status(400).json({ error: 'Missing prompt' });

    if (Date.now() < elevenLabsQuotaExhaustedUntil) {
      return res.status(402).json({ error: 'quota_exceeded' });
    }

    const r = await fetch('https://api.elevenlabs.io/v1/sound-generation', {
      method: 'POST',
      headers: {
        'xi-api-key': keys.elevenlabs,
        'Content-Type': 'application/json',
        Accept: 'audio/mpeg',
      },
      body: JSON.stringify({
        text: prompt,
        duration_seconds: Math.max(3, Math.min(22, Number(durationSec) || 8)),
        prompt_influence: 0.45,
      }),
    });

    if (!r.ok) {
      const err = await r.text();
      if (err.includes('quota_exceeded') || r.status === 401 || r.status === 402) {
        elevenLabsQuotaExhaustedUntil = Date.now() + 10 * 60 * 1000;
        return res.status(402).json({ error: 'quota_exceeded' });
      }
      throw new Error(`ElevenLabs SFX HTTP ${r.status}: ${err.slice(0, 200)}`);
    }
    const buf = Buffer.from(await r.arrayBuffer());
    res.setHeader('Content-Type', 'audio/mpeg');
    res.send(buf);
  } catch (err) {
    console.error('[/api/sfx]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Experimental Scene-Trigger Image Generation ---------------- */
app.post('/api/image/abstract', async (req, res) => {
  try {
    const keys = getKeys(req);
    const {
      provider = 'openai',
      style = 'clue-object',
      valence = 'good',
      title = '',
      summary = '',
      cuesText = '',
    } = req.body || {};

    const sceneContext = [title, summary, cuesText].filter(Boolean).join(' — ');
    const moodTone =
      valence === 'pain'
        ? 'cool muted twilight slate-blue and misty desaturated tones, low contrast, quiet emotional distance, melancholic stillness'
        : 'warm golden amber sunlight, soft buttercream and nostalgic 35mm Kodak Portra film glow, tender warmth';

    const safetyRules =
      'STRICT SAFETY RULES (NEVER VIOLATE): COMPLETELY EMPTY OF HUMANS. ZERO people, ZERO faces, ZERO hands, ZERO figures, ZERO silhouettes, ZERO text, ZERO letters, ZERO signage.';

    let triggerPrompt = '';
    if (style === 'abstract-light') {
      triggerPrompt = `Purely abstract dreamy out-of-focus atmospheric light wash on 35mm film grain. Mood: ${moodTone}. Inspired faintly by: "${sceneContext}". ${safetyRules} Only soft out-of-focus color fields, light leaks, and gentle haze—no recognizable objects.`;
    } else if (style === 'impressionistic-scene') {
      triggerPrompt = `Impressionistic, dreamy, soft-focus 35mm slow-shutter film photograph serving as a gentle sensory memory trigger of this empty place/moment: "${sceneContext}". Visual aesthetic: ${moodTone}. Subtle horizontal slow-shutter motion blur, very shallow depth of field, atmospheric haze, soft light leaks, fine organic film grain, like a half-remembered quiet still frame from Eternal Sunshine of the Spotless Mind. ${safetyRules}`;
    } else {
      // 'clue-object' (default experimental mode): recognizable poetic environmental/object clues on 35mm film
      triggerPrompt = `Poetic, intimate 35mm analog film photograph (Kodak Portra 400, gentle shallow depth of field, subtle natural film grain) depicting the quiet empty place and tangible sensory clues from this memory: "${sceneContext}".
Focus on concrete, immediately recognizable everyday environmental details and objects mentioned in the scene (for example: raindrops glistening on a cafe window beside two warm ceramic cups, an empty wooden riverside bench at dusk, sunlight falling across a wooden floor, gentle ocean waves on a quiet shore, streetlamp glow on wet pavement)—composed cleanly so it acts as a vivid yet gentle visual memory trigger.
Lighting & mood: ${moodTone}. Cinematic quiet framing, understated realism, NOT cartoon, NOT CGI, NOT overly blurred fog.
${safetyRules}`;
    }

    const callOpenAIImage = async () => {
      for (const modelId of ['gpt-image-2', 'gpt-image-2.5-flare']) {
        const r = await fetch('https://api.openai.com/v1/images/generations', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${keys.openai}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model: modelId,
            prompt: triggerPrompt,
            size: '1024x1024',
            quality: 'low',
          }),
        });
        if (r.ok) {
          const d = await r.json();
          const item = d?.data?.[0];
          if (item?.b64_json) return `data:image/png;base64,${item.b64_json}`;
          if (item?.url) {
            const imgRes = await fetch(item.url);
            if (imgRes.ok) {
              const buf = Buffer.from(await imgRes.arrayBuffer());
              return `data:image/png;base64,${buf.toString('base64')}`;
            }
          }
        } else {
          const errTxt = await r.text().catch(() => '');
          console.warn(`[/api/image/abstract] OpenAI ${modelId} HTTP ${r.status}: ${errTxt.slice(0, 180)}`);
        }
      }
      return null;
    };

    const callGeminiImage = async () => {
      for (const modelId of ['gemini-2.5-flash-image', 'gemini-3.1-flash-image']) {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelId}:generateContent?key=${encodeURIComponent(
            keys.gemini
          )}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: triggerPrompt }] }],
              generationConfig: { responseModalities: ['IMAGE'] },
            }),
          }
        );
        if (r.ok) {
          const d = await r.json();
          const part = d?.candidates?.[0]?.content?.parts?.find((p) => p?.inlineData?.data);
          if (part?.inlineData?.data) {
            const mime = part.inlineData.mimeType || 'image/png';
            return `data:${mime};base64,${part.inlineData.data}`;
          }
        } else {
          const errTxt = await r.text().catch(() => '');
          console.warn(`[/api/image/abstract] Gemini ${modelId} HTTP ${r.status}: ${errTxt.slice(0, 180)}`);
        }
      }
      return null;
    };

    if (provider === 'openai' && keys.openai) {
      const dataUrl = await callOpenAIImage();
      if (dataUrl) return res.json({ dataUrl });
    }

    if (provider === 'gemini' && keys.gemini) {
      const dataUrl = await callGeminiImage();
      if (dataUrl) return res.json({ dataUrl });
      // Graceful fallback to OpenAI if Gemini image quota is exhausted
      if (keys.openai) {
        const fallbackUrl = await callOpenAIImage();
        if (fallbackUrl) return res.json({ dataUrl: fallbackUrl });
      }
    }

    res.status(503).json({ error: 'Selected image provider key not configured or failed' });
  } catch (err) {
    console.error('[/api/image/abstract]', err.message);
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Optional Apple Watch / Shortcuts Webhook Relay ---------------- */
app.post('/api/haptic/webhook', async (req, res) => {
  try {
    const { url, pattern, intensity } = req.body || {};
    if (!url || !/^https?:\/\//i.test(url)) return res.status(400).json({ error: 'Invalid webhook URL' });
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'relive', pattern, intensity, timestamp: Date.now() }),
    });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/* ---------------- Minimalist Companion Haptic Page (Phone / WearOS Watch) ---------------- */
app.get('/companion', (_req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>Relive · Haptic Companion</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:22px;
    background:radial-gradient(circle at 30% 20%,#d8c79c,#9aa47c 55%,#5f6e4b);color:#fff;
    font-family:-apple-system,BlinkMacSystemFont,"Noto Sans KR",sans-serif;text-align:center;padding:24px}
  .orb{width:130px;height:130px;border-radius:50%;
    background:radial-gradient(circle at 35% 30%,rgba(255,255,255,.95),rgba(255,250,220,.35) 55%,rgba(255,255,255,.2));
    box-shadow:inset 0 0 30px rgba(255,255,255,.65),0 0 60px 12px rgba(255,248,215,.45);
    transition:transform .35s ease,box-shadow .35s ease}
  .orb.pulse{transform:scale(1.16);box-shadow:inset 0 0 40px #fff,0 0 110px 28px rgba(255,245,190,.85)}
  button{all:unset;cursor:pointer;padding:12px 24px;border-radius:999px;background:rgba(255,255,255,.9);color:#2a2a2c;font-weight:600;font-size:14px}
  small{opacity:.82;font-size:12px;line-height:1.5;max-width:260px}
</style>
</head>
<body>
  <div class="orb" id="orb"></div>
  <div id="status">연결 준비 중…</div>
  <button id="armBtn">진동 연결 시작하기</button>
  <small>노트북 Relive 앱의 3단계 감각 전환에 맞춰 손목/손에 미세한 진동을 전달합니다. 화면을 켜 둔 채로 두세요.</small>
<script>
  const orb = document.getElementById('orb');
  const status = document.getElementById('status');
  let armed = false;
  document.getElementById('armBtn').onclick = () => {
    armed = true;
    if (navigator.vibrate) navigator.vibrate([40, 60, 40]);
    document.getElementById('armBtn').style.display = 'none';
    status.textContent = '진동 수신 대기 중 (연결됨)';
    connect();
  };
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(proto + '//' + location.host + '/ws/haptic?role=companion');
    ws.onopen = () => { status.textContent = '노트북과 연결되었어요'; };
    ws.onclose = () => { status.textContent = '연결 재시도 중…'; setTimeout(connect, 2000); };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'haptic') {
          if (armed && navigator.vibrate && Array.isArray(msg.vibrate)) navigator.vibrate(msg.vibrate);
          orb.classList.add('pulse');
          status.textContent = '감각 신호: ' + (msg.pattern || 'pulse');
          setTimeout(() => orb.classList.remove('pulse'), 500);
        }
      } catch {}
    };
  }
</script>
</body>
</html>`);
});

/* ---------------- WebSocket Haptic Relay ---------------- */
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/haptic' });

const hostClients = new Set();
const companionClients = new Set();

function broadcastStatus() {
  const payload = JSON.stringify({ type: 'status', companions: companionClients.size });
  for (const h of hostClients) {
    if (h.readyState === 1) h.send(payload);
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url || '/', `http://localhost:${PORT}`);
  const role = url.searchParams.get('role') || 'host';

  if (role === 'companion') {
    companionClients.add(ws);
    broadcastStatus();
    ws.on('close', () => {
      companionClients.delete(ws);
      broadcastStatus();
    });
  } else {
    hostClients.add(ws);
    ws.send(JSON.stringify({ type: 'status', companions: companionClients.size }));
    ws.on('message', (data) => {
      const msg = data.toString();
      for (const c of companionClients) {
        if (c.readyState === 1) c.send(msg);
      }
    });
    ws.on('close', () => {
      hostClients.delete(ws);
    });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Relive API & Haptic Relay] http://localhost:${PORT} (Companion: http://${getLanAddress()}:${PORT}/companion)`);
});
