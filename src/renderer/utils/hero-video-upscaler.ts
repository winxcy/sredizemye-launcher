/**
 * Real-time WebGL video upscaler & adaptive sharpener for launcher HeroBackground.
 *
 * Implements a 2-pass AMD FidelityFX Super Resolution 1.0 (FSR 1.0) pipeline:
 *   Pass 1 (EASU): Edge-Adaptive Spatial Upsampling — 12-tap edge-directed elliptical
 *     Lanczos-2 resampling with 4-tap min/max anti-ringing clamp. Eliminates bilinear blur
 *     and diagonal staircase artifacts without adding halos.
 *   Pass 2 (Dual-Radius RCAS + IGN Dither): Robust Contrast-Adaptive Sharpening tuned to
 *     both source-texel scale (recovering low-bitrate VP9 texture softness) and output-pixel
 *     scale (crispening edges), with a smooth flat-region noise gate (preventing VP9
 *     macroblock amplification in skies/clouds) and 1/255 interleaved gradient noise dither.
 *
 * Uses GLSL ES 1.00 so it runs cleanly on both WebGL2 and WebGL1 contexts.
 */

export interface CoverUvTransform {
  uvScaleX: number;
  uvScaleY: number;
  uvOffsetX: number;
  uvOffsetY: number;
  /** Output pixels per source video texel along the uniform object-cover scale factor. */
  scaleRatio: number;
}

export interface CanvasBackingSize {
  width: number;
  height: number;
}

export interface RcasParams {
  /** Whether Pass 1 should use 12-tap EASU (true for upscaling/near-1:1) or 4-tap downscale filter. */
  useEasu: boolean;
  /** Fine 1-pixel RCAS sharpness [0..1]. */
  sharpFine: number;
  /** Medium source-texel-matched RCAS sharpness [0..1]. */
  sharpMed: number;
  /** Medium RCAS tap stride in output pixels. */
  medStepPx: number;
  /** Blend weight [0..1] of medium-radius detail restoration. */
  medBlend: number;
}

export const DEFAULT_MAX_BACKING_WIDTH = 2560;
export const DEFAULT_MAX_BACKING_HEIGHT = 1440;
export const DEFAULT_MAX_DPR = 2;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Exact `object-fit: cover; object-position: center` UV crop & scale factor.
 */
export function computeCoverUvTransform(
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number,
): CoverUvTransform {
  const safeSrcW = Math.max(1, srcW);
  const safeSrcH = Math.max(1, srcH);
  const safeDstW = Math.max(1, dstW);
  const safeDstH = Math.max(1, dstH);

  const srcAspect = safeSrcW / safeSrcH;
  const dstAspect = safeDstW / safeDstH;

  let uvScaleX = 1;
  let uvScaleY = 1;
  let uvOffsetX = 0;
  let uvOffsetY = 0;

  if (dstAspect > srcAspect) {
    // Destination is wider than video: fit width, crop top & bottom equally.
    uvScaleY = srcAspect / dstAspect;
    uvOffsetY = (1 - uvScaleY) * 0.5;
  } else if (dstAspect < srcAspect) {
    // Destination is narrower/taller than video: fit height, crop left & right equally.
    uvScaleX = dstAspect / srcAspect;
    uvOffsetX = (1 - uvScaleX) * 0.5;
  }

  const scaleRatio = Math.max(safeDstW / safeSrcW, safeDstH / safeSrcH);
  return { uvScaleX, uvScaleY, uvOffsetX, uvOffsetY, scaleRatio };
}

/**
 * Compute capped backing-store pixel size preserving the exact container aspect ratio.
 */
export function computeCanvasBackingSize(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
  maxWidth = DEFAULT_MAX_BACKING_WIDTH,
  maxHeight = DEFAULT_MAX_BACKING_HEIGHT,
): CanvasBackingSize {
  const safeW = Math.max(1, cssWidth);
  const safeH = Math.max(1, cssHeight);
  const dpr = clamp(Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1, 1, DEFAULT_MAX_DPR);

  let width = safeW * dpr;
  let height = safeH * dpr;

  const limitScale = Math.min(1, maxWidth / width, maxHeight / height);
  width *= limitScale;
  height *= limitScale;

  return {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(height)),
  };
}

