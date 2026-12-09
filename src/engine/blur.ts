// High-quality blur and glow. Everything runs on a pyramid of half-float textures (1/2, 1/4 … 1/64 of the frame):
//  - gaussian(): shrinks the picture to the level where the blur is only a few pixels wide, then runs a true
//    separable Gaussian there, so a blur of any size is smooth (no stepping or grid patterns) and costs about the same.
//  - glow(): bright parts are picked out with a soft threshold, shrunk level by level, then added back up level by level
//    (the "bloom" used in film and games), so the light has a hot core and a long soft falloff like After Effects' Glow.
import { FBO, Program, canFloat } from "./gl";

const COMMON = `#version 300 es
precision highp float; in vec2 vUv; out vec4 o;`;

/** 13-tap downsample (anti-aliased, no shimmer). With uPre, also applies the glow threshold and a colour tint. */
const DOWN = COMMON + `
uniform sampler2D uTex; uniform vec2 uTexel; uniform int uPre; uniform float uThr, uKnee; uniform vec3 uTint; uniform float uTintAmt;
vec4 S(vec2 d){ return texture(uTex, vUv + d * uTexel); }
vec4 pre(vec4 c){
  if (uPre == 0) return c;
  vec3 rgb = c.a > 0.0 ? c.rgb : vec3(0.0);
  float br = max(rgb.r, max(rgb.g, rgb.b));
  float soft = clamp(br - uThr + uKnee, 0.0, 2.0 * uKnee); soft = soft * soft / (4.0 * uKnee + 1e-4);
  float w = max(soft, br - uThr) / max(br, 1e-4);
  rgb *= w;
  float l = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(rgb, uTint * l * 1.6, uTintAmt);
  return vec4(rgb, c.a * w);
}
void main(){
  vec4 a = S(vec2(-2,2)), b = S(vec2(0,2)), c = S(vec2(2,2)), d = S(vec2(-1,1)), e = S(vec2(1,1)), f = S(vec2(-2,0)), g = S(vec2(0,0)),
       h = S(vec2(2,0)), i = S(vec2(-1,-1)), j = S(vec2(1,-1)), k = S(vec2(-2,-2)), l = S(vec2(0,-2)), m = S(vec2(2,-2));
  vec4 r = (d + e + i + j) * 0.125 + (a + c + k + m) * 0.03125 + (b + f + h + l) * 0.0625 + g * 0.125;
  o = pre(r);
}`;

/** 9-tap tent upsample of the smaller level, added to this level (weighted). */
const UP = COMMON + `
uniform sampler2D uSmall; uniform sampler2D uHere; uniform vec2 uTexel; uniform float uWHere, uWSmall;
void main(){
  vec2 t = uTexel;
  vec4 s = texture(uSmall, vUv) * 4.0
    + (texture(uSmall, vUv + vec2(t.x, 0)) + texture(uSmall, vUv - vec2(t.x, 0)) + texture(uSmall, vUv + vec2(0, t.y)) + texture(uSmall, vUv - vec2(0, t.y))) * 2.0
    + texture(uSmall, vUv + t) + texture(uSmall, vUv - t) + texture(uSmall, vUv + vec2(t.x, -t.y)) + texture(uSmall, vUv + vec2(-t.x, t.y));
  o = texture(uHere, vUv) * uWHere + (s / 16.0) * uWSmall;
}`;

/** One direction of a true Gaussian (sigma in texels of this level, up to 3 sigma each side; linear-sampling trick). */
const GAUSS = COMMON + `
uniform sampler2D uTex; uniform vec2 uDir; uniform float uSigma;
void main(){
  float s2 = 2.0 * uSigma * uSigma; int n = int(min(24.0, ceil(uSigma * 3.0)));
  vec4 acc = texture(uTex, vUv); float wsum = 1.0;
  for (int i = 1; i <= 24; i += 2) {
    if (i > n) break;
    float w1 = exp(-float(i*i) / s2), w2 = exp(-float((i+1)*(i+1)) / s2), w = w1 + w2;
    float off = (float(i) * w1 + float(i + 1) * w2) / max(w, 1e-6);
    acc += (texture(uTex, vUv + uDir * off) + texture(uTex, vUv - uDir * off)) * w; wsum += 2.0 * w;
  }
  o = acc / wsum;
}`;

const COPYQ = COMMON + `uniform sampler2D uTex; void main(){ o = texture(uTex, vUv); }`;
const LEVELS = 7;

/** How much each wider glow level counts relative to the one above it (bigger = light reaches further). */
export const glowSpread = (radius: number) => 0.85 + radius * 0.55;
/** Number of pyramid levels a glow of this radius uses. */
export const glowLevels = (radius: number) => Math.max(3, Math.min(LEVELS, Math.round(3 + radius * 4)));
/** Sum of the level weights, to keep the glow's brightness the same at any radius. */
export const glowNorm = (radius: number) => { let t = 0; for (let i = 0; i < glowLevels(radius); i++) t += glowSpread(radius) ** i; return t; };

