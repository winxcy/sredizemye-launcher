/**
 * Real-time WebGL video upscaler, adaptive sharpener & display-VSync frame interpolator
 * for launcher HeroBackground.
 *
 * Implements a 3-pass GPU pipeline:
 *   Pass 1 (EASU, @ video FPS e.g. 24 fps): AMD FidelityFX FSR 1.0 Edge-Adaptive Spatial
 *     Upsampling — 12-tap edge-directed elliptical Lanczos-2 resampling with 4-tap min/max
 *     anti-ringing clamp (or 4-tap rotated-grid supersampled downscale when downscaling).
 *   Pass 2 (Dual-Radius RCAS, @ video FPS): Robust Contrast-Adaptive Sharpening tuned to
 *     both source-texel scale and output-pixel scale with flat-sky noise gate & strict
 *     9-tap neighborhood clamping -> rendered into a 4-frame ring buffer of FBOs.
 *   Pass 3 (C² Uniform Cubic B-Spline Present, @ display VSync 60/120/144 Hz): Ultra-light
 *     4-tap temporal interpolation in 32-bit GPU float that turns 24 fps drifting clouds &
 *     smoke into silky-smooth display-native motion with zero 8-bit VP9 quantization stepping,
 *     zero 3:2 pulldown judder, a per-pixel scene-cut guard for custom videos, and 1/255 IGN
 *     anti-banding dither.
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
// 5-frame ring gives ±1 full video frame (±41.7 ms) of VSync arrival jitter headroom
// around a centered phase-locked loop so Cubic B-Spline motion never stalls or skips.
const RING_SIZE = 5;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Uniform Cubic B-Spline basis weights for fractional inter-frame phase `t` in `[0, 1]`.
 *
 * Produces a C²-continuous temporal curve across consecutive video frames `(f0, f1, f2, f3)`:
 *   - At `t = 0`: `(1/6, 4/6, 1/6, 0)`
 *   - At `t = 1`: `(0, 1/6, 4/6, 1/6)` — matches `t = 0` of the shifted ring bit-for-bit!
 *   - Always sums to `1.0` with non-negative weights (zero overshoot / ringing).
 */
export function computeCubicBSplineWeights(t: number): [number, number, number, number] {
  const u = clamp(Number.isFinite(t) ? t : 1, 0, 1);
  const om = 1 - u;
  const u2 = u * u;
  const u3 = u2 * u;
  const w0 = (om * om * om) / 6;
  const w1 = (3 * u3 - 6 * u2 + 4) / 6;
  const w2 = (-3 * u3 + 3 * u2 + 3 * u + 1) / 6;
  const w3 = u3 / 6;
  return [w0, w1, w2, w3];
}

export interface PllClockState {
  displayPos: number;
  initialized: boolean;
}

/**
 * Advance a smooth broadcast-style Phase-Locked Loop (PLL) display position on every display VSync.
 *
 * Keeps `relPos = displayPos - pushCount` centered around `[-0.5, +0.5]` inside the 5-frame ring's
 * `[-1, +1]` seamless window, so `requestVideoFrameCallback` arrival jitter (±15 ms) never causes
 * frame skips, stalls, or backward steps.
 */