/**
 * Derive adaptive Pass 1 / Pass 2 sharpening parameters from the effective upscale ratio.
 *
 * - For 576p/720p backgrounds (scaleRatio ~1.1x–2.5x): full EASU + dual-radius RCAS.
 * - For native 4K custom videos downscaled into a small 1x window (scaleRatio < 0.85):
 *   switches Pass 1 to smooth 4-tap downscale and dials back RCAS to avoid oversharpening.
 */
export function computeRcasParams(scaleRatio: number): RcasParams {
  const safeScale = Number.isFinite(scaleRatio) && scaleRatio > 0 ? scaleRatio : 1;
  const useEasu = safeScale >= 0.85;

  if (!useEasu) {
    // Downscaling a high-res custom video: gentle micro-crispness only.
    const downFactor = smoothstep(0.4, 0.85, safeScale);
    return {
      useEasu: false,
      sharpFine: 0.28 + 0.27 * downFactor,
      sharpMed: 0,
      medStepPx: 1,
      medBlend: 0,
    };
  }

  // Smoothly engage source-texel-scale RCAS once output exceeds ~1.12x source resolution.
  const medBlend = smoothstep(1.12, 1.75, safeScale);
  const medStepPx = clamp(safeScale * 0.92, 1.0, 2.4);

  // Slightly stronger fine RCAS near 1:1 (where fine tap IS source-texel scale),
  // transitioning smoothly into dual-radius balance at 1.5x–2.5x.
  const sharpFine = 0.78 - 0.08 * medBlend;
  const sharpMed = 0.88;

  return {
    useEasu: true,
    sharpFine,
    sharpMed,
    medStepPx,
    medBlend,
  };
}

const FULLSCREEN_VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;

void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

// Pass 1: AMD FidelityFX FSR 1.0 EASU (12-tap edge-adaptive Lanczos-2) with object-cover mapping.
// Keeps UNPACK_FLIP_Y_WEBGL = false on the video upload for Chromium zero-copy fast path
// and flips Y here (screen top vUv.y=1 -> video top uv.y=0).
const EASU_FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D uVideo;
uniform vec2 uSrcSize;
uniform vec2 uInvSrcSize;
uniform vec2 uUvScale;
uniform vec2 uUvOffset;
uniform vec2 uInvDstSize;
uniform float uUseEasu;

varying vec2 vUv;

float fsrLuma(vec3 c) {
  return 0.5 * c.g + 0.25 * (c.r + c.b);
}

vec3 fetchTexel(vec2 baseTexel, vec2 offset) {
  vec2 tc = clamp(baseTexel + offset, vec2(0.0), uSrcSize - vec2(1.0));
  return texture2D(uVideo, (tc + vec2(0.5)) * uInvSrcSize).rgb;
}

void easuSet(
  inout vec2 dir,
  inout float len,
  float w,
  float lA,
  float lB,
  float lC,
  float lD,
  float lE
) {
  float lenX = max(abs(lD - lC), abs(lC - lB));
  float dirX = lD - lB;
  dir.x += dirX * w;
  lenX = clamp(abs(dirX) / max(lenX, 1e-6), 0.0, 1.0);
  lenX *= lenX;

  float lenY = max(abs(lE - lC), abs(lC - lA));
  float dirY = lE - lA;
  dir.y += dirY * w;
  lenY = clamp(abs(dirY) / max(lenY, 1e-6), 0.0, 1.0);
  lenY *= lenY;

  len += (lenX + lenY) * w;
}

