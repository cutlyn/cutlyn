// Whole-frame "post stack" effects keyframed around a cut — the adjustment-layer effects that Alight Motion /
// After Effects transition packs are built from. See PostStack / PostChannel in types.ts for channel meanings.
//
// evalPost() samples the curves (same key semantics as motion.ts) and turns `shake` into a seeded smooth jitter.
// PostFX.apply(): output pixel → glitch slice offset → blur path (zoom toward centre + directional + spin)
//   → per tap the inverse warp (offset → rotate/zoom → lens → bulge → twirl → wave) → edge mirror / transparent
//   → RGB split (R/B taps offset along rgbAngle) → exposure → flash → vignette.
// One pass when nothing blurs; two passes when it does (see the shader notes below).
import type { PostChannel, PostStack, MotionKey } from "../types";
import { Program, FBO } from "./gl";
import { sampleKeys } from "./motion";

export interface PostState {
  zoom: number; x: number; y: number; rotation: number; zoomBlur: number; dirBlur: number; dirAngle: number; spinBlur: number;
  twirl: number; twirlRadius: number; bulge: number; bulgeRadius: number; wave: number; waveFreq: number; lens: number;
  rgb: number; rgbAngle: number; exposure: number; flash: number; shake: number; glitch: number; vignette: number;
  contrast: number; saturation: number; glow: number; tint: number; kaleido: number; kaleidoAngle: number;
  cx: number; cy: number; flashColor: [number, number, number]; tintColor: [number, number, number]; mirror: boolean; seed: number;
  /** wave travel speed in cycles per second (default 1.5) */
  waveSpeed?: number;
  /** fills that paint over the picture and keep its shape (clip effects: gradients, ridges) */
  paint?: Paint;
  /** Shake jitter offset already evaluated from the shake curve, as a fraction of the frame WIDTH on both axes (y down),
   *  so the jitter is round in pixels on any aspect. Its rotation part is folded into `rotation`, its motion blur into dirBlur. */
  shakeX: number; shakeY: number;
  /** Seconds relative to the cut (drives glitch slices and wave travel). */
  t: number;
}

export interface Paint {
  /** gradient fill: 0 off, 1 four corners (colours TL, TR, BL, BR), 2 linear (c0 → c1), 3 radial (c0 centre → c1) */
  grad: number; gradAmount: number; gradAngle: number; gradScale: number; gradColors: number[]; // 4 × rgb 0..1
  /** ridged noise fill between two colours; evolution moves it */
  ridges: number; ridgesScale: number; ridgesEvo: number; ridgesSeed: number; ridgesColors: number[]; // 2 × rgb
}
const REST: Record<PostChannel, number> = {
  zoom: 1, x: 0, y: 0, rotation: 0, zoomBlur: 0, dirBlur: 0, dirAngle: 0, spinBlur: 0, twirl: 0, twirlRadius: 0.5,
  bulge: 0, bulgeRadius: 0.6, wave: 0, waveFreq: 6, lens: 0, rgb: 0, rgbAngle: 0, exposure: 0, flash: 0, shake: 0, glitch: 0, vignette: 0,
  contrast: 0, saturation: 0, glow: 0, tint: 0, kaleido: 0, kaleidoAngle: 0,
};
/** A post state with nothing switched on (for building clip effects). */
export function restPost(seed = 0): PostState {
  return { ...REST, cx: 0.5, cy: 0.5, flashColor: [1, 1, 1], tintColor: [1, 0.6, 0.25], mirror: false, seed, shakeX: 0, shakeY: 0, t: 0 };
}
const CHANNELS = Object.keys(REST) as PostChannel[];
/** Channels that produce a visible change on their own (the others only parameterise them). */
const ACTIVE: PostChannel[] = ["zoom", "x", "y", "rotation", "zoomBlur", "dirBlur", "spinBlur", "twirl", "bulge", "wave", "lens", "rgb", "exposure", "flash", "shake", "glitch", "vignette", "contrast", "saturation", "glow", "tint", "kaleido"];