export class Blur {
  private P: { down: Program; up: Program; gauss: Program; copy: Program };
  private down: FBO[] = []; private up: FBO[] = []; private g1: FBO; private g2: FBO;
  private W = 0; private H = 0;
  constructor(private gl: WebGL2RenderingContext, private quad: WebGLVertexArrayObject) {
    this.P = { down: new Program(gl, DOWN), up: new Program(gl, UP), gauss: new Program(gl, GAUSS), copy: new Program(gl, COPYQ) };
    const F = canFloat(gl);
    for (let i = 0; i < LEVELS; i++) { this.down.push(new FBO(gl, 2, 2, F)); this.up.push(new FBO(gl, 2, 2, F)); }
    this.g1 = new FBO(gl, 2, 2, F); this.g2 = new FBO(gl, 2, 2, F);
  }
  private size(W: number, H: number) {
    if (W === this.W && H === this.H) return; this.W = W; this.H = H;
    for (let i = 0; i < LEVELS; i++) { const w = Math.max(2, W >> (i + 1)), h = Math.max(2, H >> (i + 1)); this.down[i].resize(w, h); this.up[i].resize(w, h); }
  }
  private drawQ() { this.gl.bindVertexArray(this.quad); this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4); }
  private shrink(src: WebGLTexture, srcW: number, srcH: number, levels: number, pre?: { thr: number; knee: number; tint: number[]; tintAmt: number }) {
    const gl = this.gl; gl.disable(gl.BLEND);
    let tex = src, tw = srcW, th = srcH;
    for (let i = 0; i < levels; i++) {
      const d = this.down[i]; d.bind();
      this.P.down.use().tex("uTex", 0, tex).v2("uTexel", 1 / tw, 1 / th).i("uPre", i === 0 && pre ? 1 : 0)
        .f("uThr", pre?.thr ?? 0).f("uKnee", pre?.knee ?? 0.1).v3("uTint", pre?.tint ?? [1, 1, 1]).f("uTintAmt", pre?.tintAmt ?? 0);
      this.drawQ(); tex = d.tex; tw = d.w; th = d.h;
    }
  }

  /** Gaussian blur of `src` (W×H) with standard deviation `sigmaPx` (output pixels). Returns a texture to sample over
   *  the whole frame (smaller than the frame for big blurs: sample it with linear filtering). */
  gaussian(src: WebGLTexture, W: number, H: number, sigmaPx: number): WebGLTexture {
    this.size(W, H);
    const gl = this.gl; gl.disable(gl.BLEND);
    // blur on the level where sigma is ~3-6 texels (level 0 = half size)
    let L = 0; while (L < LEVELS - 1 && sigmaPx / (1 << (L + 1)) > 6) L++;
    const levels = sigmaPx < 2.5 ? 0 : L + 1;
    let tex = src, w = W, h = H;
    if (levels) { this.shrink(src, W, H, levels); const d = this.down[levels - 1]; tex = d.tex; w = d.w; h = d.h; }
    // the shrink itself blurs a little (≈0.8 texel per level): take that off the gaussian
    const scale = levels ? (1 << levels) : 1;
    const sig = Math.max(0.35, Math.sqrt(Math.max(0, (sigmaPx / scale) ** 2 - (levels ? 0.8 : 0))));
    this.g1.resize(w, h); this.g2.resize(w, h);
    this.g1.bind(); this.P.gauss.use().tex("uTex", 0, tex).v2("uDir", 1 / w, 0).f("uSigma", sig); this.drawQ();
    this.g2.bind(); this.P.gauss.use().tex("uTex", 0, this.g1.tex).v2("uDir", 0, 1 / h).f("uSigma", sig); this.drawQ();
    return this.g2.tex;
  }

  /** Glow ("bloom") of `src`: the parts brighter than `threshold` (0..1, soft knee) spread out over `radius` (0..1:
   *  how far the light reaches; 1 ≈ a third of the frame), optionally tinted. Returns a half-size texture to add on top. */
  glow(src: WebGLTexture, W: number, H: number, o: { threshold: number; radius: number; tint?: number[]; tintAmt?: number; knee?: number }): WebGLTexture {
    this.size(W, H);
    const gl = this.gl;
    const levels = glowLevels(o.radius);
    this.shrink(src, W, H, levels, { thr: o.threshold, knee: o.knee ?? 0.12, tint: o.tint ?? [1, 1, 1], tintAmt: o.tintAmt ?? 0 });
    // add back up: each level gets the (blurred, upsampled) smaller levels; wider levels count a bit less
    gl.disable(gl.BLEND);
    let small = this.down[levels - 1].tex;
    for (let i = levels - 2; i >= 0; i--) {
      const u = this.up[i]; u.bind();
      const sm = i + 1 === levels - 1 ? this.down[i + 1] : this.up[i + 1];
      this.P.up.use().tex("uSmall", 0, small).tex("uHere", 1, this.down[i].tex).v2("uTexel", 1 / sm.w, 1 / sm.h)
        .f("uWHere", 1).f("uWSmall", glowSpread(o.radius));
      this.drawQ(); small = u.tex;
    }
    return small;
  }
}
