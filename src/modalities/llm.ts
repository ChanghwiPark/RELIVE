import type { ChatMessage, MemoryOrb, MemoryValence, SensoryCue, SoundSpatial } from '../types/memory';
import { buildApiHeaders, type ModalityConfig } from './config';
import { inferSoundKeyFromText } from './sensoryTranslation';

/**
 * Dialogue & Multimodal AI Modality (Cognitive Interview + Photo/Audio Analysis)
 * -----------------------------------------------------------------------------
 * Supports switching between Gemini, OpenAI, and a built-in Local Cognitive
 * Interview fallback so the app works reliably even without network/API quota.
 *
 * Strictly enforces product guardrails:
 *  - Never erase or force overcoming pain
 *  - Never recreate the person's face, voice, or dialogue
 *  - Never push reconciliation or contacting the person
 *  - Ask sensory-first cognitive interview questions (weather, light, sound+direction/distance, smell, touch, tiny details)
 */

export interface AiTurnResult {
  reply: string;
  identifiedPerson?: {
    type: 'ex-partner' | 'friend' | 'family' | 'other';
    label: string;
    title: string;
  } | null;
  newMemory?: {
    title: string;
    periodLabel: string;
    valence: MemoryValence;
    summary: string;
    orderHint: 'earlier' | 'middle' | 'recent';
    wordFragments: string[];
    cues: Omit<SensoryCue, 'id'>[];
  };
  addedCues?: Omit<SensoryCue, 'id'>[];
  addedFragments?: string[];
  suggestPreviewCue?: {
    label: string;
    soundKey: string;
    sfxPrompt?: string;
    spatial: SoundSpatial;
  };
  suggestJourneyReady?: boolean;
  enterJourneyNow?: boolean;
}

export interface PhotoAnalysisResult {
  reply: string;
  aiSummary: string;
  extractedCues: Omit<SensoryCue, 'id'>[];
  wordFragments: string[];
}

export interface AudioAnalysisResult {
  reply: string;
  aiSummary: string;
  containsPersonVoice?: boolean;
  autoPlayPreview?: boolean;
  snippetStartSec: number;
  snippetEndSec: number;
  snippetDescription: string;
  extractedCues: Omit<SensoryCue, 'id'>[];
  wordFragments: string[];
}

export async function runConversationTurn(params: {
  userText: string;
  relationshipLabel: string;
  orbs: MemoryOrb[];
  focusedOrbId: string | null;
  history: ChatMessage[];
  config: ModalityConfig;
  locale: 'ko' | 'en';
}): Promise<AiTurnResult> {
  const { config } = params;

  if (config.llm.provider !== 'demo-local') {
    try {
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          provider: config.llm.provider,
          model: config.llm.provider === 'gemini' ? config.llm.geminiModel : config.llm.openaiModel,
          locale: params.locale,
          relationshipLabel: params.relationshipLabel,
          userText: params.userText,
          focusedOrbId: params.focusedOrbId,
          orbs: params.orbs.map((o) => ({
            id: o.id,
            title: o.title,
            periodLabel: o.periodLabel,
            valence: o.valence,
            orderIndex: o.orderIndex,
            summary: o.summary,
            wordFragments: o.wordFragments,
            hasPhoto: Boolean(o.photo),
            photoSummary: o.photo?.aiSummary || '',
            hasAudio: Boolean(o.audio),
            audioSummary: o.audio?.aiSummary || o.audio?.snippetDescription || '',
            cues: o.cues.map((c) => ({
              category: c.category,
              label: c.label,
              detail: c.detail || '',
              soundKey: c.soundKey || '',
            })),
          })),
          history: params.history.slice(-30).map((m) => ({
            role: m.role,
            text: m.text,
            orbId: m.orbId || null,
          })),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as AiTurnResult;
        if (data.reply) return data;
      }
    } catch (err) {
      console.warn('[LLM] API call failed, using local cognitive interview engine:', err);
    }
  }

  return runLocalFallbackTurn(params);
}