const sortedCache = new WeakMap<MotionKey[], MotionKey[]>();
function sorted(keys: MotionKey[]) {
  for (let i = 1; i < keys.length; i++) if (keys[i].t < keys[i - 1].t) {
    let s = sortedCache.get(keys); if (!s) { s = [...keys].sort((a, b) => a.t - b.t); sortedCache.set(keys, s); } return s;
  }
  return keys;
}

// ------------------------------------------------------------------ seeded smooth noise (shake)
function hash32(a: number, b: number) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296 * 2 - 1; // −1..1
}
const seedInt = (seed: number) => Math.floor(seed * 9973) ^ 0x5bd1e995;
/** Catmull-Rom through random points at `rate` Hz: smooth value + derivative (per second). */
function noise1(s: number, ch: number, t: number, rate: number): [number, number] {
  const k = t * rate, i = Math.floor(k), f = k - i;
  const p = (j: number) => hash32(s + ch * 7919, i + j);
  const p0 = p(-1), p1 = p(0), p2 = p(1), p3 = p(2);
  const a = -0.5 * p0 + 1.5 * p1 - 1.5 * p2 + 0.5 * p3, b = p0 - 2.5 * p1 + 2 * p2 - 0.5 * p3, c = -0.5 * p0 + 0.5 * p2;
  const v = ((a * f + b) * f + c) * f + p1;
  const dv = ((3 * a * f + 2 * b) * f + c) * rate;
  return [v, dv];
}

const SHAKE_HZ = 24, SHAKE_ROT_DEG = 40, SHUTTER = 1 / 48; // rotation jitter: 0.03 shake → ±1.2°

/** Sample the stack at tRel seconds relative to the cut. Returns null when every channel is at rest (nothing to draw). */
export function evalPost(stack: PostStack, tRel: number, seed: number): PostState | null {
  const v = { ...REST };
  const tr = stack.tracks || {};
  for (const ch of CHANNELS) { const k = tr[ch]; if (k && k.length) { const x = sampleKeys(sorted(k), tRel); if (Number.isFinite(x)) v[ch] = x; } }
  let rest = true;
  for (const ch of ACTIVE) if (Math.abs(v[ch] - REST[ch]) > 1e-4) { rest = false; break; }
  if (rest) return null;

  let shakeX = 0, shakeY = 0;
  const amp = Math.max(0, v.shake);
  if (amp > 1e-5) {
    const s = seedInt(seed);
    const [nx, dx] = noise1(s, 1, tRel, SHAKE_HZ), [ny, dy] = noise1(s, 2, tRel, SHAKE_HZ), [nr, dr] = noise1(s, 3, tRel, SHAKE_HZ);
    shakeX = amp * nx; shakeY = amp * ny; v.rotation += amp * SHAKE_ROT_DEG * nr;
    // motion blur of the jitter over a 180° shutter, added to the directional / spin blur
    const bx = amp * dx * SHUTTER, by = amp * dy * SHUTTER; // fraction of width, y down
    const a0 = (v.dirAngle * Math.PI) / 180;
    let ux = Math.cos(a0) * v.dirBlur, uy = Math.sin(a0) * v.dirBlur;
    const sgn = ux * bx + uy * by < 0 ? -1 : 1; // a centred line blur has no sign: add along the closer orientation
    ux += sgn * bx; uy += sgn * by;
    const L = Math.hypot(ux, uy);
    if (L > 1e-6) { v.dirBlur = L; v.dirAngle = (Math.atan2(uy, ux) * 180) / Math.PI; }
    const e = Math.abs(amp * SHAKE_ROT_DEG * dr * SHUTTER);
    v.spinBlur = v.spinBlur < 0 ? v.spinBlur - e : v.spinBlur + e;
  }
  const c = stack.center ?? [0.5, 0.5];
  const fc = stack.flashColor ?? [1, 1, 1];
  const tc = stack.tintColor ?? [1, 0.6, 0.25];
  return { ...v, cx: c[0], cy: c[1], flashColor: [fc[0], fc[1], fc[2]], tintColor: [tc[0], tc[1], tc[2]], mirror: stack.mirror !== false, seed, shakeX, shakeY, t: tRel };
}

