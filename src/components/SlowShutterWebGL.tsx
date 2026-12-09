import React, { useEffect, useRef } from 'react';
import type { ScenePalette } from '../modalities/sceneGradient';

interface SlowShutterWebGLProps {
  palette: ScenePalette;
  intensity?: number;
  inPersonSpace?: boolean;
  isReview?: boolean;
  className?: string;
}

function hexToRgbNorm(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const num = parseInt(clean, 16);
  return [((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255];
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

/**
 * Slow-Shutter Architectural Motion-Blur & 3D Depth Atmosphere Shader
 * Inspired by 35mm long-exposure photography (FERIO / NOIR / ATARA):
 * - Anisotropic horizontally-smeared light & shadow planes at 3 parallax depths
 * - Subtle brushed horizontal shutter streaks
 * - Warm organic film grain and soft lens vignette
 */
const FRAG_SRC = `
precision highp float;

varying vec2 v_uv;

uniform float u_time;
uniform vec2 u_res;
uniform vec2 u_mouse;
uniform float u_depthBoost;

uniform vec3 u_top;
uniform vec3 u_mid;
uniform vec3 u_bot;
uniform vec3 u_c1;
uniform vec3 u_c2;
uniform vec3 u_c3;
uniform vec3 u_c4;
uniform vec3 u_c5;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

// Anisotropic horizontally-stretched FBM for slow-shutter motion blur bands
float horizontalFbm(vec2 p) {
  float v = 0.0;
  float amp = 0.52;
  for (int i = 0; i < 4; i++) {
    v += amp * noise(p);
    p = p * vec2(1.85, 2.15) + vec2(11.3, 4.7);
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = v_uv;
  vec2 aspect = vec2(u_res.x / max(1.0, u_res.y), 1.0);
  float t = u_time * 0.065;

  // 3D parallax camera offsets across 3 depth planes (far / mid / near)
  vec2 pFar  = (uv - 0.5) * aspect + u_mouse * 0.025;
  vec2 pMid  = (uv - 0.5) * aspect + u_mouse * 0.065;
  vec2 pNear = (uv - 0.5) * aspect + u_mouse * 0.115;

  // Base architectural vertical gradient (deep smoked umber/stone to warm light)
  vec3 base = mix(u_bot, u_mid, smoothstep(0.0, 0.52, uv.y));
  base = mix(base, u_top, smoothstep(0.45, 1.0, uv.y));

  // Plane 1 (Far): Wide horizontal architectural light wash (ATARA/NOIR wall glow)
  float bandFar = horizontalFbm(vec2(pFar.x * 0.42 + t * 0.45, pFar.y * 2.4 - t * 0.12));
  float bandFar2 = horizontalFbm(vec2(pFar.x * 0.35 - t * 0.32, pFar.y * 3.1 + 2.4));

  vec3 col = mix(base, u_c1, smoothstep(0.28, 0.85, bandFar) * 0.55);
  col = mix(col, u_c2, smoothstep(0.35, 0.88, bandFar2) * 0.48);

  // Plane 2 (Mid): Sweeping slow-shutter shadow & warm honey reflection planes
  float sweepY = sin(pMid.y * 3.2 + t * 0.7) * 0.5 + 0.5;
  float midStreak = horizontalFbm(vec2(pMid.x * 0.26 + t * 0.6, pMid.y * 4.8 + sweepY * 0.6));
  float darkArch = smoothstep(0.22, 0.72, horizontalFbm(vec2(pMid.x * 0.55 - t * 0.25, pMid.y * 2.1 + 5.1)));

  // Soft passing architectural light beam (diagonal-horizontal shutter drag)
  float beamDist = abs((pMid.y - 0.04) + sin(pMid.x * 1.1 + t) * 0.08);
  float warmBeam = exp(-beamDist * 4.4) * (0.45 + 0.55 * midStreak);
  col = mix(col, u_c3, clamp(warmBeam * 0.72, 0.0, 0.78));

  // Passing dark silhouette depth (like NOIR passing figure / FERIO shadowed monolith)
  float monolithX = exp(-pow((pMid.x - 0.06 * sin(t * 0.8)) * 1.85, 2.0));
  float monolithY = smoothstep(-0.48, -0.15, pMid.y) * smoothstep(0.52, 0.18, pMid.y);
  float monolithMask = monolithX * monolithY * (0.35 + 0.65 * darkArch) * u_depthBoost;
  col = mix(col, u_c5, monolithMask * 0.42);

  // Plane 3 (Near): Delicate fast-moving horizontal brushed light streaks (FERIO shutter texture)
  float fineStreaks = noise(vec2(pNear.x * 1.4 + t * 0.9, uv.y * u_res.y * 0.19));
  float medStreaks = noise(vec2(pNear.x * 0.55 - t * 0.45, uv.y * 38.0));
  col += (fineStreaks - 0.5) * 0.036;
  col = mix(col, u_c4, smoothstep(0.55, 0.95, medStreaks) * 0.16);

  // Lower architectural floor reflection glow (soft horizon depth)
  float floorGlow = smoothstep(0.34, 0.0, uv.y) * (0.4 + 0.6 * midStreak);
  col = mix(col, u_c2 * 1.06, floorGlow * 0.24);

  // Subtle soft-edge photographic vignette for cinema depth
  float distCenter = length((uv - 0.5) * vec2(1.15, 1.0));
  float vignette = smoothstep(0.95, 0.28, distCenter);
  col *= mix(0.76, 1.03, vignette);

  // Tactile 35mm film grain
  float grain = hash(uv * u_res + fract(u_time * 13.7)) - 0.5;
  col += grain * 0.038;

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export const SlowShutterWebGL: React.FC<SlowShutterWebGLProps> = ({
  palette,
  inPersonSpace = false,
  isReview = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const targetColorsRef = useRef({
    top: hexToRgbNorm(palette.top),
    mid: hexToRgbNorm(palette.mid),
    bot: hexToRgbNorm(palette.bot),
    c1: hexToRgbNorm(palette.c1),
    c2: hexToRgbNorm(palette.c2),
    c3: hexToRgbNorm(palette.c3),
    c4: hexToRgbNorm(palette.c4),
    c5: hexToRgbNorm(palette.c5),
  });
  const depthBoostRef = useRef(inPersonSpace ? 1.0 : isReview ? 0.65 : 0.85);

  targetColorsRef.current = {
    top: hexToRgbNorm(palette.top),
    mid: hexToRgbNorm(palette.mid),
    bot: hexToRgbNorm(palette.bot),
    c1: hexToRgbNorm(palette.c1),
    c2: hexToRgbNorm(palette.c2),
    c3: hexToRgbNorm(palette.c3),
    c4: hexToRgbNorm(palette.c4),
    c5: hexToRgbNorm(palette.c5),
  };
  depthBoostRef.current = inPersonSpace ? 0.95 : isReview ? 0.55 : 0.82;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const gl = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      powerPreference: 'default',
      preserveDrawingBuffer: false,
    });
    if (!gl) return;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) return;

    const prog = gl.createProgram();
    if (!prog) return;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
      gl.STATIC_DRAW
    );

    const locPos = gl.getAttribLocation(prog, 'a_pos');
    gl.enableVertexAttribArray(locPos);
    gl.vertexAttribPointer(locPos, 2, gl.FLOAT, false, 0, 0);

    const uniforms = {
      time: gl.getUniformLocation(prog, 'u_time'),
      res: gl.getUniformLocation(prog, 'u_res'),
      mouse: gl.getUniformLocation(prog, 'u_mouse'),
      depthBoost: gl.getUniformLocation(prog, 'u_depthBoost'),
      top: gl.getUniformLocation(prog, 'u_top'),
      mid: gl.getUniformLocation(prog, 'u_mid'),
      bot: gl.getUniformLocation(prog, 'u_bot'),
      c1: gl.getUniformLocation(prog, 'u_c1'),
      c2: gl.getUniformLocation(prog, 'u_c2'),
      c3: gl.getUniformLocation(prog, 'u_c3'),
      c4: gl.getUniformLocation(prog, 'u_c4'),
      c5: gl.getUniformLocation(prog, 'u_c5'),
    };

    const curr = structuredClone(targetColorsRef.current);
    const mouseTarget = { x: 0, y: 0 };
    const mouseSmooth = { x: 0, y: 0 };

    const handlePointerMove = (e: PointerEvent) => {
      mouseTarget.x = (e.clientX / window.innerWidth - 0.5) * 2;
      mouseTarget.y = -(e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', handlePointerMove, { passive: true });

    const resize = () => {
      // Cap DPR to 1.25 for silky 60fps on Retina MacBooks while preserving crisp grain
      const dpr = Math.min(window.devicePixelRatio || 1, 1.25);
      const w = Math.max(1, Math.floor(window.innerWidth * dpr));
      const h = Math.max(1, Math.floor(window.innerHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };
    resize();
    window.addEventListener('resize', resize);

    let rafId = 0;
    const startTs = performance.now();

    const lerp3 = (a: [number, number, number], b: [number, number, number], k: number) => {
      a[0] += (b[0] - a[0]) * k;
      a[1] += (b[1] - a[1]) * k;
      a[2] += (b[2] - a[2]) * k;
    };

    const render = (now: number) => {
      const elapsed = (now - startTs) / 1000;
      const target = targetColorsRef.current;

      // Silky 2.4s liquid color interpolation across scene mood changes
      const k = 0.025;
      lerp3(curr.top, target.top, k);
      lerp3(curr.mid, target.mid, k);
      lerp3(curr.bot, target.bot, k);
      lerp3(curr.c1, target.c1, k);
      lerp3(curr.c2, target.c2, k);
      lerp3(curr.c3, target.c3, k);
      lerp3(curr.c4, target.c4, k);
      lerp3(curr.c5, target.c5, k);

      mouseSmooth.x += (mouseTarget.x - mouseSmooth.x) * 0.035;
      mouseSmooth.y += (mouseTarget.y - mouseSmooth.y) * 0.035;

      gl.uniform1f(uniforms.time, elapsed);
      gl.uniform2f(uniforms.res, canvas.width, canvas.height);
      gl.uniform2f(uniforms.mouse, mouseSmooth.x, mouseSmooth.y);
      gl.uniform1f(uniforms.depthBoost, depthBoostRef.current);

      gl.uniform3fv(uniforms.top, curr.top);
      gl.uniform3fv(uniforms.mid, curr.mid);
      gl.uniform3fv(uniforms.bot, curr.bot);
      gl.uniform3fv(uniforms.c1, curr.c1);
      gl.uniform3fv(uniforms.c2, curr.c2);
      gl.uniform3fv(uniforms.c3, curr.c3);
      gl.uniform3fv(uniforms.c4, curr.c4);
      gl.uniform3fv(uniforms.c5, curr.c5);

      gl.drawArrays(gl.TRIANGLES, 0, 6);
      rafId = requestAnimationFrame(render);
    };

    rafId = requestAnimationFrame(render);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('resize', resize);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      style={{
        position: 'fixed',
        inset: 0,
        width: '100vw',
        height: '100vh',
        zIndex: 0,
        pointerEvents: 'none',
        display: 'block',
      }}
    />
  );
};