void easuTap(
  inout vec3 aC,
  inout float aW,
  vec2 off,
  vec2 dir,
  vec2 len2,
  float lob,
  float clp,
  vec3 c
) {
  vec2 v;
  v.x = off.x * dir.x + off.y * dir.y;
  v.y = off.x * (-dir.y) + off.y * dir.x;
  v *= len2;
  float d2 = min(dot(v, v), clp);
  float wB = (2.0 / 5.0) * d2 - 1.0;
  float wA = lob * d2 - 1.0;
  wB *= wB;
  wA *= wA;
  wB = (25.0 / 16.0) * wB - (25.0 / 16.0 - 1.0);
  float w = wB * wA;
  aC += c * w;
  aW += w;
}

void main() {
  vec2 videoUv = uUvOffset + vec2(vUv.x, 1.0 - vUv.y) * uUvScale;

  if (uUseEasu < 0.5) {
    // 4-tap rotated-grid supersampled downscale for high-res custom videos in small windows.
    vec2 stepUv = uUvScale * uInvDstSize * 0.35;
    vec3 c0 = texture2D(uVideo, videoUv + vec2(-stepUv.x, -stepUv.y * 0.5)).rgb;
    vec3 c1 = texture2D(uVideo, videoUv + vec2( stepUv.x,  stepUv.y * 0.5)).rgb;
    vec3 c2 = texture2D(uVideo, videoUv + vec2( stepUv.x * 0.5, -stepUv.y)).rgb;
    vec3 c3 = texture2D(uVideo, videoUv + vec2(-stepUv.x * 0.5,  stepUv.y)).rgb;
    gl_FragColor = vec4((c0 + c1 + c2 + c3) * 0.25, 1.0);
    return;
  }

  vec2 pp = videoUv * uSrcSize - vec2(0.5);
  vec2 fp = floor(pp);
  vec2 sub = pp - fp;

  // 12-tap cross footprint around the 2x2 center quad (f, g, j, k):
  //     b c
  //   e f g h
  //   i j k l
  //     n o
  vec3 b = fetchTexel(fp, vec2( 0.0, -1.0));
  vec3 c = fetchTexel(fp, vec2( 1.0, -1.0));
  vec3 e = fetchTexel(fp, vec2(-1.0,  0.0));
  vec3 f = fetchTexel(fp, vec2( 0.0,  0.0));
  vec3 g = fetchTexel(fp, vec2( 1.0,  0.0));
  vec3 h = fetchTexel(fp, vec2( 2.0,  0.0));
  vec3 i = fetchTexel(fp, vec2(-1.0,  1.0));
  vec3 j = fetchTexel(fp, vec2( 0.0,  1.0));
  vec3 k = fetchTexel(fp, vec2( 1.0,  1.0));
  vec3 l = fetchTexel(fp, vec2( 2.0,  1.0));
  vec3 n = fetchTexel(fp, vec2( 0.0,  2.0));
  vec3 o = fetchTexel(fp, vec2( 1.0,  2.0));

  float bL = fsrLuma(b); float cL = fsrLuma(c);
  float eL = fsrLuma(e); float fL = fsrLuma(f); float gL = fsrLuma(g); float hL = fsrLuma(h);
  float iL = fsrLuma(i); float jL = fsrLuma(j); float kL = fsrLuma(k); float lL = fsrLuma(l);
  float nL = fsrLuma(n); float oL = fsrLuma(o);

  vec2 dir = vec2(0.0);
  float len = 0.0;
  easuSet(dir, len, (1.0 - sub.x) * (1.0 - sub.y), bL, eL, fL, gL, jL);
  easuSet(dir, len, sub.x * (1.0 - sub.y),         cL, fL, gL, hL, kL);
  easuSet(dir, len, (1.0 - sub.x) * sub.y,         fL, iL, jL, kL, nL);
  easuSet(dir, len, sub.x * sub.y,                 gL, jL, kL, lL, oL);

  float dirR = dot(dir, dir);
  if (dirR < (1.0 / 32768.0)) {
    dir = vec2(1.0, 0.0);
  } else {
    dir *= inversesqrt(dirR);
  }

  len *= 0.5;
  len *= len;

  float stretch = dot(dir, dir) / max(abs(dir.x), abs(dir.y));
  vec2 len2 = vec2(1.0 + (stretch - 1.0) * len, 1.0 - 0.5 * len);
  float lob = 0.5 + ((1.0 / 4.0 - 0.04) - 0.5) * len;
  float clp = 1.0 / lob;

  vec3 aC = vec3(0.0);
  float aW = 0.0;
  easuTap(aC, aW, vec2( 0.0, -1.0) - sub, dir, len2, lob, clp, b);
  easuTap(aC, aW, vec2( 1.0, -1.0) - sub, dir, len2, lob, clp, c);
  easuTap(aC, aW, vec2(-1.0,  0.0) - sub, dir, len2, lob, clp, e);
  easuTap(aC, aW, vec2( 0.0,  0.0) - sub, dir, len2, lob, clp, f);
  easuTap(aC, aW, vec2( 1.0,  0.0) - sub, dir, len2, lob, clp, g);
  easuTap(aC, aW, vec2( 2.0,  0.0) - sub, dir, len2, lob, clp, h);
  easuTap(aC, aW, vec2(-1.0,  1.0) - sub, dir, len2, lob, clp, i);
  easuTap(aC, aW, vec2( 0.0,  1.0) - sub, dir, len2, lob, clp, j);
  easuTap(aC, aW, vec2( 1.0,  1.0) - sub, dir, len2, lob, clp, k);
  easuTap(aC, aW, vec2( 2.0,  1.0) - sub, dir, len2, lob, clp, l);
  easuTap(aC, aW, vec2( 0.0,  2.0) - sub, dir, len2, lob, clp, n);
  easuTap(aC, aW, vec2( 1.0,  2.0) - sub, dir, len2, lob, clp, o);

  vec3 min4 = min(min(f, g), min(j, k));
  vec3 max4 = max(max(f, g), max(j, k));
  vec3 color = clamp(aC / max(aW, 1e-6), min4, max4);

  gl_FragColor = vec4(color, 1.0);
}
`;

// Pass 2: Dual-Radius Adaptive RCAS + Flat-Sky Noise Gate + Anti-Banding IGN Dither.
const RCAS_FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D uUpscaled;
uniform vec2 uInvDstSize;
uniform float uSharpFine;
uniform float uSharpMed;
uniform float uMedStepPx;
uniform float uMedBlend;

varying vec2 vUv;

float fsrLuma(vec3 c) {
  return 0.5 * c.g + 0.25 * (c.r + c.b);
}

vec3 rcasCore(vec3 e, vec3 b, vec3 d, vec3 f, vec3 h, float sharpness, float gateLow, float gateHigh) {
  float bL = fsrLuma(b);
  float dL = fsrLuma(d);
  float eL = fsrLuma(e);
  float fL = fsrLuma(f);
  float hL = fsrLuma(h);

  float lMax = max(max(max(bL, dL), max(fL, hL)), eL);
  float lMin = min(min(min(bL, dL), min(fL, hL)), eL);
  float lRange = lMax - lMin;

  // Built-in RCAS impulse/noise attenuation
  float nz = 0.25 * (bL + dL + fL + hL) - eL;
  nz = clamp(abs(nz) / max(lRange, 1e-4), 0.0, 1.0);
  nz = -0.5 * nz + 1.0;

  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));

  vec3 hitMin = min(mn4, e) / max(4.0 * mx4, vec3(1e-5));
  vec3 hitMax = (vec3(1.0) - max(mx4, e)) / min(4.0 * mn4 - vec3(4.0), vec3(-1e-5));
  vec3 lobeRgb = max(-hitMin, hitMax);
  float lobeMax = max(lobeRgb.r, max(lobeRgb.g, lobeRgb.b));

  // FSR_RCAS_LIMIT = 0.25 - 1/16 = 0.1875
  float lobe = max(-0.1875, min(lobeMax, 0.0)) * sharpness;

  // Smooth low-contrast noise gate: keeps smooth skies & dark clouds free of VP9 macroblock noise
  float gate = smoothstep(gateLow, gateHigh, lRange);
  float w = lobe * nz * gate;

  return clamp((w * (b + d + f + h) + e) / (4.0 * w + 1.0), 0.0, 1.0);
}

void main() {
  vec3 e = texture2D(uUpscaled, vUv).rgb;

  // Fine 1-pixel cross
  vec2 dx1 = vec2(uInvDstSize.x, 0.0);
  vec2 dy1 = vec2(0.0, uInvDstSize.y);
  vec3 b1 = texture2D(uUpscaled, vUv - dy1).rgb;
  vec3 d1 = texture2D(uUpscaled, vUv - dx1).rgb;
  vec3 f1 = texture2D(uUpscaled, vUv + dx1).rgb;
  vec3 h1 = texture2D(uUpscaled, vUv + dy1).rgb;

  vec3 fineOut = rcasCore(e, b1, d1, f1, h1, uSharpFine, 0.015, 0.055);
  vec3 result = fineOut;

  if (uMedBlend > 0.01 && uSharpMed > 0.01) {
    vec2 dx2 = vec2(uInvDstSize.x * uMedStepPx, 0.0);
    vec2 dy2 = vec2(0.0, uInvDstSize.y * uMedStepPx);
    vec3 b2 = texture2D(uUpscaled, vUv - dy2).rgb;
    vec3 d2 = texture2D(uUpscaled, vUv - dx2).rgb;
    vec3 f2 = texture2D(uUpscaled, vUv + dx2).rgb;
    vec3 h2 = texture2D(uUpscaled, vUv + dy2).rgb;

    vec3 medOut = rcasCore(e, b2, d2, f2, h2, uSharpMed, 0.022, 0.072);

    vec3 deltaMed = (medOut - e) * uMedBlend;
    vec3 deltaFine = (fineOut - e) * mix(1.0, 0.85, uMedBlend);
    vec3 combined = e + deltaMed + deltaFine;

    // Strict 9-tap neighborhood clamp: guarantees zero bright/dark ringing halos
    vec3 mn = min(min(min(b1, d1), min(f1, h1)), e);
    vec3 mx = max(max(max(b1, d1), max(f1, h1)), e);
    mn = min(min(min(b2, d2), min(f2, h2)), mn);
    mx = max(max(max(b2, d2), max(f2, h2)), mx);
    result = clamp(combined, mn, mx);
  }

  // Imperceptible 1/255 interleaved gradient noise dither to prevent 8-bit sky gradient banding
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  result = clamp(result + (ign - 0.5) / 255.0, 0.0, 1.0);

  gl_FragColor = vec4(result, 1.0);
}
`;

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error('Failed to create WebGL shader');
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) || 'unknown shader error';
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile failed: ${info}`);
  }
  return shader;
}

function createProgram(gl: WebGLRenderingContext, vsSource: string, fsSource: string): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    throw new Error('Failed to create WebGL program');
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.bindAttribLocation(program, 0, 'aPos');
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program) || 'unknown link error';
    gl.deleteProgram(program);
    throw new Error(`WebGL program link failed: ${info}`);
  }
  return program;
}

interface EasuUniforms {
  uVideo: WebGLUniformLocation | null;
  uSrcSize: WebGLUniformLocation | null;
  uInvSrcSize: WebGLUniformLocation | null;
  uUvScale: WebGLUniformLocation | null;
  uUvOffset: WebGLUniformLocation | null;
  uInvDstSize: WebGLUniformLocation | null;
  uUseEasu: WebGLUniformLocation | null;
}

interface RcasUniforms {
  uUpscaled: WebGLUniformLocation | null;
  uInvDstSize: WebGLUniformLocation | null;
  uSharpFine: WebGLUniformLocation | null;
  uSharpMed: WebGLUniformLocation | null;
  uMedStepPx: WebGLUniformLocation | null;
  uMedBlend: WebGLUniformLocation | null;
}

export class HeroVideoUpscaler {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private easuProgram: WebGLProgram | null = null;
  private rcasProgram: WebGLProgram | null = null;
  private easuUniforms!: EasuUniforms;
  private rcasUniforms!: RcasUniforms;
  private quadBuffer: WebGLBuffer | null = null;
  private videoTexture: WebGLTexture | null = null;
  private fboTexture: WebGLTexture | null = null;
  private fbo: WebGLFramebuffer | null = null;
  private fboWidth = 0;
  private fboHeight = 0;
  private lastVideoFilterLinear: boolean | null = null;
  private disposed = false;

  private constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
    this.canvas = canvas;
    this.gl = gl;
    this.initPipeline();
  }

  static create(canvas: HTMLCanvasElement): HeroVideoUpscaler | null {
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power',
    };
    const gl =
      (canvas.getContext('webgl2', attrs) as WebGLRenderingContext | null) ??
      (canvas.getContext('webgl', attrs) as WebGLRenderingContext | null);
    if (!gl || gl.isContextLost()) return null;

    try {
      return new HeroVideoUpscaler(canvas, gl);
    } catch {
      return null;
    }
  }

  private initPipeline(): void {
    const gl = this.gl;

    this.easuProgram = createProgram(gl, FULLSCREEN_VERTEX_SHADER, EASU_FRAGMENT_SHADER);
    this.rcasProgram = createProgram(gl, FULLSCREEN_VERTEX_SHADER, RCAS_FRAGMENT_SHADER);

    this.easuUniforms = {
      uVideo: gl.getUniformLocation(this.easuProgram, 'uVideo'),
      uSrcSize: gl.getUniformLocation(this.easuProgram, 'uSrcSize'),
      uInvSrcSize: gl.getUniformLocation(this.easuProgram, 'uInvSrcSize'),
      uUvScale: gl.getUniformLocation(this.easuProgram, 'uUvScale'),
      uUvOffset: gl.getUniformLocation(this.easuProgram, 'uUvOffset'),
      uInvDstSize: gl.getUniformLocation(this.easuProgram, 'uInvDstSize'),
      uUseEasu: gl.getUniformLocation(this.easuProgram, 'uUseEasu'),
    };

    this.rcasUniforms = {
      uUpscaled: gl.getUniformLocation(this.rcasProgram, 'uUpscaled'),
      uInvDstSize: gl.getUniformLocation(this.rcasProgram, 'uInvDstSize'),
      uSharpFine: gl.getUniformLocation(this.rcasProgram, 'uSharpFine'),
      uSharpMed: gl.getUniformLocation(this.rcasProgram, 'uSharpMed'),
      uMedStepPx: gl.getUniformLocation(this.rcasProgram, 'uMedStepPx'),
      uMedBlend: gl.getUniformLocation(this.rcasProgram, 'uMedBlend'),
    };

    // Single oversized fullscreen triangle covering NDC [-1, 1] with zero diagonal seam
    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    this.videoTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    this.lastVideoFilterLinear = false;

    this.fboTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.fboTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    this.fbo = gl.createFramebuffer();
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.STENCIL_TEST);
    gl.disable(gl.BLEND);
    gl.disable(gl.CULL_FACE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 0);
  }

  private ensureTargetSize(): { width: number; height: number } | null {
    const cssW = this.canvas.clientWidth;
    const cssH = this.canvas.clientHeight;
    if (cssW <= 0 || cssH <= 0) return null;

    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const { width, height } = computeCanvasBackingSize(cssW, cssH, dpr);

    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }

    if (this.fboWidth !== width || this.fboHeight !== height) {
      const gl = this.gl;
      gl.bindTexture(gl.TEXTURE_2D, this.fboTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.fboTexture, 0);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.fboWidth = width;
      this.fboHeight = height;
    }

    return { width, height };
  }

  /**
   * Upload the current decoded frame from `video` and run Pass 1 (EASU) + Pass 2 (Dual-Radius RCAS).
   * Returns `'ok'` on success, `'skip'` if video/layout isn't ready yet, or `'fatal'` on CORS taint / context loss.
   */
  renderFrame(video: HTMLVideoElement): 'ok' | 'skip' | 'fatal' {
    if (this.disposed) return 'fatal';
    const gl = this.gl;
    if (gl.isContextLost()) return 'fatal';

    const srcW = video.videoWidth;
    const srcH = video.videoHeight;
    if (video.readyState < 2 || srcW <= 0 || srcH <= 0) {
      return 'skip';
    }

    const size = this.ensureTargetSize();
    if (!size) return 'skip';
    const { width: dstW, height: dstH } = size;

    const cover = computeCoverUvTransform(srcW, srcH, dstW, dstH);
    const rcas = computeRcasParams(cover.scaleRatio);

    // Upload latest video frame (zero-copy fast path in Chromium/ANGLE when UNPACK_FLIP_Y_WEBGL=0)
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTexture);

    const needLinear = !rcas.useEasu;
    if (this.lastVideoFilterLinear !== needLinear) {
      const filter = needLinear ? gl.LINEAR : gl.NEAREST;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
      this.lastVideoFilterLinear = needLinear;
    }

    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      // SecurityError (cross-origin tainted video) or driver error -> fall back cleanly to <video>
      return 'fatal';
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    // Pass 1: EASU (or 4-tap downscale) -> FBO texture
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
    gl.viewport(0, 0, dstW, dstH);
    gl.useProgram(this.easuProgram);
    gl.uniform1i(this.easuUniforms.uVideo, 0);
    gl.uniform2f(this.easuUniforms.uSrcSize, srcW, srcH);
    gl.uniform2f(this.easuUniforms.uInvSrcSize, 1 / srcW, 1 / srcH);
    gl.uniform2f(this.easuUniforms.uUvScale, cover.uvScaleX, cover.uvScaleY);
    gl.uniform2f(this.easuUniforms.uUvOffset, cover.uvOffsetX, cover.uvOffsetY);
    gl.uniform2f(this.easuUniforms.uInvDstSize, 1 / dstW, 1 / dstH);
    gl.uniform1f(this.easuUniforms.uUseEasu, rcas.useEasu ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // Pass 2: Dual-Radius Adaptive RCAS + IGN Dither -> default framebuffer
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, dstW, dstH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.fboTexture);
    gl.useProgram(this.rcasProgram);
    gl.uniform1i(this.rcasUniforms.uUpscaled, 0);
    gl.uniform2f(this.rcasUniforms.uInvDstSize, 1 / dstW, 1 / dstH);
    gl.uniform1f(this.rcasUniforms.uSharpFine, rcas.sharpFine);
    gl.uniform1f(this.rcasUniforms.uSharpMed, rcas.sharpMed);
    gl.uniform1f(this.rcasUniforms.uMedStepPx, rcas.medStepPx);
    gl.uniform1f(this.rcasUniforms.uMedBlend, rcas.medBlend);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    return 'ok';
  }

  dispose(releaseContext = false): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (!gl.isContextLost()) {
      if (this.videoTexture) gl.deleteTexture(this.videoTexture);
      if (this.fboTexture) gl.deleteTexture(this.fboTexture);
      if (this.fbo) gl.deleteFramebuffer(this.fbo);
      if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
      if (this.easuProgram) gl.deleteProgram(this.easuProgram);
      if (this.rcasProgram) gl.deleteProgram(this.rcasProgram);
      this.canvas.width = 1;
      this.canvas.height = 1;
      if (releaseContext) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
    this.videoTexture = null;
    this.fboTexture = null;
    this.fbo = null;
    this.quadBuffer = null;
    this.easuProgram = null;
    this.rcasProgram = null;
  }
}