// ------------------------------------------------------------------ shaders
// One source, three variants:
//   STAGE 0  no blur: glitch → warp → RGB split → colour, single pass
//   STAGE 1  blur, pass 1: warp + RGB split + the FINE part of the blur path (each pixel smears 1/n2 of the path)
//   STAGE 2  blur, pass 2: glitch → n2 COARSE taps along the whole path over the pass-1 image → colour
// The two stages compose (zoom is geometric so scales multiply, spin angles and directional offsets add), giving
// n1·n2 effective samples (up to 16×12) for n1 + n2 taps: smooth, band-free AE-style radial / spin / directional blur.
const frag = (stage: 0 | 1 | 2) => `#version 300 es
#define STAGE ${stage}
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uTex;
uniform vec2 uRes, uInvRes, uC, uOff, uRgb, uM0, uM1;     // uM0/uM1: columns of the inverse rotation·zoom
uniform float uZoom, uLens, uLensR2, uBulge, uBulgeR, uTwirl, uTwirlR, uWave, uWaveK, uWavePh, uKal, uKalA;
uniform vec2 uDir; uniform float uLogZ, uSpin, uN2;          // whole blur path: dir vector px, ln(1-zoomBlur), spin rad
uniform float uLodBias, uMaxLod, uGlitch, uGT, uSeed, uExpo, uFlash, uVig;
uniform vec3 uFlashC; uniform int uMirror;

float hash(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
vec2 mirrorUV(vec2 q){ return 1.0 - abs(1.0 - mod(q, 2.0)); }
vec2 cmul(vec2 a, vec2 b){ return vec2(a.x*b.x - a.y*b.y, a.y*b.x + a.x*b.y); }
vec4 fetch(vec2 uv, float lod){
  if (uMirror == 1) return textureLod(uTex, mirrorUV(uv), lod);
  vec2 e = min(uv, 1.0 - uv) * uRes;                              // distance to the edge in px: anti-aliased border
  float cov = clamp(e.x + 0.5, 0.0, 1.0) * clamp(e.y + 0.5, 0.0, 1.0);
  return cov > 0.0 ? textureLod(uTex, clamp(uv, 0.0, 1.0), lod) * cov : vec4(0.0);
}

#if STAGE != 2
// Non-linear half of the inverse warp; d = source offset from the centre once offset / rotation / zoom are undone.
vec2 warpNL(vec2 d){
  if (uKal > 1.5) {                                                  // kaleidoscope: fold the angle into one mirrored wedge
    float seg = 6.28318530718 / uKal, a = atan(d.y, d.x) - uKalA;
    a = mod(a, seg); a = min(a, seg - a);
    d = length(d) * vec2(cos(a + uKalA), sin(a + uKalA));
  }
  if (uLens != 0.0) {
    float r2 = dot(d, d) * uLensR2;
    d *= uLens > 0.0 ? (1.0 + uLens*r2) / (1.0 + uLens) : inversesqrt(1.0 - uLens*r2);   // both monotonic: no fold-over
  }
  if (uBulge != 0.0) {
    float t = length(d) / uBulgeR;
    if (t < 1.0) { float s = 1.0 - t*t; d *= 1.0 - uBulge*s*s; }
  }
  if (uTwirl != 0.0) {
    float t = length(d) / uTwirlR;
    if (t < 1.0) { float f = 1.0 - t; float a = uTwirl*f*f*(1.0 + 2.0*t); d = cmul(vec2(cos(a), sin(a)), d); }
  }
  vec2 p = d + uC;
  if (uWave != 0.0) p.x += uWave * sin(p.y*uWaveK + uWavePh);
  return p * uInvRes;
}
vec4 warped(vec2 d, vec2 mRgb, bool rgbOn, float lod){
  if (!rgbOn) return fetch(warpNL(d), lod);
  vec4 cg = fetch(warpNL(d), lod), cr = fetch(warpNL(d + mRgb), lod), cb = fetch(warpNL(d - mRgb), lod);
  return vec4(cr.r, cg.g, cb.b, max(cg.a, max(cr.a, cb.a)));
}
#endif

void main(){
  vec2 q = gl_FragCoord.xy;
  vec2 rgbv = uRgb;
#if STAGE != 1
  vec2 tear = vec2(0.0);
  if (uGlitch > 0.0) {
    float tt = floor(uGT * 12.0) + uSeed;                           // new slices ~12×/s
    float yd = (uRes.y - q.y) * uInvRes.y;                           // 0 top .. 1 bottom
    float rows = mix(5.0, 26.0, hash(vec2(tt, 1.7)));
    float row = floor(yd * rows);
    if (hash(vec2(row, tt)) < uGlitch * 0.6) {
      q.x += (hash(vec2(row*1.7, tt + 3.0)) - 0.5) * uGlitch * 0.32 * uRes.x;
      tear = vec2((hash(vec2(row, tt + 7.0)) - 0.5) * uGlitch * 60.0 * uRes.x / 1080.0, 0.0);
    }
    float fine = floor(yd * 140.0);                                  // thin scan slices
    if (hash(vec2(fine, tt + 11.0)) < uGlitch * 0.18) q.x += (hash(vec2(fine, tt + 13.0)) - 0.5) * uGlitch * 0.08 * uRes.x;
  }
#endif
  vec2 dc = q - uC;
  vec4 col;
#if STAGE == 0
  rgbv += tear;
  mat2 M = mat2(uM0, uM1);
  col = warped(M * dc - M * uOff, M * rgbv, dot(rgbv, rgbv) > 0.04, 0.0);
#elif STAGE == 1
  // fine segment of the path: parameter v in [0, 1/n2), starting at this pixel
  mat2 M = mat2(uM0, uM1);
  float rc = length(dc);
  float lz = uLogZ / uN2, sp = uSpin / uN2; vec2 dr = uDir / uN2;
  float len = (1.0 - exp(lz))*rc + abs(sp)*rc + length(dr);
  bool rgbOn = dot(rgbv, rgbv) > 0.04;
  int n = len < 0.75 ? 1 : int(min(rgbOn ? 10.0 : 16.0, ceil(len / 1.25)));
  float fn = float(n), du = 1.0 / fn;
  float lod = n > 1 ? clamp(log2(len * du / uZoom) + uLodBias, 0.0, uMaxLod) : 0.0;
  float v = n > 1 ? ign(q) * du : 0.0;
  vec2 e = M * dc;                                                   // source-space radius vector
  e = cmul(e, exp(lz * v) * vec2(cos(sp * v), sin(sp * v)));
  vec2 stepC = exp(lz * du) * vec2(cos(sp * du), sin(sp * du));     // zoom·spin step as one complex multiplier
  vec2 mDir = M * dr, mOff = M * uOff, mRgb = M * rgbv;
  vec4 acc = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    if (i >= n) break;
    acc += warped(e + mDir*v - mOff, mRgb, rgbOn, lod);
    e = cmul(e, stepC); v += du;
  }
  col = acc * du;
#else
  // coarse taps over the pass-1 image at u = k/n2, centred path (spin and direction run from -½ to +½)
  int n = int(uN2); float du = 1.0 / uN2;
  vec2 e = cmul(dc, vec2(cos(-0.5*uSpin), sin(-0.5*uSpin)));
  vec2 stepC = exp(uLogZ * du) * vec2(cos(uSpin * du), sin(uSpin * du));
  vec2 dd = -0.5 * uDir; vec2 dStep = uDir * du;
  bool tearOn = dot(tear, tear) > 0.04;
  vec4 acc = vec4(0.0);
  for (int k = 0; k < 16; k++) {
    if (k >= n) break;
    vec2 uv = (uC + e + dd) * uInvRes;
    if (tearOn) {
      vec4 cg = fetch(uv, 0.0), cr = fetch(uv + tear * uInvRes, 0.0), cb = fetch(uv - tear * uInvRes, 0.0);
      acc += vec4(cr.r, cg.g, cb.b, max(cg.a, max(cr.a, cb.a)));
    } else acc += fetch(uv, 0.0);
    e = cmul(e, stepC); dd += dStep;
  }
  col = acc * du;
#endif
#if STAGE != 1
  if (uExpo != 0.0) {
    vec3 x = col.rgb * exp2(uExpo);
    if (uExpo > 0.0) {
      float over = max(max(x.r, max(x.g, x.b)) - col.a, 0.0);       // blown highlights bleed toward white
      x += over * 0.3;
      float k = col.a * 0.8;                                         // soft shoulder above 80 %
      vec3 sh = k + (col.a - k) * (1.0 - exp(-(x - k) / max(col.a - k, 1e-4)));
      x = mix(x, mix(x, sh, step(vec3(k), x)), clamp(uExpo * 4.0, 0.0, 1.0));
    }
    col.rgb = x;
  }
  if (uFlash > 0.0) col = mix(col, vec4(uFlashC, 1.0), clamp(uFlash, 0.0, 1.0));
  if (uVig > 0.0) {
    vec2 vv = vUv - 0.5; float r = dot(vv, vv) * 2.0;                // 0 centre, 1 corners
    col.rgb *= 1.0 - clamp(uVig, 0.0, 1.0) * smoothstep(0.12, 1.0, r) * 0.95;
  }
#endif
#if STAGE == 2
  col.rgb += (hash(q + 0.37) - 0.5) / 255.0 * col.a;                // dither long gradients (8-bit target)
#endif
  o = vec4(clamp(col.rgb, 0.0, col.a), clamp(col.a, 0.0, 1.0));
}`;