export function stepPllDisplayPos(
  state: PllClockState,
  dtSec: number,
  pushCount: number,
  elapsedSincePushSec: number,
  frameDurationSec: number,
): number {
  const safeDur = Number.isFinite(frameDurationSec) && frameDurationSec > 1e-4 ? frameDurationSec : 1 / 24;
  const safeDt = clamp(Number.isFinite(dtSec) ? dtSec : 0, 0, 0.05);
  const safeElapsed = clamp(Number.isFinite(elapsedSincePushSec) ? elapsedSincePushSec : 0, 0, safeDur * 1.4);

  // Target sits 0.5 video frames behind latest push so arrival jitter stays well inside [-1, +1]
  const targetPos = pushCount - 0.5 + safeElapsed / safeDur;

  if (!state.initialized) {
    state.displayPos = targetPos;
    state.initialized = true;
  } else {
    state.displayPos += safeDt / safeDur;
    const err = targetPos - state.displayPos;
    if (Math.abs(err) > 1.25) {
      // Large jump (e.g. tab resume or seek) -> resync immediately
      state.displayPos = targetPos;
    } else {
      // Gentle proportional nudge absorbs clock drift without adding visible velocity ripple
      state.displayPos += err * 0.05;
    }
  }

  // Strictly bound within the 5-frame ring's valid [-1, +1] interpolation window
  const minPos = pushCount - 1;
  const maxPos = pushCount + 1;
  state.displayPos = clamp(state.displayPos, minPos, maxPos);
  return state.displayPos - pushCount;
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
  const dpr = clamp(
    Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1,
    1,
    DEFAULT_MAX_DPR,
  );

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
 * - For 576p/720p/1080p upscaling (scaleRatio >= 0.85): full EASU + dual-radius RCAS.
 * - For high-res videos downscaled into a smaller 1x window (scaleRatio < 0.85):
 *   switches Pass 1 to smooth 4-tap downscale and dials back RCAS to avoid oversharpening.
 */
export function computeRcasParams(scaleRatio: number): RcasParams {
  const safeScale = Number.isFinite(scaleRatio) && scaleRatio > 0 ? scaleRatio : 1;
  const useEasu = safeScale >= 0.85;

  if (!useEasu) {
    const downFactor = smoothstep(0.4, 0.85, safeScale);
    return {
      useEasu: false,
      sharpFine: 0.28 + 0.27 * downFactor,
      sharpMed: 0,
      medStepPx: 1,
      medBlend: 0,
    };
  }

  const medBlend = smoothstep(1.12, 1.75, safeScale);
  const medStepPx = clamp(safeScale * 0.92, 1.0, 2.4);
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

// Pass 2: Dual-Radius Adaptive RCAS + Flat-Sky Noise Gate -> writes into ring FBO.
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

  float nz = 0.25 * (bL + dL + fL + hL) - eL;
  nz = clamp(abs(nz) / max(lRange, 1e-4), 0.0, 1.0);
  nz = -0.5 * nz + 1.0;

  vec3 mn4 = min(min(b, d), min(f, h));
  vec3 mx4 = max(max(b, d), max(f, h));

  vec3 hitMin = min(mn4, e) / max(4.0 * mx4, vec3(1e-5));
  vec3 hitMax = (vec3(1.0) - max(mx4, e)) / min(4.0 * mn4 - vec3(4.0), vec3(-1e-5));
  vec3 lobeRgb = max(-hitMin, hitMax);
  float lobeMax = max(lobeRgb.r, max(lobeRgb.g, lobeRgb.b));

  float lobe = max(-0.1875, min(lobeMax, 0.0)) * sharpness;
  float gate = smoothstep(gateLow, gateHigh, lRange);
  float w = lobe * nz * gate;

  return clamp((w * (b + d + f + h) + e) / (4.0 * w + 1.0), 0.0, 1.0);
}

void main() {
  vec3 e = texture2D(uUpscaled, vUv).rgb;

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

    vec3 mn = min(min(min(b1, d1), min(f1, h1)), e);
    vec3 mx = max(max(max(b1, d1), max(f1, h1)), e);
    mn = min(min(min(b2, d2), min(f2, h2)), mn);
    mx = max(max(max(b2, d2), max(f2, h2)), mx);
    result = clamp(combined, mn, mx);
  }

  gl_FragColor = vec4(result, 1.0);
}
`;

// Pass 3: Ultra-fast 4-tap Uniform Cubic B-Spline display-VSync present + cut guard + 1/255 IGN dither.
const PRESENT_FRAGMENT_SHADER = `
precision highp float;

uniform sampler2D uFrame0;
uniform sampler2D uFrame1;
uniform sampler2D uFrame2;
uniform sampler2D uFrame3;
uniform vec4 uWeights;
uniform float uUseInterp;

varying vec2 vUv;

float fsrLuma(vec3 c) {
  return 0.5 * c.g + 0.25 * (c.r + c.b);
}

