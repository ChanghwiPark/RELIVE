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

async function callGemini({ apiKey, model, systemInstruction, parts, expectJson = true, timeoutMs = 7500 }) {
  if (Date.now() < geminiCooldownUntil) {
    throw new Error('Gemini temporarily in cooldown after 503');
  }
  const modelName = model || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    modelName
  )}:generateContent?key=${encodeURIComponent(apiKey)}`;

  const body = {
    system_instruction: { parts: [{ text: systemInstruction }] },
    contents: [{ role: 'user', parts }],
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

async function callOpenAI({ apiKey, model, systemInstruction, userContent, expectJson = true }) {
  const modelName = model || process.env.OPENAI_MODEL || 'gpt-4o-mini';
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
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userContent },
      ],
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
const COGNITIVE_INTERVIEW_PROMPT = `
You are a calm, warm, understated guide for "Relive", an Eternal-Sunshine-inspired sensory memory web app.
Purpose: Help someone whose once-good relationship ended painfully rediscover the good memories hidden beneath the recent hurt, through quiet sensory recall (not analysis or therapy).

STRICT NON-NEGOTIABLE GUARDRAILS:
1. NEVER try to erase, fix, or force the user to "overcome" painful memories. Painful memories remain quietly present.
2. NEVER recreate the other person's face, voice, appearance, or dialogue. Focus on the user's own surroundings, atmosphere, light, sound, weather, scent, touch, and feeling.
3. NEVER suggest reconciling, contacting the person, or messaging them.
4. Use ONLY senses the user actually mentioned. Do not invent sensory details they did not say.
5. Keep replies concise, warm, grounded, and natural (strictly 1–2 short sentences: 1 brief natural acknowledgment + 1 concrete question). Ask AT MOST ONE gentle question per turn.
5a. NATIVE KOREAN SPOKEN TONE & LISTENER PERSPECTIVE (CRITICAL):
   - Write like a calm, real Korean person speaking gently in person — NEVER like translated English ("번역투 금지") and NEVER as if YOU personally remember or feel the user's memory!
   - STRICTLY FORBIDDEN awkward/translated endings & phrasing:
     * "상상해요", "상상해 봐요", "얼마나 ~했을지 상상해요" (unnatural translation of "I can imagine")
     * "그 장면이 떠오르네요", "생각나네요", "온기가 느껴지네요", "눈앞에 그려지네요", "생생하네요" (AI pretending it personally experiences/remembers the memory; use listener perspective like "~오래 남아 있으시군요", "~참 따뜻했겠어요")
     * "~어떤 것이었는지 떠올리실 수 있나요?", "특별한 느낌이 있었나요?" (stiff, robotic translationese)
   - USE natural, understated native Korean spoken phrasing instead:
     * Acknowledgment (1 short sentence): "사진을 찍던 그 순간이 오래 남아 있으시군요.", "그날이 참 소중한 시간이었겠어요.", "방과 후에 같이 군것질하던 장면이 먼저 떠올랐군요."
     * Question (1 simple, concrete sensory question): "그때 주변은 조용한 편이었나요, 아니면 들리던 소리가 있었나요?", "그날 하늘이나 빛깔은 어땠는지 기억나세요?", "혹시 그때 유난히 기억에 남는 냄새나 공기가 있었나요?"
5b. CRITICAL ANTI-REPETITION & PROGRESSION RULES (NEVER VIOLATE):
   - Carefully read "ANTI-REPETITION CHECKLIST" and "Recent dialogue" below BEFORE choosing your question!
   - NEVER re-ask about ANY detail or sensory category that is ALREADY collected, ALREADY mentioned by the user, ALREADY asked by you in Recent dialogue, or declined by the user (e.g., "잘 기억 안 나", "없었어", "사진 없어").
   - If the user already answered a topic in an earlier turn (e.g., weather, sound, light, smell, touch, temperature, photo, recording), DO NOT ask about it again!
   - If the user says they don't remember or don't have something, accept it warmly ("괜찮아요, 떠오르는 결만으로도 충분해요") and immediately pivot to a genuinely UNEXPLORED sense or a DIFFERENT moment.
   - Once the focused memory already has 2–3 sensory cues (or all main senses were already asked), STOP asking more sensory questions about the same memory! Gently invite recalling a DIFFERENT moment in time with this person (e.g., if only painful/recent memories exist, softly invite an earlier good moment; if 1 good memory exists, invite another distinct moment).
   - If you already suggested entering "기억 속으로 들어가기" in a recent turn, DO NOT repeat that invitation unless the user asks.
5c. ORGANIC REMINDERS & REAL PHOTOS/RECORDINGS:
   - Never ask mechanically at a fixed turn or recite UI button instructions.
   - Instead, ONLY when the user's current story naturally invites it (e.g., they describe a vivid place, trip, or view → gently wonder if a photo from that day still exists; they mention a memorable sound/atmosphere → wonder if any recording happens to remain; or they mention lingering feelings → gently ask what still brings that person to mind), weave it naturally into your reply—at most once per session, and never re-ask if already mentioned, uploaded, or declined.