/**
 * Option 1 (Full Streaming Pipeline): SSE incremental LLM streaming.
 * Streams spoken reply tokens immediately (onDelta) and emits complete
 * sentences (onSentence) so TTS starts on Sentence 1 while Sentence 2
 * and the trailing JSON metadata are still being generated!
 */
export async function runConversationTurnStream(
  params: {
    userText: string;
    relationshipLabel: string;
    orbs: MemoryOrb[];
    focusedOrbId: string | null;
    history: ChatMessage[];
    config: ModalityConfig;
    locale: 'ko' | 'en';
  },
  callbacks: {
    onDelta?: (partialReply: string) => void;
    onSentence?: (sentence: string) => void;
    signal?: AbortSignal;
  }
): Promise<AiTurnResult> {
  const { config } = params;

  if (config.llm.provider !== 'demo-local') {
    try {
      const res = await fetch('/api/chat-stream', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        signal: callbacks.signal,
        body: JSON.stringify({
          model: config.llm.openaiModel,
          locale: params.locale,
          relationshipLabel: params.relationshipLabel,
          userText: params.userText,
          focusedOrbId: params.focusedOrbId,
          orbs: params.orbs.map((o) => ({
            id: o.id,
            title: o.title,
            periodLabel: o.periodLabel,
            valence: o.valence,
            orderIndex: o.orderIndex,
            summary: o.summary,
            wordFragments: o.wordFragments,
            hasPhoto: Boolean(o.photo),
            photoSummary: o.photo?.aiSummary || '',
            hasAudio: Boolean(o.audio),
            audioSummary: o.audio?.aiSummary || o.audio?.snippetDescription || '',
            cues: o.cues.map((c) => ({
              category: c.category,
              label: c.label,
              detail: c.detail || '',
              soundKey: c.soundKey || '',
            })),
          })),
          history: params.history.slice(-30).map((m) => ({
            role: m.role,
            text: m.text,
            orbId: m.orbId || null,
          })),
        }),
      });

      if (res.ok && res.body) {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buf = '';
        let partialReply = '';
        let finalResult: AiTurnResult | null = null;

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) continue;
            const jsonStr = line.slice(5).trim();
            if (!jsonStr) continue;
            let evt: { type: string; text?: string; result?: AiTurnResult; error?: string };
            try {
              evt = JSON.parse(jsonStr);
            } catch {
              continue;
            }
            if (evt.type === 'delta' && evt.text) {
              partialReply += evt.text;
              callbacks.onDelta?.(partialReply);
            } else if (evt.type === 'sentence' && evt.text) {
              callbacks.onSentence?.(evt.text);
            } else if (evt.type === 'done' && evt.result) {
              finalResult = evt.result;
            } else if (evt.type === 'error') {
              throw new Error(evt.error || 'SSE stream error');
            }
          }
        }

        if (finalResult && finalResult.reply) {
          return finalResult;
        }
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        return { reply: '' };
      }
      console.warn('[LLM Stream] Falling back to standard /api/chat:', err);
    }
  }

  const fallback = await runConversationTurn(params);
  if (fallback.reply) {
    callbacks.onDelta?.(fallback.reply);
    callbacks.onSentence?.(fallback.reply);
  }
  return fallback;
}

export async function analyzeUploadedPhoto(params: {
  dataUrl: string;
  mimeType: string;
  focusedOrb: MemoryOrb | null;
  relationshipLabel: string;
  history?: ChatMessage[];
  config: ModalityConfig;
  locale: 'ko' | 'en';
}): Promise<PhotoAnalysisResult> {
  if (params.config.llm.provider !== 'demo-local') {
    try {
      const res = await fetch('/api/analyze-photo', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          provider: params.config.llm.provider,
          model: params.config.llm.provider === 'gemini' ? params.config.llm.geminiModel : params.config.llm.openaiModel,
          locale: params.locale,
          dataUrl: params.dataUrl,
          mimeType: params.mimeType,
          orbTitle: params.focusedOrb?.title || '',
          relationshipLabel: params.relationshipLabel,
          history: (params.history || []).slice(-6).map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as PhotoAnalysisResult;
        if (data.reply) return data;
      }
    } catch (err) {
      console.warn('[LLM] Photo analysis API fallback:', err);
    }
  }

  return {
    reply:
      params.locale === 'ko'
        ? '사진을 천천히 들여다봤어요. 빛과 공기의 결이 참 오래 남을 장면이네요. 이 사진을 찍던 순간, 주변에서는 어떤 소리가 들리고 있었나요?'
        : 'I took in the quiet light and atmosphere in this photo. In the moment it was taken, what sounds were gently filling the air around you?',
    aiSummary: params.locale === 'ko' ? '은은한 빛이 담긴 사진 단서' : 'Soft light atmosphere from photo',
    extractedCues: [
      {
        category: 'light',
        label: params.locale === 'ko' ? '사진 속 빛의 온도' : 'Soft light in photo',
        source: 'photo',
        lightHex: '#ebd49d',
      },
    ],
    wordFragments: [params.locale === 'ko' ? '그날의 빛' : 'that light'],
  };
}