void main() {
  vec3 result;
  if (uUseInterp < 0.5) {
    result = texture2D(uFrame3, vUv).rgb;
  } else {
    vec3 c0 = texture2D(uFrame0, vUv).rgb;
    vec3 c1 = texture2D(uFrame1, vUv).rgb;
    vec3 c2 = texture2D(uFrame2, vUv).rgb;
    vec3 c3 = texture2D(uFrame3, vUv).rgb;

    vec3 blended = c0 * uWeights.x + c1 * uWeights.y + c2 * uWeights.z + c3 * uWeights.w;

    // Smooth clouds & chimney smoke have gentle frame-to-frame luma changes (< 0.14) and get
    // 100% C2 Cubic B-Spline smoothing; sudden cuts or fast objects in custom videos snap cleanly.
    float l0 = fsrLuma(c0);
    float l1 = fsrLuma(c1);
    float l2 = fsrLuma(c2);
    float l3 = fsrLuma(c3);
    float maxStep = max(max(abs(l1 - l0), abs(l2 - l1)), abs(l3 - l2));
    float cutBlend = smoothstep(0.18, 0.34, maxStep);
    result = mix(blended, c2, cutBlend);
  }

  // Imperceptible 1/255 interleaved gradient noise dither to prevent 8-bit dark sky banding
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

interface PresentUniforms {
  uFrame0: WebGLUniformLocation | null;
  uFrame1: WebGLUniformLocation | null;
  uFrame2: WebGLUniformLocation | null;
  uFrame3: WebGLUniformLocation | null;
  uWeights: WebGLUniformLocation | null;
  uUseInterp: WebGLUniformLocation | null;
}

export class HeroVideoUpscaler {
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGLRenderingContext;
  private easuProgram: WebGLProgram | null = null;
  private rcasProgram: WebGLProgram | null = null;
  private presentProgram: WebGLProgram | null = null;
  private easuUniforms!: EasuUniforms;
  private rcasUniforms!: RcasUniforms;
  private presentUniforms!: PresentUniforms;
  private quadBuffer: WebGLBuffer | null = null;
  private videoTexture: WebGLTexture | null = null;
  private easuTexture: WebGLTexture | null = null;
  private easuFbo: WebGLFramebuffer | null = null;
  private ringTextures: Array<WebGLTexture | null> = [null, null, null, null, null];
  private ringFbos: Array<WebGLFramebuffer | null> = [null, null, null, null, null];
  private latestRingSlot = 0;
  private ringPrimed = false;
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

  private createClampTexture(filter: number): WebGLTexture | null {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    return tex;
  }

  private initPipeline(): void {
    const gl = this.gl;

    this.easuProgram = createProgram(gl, FULLSCREEN_VERTEX_SHADER, EASU_FRAGMENT_SHADER);
    this.rcasProgram = createProgram(gl, FULLSCREEN_VERTEX_SHADER, RCAS_FRAGMENT_SHADER);
    this.presentProgram = createProgram(gl, FULLSCREEN_VERTEX_SHADER, PRESENT_FRAGMENT_SHADER);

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

    this.presentUniforms = {
      uFrame0: gl.getUniformLocation(this.presentProgram, 'uFrame0'),
      uFrame1: gl.getUniformLocation(this.presentProgram, 'uFrame1'),
      uFrame2: gl.getUniformLocation(this.presentProgram, 'uFrame2'),
      uFrame3: gl.getUniformLocation(this.presentProgram, 'uFrame3'),
      uWeights: gl.getUniformLocation(this.presentProgram, 'uWeights'),
      uUseInterp: gl.getUniformLocation(this.presentProgram, 'uUseInterp'),
    };

    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);

    this.videoTexture = this.createClampTexture(gl.NEAREST);
    this.lastVideoFilterLinear = false;

    this.easuTexture = this.createClampTexture(gl.LINEAR);
    this.easuFbo = gl.createFramebuffer();

    for (let i = 0; i < RING_SIZE; i++) {
      this.ringTextures[i] = this.createClampTexture(gl.NEAREST);
      this.ringFbos[i] = gl.createFramebuffer();
    }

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
      gl.bindTexture(gl.TEXTURE_2D, this.easuTexture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.easuFbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.easuTexture, 0);

      for (let i = 0; i < RING_SIZE; i++) {
        gl.bindTexture(gl.TEXTURE_2D, this.ringTextures[i]);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.ringFbos[i]);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          this.ringTextures[i],
          0,
        );
      }

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.fboWidth = width;
      this.fboHeight = height;
      this.ringPrimed = false;
    }

    return { width, height };
  }

  private bindFullscreenQuad(): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  /** Reset ring history (e.g. when switching video source or after a seek). */
  resetTemporalHistory(): void {
    this.ringPrimed = false;
  }

  hasPrimedFrame(): boolean {
    return this.ringPrimed && !this.disposed;
  }

  /**
   * Upload the latest decoded frame from `video`, run Pass 1 (EASU) + Pass 2 (Dual-Radius RCAS),
   * and store the crisp result into the next slot of the 4-frame temporal ring buffer.
   * Should be called strictly when a new decoded video frame arrives (e.g. 24 fps).
   */
  pushVideoFrame(video: HTMLVideoElement): 'ok' | 'skip' | 'fatal' {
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
      return 'fatal';
    }

    this.bindFullscreenQuad();

    // Pass 1: EASU (or 4-tap downscale) -> easuFbo
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.easuFbo);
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

    // Pass 2: Dual-Radius RCAS -> next ring slot (or all 4 slots when priming first frame / after resize)
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.easuTexture);
    gl.useProgram(this.rcasProgram);
    gl.uniform1i(this.rcasUniforms.uUpscaled, 0);
    gl.uniform2f(this.rcasUniforms.uInvDstSize, 1 / dstW, 1 / dstH);
    gl.uniform1f(this.rcasUniforms.uSharpFine, rcas.sharpFine);
    gl.uniform1f(this.rcasUniforms.uSharpMed, rcas.sharpMed);
    gl.uniform1f(this.rcasUniforms.uMedStepPx, rcas.medStepPx);
    gl.uniform1f(this.rcasUniforms.uMedBlend, rcas.medBlend);

    if (!this.ringPrimed) {
      for (let i = 0; i < RING_SIZE; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.ringFbos[i]);
        gl.viewport(0, 0, dstW, dstH);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      this.latestRingSlot = RING_SIZE - 1;
      this.ringPrimed = true;
    } else {
      this.latestRingSlot = (this.latestRingSlot + 1) % RING_SIZE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.ringFbos[this.latestRingSlot]);
      gl.viewport(0, 0, dstW, dstH);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return 'ok';
  }

  /**
   * Pass 3: Present to the default framebuffer at display VSync (60/120/144 Hz).
   *
   * Accepts `relPos` in `[-1, +1]` relative to the latest pushed frame (`pushCount`):
   *   - `relPos in [-1, 0)` blends the 4 older slots `(s0, s1, s2, s3)` with `t = relPos + 1`
   *   - `relPos in [0, +1]` blends the 4 newer slots `(s1, s2, s3, s4)` with `t = relPos`
   * Seamless bit-for-bit continuity across both `relPos = 0` and new-frame pushes.
   */
  present(relPos: number, enableInterpolation = true): 'ok' | 'skip' | 'fatal' {
    if (this.disposed) return 'fatal';
    const gl = this.gl;
    if (gl.isContextLost()) return 'fatal';
    if (!this.ringPrimed || this.fboWidth <= 0 || this.fboHeight <= 0) return 'skip';

    // Chronological order: s0 (oldest = pushCount-4) -> s4 (newest = pushCount)
    const s4 = this.latestRingSlot;
    const s3 = (s4 + RING_SIZE - 1) % RING_SIZE;
    const s2 = (s4 + RING_SIZE - 2) % RING_SIZE;
    const s1 = (s4 + RING_SIZE - 3) % RING_SIZE;
    const s0 = (s4 + RING_SIZE - 4) % RING_SIZE;

    const clampedRel = clamp(Number.isFinite(relPos) ? relPos : 1, -1, 1);
    const useOlderWindow = clampedRel < 0;
    const phaseT = useOlderWindow ? clampedRel + 1 : clampedRel;
    const f0 = useOlderWindow ? s0 : s1;
    const f1 = useOlderWindow ? s1 : s2;
    const f2 = useOlderWindow ? s2 : s3;
    const f3 = useOlderWindow ? s3 : s4;

    const [w0, w1, w2, w3] = computeCubicBSplineWeights(phaseT);

    this.bindFullscreenQuad();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.fboWidth, this.fboHeight);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.ringTextures[f0]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.ringTextures[f1]);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.ringTextures[f2]);
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, this.ringTextures[f3]);

    gl.useProgram(this.presentProgram);
    gl.uniform1i(this.presentUniforms.uFrame0, 0);
    gl.uniform1i(this.presentUniforms.uFrame1, 1);
    gl.uniform1i(this.presentUniforms.uFrame2, 2);
    gl.uniform1i(this.presentUniforms.uFrame3, 3);
    gl.uniform4f(this.presentUniforms.uWeights, w0, w1, w2, w3);
    gl.uniform1f(this.presentUniforms.uUseInterp, enableInterpolation ? 1 : 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.activeTexture(gl.TEXTURE0);
    return 'ok';
  }

  /**
   * Convenience single-shot upload + immediate present (used for first frame, seek, resize, and paused redraws).
   */
  renderFrame(video: HTMLVideoElement): 'ok' | 'skip' | 'fatal' {
    const pushStatus = this.pushVideoFrame(video);
    if (pushStatus !== 'ok') return pushStatus;
    return this.present(1, false);
  }

  dispose(releaseContext = false): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (!gl.isContextLost()) {
      if (this.videoTexture) gl.deleteTexture(this.videoTexture);
      if (this.easuTexture) gl.deleteTexture(this.easuTexture);
      if (this.easuFbo) gl.deleteFramebuffer(this.easuFbo);
      for (let i = 0; i < RING_SIZE; i++) {
        if (this.ringTextures[i]) gl.deleteTexture(this.ringTextures[i]);
        if (this.ringFbos[i]) gl.deleteFramebuffer(this.ringFbos[i]);
      }
      if (this.quadBuffer) gl.deleteBuffer(this.quadBuffer);
      if (this.easuProgram) gl.deleteProgram(this.easuProgram);
      if (this.rcasProgram) gl.deleteProgram(this.rcasProgram);
      if (this.presentProgram) gl.deleteProgram(this.presentProgram);
      this.canvas.width = 1;
      this.canvas.height = 1;
      if (releaseContext) {
        gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
    this.videoTexture = null;
    this.easuTexture = null;
    this.easuFbo = null;
    this.ringTextures = [null, null, null, null, null];
    this.ringFbos = [null, null, null, null, null];
    this.quadBuffer = null;
    this.easuProgram = null;
    this.rcasProgram = null;
    this.presentProgram = null;
    this.ringPrimed = false;
  }
}