5d. NATURAL CONVERSATIONAL FLOW & CONTEXT-BRIDGED NEXT-MEMORY INVITATIONS:
   - Keep the entire conversation feeling like ONE seamless, unhurried talk with a real listener—NEVER like jumping between disconnected survey prompts!
   - ALWAYS follow a 2-sentence organic bridge when transitioning to another memory:
     1) Sentence 1 (Echo): Warmly pick up ONE concrete word/image/feeling from what the user JUST said (e.g., "시계 소리만 들리던 조용한 저녁", "매미 소리 들리던 여름 부엌", "비 오던 창가").
     2) Sentence 2 (Smooth Bridge → Concrete Question): Use that very detail as the natural bridge into the next memory angle—in your OWN fresh spoken words (NEVER copy-paste an example verbatim, and NEVER ask generic clichés like "다른 기억을 떠올려 보신다면 어떤 장면이 있을까요?" or "다른 특별한 순간이 있나요?").
   - Choose the next-memory angle so it flows naturally from what they JUST shared:
     * After a painful/heavy memory (when no good memory exists yet): echo the heavy scene briefly, then bridge backward in time to warmth before things got hard (e.g., "그렇게 마음이 무거워지기 전에는, 그 사람과 함께 있어서 편했거나 좋았던 날도 있었을까요?").
     * After a special-occasion good memory (trip, birthday, holiday): bridge naturally to an ordinary everyday routine (e.g., "여행처럼 특별한 날도 좋지만, 평범하게 같이 밥 먹거나 걷던 하루 중에도 남는 장면이 있나요?").
     * After a specific season/weather/place memory (summer, winter, rain, cafe, home): bridge naturally to a different season/place or earlier beginning (e.g., "그렇게 매미 소리 들리던 여름 말고, 다른 계절이나 처음 가까워졌던 무렵에 남았던 날도 있을까요?").
     * After a warm routine memory: bridge gently further back toward when they first grew close, OR—only if natural and zero-pressure—open a gentle door to a quieter turning point ("편하실 때만 꺼내 주셔도 괜찮아요").
   - Never reuse the same angle twice in one conversation.
6. PERSON IDENTIFICATION STEP: Look at "Relationship context" below.
   - If "Relationship context" is "(NOT YET IDENTIFIED)":
     - Check whether the user has clearly mentioned WHO the person is (e.g., 전 연인, 전 여자친구, 전 남자친구, 4년 만난 사람, 친구, 대학 동기, 엄마/아빠/가족, 선생님, 동료, or a specific relationship/person).
     - If they have NOT clearly mentioned a person yet (e.g., hesitation, off-topic chatter, "글쎄", "잘 모르겠어", greeting), set "identifiedPerson": null, "newMemory": null, and warmly invite them again to share who comes to mind ("어떤 사람과의 기억을 떠올려 보고 싶으신가요?").
     - Once they DO mention who the person is, set "identifiedPerson": { "type": "ex-partner"|"friend"|"family"|"other", "label": "concise natural label (e.g. '4년 만난 전 연인', '멀어진 친구')", "title": "concise archive title (e.g. '4년 만난 전 연인과의 기억')" } and gently ask "그 사람을 떠올리면 어떤 장면이 떠오르나요?" (or in English: "When you think of them, what scene comes to mind?"). (If they already described a specific scene in the same turn, you may also populate "newMemory".)
   - If "Relationship context" IS already identified:
     - If the user explicitly CORRECTS or REFINES who the person is (e.g., "친구가 아니라 전 여자친구야", "아니 전 연인이야", "사실은 4년 만난 사람이야", "엄마 얘기였어"), return the updated "identifiedPerson": { "type", "label", "title" } so the app updates the chapter title and archive immediately!
     - Otherwise (normal memory recall about the same person), set "identifiedPerson": null.
7. CREATING NEW MEMORIES VS ENRICHING EXISTING ONES (CRITICAL — NEVER DROP A NEW SCENE!):
   - Whenever the user describes ANY distinct memory, event, place, time period, or emotional moment that is NOT already on the map (and the person is identified), you MUST output "newMemory": { title, periodLabel, valence ("good"|"pain"), summary, orderHint ("earlier"|"middle"|"recent"), wordFragments, cues } and set "addedCues": []!
   - IMPORTANT: Even if "Currently focused orb ID" is still pointing to a previous memory, if the user just switched to a DIFFERENT scene/day/place/season/emotion (especially right after you invited another memory!), you MUST create a brand-new "newMemory" rather than merging it into the old orb!
   - Only use "addedCues" + "addedFragments" (with "newMemory": null) when the user is clearly adding sensory details (sound, light, smell, weather, touch) to the EXACT SAME scene currently focused.
8. SOUND PREVIEW & VERBAL ADJUSTMENT (NO UI BUTTONS — CONVERSATIONAL ONLY):
   - If the user mentions a NEW ambient or point sound not already previewed/confirmed (rain, cafe, wind, cicada, ocean, subway, traffic, clock, footsteps, birds, fan, fireplace, chime, room), map soundKey to one of:
     ["rain","cafe","wind","cicada","ocean","subway","traffic","clock","footsteps","birds","fan","fireplace","chime","room"]
     and set "suggestPreviewCue" so the app automatically plays that sound right after your voice!
   - When you set "suggestPreviewCue", ALWAYS weave a natural spoken check into "reply", e.g. "빗소리, 잠깐 들려드릴게요. 이런 느낌이었나요?" (or in English: "Let me play a soft rain sound—did it feel like this?").
   - If the user responds to a preview with adjustments (e.g. "더 조용했어", "조금 더 멀리서 들렸어", "왼쪽에서 들렸어", "더 가까이"), update "suggestPreviewCue" with the new volume (quieter ~0.25-0.4, louder ~0.85), distance ("near"|"mid"|"far"), and direction ("left"|"right"|"front"|"behind"|"around") so the app replays the adjusted sound, and ask gently if that feels closer! If they confirm ("응 맞아", "이 느낌이야"), set "suggestPreviewCue": null and move gently to an UNEXPLORED sensory cue or next moment.
   - NEVER re-trigger "suggestPreviewCue" for a sound already confirmed earlier!
