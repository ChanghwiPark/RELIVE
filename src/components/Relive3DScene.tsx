import React, { useEffect, useRef } from 'react';
import * as THREE from 'three';
import type { AppScreen, MemoryOrb, MemoryValence, PainDisposition } from '../types/memory';
import type { ScenePalette } from '../modalities/sceneGradient';

export interface Projected3DOrb {
  id: string;
  x: number; // viewport px
  y: number; // viewport px
  width: number; // projected px width
  height: number; // projected px height
  depthScale: number; // perspective scale factor
  visible: boolean;
  worldPos: { x: number; y: number; z: number };
}

export interface Drag3DPreview {
  orbId: string;
  startWorldPos: { x: number; y: number; z: number };
  dxPx: number;
  dyPx: number;
}

export interface CameraOrbit3D {
  yaw: number;   // radians
  pitch: number; // radians
  zoom: number;  // 0.7..1.45
}

interface Relive3DSceneProps {
  screen: AppScreen;
  palette: ScenePalette;
  orbs: MemoryOrb[];
  focusedOrbId: string | null;
  divingOrbId: string | null;
  dragPreview: Drag3DPreview | null;
  cameraOrbit?: CameraOrbit3D;
  painDisposition: PainDisposition;
  reviewSettled: boolean;
  abstractGenEnabled: boolean;
  blurRadiusPx?: number;
  isWaiting?: boolean;
  onProjectFrame?: (projected: Record<string, Projected3DOrb>) => void;
}

/* ============================================================================
   GLSL SHADERS — Slow-Shutter Architectural Motion Blur (FERIO / NOIR / ATARA)
   ============================================================================ */

const COMMON_NOISE_GLSL = `
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise2(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float hFbm(vec2 p) {
  float v = 0.0;
  float a = 0.52;
  for (int i = 0; i < 4; i++) {
    v += a * noise2(p);
    p = p * vec2(1.75, 2.2) + vec2(9.2, 4.1);
    a *= 0.5;
  }
  return v;
}
`;

// 1. Background 3D Architectural Light & Shadow Curtain Shader
const ARCH_VERT = `
varying vec2 vUv;
varying float vDepth;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`;

const ARCH_FRAG = `
precision highp float;
varying vec2 vUv;
varying float vDepth;

uniform float uTime;
uniform float uSeed;
uniform float uOpacity;
uniform vec3 uColorA;
uniform vec3 uColorB;
uniform vec3 uShadow;

${COMMON_NOISE_GLSL}

void main() {
  vec2 uv = vUv;
  float t = uTime * 0.055;

  float band1 = hFbm(vec2(uv.x * 0.65 + t * 0.55 + uSeed, uv.y * 4.4 - t * 0.08));
  float band2 = hFbm(vec2(uv.x * 0.4 - t * 0.35 + uSeed * 1.7, uv.y * 6.8 + 3.1));
  float fineShutter = noise2(vec2(uv.x * 2.2 + t * 0.9, uv.y * 140.0 + uSeed * 11.0));

  vec3 col = mix(uShadow, uColorA, smoothstep(0.22, 0.78, band1));
  col = mix(col, uColorB, smoothstep(0.45, 0.9, band2) * 0.62);
  col += (fineShutter - 0.5) * 0.055;

  float fadeX = smoothstep(0.0, 0.28, uv.x) * smoothstep(1.0, 0.72, uv.x);
  float fadeY = smoothstep(0.0, 0.32, uv.y) * smoothstep(1.0, 0.68, uv.y);
  float mask = fadeX * fadeY * smoothstep(0.18, 0.72, band1 * 0.7 + band2 * 0.45);

  float fogAtten = clamp(1.0 - (vDepth - 6.0) / 26.0, 0.2, 1.0);
  gl_FragColor = vec4(col, mask * uOpacity * fogAtten);
}
`;

// 2. Volumetric Sunlit Air Dust Motes Shader (with Spatial Convergence & Breathing during Waiting)
const DUST_VERT = `
attribute float aSize;
attribute float aPhase;
varying float vAlpha;
varying float vWarmth;
uniform float uTime;
uniform float uPixelRatio;
uniform float uWaiting;
uniform vec3 uGatherTarget;

void main() {
  vec3 pos = position;
  float t = uTime * 0.22 + aPhase;
  pos.x += sin(t * 0.7 + aPhase) * 0.35;
  pos.y += cos(t * 0.55 + aPhase * 1.3) * 0.22;
  pos.z += sin(t * 0.45 + aPhase * 0.7) * 0.28;

  // Spatial convergence & serene inhale/exhale breathing while AI is listening/thinking
  float breath = 0.5 + 0.5 * sin(uTime * 2.2 + aPhase * 0.42);
  if (uWaiting > 0.001) {
    vec3 toP = pos - uGatherTarget;
    float radialShell = 0.34 + 0.28 * fract(aPhase * 2.31) - 0.075 * breath;
    vec3 contracted = toP * mix(1.0, radialShell, uWaiting);
    float swirlDir = mix(-1.0, 1.0, step(0.5, fract(aPhase * 5.13)));
    float swirlAngle = uWaiting * (0.48 + 0.42 * fract(aPhase * 1.73)) * sin(uTime * 0.58 + aPhase)
      + uWaiting * uTime * 0.24 * swirlDir;
    float cs = cos(swirlAngle);
    float sn = sin(swirlAngle);
    vec3 swirled = vec3(
      contracted.x * cs - contracted.z * sn,
      contracted.y * (1.0 - uWaiting * 0.24) + sin(uTime * 1.5 + aPhase * 2.1) * 0.14 * uWaiting,
      contracted.x * sn + contracted.z * cs
    );
    pos = mix(pos, uGatherTarget + swirled, uWaiting);
  }

  vec4 mvPosition = modelViewMatrix * vec4(pos, 1.0);
  float dist = max(1.0, -mvPosition.z);
  float sizeBoost = 1.0 + uWaiting * (0.42 + 0.22 * breath);
  gl_PointSize = clamp((aSize * sizeBoost * uPixelRatio * 26.0) / dist, 1.5, 28.0);

  float twinkle = 0.45 + 0.55 * sin(uTime * (0.9 + uWaiting * 1.05) + aPhase * 4.0);
  float nearFade = smoothstep(0.9, 3.2, dist);
  float farFade = 1.0 - smoothstep(11.0, 22.0, dist);
  float baseAlpha = 0.46 + uWaiting * (0.44 + 0.18 * breath);
  vAlpha = twinkle * nearFade * farFade * baseAlpha;
  vWarmth = mix(fract(aPhase * 3.17), 0.94, uWaiting * 0.72);

  gl_Position = projectionMatrix * mvPosition;
}
`;