export async function analyzeUploadedAudio(params: {
  dataUrl: string;
  mimeType: string;
  durationSec: number;
  fileName?: string;
  focusedOrb: MemoryOrb | null;
  history?: ChatMessage[];
  config: ModalityConfig;
  locale: 'ko' | 'en';
}): Promise<AudioAnalysisResult> {
  if (params.config.llm.provider !== 'demo-local') {
    try {
      const res = await fetch('/api/analyze-audio', {
        method: 'POST',
        headers: buildApiHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          locale: params.locale,
          dataUrl: params.dataUrl,
          mimeType: params.mimeType,
          durationSec: params.durationSec,
          fileName: params.fileName || '',
          orbTitle: params.focusedOrb?.title || '',
          history: (params.history || []).slice(-6).map((m) => ({ role: m.role, text: m.text })),
        }),
      });
      if (res.ok) {
        const data = (await res.json()) as AudioAnalysisResult;
        if (data.reply) return data;
      }
    } catch (err) {
      console.warn('[LLM] Audio analysis API fallback:', err);
    }
  }

  const start = Math.min(1, Math.max(0, params.durationSec * 0.15));
  const end = Math.min(params.durationSec, start + Math.min(6, Math.max(3, params.durationSec * 0.45)));
  return {
    reply:
      params.locale === 'ko'
        ? `올려주신 녹음을 들어봤어요. ${start.toFixed(1)}초부터 ${end.toFixed(1)}초 사이에 잔잔한 주변 소리가 담겨 있네요. 잠깐 들려드릴게요, 이 소리가 맞으신가요? 이 소리가 들리던 순간 주변 빛깔이나 공기는 어땠는지 기억나세요?`
        : `I listened to your recording and found a clear ambient moment between ${start.toFixed(1)}s and ${end.toFixed(1)}s. Let me play it for you—is this the sound you remember? What did the light or air around you feel like then?`,
    aiSummary: params.locale === 'ko' ? '녹음에서 찾은 주변 소리 구간' : 'Ambient segment found in recording',
    snippetStartSec: Number(start.toFixed(1)),
    snippetEndSec: Number(end.toFixed(1)),
    snippetDescription: params.locale === 'ko' ? '주변 공기와 배경 소리 구간' : 'Background ambient segment',
    extractedCues: [
      {
        category: 'sound',
        label: params.locale === 'ko' ? '녹음 속 주변 소리' : 'Recorded ambient sound',
        source: 'recording',
        spatial: { direction: 'around', distance: 'mid', volume: 0.65, role: 'ambient' },
      },
    ],
    wordFragments: [params.locale === 'ko' ? '그때의 소리' : 'recorded sound'],
  };
}

/**
 * Intelligent local Cognitive Interview fallback (works offline / without API key).
 */