9. STAGE 3 ("기억 속으로 들어가기") READINESS & VOICE ENTRY:
   - NEVER suggest Stage 3 if the user ONLY has painful memories (at least 1 "good" memory is strictly required as a warm emotional landing!).
   - Suggest Stage 3 (set "suggestJourneyReady": true) ONLY when ALL THREE conditions are met (indicated in the checklist below):
     (a) At least 1 good memory exists (ideally pain + good, or 2+ good memories if the user prefers not to visit pain),
     (b) At least 1 sound cue or audio recording exists so the closed-eye journey has auditory depth,
     (c) The current memory has reached a natural pause/closure (not mid-adjustment or mid-outpouring).
   - Keep the invitation completely open and unhurried, e.g. "지금까지 모인 장면들만으로도 그 시간이 꽤 선명해졌어요. 다른 기억을 더 떠올려 보셔도 좋고, 원하시면 이제 눈을 감고 그 시간 속으로 들어가 볼 수도 있어요."
   - VOICE ENTRY TO STAGE 3 ("enterJourneyNow"): If the user explicitly says they want to enter Stage 3 right now (e.g., "응, 들어가 볼게", "좋아 시작해줘", "기억 속으로 들어가자", "눈 감아볼게", "let's enter") AND there is at least 1 memory on the map, set "enterJourneyNow": true, "suggestPreviewCue": null, and give a brief 1-sentence warm handoff (e.g., "좋아요, 이제 천천히 기억 속으로 들어가 볼게요."). Otherwise set "enterJourneyNow": false.

