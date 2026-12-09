/**
 * Relive Design Tokens — Slow-Shutter Film & Architectural Motion Blur
 * Inspired by 35mm long-exposure photography (FERIO / NOIR / ATARA):
 * smoked espresso-umber depths, brushed honey-cedar light beams,
 * moss-charcoal mist, and crisp bone-white editorial typography.
 */

export const RELIVE_TOKENS = {
  colors: {
    canvasBase: '#2a2018',
    canvasDeep: '#1a1410',
    cedarWarm: '#b88c60',
    amberBeam: '#d8be98',
    mossMist: '#454f49',
    ink: '#f5f0e6',
    inkSoft: 'rgba(245, 240, 230, 0.78)',
    inkMuted: 'rgba(245, 240, 230, 0.52)',
    inkFaint: 'rgba(245, 240, 230, 0.28)',
    glassBg: 'rgba(24, 19, 15, 0.44)',
    glassBgStrong: 'rgba(24, 19, 15, 0.72)',
    glassBorder: 'rgba(245, 240, 230, 0.16)',
    stopCoral: '#d96b52',
  },
  fonts: {
    serif: '"Cormorant Garamond", "Iowan Old Style", "Palatino", "Nanum Myeongjo", "AppleMyungjo", serif',
    sans: '"Helvetica Neue", "SF Pro Display", "Apple SD Gothic Neo", "Noto Sans KR", sans-serif',
    mono: 'ui-monospace, "SF Mono", Menlo, monospace',
  },
  easings: {
    pop: 'cubic-bezier(0.22, 1, 0.36, 1)',
    organic: 'cubic-bezier(0.25, 0.9, 0.35, 1)',
    dive: 'cubic-bezier(0.7, 0, 0.3, 1)',
  },
} as const;