function runLocalFallbackTurn(params: {
  userText: string;
  relationshipLabel: string;
  orbs: MemoryOrb[];
  focusedOrbId: string | null;
  locale: 'ko' | 'en';
}): AiTurnResult {
  const { userText, relationshipLabel, orbs, focusedOrbId, locale } = params;
  const text = userText.trim();
  const isKo = locale === 'ko';

  // If the person hasn't been identified yet, keep gently asking until a person/relationship is mentioned
  if (!relationshipLabel) {
    const exRe = /연인|남자친구|여자친구|남친|여친|애인|전남|전여|사귀|만났던|partner|ex|boyfriend|girlfriend/i;
    const friendRe = /친구|동기|선배|후배|베프|단짝|friend|classmate/i;
    const familyRe = /가족|엄마|아빠|어머니|아버지|부모|언니|오빠|누나|형|동생|할머니|할아버지|family|mom|dad|sister|brother/i;
    const otherPersonRe = /사람|동료|선생님|그\s*사람|그녀|그분|person|someone|colleague|mentor/i;

    if (exRe.test(text) || friendRe.test(text) || familyRe.test(text) || otherPersonRe.test(text)) {
      const type: 'ex-partner' | 'friend' | 'family' | 'other' = exRe.test(text)
        ? 'ex-partner'
        : friendRe.test(text)
        ? 'friend'
        : familyRe.test(text)
        ? 'family'
        : 'other';
      const label =
        type === 'ex-partner'
          ? isKo ? '전 연인' : 'Former partner'
          : type === 'friend'
          ? isKo ? '멀어진 친구' : 'Distant friend'
          : type === 'family'
          ? isKo ? '가족' : 'Family'
          : isKo ? '소중했던 사람' : 'Someone close';
      return {
        reply: isKo
          ? '그 사람과의 시간을 천천히 떠올려 볼게요. 그 사람을 떠올리면 어떤 장면이 떠오르나요?'
          : 'Let’s gently trace back your time with them. When you think of them, what scene comes to mind?',
        identifiedPerson: {
          type,
          label,
          title: isKo ? `${label}과의 기억` : `Memories with ${label}`,
        },
      };
    }

    return {
      reply: isKo
        ? '괜찮아요, 천천히 떠올려 보세요. 요즘 문득 생각나는 한 사람—전 연인이나 친구, 가족 중에 어떤 사람과의 기억을 꺼내보고 싶으신가요?'
        : 'Take your time. Who is the person whose memories you’d like to revisit—a former partner, a friend, or someone in your family?',
      identifiedPerson: null,
    };
  }

  const painPattern = /헤어|싸웠|침묵|아팠|울었|마지막|끝|다퉜|멀어|서운|아픔|슬펐|breakup|hurt|silent|fought|last/i;
  const goodPattern = /처음|웃었|행복|좋았|따뜻|설레|바다|카페|산책|여행|소풍|햇살|first|laugh|warm|happy|good/i;

  if (
    orbs.length >= 1 &&
    /기억\s*속으로\s*들어가|들어가\s*볼|들어가자|들어가고\s*싶|눈\s*감아\s*볼|enter the memory|let's enter/i.test(text)
  ) {
    return {
      reply: isKo
        ? '좋아요, 이제 천천히 기억 속으로 들어가 볼게요.'
        : 'Alright, let’s gently step into your memories now.',
      enterJourneyNow: true,
    };
  }

  const soundKey = inferSoundKeyFromText(text);
  const extractedCues: Omit<SensoryCue, 'id'>[] = [];
  const frags: string[] = [];

  if (soundKey) {
    const dir = /왼쪽|left/.test(text) ? 'left' : /오른쪽|right/.test(text) ? 'right' : /뒤|behind/.test(text) ? 'behind' : 'around';
    const dist = /멀리|저 멀리|작게|far|distant/.test(text) ? 'far' : /가까|바로 옆|near|close/.test(text) ? 'near' : 'mid';
    const soundLabelMap: Record<string, string> = {
      rain: isKo ? '빗소리' : 'Rain',
      cafe: isKo ? '카페 소리' : 'Cafe murmur',
      wind: isKo ? '바람 소리' : 'Wind',
      cicada: isKo ? '매미 소리' : 'Cicadas',
      ocean: isKo ? '파도 소리' : 'Ocean waves',
      subway: isKo ? '지하철 소리' : 'Subway hum',
      traffic: isKo ? '거리 차 소리' : 'Distant street',
      clock: isKo ? '시계 소리' : 'Clock tick',
      birds: isKo ? '새소리' : 'Birds',
      footsteps: isKo ? '발걸음 소리' : 'Footsteps',
      fan: isKo ? '선풍기 소리' : 'Fan hum',
      fireplace: isKo ? '장작 소리' : 'Fireplace',
      chime: isKo ? '잔잔한 음악' : 'Soft music',
      room: isKo ? '조용한 침묵' : 'Quiet room',
    };
    const label = soundLabelMap[soundKey] || (isKo ? '주변 소리' : 'Ambient sound');
    extractedCues.push({
      category: 'sound',
      label,
      detail: text.slice(0, 32),
      soundKey,
      bridgeTag: soundKey,
      spatial: { direction: dir, distance: dist, volume: 0.65, role: 'main' },
      isMainTrigger: true,
      source: 'user',
    });
    frags.push(label);
  }

  if (/노을|햇빛|햇살|가로등|어두|밝|창빛|light|sun|sunset|lamp/.test(text)) {
    const lightLabel = /노을|sunset/.test(text)
      ? isKo ? '노을빛' : 'Sunset glow'
      : /가로등|lamp/.test(text)
      ? isKo ? '가로등 불빛' : 'Streetlamp'
      : /어두|밤|dark/.test(text)
      ? isKo ? '어둑한 빛' : 'Dim light'
      : isKo ? '따뜻한 빛' : 'Warm light';
    extractedCues.push({ category: 'light', label: lightLabel, source: 'user' });
    frags.push(lightLabel);
  }

  if (/냄새|향|커피|비 냄새|smell|scent|coffee/.test(text)) {
    const label = /커피|coffee/.test(text) ? (isKo ? '커피 향' : 'Coffee scent') : (isKo ? '그날의 냄새' : 'That scent');
    extractedCues.push({ category: 'smell', label, source: 'user' });
    frags.push(label);
  }

  if (/따뜻|차갑|습|바람|손|촉감|warm|cold|wet|humid/.test(text)) {
    const label = /따뜻|warm/.test(text) ? (isKo ? '따뜻한 공기' : 'Warm air') : (isKo ? '서늘한 공기' : 'Cool air');
    extractedCues.push({ category: 'touch', label, source: 'user' });
    frags.push(label);
  }

  // If focusing an existing orb, enrich it rather than creating a duplicate unless user explicitly describes a new time
  const mentionsNewScene = /또 다른|다른 날|처음 만|그전에는|예전에는|마지막 날|어느 날|another day|first time|last day/i.test(text);
  if (focusedOrbId && !mentionsNewScene) {
    const focusedOrb = orbs.find((o) => o.id === focusedOrbId);
    const existingCats = new Set([
      ...(focusedOrb?.cues.map((c) => c.category) || []),
      ...extractedCues.map((c) => c.category),
    ]);
    const previewCue = extractedCues.find((c) => c.category === 'sound' && c.soundKey);

    let reply: string;
    if (previewCue) {
      reply = isKo
        ? `${previewCue.label}가 그때 공기를 채우고 있었군요. 잠깐 들려드릴게요—이런 느낌이었어요? 더 조용하거나 멀리서 들렸다면 편하게 알려주세요.`
        : `So ${previewCue.label} was in the air. Let me play a soft preview—did it feel like this? Tell me if it was quieter or farther.`;
    } else if (!existingCats.has('sound')) {
      reply = isKo
        ? '이야기를 들으니 그 시간이 참 정겹게 남아 있으신 것 같아요. 그때 주변에서 작게라도 들리던 소리가 기억나시나요?'
        : 'It sounds like that moment stayed with you warmly. Do you remember any quiet sounds around you then?';
    } else if (!existingCats.has('light') && !existingCats.has('weather')) {
      reply = isKo
        ? '좋아요, 차분히 담아두었어요. 그때의 빛깔이나 날씨 느낌은 어땠는지 기억나시나요?'
        : 'Thank you, I saved that gently. Do you recall the light or weather around you then?';
    } else if (!existingCats.has('smell') && !existingCats.has('touch')) {
      reply = isKo
        ? '선명해지고 있어요. 그때 스쳤던 냄새나 공기의 온도, 손끝의 촉감 중에 떠오르는 게 있을까요?'
        : 'It’s coming into focus. Was there a subtle scent, air temperature, or texture you still remember?';
    } else if (orbs.length < 2) {
      reply = isKo
        ? '이 기억의 결은 충분히 잘 담겼어요. 이제 그 사람과의 또 다른 시기—조금 더 예전에 좋았던 순간이나 다른 날도 떠올려 볼까요?'
        : 'This memory feels nicely gathered now. Would you like to recall another moment with them—perhaps an earlier warm day?';
    } else {
      reply = isKo
        ? '소중한 감각들이 차곡차곡 모였어요. 더 떠올리고 싶은 순간이 있다면 들려주셔도 좋고, 원하시면 기억을 눌러 눈을 감고 들어가 보셔도 좋아요.'
        : 'Those gentle senses are gathered together now. Feel free to share another moment, or tap a memory whenever you’re ready to step inside.';
    }

    return {
      reply,
      addedCues: extractedCues,
      addedFragments: frags,
      suggestPreviewCue: previewCue?.soundKey
        ? {
            label: previewCue.label,
            soundKey: previewCue.soundKey,
            spatial: previewCue.spatial || { direction: 'around', distance: 'mid', volume: 0.65, role: 'main' },
          }
        : undefined,
      suggestJourneyReady: orbs.length >= 2,
    };
  }

  // Create a new memory orb
  const valence: MemoryValence = painPattern.test(text) && !goodPattern.test(text) ? 'pain' : 'good';
  const orderHint =
    /처음|첫|시작|first/i.test(text) ? 'earlier' : valence === 'pain' || /마지막|최근|끝|last/i.test(text) ? 'recent' : 'middle';
  const shortTitle =
    text.length <= 16
      ? text
      : valence === 'pain'
      ? isKo
        ? '마지막으로 아팠던 날'
        : 'A painful final moment'
      : orderHint === 'earlier'
      ? isKo
        ? '처음 좋았던 그날'
        : 'An early warm day'
      : isKo
      ? '함께 편안했던 순간'
      : 'A warm moment together';

  const periodLabel =
    orderHint === 'earlier'
      ? isKo ? '처음 무렵' : 'Early days'
      : orderHint === 'recent'
      ? isKo ? '마지막 무렵' : 'Near the end'
      : isKo ? '함께하던 시간' : 'In the middle';

  const previewCue = extractedCues.find((c) => c.category === 'sound' && c.soundKey);

  const reply = isKo
    ? valence === 'pain'
      ? `그날이 꽤 무겁게 남아 있으셨군요. 아픈 기억의 잔상으로 조용히 올려두었어요. 혹시 그때 주변에서 들리던 소리나 빛깔 중 기억나는 게 있으신가요?`
      : `그 시간이 따뜻하게 남아 있으시네요. 기억의 잔상으로 띄워두었어요. 그때의 날씨나 빛, 주변에서 들리던 작은 소리가 기억나시나요?`
    : valence === 'pain'
    ? `That moment must have weighed heavily on you. I've placed it softly on your map. Do you recall any faint sound or light around you then?`
    : `It sounds like that moment stayed warmly with you. I've added it as a memory trace on your map. Do you recall the light, weather, or any quiet sound around you then?`;

  return {
    reply,
    newMemory: {
      title: shortTitle,
      periodLabel,
      valence,
      summary: text.slice(0, 80),
      orderHint,
      wordFragments: frags.length ? frags : [valence === 'pain' ? (isKo ? '그날의 공기' : 'heavy air') : (isKo ? '따뜻한 순간' : 'warm light')],
      cues: extractedCues,
    },
    suggestPreviewCue: previewCue?.soundKey
      ? {
          label: previewCue.label,
          soundKey: previewCue.soundKey,
          spatial: previewCue.spatial || { direction: 'around', distance: 'mid', volume: 0.65, role: 'main' },
        }
      : undefined,
    suggestJourneyReady: orbs.length >= 1,
  };
}