// Colour finishing pass (after the warp / blur passes): gradient and ridged-noise fills that keep the picture's
// shape, contrast, saturation, tint, then a soft glow from a mipmapped copy (spreads past the edges, so text glows).
const FIN = `#version 300 es
precision highp float;
in vec2 vUv; out vec4 o;
uniform sampler2D uTex, uMip;
uniform vec2 uRes;
uniform float uContrast, uSat, uTint, uGlow, uAspect;
uniform vec3 uTintC;
uniform int uGrad; uniform float uGradAmt, uGradAng, uGradScale; uniform vec3 uG0, uG1, uG2, uG3;
uniform float uRidge, uRScale, uREvo, uRSeed; uniform vec3 uR0, uR1;
const vec3 LUM = vec3(0.2126, 0.7152, 0.0722);
float h21(vec2 p){ p = fract(p*vec2(233.34, 851.73)); p += dot(p, p + 23.45); return fract(p.x*p.y); }
float vnoise(vec2 p){
  vec2 i = floor(p), f = fract(p); vec2 u = f*f*(3.0 - 2.0*f);
  return mix(mix(h21(i), h21(i + vec2(1,0)), u.x), mix(h21(i + vec2(0,1)), h21(i + vec2(1,1)), u.x), u.y);
}
float ridged(vec2 p, float evo){
  float sum = 0.0, amp = 0.5, norm = 0.0;
  mat2 R = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 6; i++) {
    float n = vnoise(p + vec2(evo*0.61, -evo*0.37)*(1.0 + float(i)*0.35));
    n = 1.0 - abs(n*2.0 - 1.0); n *= n;
    sum += n*amp; norm += amp; amp *= 0.5; p = R*p*2.03 + 17.1;
  }
  return sum / norm;
}
void main(){
  vec4 c = texture(uTex, vUv);
  vec3 rgb = c.a > 1e-4 ? c.rgb / c.a : vec3(0.0);
  if (uGrad > 0 && uGradAmt > 0.0) {
    vec2 q = vec2(vUv.x, 1.0 - vUv.y); vec3 g;
    if (uGrad == 1) g = mix(mix(uG0, uG1, q.x), mix(uG2, uG3, q.x), q.y);
    else {
      vec2 d = vec2((q.x - 0.5)*uAspect, q.y - 0.5); float t;
      if (uGrad == 2) { vec2 dir = vec2(cos(uGradAng), sin(uGradAng)); t = dot(d, dir) / (max(uGradScale, 0.05)*max(1.0, uAspect)) + 0.5; }
      else t = length(d) / (0.75*max(uGradScale, 0.05));
      g = mix(uG0, uG1, clamp(t, 0.0, 1.0));
    }
    rgb = mix(rgb, g, clamp(uGradAmt, 0.0, 1.0));
  }
  if (uRidge > 0.0) {
    vec2 p = vec2(vUv.x*uAspect, vUv.y) * 3.0 / max(uRScale, 0.05) + uRSeed*7.13;
    rgb = mix(rgb, mix(uR0, uR1, ridged(p, uREvo)), clamp(uRidge, 0.0, 1.0));
  }
  if (uContrast != 0.0) rgb = (rgb - 0.5) * (1.0 + uContrast) + 0.5;
  if (uSat != 0.0) { float l = dot(rgb, LUM); rgb = mix(vec3(l), rgb, 1.0 + uSat); }
  if (uTint > 0.0) { float l = dot(clamp(rgb, 0.0, 1.0), LUM); rgb = mix(rgb, uTintC * l / max(dot(uTintC, LUM), 0.05), clamp(uTint, 0.0, 1.0)); }
  c.rgb = clamp(rgb, 0.0, 1.0) * c.a;
  if (uGlow > 0.0) {
    vec4 b = textureLod(uMip, vUv, 2.0)*0.45 + textureLod(uMip, vUv, 3.5)*0.35 + textureLod(uMip, vUv, 5.0)*0.2;
    float m = max(b.r, max(b.g, b.b));
    vec3 add = b.rgb * (0.35 + 0.65*smoothstep(0.2, 0.8, m)) * uGlow * 1.6;
    c.rgb = c.rgb + add * (1.0 - c.rgb*0.5);
    c.a = max(c.a, clamp(dot(add, LUM) * 1.5, 0.0, 1.0));
  }
  o = vec4(min(c.rgb, vec3(c.a)), clamp(c.a, 0.0, 1.0));
}`;
const hexRgb = (n: number): [number, number, number] => [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
/** Turn an 0xRRGGBB number (how colours are stored in clip-effect params) into 0..1 rgb. */
export const paramColor = (n: number | undefined, def: number) => hexRgb(Math.round(n ?? def) >>> 0);

const RAD = Math.PI / 180;
const COLOUR_ONLY = new Set<PostChannel>(["contrast", "saturation", "glow", "tint", "kaleidoAngle", "dirAngle", "twirlRadius", "bulgeRadius", "waveFreq", "rgbAngle"]);
/** Is anything besides the colour pass switched on? */
function needsMain(s: PostState) {
  if (s.shakeX || s.shakeY) return true;
  for (const ch of CHANNELS) if (!COLOUR_ONLY.has(ch) && Math.abs((s as any)[ch] - REST[ch]) > 1e-4) return true;
  return false;
}
const MIP_LEVELS = 6;      // prefilter up to 32 px for the rare fine-tap gaps that are still wide
const N2_MAX = 12;         // coarse taps (pass 2); pass 1 takes up to 16 fine taps (10 with RGB split = 30 fetches)

export class PostFX {
  private P0: Program; private P1: Program; private P2: Program; private PF: Program;
  private tmp: FBO | null = null; private tmp2: FBO | null = null;
  /** Mipmapped copy of the source, made only while a blur is active. */
  private mip: WebGLTexture | null = null; private mipFb: WebGLFramebuffer | null = null; private readFb: WebGLFramebuffer | null = null;
  private mipW = 0; private mipH = 0;
  constructor(private gl: WebGL2RenderingContext, private quad: WebGLVertexArrayObject) {
    this.P0 = new Program(gl, frag(0)); this.P1 = new Program(gl, frag(1)); this.P2 = new Program(gl, frag(2)); this.PF = new Program(gl, FIN);
  }

  private mipmapped(src: WebGLTexture, W: number, H: number) {
    const gl = this.gl;
    if (!this.mip || this.mipW !== W || this.mipH !== H) {
      if (this.mip) gl.deleteTexture(this.mip);
      this.mip = gl.createTexture()!; this.mipW = W; this.mipH = H;
      gl.bindTexture(gl.TEXTURE_2D, this.mip);
      gl.texStorage2D(gl.TEXTURE_2D, MIP_LEVELS, gl.RGBA8, W, H);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, MIP_LEVELS - 1);
      this.mipFb ??= gl.createFramebuffer()!; this.readFb ??= gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.mipFb);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.mip, 0);
    }
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.readFb);
    gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src, 0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.mipFb);
    gl.blitFramebuffer(0, 0, W, H, 0, 0, W, H, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.mip); gl.generateMipmap(gl.TEXTURE_2D);
    return this.mip;
  }

  /** Render src (premultiplied RGBA texture of the full frame, W×H) through the effects into dst (an FBO of the same size). */
  apply(src: WebGLTexture, dst: FBO, s: PostState, W: number, H: number): void {
    const gl = this.gl;
    const p = s.paint; const paintOn = !!p && ((p.grad > 0 && p.gradAmount > 0) || p.ridges > 0);
    const finish = paintOn || s.contrast !== 0 || s.saturation !== 0 || s.glow > 0 || s.tint > 0;
    if (finish) {
      // the geometric / blur part first (skipped when nothing but colour is on), then the colour pass
      let inTex = src;
      if (needsMain(s)) {
        if (!this.tmp2) this.tmp2 = new FBO(gl, W, H); else this.tmp2.resize(W, H);
        this.main(src, this.tmp2, s, W, H); inTex = this.tmp2.tex;
      }
      const mip = s.glow > 0 ? this.mipmapped(inTex, W, H) : inTex;
      gl.disable(gl.BLEND); gl.bindVertexArray(this.quad); dst.bind();
      const gc = p?.gradColors || [], rc = p?.ridgesColors || [];
      const c3 = (a: number[], i: number): [number, number, number] => [a[i * 3] ?? 1, a[i * 3 + 1] ?? 1, a[i * 3 + 2] ?? 1];
      this.PF.use().tex("uTex", 0, inTex).tex("uMip", 1, mip).v2("uRes", W, H).f("uAspect", W / H)
        .f("uContrast", s.contrast).f("uSat", s.saturation).f("uTint", s.tint).v3("uTintC", s.tintColor).f("uGlow", Math.max(0, s.glow))
        .i("uGrad", paintOn ? Math.round(p!.grad) : 0).f("uGradAmt", p?.gradAmount ?? 0).f("uGradAng", ((p?.gradAngle ?? 0) - 90) * RAD).f("uGradScale", p?.gradScale ?? 1)
        .v3("uG0", c3(gc, 0)).v3("uG1", c3(gc, 1)).v3("uG2", c3(gc, 2)).v3("uG3", c3(gc, 3))
        .f("uRidge", paintOn ? p!.ridges : 0).f("uRScale", p?.ridgesScale ?? 1).f("uREvo", p?.ridgesEvo ?? 0).f("uRSeed", p?.ridgesSeed ?? 0)
        .v3("uR0", c3(rc, 0)).v3("uR1", c3(rc, 1));
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }
    this.main(src, dst, s, W, H);
  }

  private main(src: WebGLTexture, dst: FBO, s: PostState, W: number, H: number): void {
    const gl = this.gl;
    const zoom = Math.max(0.02, s.zoom);
    const zb = Math.min(0.95, Math.max(0, s.zoomBlur));
    const dirL = Math.max(0, s.dirBlur) * W, da = s.dirAngle * RAD;
    const spin = s.spinBlur * RAD;
    const rgbPx = s.rgb * (W / 1080), ra = s.rgbAngle * RAD;
    const cx = s.cx * W, cy = (1 - s.cy) * H;
    // longest blur path anywhere in the frame (px) → number of coarse taps
    const rMax = Math.max(Math.hypot(cx, cy), Math.hypot(W - cx, cy), Math.hypot(cx, H - cy), Math.hypot(W - cx, H - cy));
    const maxLen = rMax * (zb + Math.abs(spin)) + dirL;
    const blurry = maxLen > 1.5;
    const n2 = blurry ? Math.max(2, Math.min(N2_MAX, Math.round(Math.sqrt(maxLen / 1.5)))) : 1;
    const bulge = Math.max(-1, Math.min(1, s.bulge));
    const lens = Math.max(-2, Math.min(2, s.lens));
    const rc = Math.cos(s.rotation * RAD), rs = Math.sin(s.rotation * RAD);
    gl.disable(gl.BLEND); gl.bindVertexArray(this.quad);

    const common = (P: Program) => P.use()
      .v2("uRes", W, H).v2("uInvRes", 1 / W, 1 / H).v2("uC", cx, cy)
      .v2("uDir", Math.cos(da) * dirL, -Math.sin(da) * dirL).f("uLogZ", Math.log(1 - zb)).f("uSpin", spin).f("uN2", n2)
      .f("uGlitch", Math.max(0, Math.min(1, s.glitch))).f("uGT", s.t).f("uSeed", (s.seed * 13.37) % 97)
      .f("uExpo", s.exposure).f("uFlash", s.flash).v3("uFlashC", s.flashColor).f("uVig", s.vignette)
      .i("uMirror", s.mirror ? 1 : 0);
    const warp = (P: Program) => P
      .v2("uOff", (s.x + s.shakeX) * W, -(s.y * H + s.shakeY * W))
      .v2("uM0", rc / zoom, rs / zoom).v2("uM1", -rs / zoom, rc / zoom).f("uZoom", zoom)
      .f("uLens", lens).f("uLensR2", 4 / (W * W + H * H))
      .f("uBulge", bulge > 0 ? bulge * 0.88 : bulge).f("uBulgeR", Math.max(1, s.bulgeRadius * H))
      .f("uTwirl", s.twirl * RAD).f("uTwirlR", Math.max(1, s.twirlRadius * H))
      .f("uWave", s.wave * W).f("uWaveK", (2 * Math.PI * s.waveFreq) / H).f("uWavePh", -s.t * 2 * Math.PI * (s.waveSpeed ?? 1.5))
      .f("uKal", s.kaleido >= 1.5 ? Math.round(Math.min(32, s.kaleido)) : 0).f("uKalA", -s.kaleidoAngle * RAD)
      .v2("uRgb", Math.cos(ra) * rgbPx, -Math.sin(ra) * rgbPx);

    if (!blurry) {
      dst.bind();
      warp(common(this.P0)).tex("uTex", 0, src).f("uLodBias", 0).f("uMaxLod", 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return;
    }
    const tex = this.mipmapped(src, W, H);
    if (!this.tmp) this.tmp = new FBO(gl, W, H); else this.tmp.resize(W, H);
    this.tmp.bind();
    warp(common(this.P1)).tex("uTex", 0, tex).f("uLodBias", -0.5).f("uMaxLod", MIP_LEVELS - 1);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    dst.bind();
    common(this.P2).tex("uTex", 0, this.tmp.tex);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  dispose() {
    const gl = this.gl;
    for (const P of [this.P0, this.P1, this.P2, this.PF]) gl.deleteProgram(P.prog);
    for (const f of [this.tmp, this.tmp2]) if (f) { gl.deleteTexture(f.tex); gl.deleteFramebuffer(f.fb); }
    if (this.mip) gl.deleteTexture(this.mip);
    if (this.mipFb) gl.deleteFramebuffer(this.mipFb);
    if (this.readFb) gl.deleteFramebuffer(this.readFb);
  }
}