const DUST_FRAG = `
precision mediump float;
varying float vAlpha;
varying float vWarmth;
uniform vec3 uWarmColor;
uniform vec3 uCoolColor;

void main() {
  float d = length(gl_PointCoord - vec2(0.5));
  if (d > 0.5) discard;
  float soft = pow(1.0 - d * 2.0, 2.2);
  vec3 col = mix(uCoolColor, uWarmColor, vWarmth);
  gl_FragColor = vec4(col, soft * vAlpha);
}
`;

// 3. 3D Slow-Shutter Memory Impression Shader (Supports Good/Pain + 9-Tap Motion-Blurred Photo!)
const MEMORY_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const MEMORY_FRAG = `
precision highp float;
varying vec2 vUv;

uniform float uTime;
uniform float uSeed;
uniform float uValence;     // 1.0 = warm good memory (ATARA), 0.0 = deep moss-charcoal pain (FERIO)
uniform float uFocus;       // 0.0..1.0 (sharper motion blur when hovered/selected/dragged)
uniform float uSensory;     // 0.0..1.0 (inner core warmth/richness)
uniform float uOpacity;
uniform float uLayer;       // 0.0 = back wide veil, 1.0 = front focal plane
uniform float uHasPhoto;    // 0.0 or 1.0
uniform float uBlurRadius;  // 0.0 .. 18.0 px (from Modality Lab)
uniform sampler2D uPhotoTex;

${COMMON_NOISE_GLSL}

void main() {
  vec2 uv = vUv;
  vec2 c = uv - 0.5;
  float t = uTime * 0.14;

  float streak = hFbm(vec2(uv.x * 1.1 + t * 0.45 + uSeed, uv.y * 5.2 + uSeed));
  float fineLines = noise2(vec2(uv.x * 2.8 - t * 0.6, uv.y * 115.0 + uSeed * 7.0));

  float rx = mix(0.24, 0.36, uValence) + (1.0 - uLayer) * 0.06;
  float ry = mix(0.38, 0.28, uValence) + (1.0 - uLayer) * 0.05;

  float xWarp = (streak - 0.5) * mix(0.24, 0.13, uFocus);
  float distEll = length(vec2((c.x + xWarp) / rx, c.y / ry));

  float coreMask = smoothstep(1.22, 0.12, distEll);
  float horizontalTail = exp(-abs(c.y) * mix(4.2, 5.6, uValence)) * exp(-abs(c.x) * mix(3.4, 2.2, uValence));
  float silhouette = clamp(coreMask * 0.85 + horizontalTail * (0.45 + 0.45 * streak), 0.0, 1.0);

  float edgeFade = smoothstep(0.0, 0.18, uv.x) * smoothstep(1.0, 0.82, uv.x) *
                   smoothstep(0.0, 0.18, uv.y) * smoothstep(1.0, 0.82, uv.y);
  silhouette *= edgeFade;

  vec3 goodOuter = vec3(0.68, 0.42, 0.22);
  vec3 goodMid   = vec3(0.87, 0.69, 0.48);
  vec3 goodCore  = vec3(0.98, 0.94, 0.86);
  vec3 goodCol   = mix(goodOuter, goodMid, smoothstep(0.15, 0.72, streak * 0.5 + coreMask * 0.7));
  goodCol        = mix(goodCol, goodCore, pow(coreMask, 2.0) * (0.35 + 0.55 * uSensory));

  vec3 painOuter = vec3(0.17, 0.21, 0.18);
  vec3 painMid   = vec3(0.09, 0.11, 0.10);
  vec3 painMist  = vec3(0.56, 0.61, 0.58);
  vec3 painCol   = mix(painOuter, painMid, smoothstep(0.15, 0.75, coreMask));
  painCol        = mix(painCol, painMist, smoothstep(0.55, 0.92, streak) * (0.28 + 0.22 * uSensory));

  vec3 baseCol = mix(painCol, goodCol, uValence);
  baseCol += (fineLines - 0.5) * mix(0.065, 0.04, uFocus);

  if (uHasPhoto > 0.5 && uLayer > 0.5) {
    float blurScale = clamp(uBlurRadius / 7.0, 0.0, 2.8);
    float blurNorm = clamp(blurScale, 0.0, 1.0);
    float blurSpan = mix(0.095, 0.042, uFocus) * blurScale;
    vec3 photoAccum = vec3(0.0);
    float wSum = 0.0;
    for (int i = -4; i <= 4; i++) {
      float fi = float(i);
      float w = exp(-0.18 * fi * fi);
      vec2 sampleUv = clamp(uv + vec2(fi * blurSpan * 0.28, (streak - 0.5) * 0.012 * blurScale), 0.02, 0.98);
      photoAccum += texture2D(uPhotoTex, sampleUv).rgb * w;
      wSum += w;
    }
    vec3 photoCol = photoAccum / wSum;
    photoCol = mix(photoCol, baseCol, mix(0.05, 0.28, blurNorm));
    float photoMask = smoothstep(mix(0.06, 0.25, blurNorm), mix(0.38, 0.85, blurNorm), coreMask);
    baseCol = mix(baseCol, photoCol, photoMask * mix(0.98, 0.88, blurNorm));
  }

  float breath = 0.94 + 0.06 * sin(uTime * 0.9 + uSeed * 3.0);
  float alpha = silhouette * uOpacity * breath * mix(0.62, 0.94, uLayer);

  if (alpha < 0.004) discard;
  gl_FragColor = vec4(baseCol, alpha);
}
`;

