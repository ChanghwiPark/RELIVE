import type { MemoryMapSession } from '../types/memory';

/**
 * Sample Memory Map based directly on the user's persona ("지수 · 4년의 비"):
 *  - Demonstrates reverse chronological playback:
 *      Most recent PAIN ("헤어지던 날의 빗소리") -> J-cut -> Middle GOOD ("가을 오후의 작은 카페")
 *      -> Common-sense bridge / Earliest GOOD ("처음 만난 날의 봄비")
 *  - Includes a direct common sensory bridge (`rain`) so you can hear both
 *    J-cut transitions AND shared-sound continuity!
 */
export function createJisuDemoSession(locale: 'ko' | 'en' = 'ko'): MemoryMapSession {
  const now = Date.now();
  const isKo = locale === 'ko';

  return {
    id: `demo_jisu_${now}`,
    relationshipType: 'ex-partner',
    relationshipLabel: isKo ? '4년 만난 전 연인' : 'Former partner of 4 years',
    title: isKo ? '4년 만난 전 연인과의 기억' : 'Memories with a Former Partner',
    createdAt: now - 1000 * 60 * 60 * 24,
    updatedAt: now,
    journeyCompletedCount: 0,
    painDisposition: 'faded',
    orbs: [
      {
        id: 'orb_first_rain',
        title: isKo ? '처음 만난 날의 봄비' : 'Spring Rain When We First Met',
        periodLabel: isKo ? '4년 전 봄 · 처음' : '4 years ago · First meeting',
        orderIndex: 0,
        valence: 'good',
        summary: isKo
          ? '처마 아래에서 비를 피하다가 우연히 웃음이 터졌던 따뜻한 봄비.'
          : 'Sheltering from spring rain under an awning, warm air and quiet laughter.',
        wordFragments: isKo
          ? ['봄비', '노란 처마 불빛', '젖은 풀냄새', '설레던 온기']
          : ['spring rain', 'warm awning light', 'wet grass', 'warmth'],
        cues: [
          {
            id: 'cue_first_rain',
            category: 'sound',
            label: isKo ? '처마에 떨어지는 봄비' : 'Gentle spring rain',
            detail: isKo ? '가까이서 잔잔하게, 따뜻한 공기 속' : 'Gentle and warm around us',
            soundKey: 'rain',
            bridgeTag: 'rain',
            spatial: { direction: 'around', distance: 'mid', volume: 0.72, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_first_light',
            category: 'light',
            label: isKo ? '가게 창가의 노란 불빛' : 'Warm yellow storefront glow',
            lightHex: '#f5cf7b',
            lightWarmth: 0.85,
            source: 'user',
          },
          {
            id: 'cue_first_smell',
            category: 'smell',
            label: isKo ? '젖은 흙과 풀냄새' : 'Rain-soaked earth and grass',
            source: 'user',
          },
          {
            id: 'cue_first_birds',
            category: 'sound',
            label: isKo ? '멀리 지나가는 발걸음' : 'Soft distant footsteps',
            soundKey: 'footsteps',
            spatial: { direction: 'left', distance: 'far', volume: 0.35, role: 'point' },
            source: 'user',
          },
        ],
        createdAt: now - 3000,
      },
      {
        id: 'orb_warm_cafe',
        title: isKo ? '비 오던 주말의 작은 카페' : 'Quiet Rainy Afternoon Cafe',
        periodLabel: isKo ? '2년째 가을' : 'Second autumn together',
        orderIndex: 1,
        valence: 'good',
        summary: isKo
          ? '창밖으로 빗소리를 들으며 따뜻한 커피 향 속에서 말없이 편안했던 오후.'
          : 'An unhurried afternoon listening to rain outside with warm coffee scent.',
        wordFragments: isKo
          ? ['창밖 빗소리', '커피 향', '오후 햇살', '편안한 숨']
          : ['window rain', 'coffee aroma', 'amber lamp', 'ease'],
        cues: [
          {
            id: 'cue_cafe_rain',
            category: 'sound',
            label: isKo ? '창문 너머 빗소리' : 'Rain outside the window',
            detail: isKo ? '왼쪽 창문 쪽에서 은은하게' : 'Softly from the left window',
            soundKey: 'rain',
            bridgeTag: 'rain',
            spatial: { direction: 'left', distance: 'mid', volume: 0.62, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_cafe_murmur',
            category: 'sound',
            label: isKo ? '작은 카페 웅성거림과 잔 소리' : 'Soft cafe hum and ceramic cups',
            soundKey: 'cafe',
            spatial: { direction: 'right', distance: 'mid', volume: 0.45, role: 'ambient' },
            source: 'user',
          },
          {
            id: 'cue_cafe_smell',
            category: 'smell',
            label: isKo ? '따뜻한 원두 커피 향' : 'Warm roasted coffee scent',
            source: 'user',
          },
          {
            id: 'cue_cafe_light',
            category: 'light',
            label: isKo ? '노을빛이 스며든 창가' : 'Amber afternoon window glow',
            lightHex: '#efc073',
            lightWarmth: 0.9,
            source: 'user',
          },
        ],
        createdAt: now - 2000,
      },
      {
        id: 'orb_last_rain',
        title: isKo ? '헤어지던 날의 빗소리와 침묵' : 'Rain and Silence on the Last Day',
        periodLabel: isKo ? '1년 전 · 마지막' : '1 year ago · The end',
        orderIndex: 2,
        valence: 'pain',
        summary: isKo
          ? '말이 끊긴 몇 달의 끝, 차가운 빗소리와 멀리 지나가는 차 소리만 남았던 저녁.'
          : 'After months of quiet distance, only cold rain and faraway traffic remained.',
        wordFragments: isKo
          ? ['차가운 빗소리', '긴 침묵', '멀어진 차 소리', '흐린 저녁']
          : ['cold rain', 'long silence', 'distant traffic', 'dim dusk'],
        cues: [
          {
            id: 'cue_last_rain',
            category: 'sound',
            label: isKo ? '차가운 빗소리' : 'Cold evening rain',
            detail: isKo ? '멀고 먹먹하게' : 'Far and muffled',
            soundKey: 'rain',
            bridgeTag: 'rain',
            spatial: { direction: 'front', distance: 'far', volume: 0.5, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_last_traffic',
            category: 'sound',
            label: isKo ? '멀리 스쳐가는 도로 차 소리' : 'Distant muffled street traffic',
            soundKey: 'traffic',
            spatial: { direction: 'behind', distance: 'far', volume: 0.32, role: 'ambient' },
            source: 'user',
          },
          {
            id: 'cue_last_light',
            category: 'light',
            label: isKo ? '어둡고 흐린 회청색 저녁' : 'Dim slate-blue evening',
            lightHex: '#465668',
            lightWarmth: 0.2,
            source: 'user',
          },
        ],
        createdAt: now - 1000,
      },
    ],
    messages: [
      {
        id: 'msg_demo_1',
        role: 'ai',
        text: isKo
          ? '마지막의 아픈 기억에서 시작해, 그 너머에 남아 있던 따뜻한 시간까지 천천히 거슬러 갈 준비가 되어 있어요. 기억의 잔상을 눌러 감각을 더 다듬거나, 바로 [이 기억들로 돌아가보기]를 시작해 볼까요?'
          : 'Ready to travel gently backward from the final painful moment to the warm memories still resting beneath it. Click any trace to refine senses or start [Return to these memories].',
        timestamp: now,
      },
    ],
  };
}

/**
 * Curated trio of example memory sessions for the Archive so the 3D gallery
 * constellation and Obsidian graph immediately come alive with rich sensory worlds.
 */
export function createArchiveDemoSessions(locale: 'ko' | 'en' = 'ko'): MemoryMapSession[] {
  const now = Date.now();
  const isKo = locale === 'ko';

  const jisu: MemoryMapSession = {
    ...createJisuDemoSession(locale),
    id: 'demo_archive_jisu',
    createdAt: now - 1000 * 60 * 60 * 72,
    updatedAt: now - 1000 * 60 * 20,
  };

  const friend: MemoryMapSession = {
    id: 'demo_archive_friend',
    relationshipType: 'friend',
    relationshipLabel: isKo ? '멀어진 대학 동기' : 'Distant college friend',
    title: isKo ? '멀어진 대학 동기와의 기억' : 'Memories with a Distant College Friend',
    createdAt: now - 1000 * 60 * 60 * 48,
    updatedAt: now - 1000 * 60 * 60 * 4,
    journeyCompletedCount: 1,
    painDisposition: 'faded',
    orbs: [
      {
        id: 'orb_fr_spring',
        title: isKo ? '벚꽃 날리던 캠퍼스 벤치' : 'Blossoms on the Campus Bench',
        periodLabel: isKo ? '스무 살 봄' : 'First spring',
        orderIndex: 0,
        valence: 'good',
        summary: isKo
          ? '오후 바람에 꽃잎이 흩날리고 멀리 새소리가 들리던 가벼운 봄날.'
          : 'Afternoon breeze carrying petals with distant birdsong.',
        wordFragments: isKo ? ['봄바람', '새소리', '햇살', '가벼운 오후'] : ['spring breeze', 'birds', 'warm sun'],
        cues: [
          {
            id: 'cue_fr_wind1',
            category: 'sound',
            label: isKo ? '나뭇잎 스치는 봄바람' : 'Gentle spring breeze',
            soundKey: 'wind',
            bridgeTag: 'wind',
            spatial: { direction: 'around', distance: 'mid', volume: 0.65, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_fr_birds',
            category: 'sound',
            label: isKo ? '멀리 들리던 새소리' : 'Distant birdsong',
            soundKey: 'birds',
            spatial: { direction: 'right', distance: 'far', volume: 0.4, role: 'point' },
            source: 'user',
          },
          {
            id: 'cue_fr_light',
            category: 'light',
            label: isKo ? '부드러운 오후 햇살' : 'Soft afternoon sunlight',
            lightHex: '#ebd1b2',
            lightWarmth: 0.86,
            source: 'user',
          },
        ],
        createdAt: now - 5000,
      },
      {
        id: 'orb_fr_studio',
        title: isKo ? '새벽 작업실의 선풍기 소리' : 'Late-Night Studio Fan Hum',
        periodLabel: isKo ? '졸업 전 여름밤' : 'Summer night before graduation',
        orderIndex: 1,
        valence: 'good',
        summary: isKo
          ? '늦은 밤 선풍기가 천천히 돌아가고 커피 냄새가 남아 있던 작업실.'
          : 'A quiet studio late at night with a soft electric fan hum.',
        wordFragments: isKo ? ['선풍기 소리', '새벽 공기', '책상 스탠드'] : ['fan hum', 'late night air', 'desk lamp'],
        cues: [
          {
            id: 'cue_fr_fan',
            category: 'sound',
            label: isKo ? '선풍기 돌아가는 소리' : 'Steady room fan hum',
            soundKey: 'fan',
            bridgeTag: 'fan',
            spatial: { direction: 'left', distance: 'near', volume: 0.58, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_fr_lamp',
            category: 'light',
            label: isKo ? '따뜻한 책상 스탠드 불빛' : 'Warm desk lamp glow',
            lightHex: '#e3b37a',
            lightWarmth: 0.82,
            source: 'user',
          },
        ],
        createdAt: now - 4000,
      },
      {
        id: 'orb_fr_winter',
        title: isKo ? '어색하게 돌아서던 겨울 저녁' : 'Cold Winter Walk Apart',
        periodLabel: isKo ? '작년 겨울 · 마지막' : 'Last winter',
        orderIndex: 2,
        valence: 'pain',
        summary: isKo
          ? '찬 바람이 스치고 각자의 발걸음 소리만 또렷했던 겨울 골목.'
          : 'Crisp winter wind and quiet footsteps fading in opposite directions.',
        wordFragments: isKo ? ['찬 바람', '발걸음', '어두운 골목'] : ['cold wind', 'footsteps', 'winter dusk'],
        cues: [
          {
            id: 'cue_fr_wind2',
            category: 'sound',
            label: isKo ? '서늘한 겨울 바람' : 'Cold winter wind',
            soundKey: 'wind',
            bridgeTag: 'wind',
            spatial: { direction: 'front', distance: 'far', volume: 0.52, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_fr_steps',
            category: 'sound',
            label: isKo ? '멀어지는 발걸음 소리' : 'Receding footsteps',
            soundKey: 'footsteps',
            spatial: { direction: 'behind', distance: 'mid', volume: 0.42, role: 'point' },
            source: 'user',
          },
        ],
        createdAt: now - 3000,
      },
    ],
    messages: [
      {
        id: 'msg_demo_friend_1',
        role: 'ai',
        text: isKo
          ? '멀어진 친구와의 세 장면이 차분히 모여 있어요. 기억의 잔상을 움직여 보거나 감각을 더 채워도 좋고, 원하시면 눈을 감고 들어가 보셔도 좋아요.'
          : 'Three moments with your distant friend are gathered here. Feel free to add senses or enter the memory whenever ready.',
        timestamp: now - 3000,
      },
    ],
  };

  const summer: MemoryMapSession = {
    id: 'demo_archive_summer',
    relationshipType: 'family',
    relationshipLabel: isKo ? '어린 시절 가족' : 'Family from childhood',
    title: isKo ? '어린 시절 가족과의 기억' : 'Memories with Childhood Family',
    createdAt: now - 1000 * 60 * 60 * 96,
    updatedAt: now - 1000 * 60 * 60 * 12,
    journeyCompletedCount: 1,
    painDisposition: 'faded',
    orbs: [
      {
        id: 'orb_sum_cicada',
        title: isKo ? '한여름 마루의 매미 소리' : 'Afternoon Cicadas on the Porch',
        periodLabel: isKo ? '어린 시절 여름' : 'Childhood summer',
        orderIndex: 0,
        valence: 'good',
        summary: isKo
          ? '시원한 나무 마루에 누워 매미 소리와 선풍기 바람을 듣던 한낮.'
          : 'Lying on cool wooden floorboards listening to cicadas and a gentle fan.',
        wordFragments: isKo ? ['매미 소리', '나무 마루', '낮잠 햇살'] : ['cicadas', 'wood porch', 'afternoon light'],
        cues: [
          {
            id: 'cue_sum_cicada',
            category: 'sound',
            label: isKo ? '마당 너머 매미 소리' : 'Summer cicadas outside',
            soundKey: 'cicada',
            bridgeTag: 'cicada',
            spatial: { direction: 'around', distance: 'mid', volume: 0.62, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_sum_fan',
            category: 'sound',
            label: isKo ? '잔잔한 선풍기 바람' : 'Soft fan breeze',
            soundKey: 'fan',
            spatial: { direction: 'left', distance: 'near', volume: 0.42, role: 'ambient' },
            source: 'user',
          },
          {
            id: 'cue_sum_light',
            category: 'light',
            label: isKo ? '문틈으로 번진 금빛 햇살' : 'Golden sun through the sliding door',
            lightHex: '#e8dea2',
            lightWarmth: 0.9,
            source: 'user',
          },
        ],
        createdAt: now - 6000,
      },
      {
        id: 'orb_sum_clock',
        title: isKo ? '조용해진 방의 벽시계 소리' : 'Wall Clock in a Quiet Room',
        periodLabel: isKo ? '몇 해 전 가을' : 'A few autumns ago',
        orderIndex: 1,
        valence: 'pain',
        summary: isKo
          ? '해 질 무렵 아무도 없는 거실에 벽시계 소리만 천천히 울리던 시간.'
          : 'Only the steady wall clock ticking inside a quiet dusk room.',
        wordFragments: isKo ? ['벽시계 소리', '빈 방', '해 질 녘'] : ['wall clock', 'quiet room', 'dusk'],
        cues: [
          {
            id: 'cue_sum_clock',
            category: 'sound',
            label: isKo ? '일정한 벽시계 초침 소리' : 'Steady wall clock tick',
            soundKey: 'clock',
            bridgeTag: 'clock',
            spatial: { direction: 'right', distance: 'mid', volume: 0.48, role: 'main' },
            isMainTrigger: true,
            source: 'user',
            confirmed: true,
          },
          {
            id: 'cue_sum_room',
            category: 'sound',
            label: isKo ? '고요한 실내 공기' : 'Quiet indoor stillness',
            soundKey: 'room',
            spatial: { direction: 'around', distance: 'near', volume: 0.35, role: 'ambient' },
            source: 'user',
          },
        ],
        createdAt: now - 5000,
      },
    ],
    messages: [
      {
        id: 'msg_demo_sum_1',
        role: 'ai',
        text: isKo
          ? '여름날 마루의 기억이 보관되어 있어요. 조용한 시계 소리에서 시작해 한여름 매미 소리로 천천히 거슬러 올라가 보실 수 있어요.'
          : 'Your summer porch memories are saved here—ready to step back from the quiet clock to the warm summer cicadas.',
        timestamp: now - 5000,
      },
    ],
  };

  return [jisu, friend, summer];
}