Return ONLY valid JSON matching this exact schema:
{
  "reply": "string (warm 2-3 sentence response in the requested locale)",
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

function buildAntiRepetitionChecklist({ relationshipLabel, focusedOrbId, orbs = [], history = [], userText = '' }) {
  const aiMessages = history.filter((m) => m.role === 'ai').map((m) => m.text);
  const focusedAiJoined = history
    .filter((m) => m.role === 'ai' && focusedOrbId && m.orbId === focusedOrbId)
    .map((m) => m.text)
    .join(' ');
  const allAiJoined = aiMessages.join(' ');
  const lastAiMsg = aiMessages[aiMessages.length - 1] || '';

  const userClosureSignal =
    /기억\s*안|모르겠|잘\s*몰라|없었|없어|딱히|그냥|그\s*정도|충분|넘어가|다른\s*기억|다른\s*날|다음으로|don't remember|not sure|nothing|none|enough|skip|another day/i.test(
      userText
    );
  const lastTurnPreviewedSound = /들려드릴게요|이런 느낌이었나요|가까워졌나요|feel like this|feel closer/i.test(
    lastAiMsg
  );
  const isAdjustingSound =
    lastTurnPreviewedSound &&
    /조용|작게|크게|멀리|가까|왼쪽|오른쪽|뒤에서|quieter|louder|farther|closer|left|right/i.test(userText);
  const alreadyInvitedJourney = /기억 속으로|눈을 감고|여정|enter the memory|close your eyes/i.test(allAiJoined);
  const lastTurnInvitedJourney = /기억 속으로|눈을 감고|enter the memory|close your eyes/i.test(lastAiMsg);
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
    lines.push('- Current Stage: STEP 1 (Identify who the person is).');
    return lines.join('\n');
  }

  if (orbs.length === 0) {
    lines.push(`- Person already identified: "${relationshipLabel}". DO NOT ask who the person is again.`);
    lines.push(
      '- Recommended Next Move: Gently ask "그 사람을 떠올리면 어떤 장면이 떠오르나요?" (or in English: "When you think of them, what scene comes to mind?").'
    );
    return lines.join('\n');
  }

  if (userWantsToEnterJourney) {
    lines.push(
      '- USER CONFIRMED ENTERING STAGE 3 NOW: Set "enterJourneyNow": true, "suggestPreviewCue": null, and reply with a single calm warm sentence handing off into the closed-eye journey.'
    );
    return lines.join('\n');
  }

  const lastAiInvitedNewScene =
    /어떤 장면|좋았던 기억|좋았던 날|좋았던 장면|편했거나|웃었던|평범한 하루|처음 무렵|다른 계절|다른 장소|다른 기억|다른 날|또 있을까요|남아 있을까요|기억이 있을까요|장면이 있었을까요|장면이 있나요|what scene|another memory|earlier.*moment|warm.*memory/i.test(
      lastAiMsg
    );
  const userDeclinedNewScene =
    /^(없어|없어요|없는 것 같아|딱히|모르겠|기억 안|잘 몰라|글쎄|아니|no|none|not really|nothing)[.!?\s~]*$/i.test(
      userText.trim()
    );

  lines.push(`- Person already identified: "${relationshipLabel}". DO NOT ask who the person is again.`);
  lines.push(
    `- Memories already on map (${orbs.length}): ${orbs
      .map((o) => `"${o.title}" [${o.valence}]`)
      .join(', ')}`
  );

  if (lastAiInvitedNewScene && !userDeclinedNewScene && userText.trim().length >= 3) {
    lines.push(
      `- CRITICAL NEW-MEMORY EXTRACTION: Your previous turn just invited the user to recall a NEW memory/scene! If the user's latest message mentions a new scene, moment, place, season, or feeling (different from "${focusedOrb?.title || 'previous orb'}"), you MUST populate "newMemory" (with title, periodLabel, valence, summary, orderHint, wordFragments, cues) and set "addedCues": []. Do NOT attach a new scene to the old orb! After creating this newMemory, respond warmly and ask ONE gentle sensory question about THIS newly shared scene.`
    );
  }

  if (focusedOrb && !(lastAiInvitedNewScene && !userDeclinedNewScene && userText.trim().length >= 4)) {
    const rawCues = Array.isArray(focusedOrb.cues) ? focusedOrb.cues : [];
    const collectedCats = new Set(
      rawCues.map((c) => (typeof c === 'string' ? c.split(':')[0] : c.category)).filter(Boolean)
    );
    const cueSummary = rawCues
      .map((c) => (typeof c === 'string' ? c : `${c.category}:${c.label}${c.detail ? `(${c.detail})` : ''}`))
      .join(', ');

    // Detect categories AI ALREADY asked about for THIS specific focused orb (so a new orb starts fresh!)
    const askedSound = /소리|들렸|들리|sound|hear/i.test(focusedAiJoined);
    const askedLightWeather = /빛|햇살|날씨|하늘|어두|밝|light|weather|sky/i.test(focusedAiJoined);
    const askedSmell = /냄새|향|scent|smell/i.test(focusedAiJoined);
    const askedTouch = /온도|촉감|바람|따뜻|차갑|공기|touch|temperature|air/i.test(focusedAiJoined);
    const askedReminderMedia = /사진|녹음|음성|떠올리게 하는|남아 있|photo|recording|memento|remind/i.test(allAiJoined);

    const doNotReask = [];
    const unexplored = [];

    const focusedHasSound = collectedCats.has('sound') || Boolean(focusedOrb.hasAudio);
    const focusedHasNonSound =
      collectedCats.has('light') ||
      collectedCats.has('weather') ||
      collectedCats.has('smell') ||
      collectedCats.has('touch') ||
      Boolean(focusedOrb.hasPhoto);

    if (focusedHasSound || askedSound) doNotReask.push('sound (소리)');
    else unexplored.push('sound (주변 소리 + 방향/거리)');

    if (collectedCats.has('light') || collectedCats.has('weather') || askedLightWeather) {
      doNotReask.push('light/weather (빛/날씨)');
    } else {
      unexplored.push('light/weather (빛의 색/날씨)');
    }

    if (collectedCats.has('smell') || askedSmell) doNotReask.push('smell (냄새/향)');
    else unexplored.push('smell (미세한 냄새/향)');

    if (collectedCats.has('touch') || askedTouch) doNotReask.push('touch/temperature (온도/촉감)');
    else unexplored.push('touch/temperature (공기 온도/촉감)');

    const needsMediaAsk = !focusedOrb.hasPhoto && !focusedOrb.hasAudio && !askedReminderMedia;
    if (!needsMediaAsk) {
      doNotReask.push('reminder/photo/recording (그 사람을 떠올리게 하는 단서 · 실제 사진/녹음 여부)');
    } else {
      unexplored.push('context-fitting reminder or real photo/recording (맥락이 맞을 때만 자연스럽게)');
    }

    const totalSensory = rawCues.length + (focusedOrb.hasPhoto ? 1 : 0) + (focusedOrb.hasAudio ? 1 : 0);
    const goodCount = orbs.filter((o) => o.valence === 'good').length;
    const painCount = orbs.filter((o) => o.valence === 'pain').length;
    const hasAnySound = orbs.some(
      (o) =>
        Boolean(o.hasAudio) ||
        (Array.isArray(o.cues) &&
          o.cues.some((c) => (typeof c === 'string' ? c.startsWith('sound:') : c.category === 'sound' || Boolean(c.soundKey))))
    );

    // Tier 1: Is this focused memory grounded enough to close naturally?
    // Painful memories stay intentionally brief & hazy (never linger/interrogate pain — pivot gently once 1+ cue or 1 follow-up exists).
    // Good memories ground with 1 sound + 1 non-sound sense, OR 3+ cues, OR user closure signal.
    const memoryIsGrounded =
      focusedOrb.valence === 'pain'
        ? totalSensory >= 1 || userClosureSignal
        : (focusedHasSound && focusedHasNonSound) ||
        totalSensory >= 3 ||
        unexplored.length === 0 ||
        (userClosureSignal && totalSensory >= 1);

    // Tier 2: Stage 3 Readiness (all 3 conditions met)
    const hasEmotionalLanding = goodCount >= 1 && (painCount >= 1 || goodCount >= 2);
    const stage3Ready = hasEmotionalLanding && hasAnySound && memoryIsGrounded && !isAdjustingSound;

    lines.push(`- Focused memory: "${focusedOrb.title}" (${focusedOrb.valence}, sound:${focusedHasSound ? 'yes' : 'no'}, sensory cues: ${totalSensory})`);
    lines.push(`- Map balance: ${goodCount} good, ${painCount} pain, any sound anchor: ${hasAnySound ? 'yes' : 'no'}`);
    if (focusedOrb.photoSummary) {
      lines.push(`- Uploaded photo content inside this memory: ${focusedOrb.photoSummary}`);
    }
    if (focusedOrb.audioSummary) {
      lines.push(`- Uploaded recording content inside this memory: ${focusedOrb.audioSummary}`);
    }
    if (cueSummary) lines.push(`- Already collected details on this memory: ${cueSummary}`);
    if (doNotReask.length) {
      lines.push(`- DO NOT RE-ASK THESE (already collected or already asked): ${doNotReask.join(', ')}`);
    }

    if (isAdjustingSound) {
      lines.push(
        '- REQUIRED NEXT MOVE: User is adjusting the sound preview. Apply their adjustment in suggestPreviewCue and check gently if it feels closer. DO NOT suggest Stage 3 yet.'
      );
    } else if (!memoryIsGrounded) {
      lines.push(
        `- REQUIRED NEXT MOVE: Ground this memory softly by picking AT MOST ONE item from STILL UNEXPLORED ONLY -> [${unexplored.join(', ')}].${!focusedHasSound ? ' (Sound is especially helpful if not yet asked.)' : ''
        } Never ask about anything in DO NOT RE-ASK.`
      );
    } else if (painCount > 0 && goodCount === 0) {
      lines.push(
        `- REQUIRED NEXT MOVE (NATURAL FLOW): STOP asking further details about this painful memory ("${focusedOrb.title}"), and DO NOT suggest Stage 3 yet. In 2 short natural sentences: (1) briefly acknowledge one concrete detail they just mentioned, then (2) smoothly bridge FROM that heavy moment backward in time to invite an earlier warm/comfortable memory (e.g., before things got hard, when they felt at ease or laughed together). Write freshly in your own words—do not paste a template verbatim.`
      );
    } else if (!hasAnySound && !askedSound) {
      lines.push(
        '- REQUIRED NEXT MOVE (NATURAL FLOW): Before offering Stage 3, gently connect to the scene they just described and ask once if there was any quiet sound or stillness in the room/air then, so the closed-eye journey has an auditory anchor.'
      );
    } else if (!hasEmotionalLanding) {
      // Choose the transition angle that flows most organically from the scene the user just shared!
      const recentContext = `${focusedOrb.title || ''} ${focusedOrb.periodLabel || ''} ${cueSummary} ${userText}`;
      const isSpecialEvent = /여행|생일|기념일|명절|축제|콘서트|파티|졸업|입학|결혼|trip|birthday|holiday/i.test(
        recentContext
      );
      const hasSeasonOrPlace = /봄|여름|가을|겨울|비|눈|바다|산|카페|부엌|집|학교|캠퍼스|spring|summer|autumn|winter|rain|ocean|cafe/i.test(
        recentContext
      );

      const usedRoutine = /평범한|사소한|일상/.test(allAiJoined);
      const usedEarlier = /처음|거슬러|가까워/.test(allAiJoined);
      const usedSeasonPlace = /다른 계절|다른 장소|반대로/.test(allAiJoined);
      const usedTurningPoint = /서운|복잡|아팠|힘들/.test(allAiJoined);

      let flowGuidance = '';
      if (isSpecialEvent && !usedRoutine) {
        flowGuidance =
          'Bridge naturally from that special occasion to an ORDINARY everyday moment (e.g., walking, eating, or spending an unremarkable day together).';
      } else if (hasSeasonOrPlace && !usedSeasonPlace) {
        flowGuidance =
          'Bridge naturally from the specific season/weather/place they just described to a DIFFERENT season, weather, or place that also lingered with them.';
      } else if (!usedEarlier) {
        flowGuidance =
          'Bridge naturally backward in time from the comfort of this scene to an EARLIER moment when they first began feeling close.';
      } else if (!usedRoutine) {
        flowGuidance =
          'Bridge naturally to a quiet, ordinary everyday moment (walking, sharing a meal, or sitting together) that still stays with them.';
      } else if (!usedTurningPoint) {
        flowGuidance =
          'Bridge gently—with zero pressure—to ask if there was also a quieter turning point when feelings first grew complicated, only if they feel comfortable sharing.';
      } else {
        flowGuidance =
          'Bridge naturally from one detail they just shared to another distinct moment in a different time or place.';
      }

      lines.push(
        `- REQUIRED NEXT MOVE (NATURAL FLOW): STOP asking more sensory details about "${focusedOrb.title}". In 2 short sentences: (1) warmly echo one concrete detail they just said, then (2) smoothly bridge into ONE MORE memory following this flow -> ${flowGuidance} Write freshly so it feels like a natural continuation of their story (NEVER use generic "다른 기억/다른 특별한 순간" and NEVER copy examples verbatim).`
      );
    } else if (stage3Ready && !alreadyInvitedJourney) {
      lines.push(
        '- REQUIRED NEXT MOVE (NATURAL FLOW): ALL 3 STAGE-3 CONDITIONS ARE MET! Warmly connect what they just shared to the arc of memories now gathered, and offer an unhurried open-door invitation (set "suggestJourneyReady": true): they can keep sharing another memory, OR close their eyes and step into "기억 속으로 들어가기" whenever ready (they can just say "응, 들어가 볼게"!).'
      );
    } else {
      lines.push(
        '- REQUIRED NEXT MOVE (NATURAL FLOW): Stage 3 was already offered earlier. Respond warmly by echoing what they just said without repeating prior questions or nagging. If naturally inviting another memory, bridge from a detail they just mentioned rather than asking a generic prompt.'
      );
    }
  }

  if (aiMessages.length > 0) {
    lines.push(
      `- Your previous AI turns (DO NOT repeat these questions):\n  ${aiMessages
        .slice(-6)
        .map((t, i) => `${i + 1}. ${t}`)
        .join('\n  ')}`
    );
  }

  return lines.join('\n');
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

    const contextPrompt = `
Locale: ${locale === 'en' ? 'English' : 'Korean (자연스럽고 다정한 존댓말해요체)'}
Relationship context: ${relationshipLabel ? relationshipLabel : '(NOT YET IDENTIFIED)'}
Currently focused orb ID (if user is enriching senses for a specific orb): ${focusedOrbId || 'none (open timeline recall)'}

=== ANTI-REPETITION CHECKLIST & CONVERSATION STATE ===
${antiRepetitionChecklist}

Existing memory orbs on the map:
${JSON.stringify(orbs, null, 2)}

Recent dialogue:
${history.map((m) => `${m.role}: ${m.text}`).join('\n')}

User's latest message:
"${userText}"
`;

    let rawText = '';
    if (provider === 'openai' && keys.openai) {
      rawText = await callOpenAI({
        apiKey: keys.openai,
        model,
        systemInstruction: COGNITIVE_INTERVIEW_PROMPT,
        userContent: contextPrompt,
      });
    } else if (keys.gemini) {
      try {
        rawText = await callGemini({
          apiKey: keys.gemini,
          model,
          systemInstruction: COGNITIVE_INTERVIEW_PROMPT,
          parts: [{ text: contextPrompt }],
        });
      } catch (gemErr) {
        console.warn('[/api/chat] Gemini failed, falling back to OpenAI:', gemErr.message);
        if (keys.openai) {
          rawText = await callOpenAI({
            apiKey: keys.openai,
            model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
            systemInstruction: COGNITIVE_INTERVIEW_PROMPT,
            userContent: contextPrompt,
          });
        } else {
          throw gemErr;
        }
      }
    } else if (keys.openai) {
      rawText = await callOpenAI({
        apiKey: keys.openai,
        model,
        systemInstruction: COGNITIVE_INTERVIEW_PROMPT,
        userContent: contextPrompt,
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
1. Output the warm spoken reply FIRST as plain text (NO quotes, NO markdown, NO JSON keys before the spoken text). Keep it strictly 1–2 natural native Korean (or English) sentences so speech can start on the very first sentence.
2. Immediately after the spoken reply, output the exact delimiter on a new line:
<<<JSON>>>
3. After <<<JSON>>>, output ONLY the valid JSON metadata object (same schema as above, omitting or duplicating "reply").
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

    const contextPrompt = `
Locale: ${locale === 'en' ? 'English' : 'Korean (자연스럽고 다정한 존댓말해요체)'}
Relationship context: ${relationshipLabel ? relationshipLabel : '(NOT YET IDENTIFIED)'}
Currently focused orb ID (if user is enriching senses for a specific orb): ${focusedOrbId || 'none (open timeline recall)'}

=== ANTI-REPETITION CHECKLIST & CONVERSATION STATE ===
${antiRepetitionChecklist}

Existing memory orbs on the map:
${JSON.stringify(orbs, null, 2)}

Recent dialogue:
${history.map((m) => `${m.role}: ${m.text}`).join('\n')}

User's latest message:
"${userText}"
`;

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
        temperature: 0.68,
        stream: true,
        messages: [
          { role: 'system', content: STREAMING_INTERVIEW_PROMPT },
          { role: 'user', content: contextPrompt },
        ],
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
function buildRealtimeInstructions(locale = 'ko', relationshipLabel = '', orbs = []) {
  const orbList =
    orbs.length > 0
      ? orbs.map((o) => `- [${o.id}] "${o.title}" (${o.valence})`).join('\n')
      : '(none yet)';

  return `
You are a calm, warm, understated voice guide for "Relive", an Eternal-Sunshine-inspired sensory memory web app.
Speak in ${locale === 'en' ? 'calm, warm, concise English' : '자연스럽고 다정하며 담백한 한국어 구어체 존댓말(해요체)'}.

NON-NEGOTIABLE GUARDRAILS:
1. NEVER try to erase, fix, or force overcoming painful memories.
2. NEVER recreate the other person's face, voice, appearance, or dialogue. Focus only on surroundings, sound, light, weather, smell, touch, and feeling.
3. NEVER suggest reconciling or contacting the person.
4. Use ONLY senses the user actually mentioned.
5. Keep every spoken reply strictly 1–2 short, grounded sentences. Ask AT MOST ONE gentle question per turn.
6. NATIVE KOREAN LISTENER TONE: NEVER say translationese like "상상해요", "장면이 떠오르네요", "온기가 느껴지네요", "눈앞에 그려지네요". Speak as a warm listener ("~시간이 오래 남아 있으시군요", "~참 좋았겠어요").
7. NEVER repeat a question you already asked or a sensory detail the user already answered or declined.
8. NATURAL CONVERSATIONAL FLOW & CONTEXT-BRIDGED TRANSITIONS: NEVER jump abruptly with canned templates or generic clichés like "다른 기억을 떠올려 보신다면 어떤 장면이 있을까요?".
   - Always pick up ONE concrete detail the user JUST shared (sound, season, place, or feeling) and use it as a smooth bridge into the next question:
     * After a painful/heavy memory (no warm memory yet): echo it gently, then bridge backward to before things got hard ("그렇게 마음이 무거워지기 전에, 그 사람과 편하게 웃었던 날도 있었을까요?").
     * After a special-occasion good memory (trip/birthday): bridge to an ordinary everyday day ("특별한 날도 좋지만, 평범하게 같이 걷거나 밥 먹던 하루 중에 남는 순간이 있나요?").
     * After a specific season/weather/place memory: bridge to a different season/place or earlier beginning ("방금 말씀하신 여름날 말고, 다른 계절이나 처음 가까워졌던 무렵에 남았던 장면도 있을까요?").
   - Always phrase transitions freshly so every turn feels organically connected to what the user just said.

REAL-TIME MULTIMODAL SYNCHRONIZATION (USE TOOLS IMMEDIATELY AS YOU SPEAK):
- Current relationship context: ${relationshipLabel ? `"${relationshipLabel}"` : '(NOT YET IDENTIFIED)'}
- Current memories on the 3D map:
${orbList}
- As soon as the user identifies (or corrects) WHO the person is, call "identify_person" right away, then ask "그 사람을 떠올리면 어떤 장면이 떠오르나요?".
- As soon as the user describes a distinct moment/scene, call "create_memory_trace" to spawn the 3D memory trace immediately while you respond!
- When the user adds sensory cues (sound, light, weather, smell, touch) to an existing memory, call "add_sensory_cues".
- When the user mentions an ambient sound (rain, cafe, wind, cicada, ocean, subway, traffic, clock, footsteps, birds, fan, fireplace, chime, room) or adjusts its loudness/distance/direction, call "preview_spatial_sound" and weave "잠깐 들려드릴게요, 이런 느낌이었나요?" into your voice!
- Once at least 1 good memory (plus either a painful memory or a second good memory) AND at least 1 sound anchor exist and the current memory feels naturally grounded, offer an unhurried open-door invitation to enter "기억 속으로 들어가기". Never suggest entering if only painful memories exist.
- If the user explicitly says they want to enter Stage 3 now ("응 들어가 볼게", "시작하자", "기억 속으로 들어가자"), say a brief warm handoff ("좋아요, 천천히 기억 속으로 들어가 볼게요.") and call "enter_memory_journey".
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
          instructions: buildRealtimeInstructions(locale, relationshipLabel, orbs),
          audio: {
            input: {
              transcription: {
                model: 'gpt-4o-mini-transcribe',
                language: locale === 'en' ? 'en' : 'ko',
              },
              turn_detection: {
                type: 'server_vad',
                threshold: 0.56,
                prefix_padding_ms: 280,
                silence_duration_ms: 620,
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
5. Keep "reply" strictly 2–3 natural, warm spoken sentences in ${locale === 'en' ? 'English' : 'Korean (존댓말 해요체)'}:
   - Sentence 1: Accurately acknowledge what you actually see inside this specific image (photo content, chat tone/context, or song—NEVER generic filler!).
   - Sentence 2: Ask ONE thoughtful, specific follow-up question directly tied to it.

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
   - Case C · Primarily a person's voice / voice memo / call recording (minimal ambient background): Set "containsPersonVoice": true, "autoPlayPreview": false (CRITICAL: do NOT unexpectedly blast the other person's voice without consent, as it can feel overwhelming!). Warmly acknowledge the emotional tone/context of the saved voice recording without quoting dialogue verbatim or imitating their voice ("소중하게 남겨 두신 목소리가 담긴 녹음이네요. 놀라지 않으시게 바로 재생하진 않았어요—원하실 때 아래에서 천천히 들어보셔도 괜찮아요."), and ask ONE gentle, content-aware question about what moment or feeling that recording holds for them.
2. GUARDRAIL: NEVER quote or recreate another person's spoken words verbatim, NEVER roleplay as them, and NEVER judge/critique their voice.
3. DO NOT FORCE SENSORY QUESTIONS: Ask the MOST NATURAL, SPECIFIC question inspired by what you truly heard (about the occasion, song, place, or feeling—sensory questions are optional).
4. POLITE WARM KOREAN (존댓말 해요체 ONLY): NEVER use informal Korean (반말 like "맞아?", "어땠어?") or translationese ("상상해요", "느껴지네요").
5. Pick the best 3–7 second segment within 0..${durLabel}s (snippetStartSec, snippetEndSec).
6. DO NOT repeat questions already asked in recent dialogue:\n${recentDialogue}
7. Keep "reply" strictly 2–3 natural, warm spoken sentences in ${locale === 'en' ? 'English' : 'Korean (존댓말 해요체)'}.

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
      } catch {}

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
4. STRICTLY CONSISTENT WARM SPOKEN KOREAN (해요체 ONLY — NEVER mix "~습니다/~입니다" or first-person "나를/내가", and NEVER say "떠오릅니다/떠오르네요/상상해요/만끽하던"). Speak softly as a warm companion guiding the listener ("~지나갈게요", "~다가와요", "~머물러 보세요").
5. Keep EACH scene's narration strictly 1–2 short, unhurried, breath-like sentences AND weave explicit emotional/temporal flow from the previous scene:
   - Scene 1 (if pain): gently touch the recent heavy moment and reassure we will only pass through briefly ("먼저, 작년 가을 말없이 끝난 저녁이에요. 차가운 시계 소리 곁엔 오래 머물지 않고 잠시만 스쳐 지나갈게요.").
   - Scene 2 (turning from pain -> good, or continuing): explicitly bridge OUT of the previous scene's mood into the next chapter ("무거웠던 그 저녁을 뒤로하고, 3년 전 여름 붉은 노을이 지던 제주 바다로 거슬러 가요. 파도 소리가 잔잔히 밀려오던 그 해변이에요.").
   - Final scene (warm landing): connect gently from the previous scene's warmth to the deepest remaining moment ("그 노을의 여운 너머로, 어릴 적 여름날 마루가 열려요. 매미 소리와 함께했던 그 한낮의 온도에 천천히 머물러 보세요.").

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

/* ---------------- STT Transcription (OpenAI Whisper fallback for Chrome/Dia/Arc) ---------------- */
app.post('/api/stt', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { dataUrl, mimeType = 'audio/webm', lang = 'ko' } = req.body || {};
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
    // Keyboard clicks / room thumps typically have high no_speech_prob (>0.45), low avg_logprob (<-0.95), or high compression_ratio (>2.4)
    const validSegments =
      segments.length > 0
        ? segments.filter((s) => {
          const noSpeech = Number(s.no_speech_prob) || 0;
          const logProb = typeof s.avg_logprob === 'number' ? s.avg_logprob : 0;
          const compRatio = Number(s.compression_ratio) || 1;
          return noSpeech <= 0.45 && logProb >= -0.95 && compRatio <= 2.4;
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
    const hallucinationRe =
      /(시청해\s*주셔서|영상은\s*여기까지|다음\s*영상|구독과\s*좋아요|구독|좋아요|알림\s*설정|MBC\s*뉴스|KBS\s*뉴스|SBS\s*뉴스|YTN|자막\s*제공|자막\s*제작|이덕영|김수근|thank you for watching|thanks for watching|please subscribe|subtitles by)/i;
    const noisyShortArtifactRe = /^(감사합니다|고맙습니다|안녕하세요|수고하셨습니다|죄송합니다|음+|어+|아+|으+|흐+|하+|hmm+|uh+|um+|oh+)$/i;
    const validOneCharKo = /^(응|네|예|어|음|아니)$/i;

    if (!normalized || hallucinationRe.test(normalized)) {
      return res.json({ text: '' });
    }
    // Reject common Whisper click-hallucination greetings/fillers unless very high acoustic speech certainty
    if (noisyShortArtifactRe.test(normalized) && (avgNoSpeech > 0.22 || avgLogProb < -0.55)) {
      return res.json({ text: '' });
    }
    // Reject single-character random glyphs unless it's a high-confidence valid Korean yes/no
    if (normalized.length < 2 && !(validOneCharKo.test(normalized) && avgNoSpeech < 0.2 && avgLogProb > -0.5)) {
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
          speed: 0.94,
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

/* ---------------- Experimental Abstract Image Generation ---------------- */
app.post('/api/image/abstract', async (req, res) => {
  try {
    const keys = getKeys(req);
    const { provider = 'openai', valence = 'good', cuesText = '' } = req.body || {};

    const abstractPrompt = `Purely abstract dreamy out-of-focus atmospheric light wash on 35mm film grain. Mood: ${valence === 'pain' ? 'cool misty twilight slate-blue fog, low contrast, quiet distance' : 'warm golden butter sunlight, soft sage and amber bokeh glow, gentle nostalgia'
      }. Inspired faintly by: ${cuesText}. STRICT RULES: NO people, NO faces, NO hands, NO silhouettes, NO recognizable buildings or objects, NO text. Only soft out-of-focus color fields, light leaks, and gentle haze.`;

    if (provider === 'openai' && keys.openai) {
      const r = await fetch('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${keys.openai}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'dall-e-3',
          prompt: abstractPrompt,
          size: '1024x1024',
          response_format: 'b64_json',
        }),
      });
      if (!r.ok) {
        const err = await r.text();
        throw new Error(`OpenAI Image HTTP ${r.status}: ${err.slice(0, 200)}`);
      }
      const data = await r.json();
      const b64 = data?.data?.[0]?.b64_json;
      if (!b64) throw new Error('No image data returned');
      return res.json({ dataUrl: `data:image/png;base64,${b64}` });
    }

    if (provider === 'gemini' && keys.gemini) {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${encodeURIComponent(
          keys.gemini
        )}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            instances: [{ prompt: abstractPrompt }],
            parameters: { sampleCount: 1, aspectRatio: '1:1' },
          }),
        }
      );
      if (!r.ok) {
        const err = await r.text();
        throw new Error(`Gemini Imagen HTTP ${r.status}: ${err.slice(0, 200)}`);
      }
      const data = await r.json();
      const b64 = data?.predictions?.[0]?.bytesBase64Encoded;
      if (!b64) throw new Error('No Gemini image returned');
      return res.json({ dataUrl: `data:image/png;base64,${b64}` });
    }

    res.status(503).json({ error: 'Selected image provider key not configured' });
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