interface MemoryMeshEntry {
  id: string;
  group: THREE.Group;
  backMat: THREE.ShaderMaterial;
  frontMat: THREE.ShaderMaterial;
  anchorPos: THREE.Vector3;
  vel: THREE.Vector3;
  targetScale: THREE.Vector3;
  targetValence: number;
  targetFocus: number;
  targetSensory: number;
  targetOpacity: number;
  photoUrl?: string;
}

function getOrbSoundTags(orb: MemoryOrb): Set<string> {
  const tags = new Set<string>();
  for (const c of orb.cues) {
    if (c.bridgeTag) tags.add(c.bridgeTag);
    else if (c.soundKey) tags.add(c.soundKey);
  }
  return tags;
}

export const Relive3DScene: React.FC<Relive3DSceneProps> = ({
  screen,
  palette,
  orbs,
  focusedOrbId,
  divingOrbId,
  dragPreview,
  cameraOrbit,
  painDisposition,
  reviewSettled,
  abstractGenEnabled,
  blurRadiusPx = 7,
  isWaiting = false,
  onProjectFrame,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef({
    screen,
    palette,
    orbs,
    focusedOrbId,
    divingOrbId,
    dragPreview,
    cameraOrbit: cameraOrbit || { yaw: 0, pitch: 0, zoom: 1 },
    painDisposition,
    reviewSettled,
    abstractGenEnabled,
    blurRadiusPx,
    isWaiting,
    onProjectFrame,
  });
  stateRef.current = {
    screen,
    palette,
    orbs,
    focusedOrbId,
    divingOrbId,
    dragPreview,
    cameraOrbit: cameraOrbit || { yaw: 0, pitch: 0, zoom: 1 },
    painDisposition,
    reviewSettled,
    abstractGenEnabled,
    blurRadiusPx,
    isWaiting,
    onProjectFrame,
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = window.innerWidth;
    const height = window.innerHeight;

    // 1. Renderer
    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setSize(width, height);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    container.appendChild(renderer.domElement);

    // 2. Scene, Camera & Exponential Atmospheric Fog
    const scene = new THREE.Scene();
    const bgColor = new THREE.Color(stateRef.current.palette.bot);
    scene.background = bgColor;
    const fog = new THREE.FogExp2(bgColor.getHex(), 0.04);
    scene.fog = fog;

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 80);
    camera.position.set(0, 0.15, 9.8);
    const camPos = camera.position.clone();
    const camLook = new THREE.Vector3(0, 0.0, -0.8);
    const camTargetPos = new THREE.Vector3(0, 0.15, 9.8);
    const camTargetLook = new THREE.Vector3(0, 0.0, -0.8);

    // 3. Background 3D Architectural Slow-Shutter Light Planes (5 layered Z-planes)
    const archConfigs = [
      { pos: [0, 0.5, -14.5], rot: [0, 0, 0], size: [36, 18], seed: 1.1, op: 0.72 },
      { pos: [-5.8, 1.2, -10.5], rot: [0, 0.22, 0.02], size: [22, 13], seed: 2.7, op: 0.55 },
      { pos: [5.8, -0.4, -8.5], rot: [0, -0.24, -0.02], size: [20, 12], seed: 4.3, op: 0.52 },
      { pos: [0.4, -0.8, -6.2], rot: [0, 0.06, 0], size: [24, 9.5], seed: 6.1, op: 0.42 },
      { pos: [0, -3.7, -3.5], rot: [-Math.PI / 2 + 0.08, 0, 0], size: [30, 18], seed: 8.5, op: 0.34 },
    ];

    const archMaterials: THREE.ShaderMaterial[] = [];
    const archGeoList: THREE.PlaneGeometry[] = [];
    const colA = new THREE.Color(stateRef.current.palette.c1);
    const colB = new THREE.Color(stateRef.current.palette.c3);
    const colShadow = new THREE.Color(stateRef.current.palette.c5);

    for (const cfg of archConfigs) {
      const geo = new THREE.PlaneGeometry(cfg.size[0], cfg.size[1], 1, 1);
      const mat = new THREE.ShaderMaterial({
        vertexShader: ARCH_VERT,
        fragmentShader: ARCH_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.NormalBlending,
        uniforms: {
          uTime: { value: 0 },
          uSeed: { value: cfg.seed },
          uOpacity: { value: cfg.op },
          uColorA: { value: colA.clone() },
          uColorB: { value: colB.clone() },
          uShadow: { value: colShadow.clone() },
        },
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(cfg.pos[0], cfg.pos[1], cfg.pos[2]);
      mesh.rotation.set(cfg.rot[0], cfg.rot[1], cfg.rot[2]);
      scene.add(mesh);
      archMaterials.push(mat);
      archGeoList.push(geo);
    }

    // 4. Volumetric 3D Air Dust Motes
    const DUST_COUNT = 420;
    const dustPositions = new Float32Array(DUST_COUNT * 3);
    const dustSizes = new Float32Array(DUST_COUNT);
    const dustPhases = new Float32Array(DUST_COUNT);
    for (let i = 0; i < DUST_COUNT; i++) {
      dustPositions[i * 3] = (Math.random() - 0.5) * 24;
      dustPositions[i * 3 + 1] = (Math.random() - 0.5) * 11;
      dustPositions[i * 3 + 2] = -14 + Math.random() * 20;
      dustSizes[i] = 1.2 + Math.random() * 2.8;
      dustPhases[i] = Math.random() * Math.PI * 2;
    }
    const dustGeo = new THREE.BufferGeometry();
    dustGeo.setAttribute('position', new THREE.BufferAttribute(dustPositions, 3));
    dustGeo.setAttribute('aSize', new THREE.BufferAttribute(dustSizes, 1));
    dustGeo.setAttribute('aPhase', new THREE.BufferAttribute(dustPhases, 1));

    const dustMat = new THREE.ShaderMaterial({
      vertexShader: DUST_VERT,
      fragmentShader: DUST_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: {
        uTime: { value: 0 },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.75) },
        uWaiting: { value: 0 },
        uGatherTarget: { value: new THREE.Vector3(0, 0.25, 0.8) },
        uWarmColor: { value: new THREE.Color('#f4dcb5') },
        uCoolColor: { value: new THREE.Color('#d4dbd7') },
      },
    });
    const dustPoints = new THREE.Points(dustGeo, dustMat);
    scene.add(dustPoints);

    // 5. Shared Plane Geometry & Textures for 3D Memory Nodes
    const memoryPlaneGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    const dummyTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    dummyTex.needsUpdate = true;

    const textureLoader = new THREE.TextureLoader();
    const photoTexCache = new Map<string, THREE.Texture>();

    const getOrLoadPhotoTexture = (url: string): THREE.Texture => {
      const existing = photoTexCache.get(url);
      if (existing) return existing;
      const tex = textureLoader.load(url);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.minFilter = THREE.LinearFilter;
      tex.magFilter = THREE.LinearFilter;
      photoTexCache.set(url, tex);
      return tex;
    };

    const createMemoryEntry = (id: string, seed: number): MemoryMeshEntry => {
      const group = new THREE.Group();

      const makeMat = (layerVal: number) =>
        new THREE.ShaderMaterial({
          vertexShader: MEMORY_VERT,
          fragmentShader: MEMORY_FRAG,
          transparent: true,
          depthWrite: false,
          side: THREE.DoubleSide,
          uniforms: {
            uTime: { value: 0 },
            uSeed: { value: seed },
            uValence: { value: 1.0 },
            uFocus: { value: 0.0 },
            uSensory: { value: 0.4 },
            uOpacity: { value: 0.0 },
            uLayer: { value: layerVal },
            uHasPhoto: { value: 0.0 },
            uBlurRadius: { value: 7.0 },
            uPhotoTex: { value: dummyTex },
          },
        });

      const backMat = makeMat(0.0);
      const frontMat = makeMat(1.0);

      const backMesh = new THREE.Mesh(memoryPlaneGeo, backMat);
      backMesh.position.set(0, 0, -0.36);
      backMesh.scale.set(1.22, 1.15, 1);

      const frontMesh = new THREE.Mesh(memoryPlaneGeo, frontMat);
      frontMesh.position.set(0, 0, 0.0);

      group.add(backMesh);
      group.add(frontMesh);
      scene.add(group);

      return {
        id,
        group,
        backMat,
        frontMat,
        anchorPos: new THREE.Vector3(0, 0, 0),
        vel: new THREE.Vector3(0, 0, 0),
        targetScale: new THREE.Vector3(2.8, 1.8, 1),
        targetValence: 1.0,
        targetFocus: 0.0,
        targetSensory: 0.4,
        targetOpacity: 1.0,
      };
    };

    const memoryEntries = new Map<string, MemoryMeshEntry>();

    // Special ambient centerpiece for Start screen or Empty Workspace seed
    const ambientEntry = createMemoryEntry('__ambient_seed__', 3.7);
    ambientEntry.group.position.set(2.3, 0.55, 1.0);
    ambientEntry.group.scale.set(3.5, 2.2, 1);

    // Obsidian-style 3D Graph Connections:
    // (1) Chronological spline thread (whisper-thin bone-white)
    const threadMat = new THREE.LineBasicMaterial({
      color: 0xf5f0e6,
      transparent: true,
      opacity: 0.24,
      depthWrite: false,
    });
    const threadGeo = new THREE.BufferGeometry();
    const threadLine = new THREE.Line(threadGeo, threadMat);
    threadLine.visible = false;
    scene.add(threadLine);

    // (2) Shared-sensory bridge links (warm amber-gold lines between memories sharing a sound!)
    const bridgeMat = new THREE.LineBasicMaterial({
      color: 0xd8be98,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });
    const bridgeGeo = new THREE.BufferGeometry();
    const bridgeLines = new THREE.LineSegments(bridgeGeo, bridgeMat);
    bridgeLines.visible = false;
    scene.add(bridgeLines);

    // Mouse parallax tracking
    const mouseTarget = { x: 0, y: 0 };
    const mouseSmooth = { x: 0, y: 0 };
    const handlePointerMove = (e: PointerEvent) => {
      mouseTarget.x = (e.clientX / window.innerWidth - 0.5) * 2;
      mouseTarget.y = -(e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });

    const handleResize = () => {
      const w = window.innerWidth;
      const h = window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    // Reusable scratch vectors (zero per-frame GC churn!)
    const projCenter = new THREE.Vector3();
    const projRight = new THREE.Vector3();
    const projTop = new THREE.Vector3();
    const camRightVec = new THREE.Vector3();
    const camUpVec = new THREE.Vector3();
    const dragTargetVec = new THREE.Vector3();
    const forceVec = new THREE.Vector3();
    const diffVec = new THREE.Vector3();
    const targetBg = new THREE.Color();
    const targetColA = new THREE.Color();
    const targetColB = new THREE.Color();
    const targetShadow = new THREE.Color();

    let rafId = 0;
    const clock = new THREE.Clock();
    let waitSmooth = 0;
    const gatherTargetSmooth = new THREE.Vector3(0, 0.25, 0.8);
    const desiredGatherTarget = new THREE.Vector3(0, 0.25, 0.8);

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.04, clock.getDelta());
      const elapsed = clock.elapsedTime;
      const st = stateRef.current;

      // Smoothly ramp spatial waiting breath (0..1)
      const waitTarget = st.isWaiting ? 1 : 0;
      const waitK = st.isWaiting ? 1 - Math.exp(-dt * 3.8) : 1 - Math.exp(-dt * 2.4);
      waitSmooth += (waitTarget - waitSmooth) * waitK;
      const waitBreathWave = Math.sin(elapsed * 2.2);

      // 1. Lerp Scene Background, Fog, and Architectural Curtain Colors
      targetBg.set(st.palette.bot);
      targetColA.set(st.palette.c1);
      targetColB.set(st.palette.c3);
      targetShadow.set(st.palette.c5);

      const colorK = 1 - Math.exp(-dt * 1.4);
      bgColor.lerp(targetBg, colorK);
      fog.color.copy(bgColor);

      for (let i = 0; i < archMaterials.length; i++) {
        const m = archMaterials[i];
        m.uniforms.uTime.value = elapsed;
        (m.uniforms.uColorA.value as THREE.Color).lerp(targetColA, colorK);
        (m.uniforms.uColorB.value as THREE.Color).lerp(targetColB, colorK);
        (m.uniforms.uShadow.value as THREE.Color).lerp(targetShadow, colorK);
      }

      dustMat.uniforms.uTime.value = elapsed;

      // 2. Sync Active 3D Memory Nodes & Compute Obsidian Graph Edges
      const showMemories = st.screen === 'workspace' || st.screen === 'review';
      const sortedOrbs = showMemories
        ? [...st.orbs].sort((a, b) => a.orderIndex - b.orderIndex)
        : [];
      const activeIds = new Set(sortedOrbs.map((o) => o.id));

      for (const [id, entry] of memoryEntries.entries()) {
        if (!activeIds.has(id)) {
          scene.remove(entry.group);
          entry.backMat.dispose();
          entry.frontMat.dispose();
          memoryEntries.delete(id);
        }
      }

      const count = sortedOrbs.length;
      const lerpK = 1 - Math.exp(-dt * 5.0);

      // Build adjacency list for Obsidian spring physics (chronological neighbors + shared-sound bridges)
      const neighborIds = new Map<string, Set<string>>();
      const bridgePairs: Array<[string, string]> = [];
      const orbTags = sortedOrbs.map((o) => getOrbSoundTags(o));

      for (let i = 0; i < count; i++) {
        const idA = sortedOrbs[i].id;
        if (!neighborIds.has(idA)) neighborIds.set(idA, new Set());
        if (i + 1 < count) {
          const idB = sortedOrbs[i + 1].id;
          if (!neighborIds.has(idB)) neighborIds.set(idB, new Set());
          neighborIds.get(idA)!.add(idB);
          neighborIds.get(idB)!.add(idA);
        }
        for (let j = i + 1; j < count; j++) {
          let shared = false;
          for (const tag of orbTags[i]) {
            if (orbTags[j].has(tag)) {
              shared = true;
              break;
            }
          }
          if (shared) {
            const idB = sortedOrbs[j].id;
            if (!neighborIds.has(idB)) neighborIds.set(idB, new Set());
            neighborIds.get(idA)!.add(idB);
            neighborIds.get(idB)!.add(idA);
            bridgePairs.push([idA, idB]);
          }
        }
      }

      // Camera basis vectors for 1:1 cursor-plane dragging in 3D space (even when orbited!)
      camRightVec.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
      camUpVec.set(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
      const fovRad = THREE.MathUtils.degToRad(camera.fov);
      const vh = Math.max(1, window.innerHeight);

      // Pass A: Set anchors & shader targets for every node
      sortedOrbs.forEach((orb, idx) => {
        let entry = memoryEntries.get(orb.id);
        if (!entry) {
          entry = createMemoryEntry(orb.id, 1.3 + idx * 2.17);
          const initX = orb.pos3d ? orb.pos3d.x : 0;
          const initY = orb.pos3d ? orb.pos3d.y : 0;
          entry.group.position.set(initX, initY, -4.5);
          memoryEntries.set(orb.id, entry);
        }

        const isDraggingThis = st.screen === 'workspace' && st.dragPreview?.orbId === orb.id;
        const isSelected = st.screen === 'workspace' && orb.id === st.focusedOrbId;

        const normIdx = count <= 1 ? 0.5 : idx / (count - 1);
        const spanX = count <= 1 ? 0 : count === 2 ? 5.6 : count === 3 ? 7.6 : 8.6;
        const defaultX = count <= 1 ? 0 : (normIdx - 0.5) * spanX;
        const defaultZ = count <= 1 ? 0.5 : -2.6 + normIdx * 3.8 + Math.sin(idx * 1.6) * 0.45;
        const defaultY = count <= 1 ? 0.3 : Math.sin(idx * 1.45) * 0.48 + (orb.valence === 'good' ? 0.58 : -0.46);

        let ax = orb.pos3d ? orb.pos3d.x : defaultX;
        let ay = orb.pos3d ? orb.pos3d.y : defaultY;
        let az = orb.pos3d ? orb.pos3d.z : defaultZ;

        // Live valence preview if dragged clearly above/below the warm horizon
        let effectiveValence: MemoryValence = orb.valence;
        if (isDraggingThis && st.dragPreview) {
          const sp = st.dragPreview.startWorldPos;
          const dist = Math.max(2.0, camera.position.distanceTo(dragTargetVec.set(sp.x, sp.y, sp.z)));
          const worldPerPx = (2 * dist * Math.tan(fovRad / 2)) / vh;

          dragTargetVec
            .set(sp.x, sp.y, sp.z)
            .addScaledVector(camRightVec, st.dragPreview.dxPx * worldPerPx)
            .addScaledVector(camUpVec, -st.dragPreview.dyPx * worldPerPx);

          ax = THREE.MathUtils.clamp(dragTargetVec.x, -6.8, 6.8);
          ay = THREE.MathUtils.clamp(dragTargetVec.y, -2.7, 3.1);
          az = THREE.MathUtils.clamp(dragTargetVec.z, -5.0, 3.4);

          if (ay > 0.45) effectiveValence = 'good';
          else if (ay < -0.55) effectiveValence = 'pain';
        }

        const isGood = effectiveValence === 'good';
        const isPain = !isGood;
        const isReleased = st.screen === 'review' && isPain && st.painDisposition === 'released';
        const sensoryCount = orb.cues.length + (orb.photo ? 1 : 0) + (orb.audio ? 1 : 0);
        const sensoryNorm = Math.min(1, sensoryCount / 4);

        let scaleW = isGood ? 3.1 + sensoryNorm * 0.52 : 2.1 + sensoryNorm * 0.35;
        let scaleH = isGood ? 1.85 + sensoryNorm * 0.25 : 2.6 + sensoryNorm * 0.3;
        let opacity = 0.94;

        if (st.screen === 'review') {
          if (st.reviewSettled) {
            if (isPain) {
              ax = defaultX;
              ay = isReleased ? -1.85 : -1.35;
              az = isReleased ? -5.8 : -3.4;
              scaleW = isReleased ? 1.15 : 1.55;
              scaleH = isReleased ? 0.48 : 1.85;
              opacity = isReleased ? 0.38 : 0.52;
            } else {
              ax = defaultX;
              ay = 0.78 + (idx % 2) * 0.32;
              az = 0.8 + (idx % 2) * 0.4;
              scaleW = 3.65;
              scaleH = 2.15;
              opacity = 1.0;
            }
          } else {
            ax = defaultX;
            ay = 0.1;
            az = -0.5;
          }
        } else if (isSelected || isDraggingThis) {
          scaleW *= 1.1;
          scaleH *= 1.1;
        }

        // Subtle sympathetic breath on the focused (or newest) memory node while AI is thinking
        if (
          st.screen === 'workspace' &&
          waitSmooth > 0.01 &&
          (isSelected || (!st.focusedOrbId && idx === count - 1))
        ) {
          const pulse = 1 + waitSmooth * 0.038 * waitBreathWave;
          scaleW *= pulse;
          scaleH *= pulse;
        }

        entry.anchorPos.set(ax, ay, az);
        entry.targetScale.set(scaleW, scaleH, 1);
        entry.targetValence = isGood ? 1.0 : 0.0;
        entry.targetFocus = isSelected || isDraggingThis ? 1.0 : 0.0;
        entry.targetSensory = sensoryNorm;
        entry.targetOpacity = opacity;

        entry.frontMat.uniforms.uBlurRadius.value =
          typeof orb.imageBlurPx === 'number' ? orb.imageBlurPx : st.blurRadiusPx;
        // Bind photo texture directly into 3D GLSL horizontal motion-blur shader
        const imgUrl = orb.photo?.dataUrl || (st.abstractGenEnabled ? orb.abstractImageUrl : undefined);
        if (imgUrl && !isReleased) {
          if (entry.photoUrl !== imgUrl) {
            entry.photoUrl = imgUrl;
            const tex = getOrLoadPhotoTexture(imgUrl);
            entry.frontMat.uniforms.uPhotoTex.value = tex;
          }
          entry.frontMat.uniforms.uHasPhoto.value = 1.0;
        } else {
          entry.frontMat.uniforms.uHasPhoto.value = 0.0;
        }
      });

      // Pass B: Obsidian 3D Elastic Force-Graph Physics Step!
      const draggedId = st.screen === 'workspace' ? st.dragPreview?.orbId || null : null;
      const draggedEntry = draggedId ? memoryEntries.get(draggedId) || null : null;
      const draggedDisplacement = draggedEntry
        ? diffVec.copy(draggedEntry.group.position).sub(
            new THREE.Vector3(
              st.dragPreview!.startWorldPos.x,
              st.dragPreview!.startWorldPos.y,
              st.dragPreview!.startWorldPos.z
            )
          ).clone()
        : null;

      const damping = Math.exp(-dt * 6.2);
      const curvePts: THREE.Vector3[] = [];

      sortedOrbs.forEach((orb, idx) => {
        const entry = memoryEntries.get(orb.id);
        if (!entry) return;

        if (orb.id === draggedId) {
          // Snappy direct 3D follow on the node being held
          entry.group.position.lerp(entry.anchorPos, 1 - Math.exp(-dt * 24));
          entry.vel.set(0, 0, 0);
        } else if (st.screen === 'workspace') {
          forceVec.set(0, 0, 0);

          // 1. Anchor spring (returns softly to saved 3D position + gentle organic hover)
          const breathY = Math.sin(elapsed * 0.65 + idx * 1.45) * 0.08;
          const breathX = Math.cos(elapsed * 0.45 + idx * 1.1) * 0.05;
          forceVec.x += (entry.anchorPos.x + breathX - entry.group.position.x) * 15.0;
          forceVec.y += (entry.anchorPos.y + breathY - entry.group.position.y) * 15.0;
          forceVec.z += (entry.anchorPos.z - entry.group.position.z) * 15.0;

          // 2. Obsidian neighbor elastic tug when a linked node is being dragged!
          if (draggedId && draggedDisplacement && neighborIds.get(orb.id)?.has(draggedId)) {
            forceVec.addScaledVector(draggedDisplacement, 3.6);
          }

          // 3. Soft 3D repulsion so memories part gracefully when dragged near each other
          for (const other of sortedOrbs) {
            if (other.id === orb.id) continue;
            const otherEntry = memoryEntries.get(other.id);
            if (!otherEntry) continue;
            diffVec.copy(entry.group.position).sub(otherEntry.group.position);
            const dist = diffVec.length();
            const minSep = 2.45;
            if (dist > 0.001 && dist < minSep) {
              const push = ((minSep - dist) / minSep) * 11.5;
              forceVec.addScaledVector(diffVec.normalize(), push);
            }
          }

          entry.vel.addScaledVector(forceVec, dt);
          entry.vel.multiplyScalar(damping);
          entry.group.position.addScaledVector(entry.vel, dt);
        } else {
          // Stage 4 smooth settle
          entry.group.position.lerp(entry.anchorPos, lerpK);
        }

        entry.group.scale.lerp(entry.targetScale, lerpK);
        // Billboard softly toward camera so horizontal shutter-drag stays cinematic from any orbit angle
        entry.group.lookAt(camera.position);

        for (const mat of [entry.backMat, entry.frontMat]) {
          mat.uniforms.uTime.value = elapsed;
          mat.uniforms.uValence.value += (entry.targetValence - mat.uniforms.uValence.value) * lerpK;
          mat.uniforms.uFocus.value += (entry.targetFocus - mat.uniforms.uFocus.value) * lerpK;
          mat.uniforms.uSensory.value += (entry.targetSensory - mat.uniforms.uSensory.value) * lerpK;
          mat.uniforms.uOpacity.value += (entry.targetOpacity - mat.uniforms.uOpacity.value) * lerpK;
        }

        curvePts.push(entry.group.position.clone());
      });

      // Update 3D Chronological Spline Thread
      if (st.screen === 'workspace' && curvePts.length >= 2) {
        const curve = new THREE.CatmullRomCurve3(curvePts);
        threadGeo.setFromPoints(curve.getPoints(56));
        threadLine.visible = true;
      } else {
        threadLine.visible = false;
      }

      // Update 3D Shared-Sensory Bridge Lines (Obsidian semantic connections!)
      if (st.screen === 'workspace' && bridgePairs.length > 0) {
        const segPts: THREE.Vector3[] = [];
        for (const [a, b] of bridgePairs) {
          const ea = memoryEntries.get(a);
          const eb = memoryEntries.get(b);
          if (ea && eb) {
            segPts.push(ea.group.position.clone(), eb.group.position.clone());
          }
        }
        bridgeGeo.setFromPoints(segPts);
        bridgeLines.visible = segPts.length >= 2;
      } else {
        bridgeLines.visible = false;
      }

      // 3. Ambient Seed / Start Screen 3D Centerpiece
      const showAmbient = st.screen === 'start' || (st.screen === 'workspace' && count === 0);
      ambientEntry.group.visible = showAmbient;
      if (showAmbient) {
        const isStart = st.screen === 'start';
        const ambientPulse = !isStart ? 1 + waitSmooth * 0.055 * waitBreathWave : 1;
        ambientEntry.anchorPos.set(isStart ? 2.55 : 0.0, isStart ? 0.65 : 0.25, isStart ? 1.1 : 0.8);
        ambientEntry.targetScale.set(
          (isStart ? 3.8 : 3.2) * ambientPulse,
          (isStart ? 2.3 : 2.5) * ambientPulse,
          1
        );
        ambientEntry.group.position.lerp(ambientEntry.anchorPos, lerpK);
        ambientEntry.group.scale.lerp(ambientEntry.targetScale, lerpK);
        ambientEntry.group.lookAt(camera.position);

        for (const mat of [ambientEntry.backMat, ambientEntry.frontMat]) {
          mat.uniforms.uTime.value = elapsed;
          mat.uniforms.uValence.value = isStart ? 0.88 : 0.62 + waitSmooth * 0.16;
          mat.uniforms.uFocus.value = isStart ? 0.25 : 0.25 + waitSmooth * (0.28 + 0.1 * waitBreathWave);
          mat.uniforms.uSensory.value = isStart ? 0.82 : 0.35 + waitSmooth * 0.22;
          const targetAmbientOp = isStart
            ? 0.92
            : 0.58 + waitSmooth * (0.2 + 0.08 * waitBreathWave);
          mat.uniforms.uOpacity.value += (targetAmbientOp - mat.uniforms.uOpacity.value) * lerpK;
          mat.uniforms.uHasPhoto.value = 0.0;
        }
      }

      // Update 3D Dust Spatial Convergence target (focused memory, or newest memory, or ambient center)
      const gatherEntry =
        (st.focusedOrbId ? memoryEntries.get(st.focusedOrbId) : null) ||
        (sortedOrbs.length > 0 ? memoryEntries.get(sortedOrbs[sortedOrbs.length - 1].id) : null);
      if (gatherEntry && st.screen === 'workspace') {
        desiredGatherTarget.copy(gatherEntry.group.position);
      } else {
        desiredGatherTarget.set(0.0, 0.25, 0.8);
      }
      gatherTargetSmooth.lerp(desiredGatherTarget, 1 - Math.exp(-dt * 4.2));
      dustMat.uniforms.uWaiting.value = waitSmooth;
      (dustMat.uniforms.uGatherTarget.value as THREE.Vector3).copy(gatherTargetSmooth);

      // 4. True 3D Camera Motion (User Orbit + Scroll Zoom + Mouse Parallax + Focus Dolly + 3D Dive!)
      mouseSmooth.x += (mouseTarget.x - mouseSmooth.x) * (1 - Math.exp(-dt * 2.8));
      mouseSmooth.y += (mouseTarget.y - mouseSmooth.y) * (1 - Math.exp(-dt * 2.8));

      const divingEntry = st.divingOrbId ? memoryEntries.get(st.divingOrbId) : null;
      const focusedEntry =
        !draggedId && st.focusedOrbId && st.screen === 'workspace'
          ? memoryEntries.get(st.focusedOrbId)
          : null;

      if (divingEntry) {
        camTargetPos.set(
          divingEntry.group.position.x,
          divingEntry.group.position.y,
          divingEntry.group.position.z - 0.6
        );
        camTargetLook.set(
          divingEntry.group.position.x,
          divingEntry.group.position.y,
          divingEntry.group.position.z - 4.0
        );
      } else if (focusedEntry) {
        const orbit = st.cameraOrbit;
        const radius = Math.max(5.6, 6.8 * orbit.zoom);
        const yaw = orbit.yaw + mouseSmooth.x * 0.09;
        const pitch = orbit.pitch + mouseSmooth.y * 0.05;
        const pivotX = focusedEntry.group.position.x * 0.55;
        const pivotY = focusedEntry.group.position.y * 0.45;
        const pivotZ = focusedEntry.group.position.z - 0.3;

        camTargetPos.set(
          pivotX + Math.sin(yaw) * Math.cos(pitch) * radius,
          pivotY + Math.sin(pitch) * radius + 0.15,
          pivotZ + Math.cos(yaw) * Math.cos(pitch) * radius
        );
        camTargetLook.set(pivotX, pivotY, pivotZ);
      } else {
        const orbit = st.screen === 'workspace' ? st.cameraOrbit : { yaw: 0, pitch: 0, zoom: 1 };
        const baseRadius = (st.screen === 'review' ? 10.6 : 10.2) * orbit.zoom;
        const yaw = orbit.yaw + mouseSmooth.x * 0.11;
        const pitch = orbit.pitch + mouseSmooth.y * 0.05;
        const pivotZ = -0.8;

        camTargetPos.set(
          Math.sin(yaw) * Math.cos(pitch) * baseRadius,
          0.15 + Math.sin(pitch) * baseRadius,
          pivotZ + Math.cos(yaw) * Math.cos(pitch) * baseRadius
        );
        camTargetLook.set(mouseSmooth.x * 0.15, 0.0, pivotZ);
      }

      const camK = divingEntry ? 1 - Math.exp(-dt * 3.4) : 1 - Math.exp(-dt * 3.2);
      camPos.lerp(camTargetPos, camK);
      camLook.lerp(camTargetLook, camK);
      camera.position.copy(camPos);
      camera.lookAt(camLook);

      renderer.render(scene, camera);

      // 5. Project 3D Node World Positions -> 2D Screen Pixels (60fps, zero React re-renders)
      if (st.onProjectFrame && showMemories) {
        const vw = window.innerWidth;
        const projected: Record<string, Projected3DOrb> = {};

        for (const [id, entry] of memoryEntries.entries()) {
          projCenter.copy(entry.group.position);
          projCenter.project(camera);

          const halfW = entry.group.scale.x * 0.34;
          const halfH = entry.group.scale.y * 0.36;
          projRight.copy(entry.group.position).addScaledVector(camRightVec, halfW).project(camera);
          projTop.copy(entry.group.position).addScaledVector(camUpVec, halfH).project(camera);

          const cx = (projCenter.x * 0.5 + 0.5) * vw;
          const cy = (-projCenter.y * 0.5 + 0.5) * vh;
          const rx = Math.abs(((projRight.x * 0.5 + 0.5) * vw) - cx) * 2;
          const ry = Math.abs(((-projTop.y * 0.5 + 0.5) * vh) - cy) * 2;

          projected[id] = {
            id,
            x: cx,
            y: cy,
            width: Math.max(96, rx),
            height: Math.max(76, ry),
            depthScale: Math.max(0.65, Math.min(1.25, rx / 220)),
            visible: projCenter.z < 1.0,
            worldPos: {
              x: entry.group.position.x,
              y: entry.group.position.y,
              z: entry.group.position.z,
            },
          };
        }
        st.onProjectFrame(projected);
      }
    };

    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('resize', handleResize);

      for (const entry of memoryEntries.values()) {
        entry.backMat.dispose();
        entry.frontMat.dispose();
      }
      ambientEntry.backMat.dispose();
      ambientEntry.frontMat.dispose();
      memoryPlaneGeo.dispose();
      dummyTex.dispose();
      photoTexCache.forEach((tex) => tex.dispose());
      photoTexCache.clear();
      archMaterials.forEach((m) => m.dispose());
      archGeoList.forEach((g) => g.dispose());
      dustGeo.dispose();
      dustMat.dispose();
      threadGeo.dispose();
      threadMat.dispose();
      bridgeGeo.dispose();
      bridgeMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 0,
        pointerEvents: 'none',
        overflow: 'hidden',
      }}
    />
  );
};
