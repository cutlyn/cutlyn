import { Program, FBO, createQuad, upload, setParams } from "./gl";
import { sampleKf, fxParamsAt } from "./keys";
import * as S from "./shaders";
import type { Clip, Project, Adjust, Transform, EffectInst, MotionTrack } from "../types";
import { clipEnd, trackOff } from "../state/store";
import { resolveAdjust } from "../presets/looks";
import { extraLooks, findTransition } from "../state/packs";
import { timelineBeats, srcTime } from "./time";
import { drawText, textPx } from "./text";
import { drawShape, drawMasks, hasMasks } from "./shapes";
import { accumulate, motionTime, restSample, keyEase } from "./motion";
import type { MotionTracks } from "../types";
import { PostFX, evalPost, restPost, paramColor, type PostState } from "./postfx";
import { defaultParams } from "../presets/effects";
import { OVERLAY_TYPES } from "../presets/overlays";
import { Blur, glowNorm } from "./blur";
import { localMatrix, cameraFrom, layerMatrix, applyM, mul, type M4, type Pose, type Camera, facing } from "./three";
import { curvesActive, curveTable, hslActive, hslUniform, getLut } from "./color";
import { levelAt, gate } from "./react";

/** Extra motion curves driven by timeline time (used by motion transitions): preset time = T - offset. */
export interface MotionExtra { tracks: MotionTracks; offset: number; strength?: number }

/** Returns the decoded frame for a clip at the time being rendered (video element, image), or null if not ready. */
export type SourceFn = (c: Clip) => TexImageSource | null;

const smooth = (x: number) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
const hash = (a: number, b = 0) => { const s = Math.sin(a * 127.1 + b * 311.7) * 43758.5453; return s - Math.floor(s); };

// ---------------------------------------------------------------- keyframes
/** How much a card turned by (rotX, rotY) degrees and pushed back z px must grow so its edges stay outside the frame. */
function coverScale(rx: number, ry: number, z: number, W: number, H: number) {
  const F = Math.max(W, H) * 1.15, r = (d: number) => (Math.min(80, Math.abs(d)) * Math.PI) / 180;
  const k = (a: number, half: number) => (F + half * Math.sin(r(a))) / (F * Math.cos(r(a)));
  return k(ry, W / 2) * k(rx, H / 2) * Math.max(1, (F + z) / F);
}

export function propAt(c: Clip, key: keyof Transform, local: number): number {
  const kf = c.keyframes?.[key];
  if (!kf || !kf.length) return c.transform[key] ?? (key === "scale" || key === "opacity" ? 1 : 0);
  return sampleKf(kf, local);
}

// ---------------------------------------------------------------- effects
interface Beats { beats: number[]; strong: Set<number>; /** music level 0..1 at time T (music-reactive effects) */ level?: (T: number, band: number, release: number) => number }

/** Most recent "hit" for an effect: the clip's start, plus (optionally) every Nth beat. Returns age in seconds and a seed. */
function lastHit(c: Clip, e: EffectInst, T: number, B: Beats): { age: number; seed: number } | null {
  let best = T >= c.start ? c.start : -Infinity; let seed = 1;
  if (e.params.everyBeat) {
    const every = Math.max(1, Math.round(e.params.beatEvery || 1));
    let lo = 0, hi = B.beats.length - 1, idx = -1;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (B.beats[m] <= T + 1e-4) { idx = m; lo = m + 1; } else hi = m - 1; }
    for (let i = idx; i >= 0 && i > idx - every - 1; i--) {
      if (i % every === 0 && B.beats[i] >= c.start - 1e-3) { if (B.beats[i] > best) { best = B.beats[i]; seed = i + 2; } break; }
    }
  }
  return best === -Infinity ? null : { age: T - best, seed: seed + c.start * 13.7 };
}

/** Damped back-and-forth jolt; continuous so motion blur between frames looks right. */
function shakePos(age: number, seed: number, decay: number) {
  const rate = 24, x = age * rate; const n = Math.floor(x); const f = smooth(x - n);
  const pt = (k: number) => {
    if (k <= 0) return [0, 0, 0];
    const amp = Math.pow(0.62, k * decay); if (amp < 0.003) return [0, 0, 0];
    const ang = hash(seed, 0.3) * 6.283 + Math.PI * k + (hash(seed, k) - 0.5) * 1.6;
    return [Math.cos(ang) * amp, Math.sin(ang) * amp, (hash(seed + 7, k) - 0.5) * 2 * amp];
  };
  const a = pt(n), b = pt(n + 1);
  return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, Math.pow(0.62, x * decay)];
}

export interface Fx {
  tx: number; ty: number; scale: number; rot: number; // px (y down), multiplier, degrees cw
  rgb: number; rgbAngle: number; glitch: number; glitchRate: number; vhs: number; lines: number; mirror: number;
  exposure: number; soften: number; blur: number; bloom: number; threshold: number; letterbox: number; motionBlur: number; alpha: number;
  /** glow reach 0..1 and colour (0xRRGGBB, mixed in by bloomTintAmt); lens fringing toward the edges */
  bloomRadius: number; bloomTint: number; bloomTintAmt: number; rgbRadial: number;
  /** green screen: key colour (0xRRGGBB, -1 = off), similarity, edge softness, spill removal */
  key: number; keySim: number; keySoft: number; keySpill: number;
  /** 3D: tilt and turn (degrees), depth (px, + = away) */
  rotX: number; rotY: number; tz: number;
  /** the point it turns around, px from the card centre (x right, y DOWN, z away) */
  pivX: number; pivY: number; pivZ: number;
  /** kaleidoscope / wave warp / gradient / ridges, drawn by PostFX over the clip's own layer */
  post: PostState | null;
}

/** Transform + effect state of a clip at timeline time T (W,H = render size). */
export function evalClip(c: Clip, T: number, W: number, H: number, B: Beats, extra?: MotionExtra[]): Fx {
  const local = T - c.start; const u = Math.max(0, Math.min(1, local / Math.max(1e-6, c.duration)));
  const fx: Fx = {
    tx: propAt(c, "x", local) * W, ty: propAt(c, "y", local) * H, scale: propAt(c, "scale", local), rot: propAt(c, "rotation", local),
    rgb: 0, rgbAngle: 0, glitch: 0, glitchRate: 8, vhs: 0, lines: 0, mirror: 0, exposure: 0, soften: 0, blur: 0, bloom: 0, threshold: 0.6, letterbox: 0, motionBlur: 0.6, alpha: 1, post: null, bloomRadius: 0.5, bloomTint: 0xffffff, bloomTintAmt: 0, rgbRadial: 0, key: -1, keySim: 0.4, keySoft: 0.08, keySpill: 0.1,
    rotX: propAt(c, "rotX", local), rotY: propAt(c, "rotY", local), tz: propAt(c, "z", local) * H, pivX: 0, pivY: 0, pivZ: 0,
  };
  // pictures repeat their edges when warped; text and shapes keep clear edges
  const post = () => (fx.post ??= { ...restPost(hash(c.start, 1.7) * 13), mirror: c.kind === "video" || c.kind === "image" });
  if (c.shape) { fx.tx += (c.shape.x - 0.5) * W; fx.ty += (c.shape.y - 0.5) * H; }
  const px = W / 1080;
  for (const e of c.effects) {
    if (!e.enabled) continue; const P = e.keys ? fxParamsAt(e, local) : e.params;
    switch (e.type) {
      case "shake": {
        const h = lastHit(c, e, T, B); if (!h) break;
        const I = P.intensity ?? 1, d = P.decay ?? 1; const [sx, sy, sr, env] = shakePos(h.age, h.seed, d);
        const A = 0.045 * W * I;
        fx.tx += sx * A; fx.ty += sy * A; fx.rot += sr * (P.rotation ?? 1) * 1.8 * I;
        fx.scale *= 1 + (P.zoom ?? 0.08) * I * Math.exp(-h.age * 7 * d) + 0.1 * I * env;
        fx.rgb += (P.rgb ?? 0.6) * I * 14 * env * px; fx.motionBlur = Math.max(fx.motionBlur, P.blur ?? 1);
        break;
      }
      case "punch": {
        const h = lastHit(c, e, T, B); if (!h) break;
        const len = P.length ?? 0.25; const a = h.age < 0.04 ? smooth(h.age / 0.04) : Math.pow(Math.max(0, 1 - (h.age - 0.04) / len), 3);
        fx.scale *= 1 + (P.amount ?? 0.15) * a; break;
      }
      case "pushIn": case "pullOut": {
        const k = (P.ease ?? 0.5); const e2 = u * (1 - k) + smooth(u) * k;
        fx.scale *= 1 + (P.amount ?? 0.12) * (e.type === "pushIn" ? e2 : 1 - e2); break;
      }
      case "pan": {
        const e2 = smooth(u); fx.tx += (e2 - 0.5) * (P.amountX ?? 0) * W; fx.ty += (e2 - 0.5) * (P.amountY ?? 0) * H;
        fx.scale *= 1 + Math.max(P.zoom ?? 0.1, Math.abs(P.amountX ?? 0), Math.abs(P.amountY ?? 0)); break;
      }
      case "rgbSplit": {
        let a = P.amount ?? 0.35;
        if (P.everyBeat) { const h = lastHit(c, e, T, B); a *= h ? Math.exp(-h.age * 7) : 0; }
        fx.rgb += a * 16 * px; fx.rgbAngle = (P.angle ?? 0) * Math.PI / 180; fx.rgbRadial += (P.radial ?? 0) * (a / Math.max(1e-6, P.amount ?? 0.35)); break;
      }
      case "glitch": fx.glitch = Math.max(fx.glitch, P.amount ?? 0.4); fx.glitchRate = P.rate ?? 8; break;
      case "vhs": fx.vhs = Math.max(fx.vhs, (P.amount ?? 0.6) * px); fx.lines = Math.max(fx.lines, P.lines ?? 0.5); fx.soften = Math.max(fx.soften, 0.25 * (P.amount ?? 0.6)); fx.rgb += (P.amount ?? 0.6) * 3 * px; break;
      case "flicker": { const sp = P.speed ?? 12; const n = hash(Math.floor(T * sp), 3.3); fx.exposure -= (P.amount ?? 0.3) * 0.45 * n; break; }
      case "beatPulse": { const e2 = { ...e, params: { ...P, everyBeat: 1 } }; const h = lastHit(c, e2, T, B); if (h) fx.exposure += (P.amount ?? 0.35) * 0.6 * Math.exp(-h.age * 9); break; }
      case "glow": fx.bloom += P.amount ?? 0.6; fx.threshold = P.threshold ?? 0.55; fx.bloomRadius = P.radius ?? 0.5; fx.bloomTint = P.color ?? 0xffffff; fx.bloomTintAmt = P.tint ?? 0; break;
      case "chromatic": fx.rgbRadial += P.amount ?? 0.5; break;
      case "chromaKey": fx.key = P.color ?? 0x00ff00; fx.keySim = P.similarity ?? 0.4; fx.keySoft = P.softness ?? 0.08; fx.keySpill = 0.02 + (1 - (P.spill ?? 0.6)) * 0.4; break;
      // 3D effects (the clip is seen in perspective while they move it)
      case "tilt3d": { const ax = P.tiltX ?? 12, ay = P.turnY ?? -18, z = (P.depth ?? 0) * H; fx.rotX += ax; fx.rotY += ay; fx.tz += z; if ((P.fill ?? 1) > 0) fx.scale *= coverScale(ax, ay, z, W, H); break; }
      case "wobble3d": { const sp = P.speed ?? 1, a = P.amount ?? 1; fx.rotY += Math.sin(local * 2.1 * sp) * 9 * a; fx.rotX += Math.sin(local * 1.6 * sp + 1.3) * 5 * a; if ((P.fill ?? 1) > 0) fx.scale *= coverScale(5 * a, 9 * a, 0, W, H); break; }
      case "flip3d": {
        const h = lastHit(c, e, T, B); if (!h) break;
        const len = P.length ?? 0.45; const u = Math.min(1, h.age / len); const k = 1 - Math.pow(1 - u, 3);
        const turn = (P.turns ?? 1) * 360 * (1 - k); if (P.axis) fx.rotX += turn; else fx.rotY += turn;
        fx.scale *= 1 - 0.12 * Math.sin(Math.PI * k); fx.motionBlur = Math.max(fx.motionBlur, 1.2); break;
      }
      case "swing3d": {
        const h = lastHit(c, e, T, B); if (!h) break;
        const d = P.decay ?? 1; const env = Math.exp(-h.age * 3.2 * d); fx.rotY += Math.sin(h.age * 14) * 28 * (P.amount ?? 1) * env; fx.motionBlur = Math.max(fx.motionBlur, 1); break;
      }
      case "zoomBlur": case "spinBlur": case "dirBlur": case "twirl": case "bulge": case "fisheye": {
        let a = 1;
        if (P.everyBeat) { const h = lastHit(c, e, T, B); a = h ? Math.exp(-h.age * 6) : 0; }
        if (a < 0.002) break;
        const s = post(); s.cx = P.x ?? 0.5; s.cy = P.y ?? 0.5;
        if (e.type === "zoomBlur") s.zoomBlur = Math.min(0.95, (P.amount ?? 0.35) * 0.6 * a);
        else if (e.type === "spinBlur") s.spinBlur = (P.amount ?? 8) * a;
        else if (e.type === "dirBlur") { s.dirBlur = (P.amount ?? 0.3) * 0.08 * a; s.dirAngle = P.angle ?? 0; }
        else if (e.type === "twirl") { s.twirl = (P.amount ?? 180) * a; s.twirlRadius = P.radius ?? 0.5; }
        else if (e.type === "bulge") { s.bulge = (P.amount ?? 0.5) * a; s.bulgeRadius = P.radius ?? 0.6; }
        else s.lens = (P.amount ?? 0.5) * 1.2 * a;
        break;
      }
      // music-reactive: driven by how loud the bass / kicks / vocals / highs are right now
      case "reactZoom": case "reactShake": case "reactGlow": case "reactFlash": case "reactRgb": case "reactBlur":
      case "reactGlitch": case "reactTilt": case "reactRotate": case "reactFade": {
        const v = gate(B.level ? B.level(T, P.band ?? 0, P.release ?? 0.15) : 0, P.gate ?? 0.15); const A = P.amount ?? 0.5;
        if (e.type === "reactFade") { fx.alpha *= 1 - Math.min(1, A) * (1 - v); break; }
        if (v < 0.002) break;
        if (e.type === "reactZoom") fx.scale *= 1 + A * v;
        else if (e.type === "reactShake") {
          const k = T * 30, n = Math.floor(k), f = smooth(k - n); const seed = c.start * 3.1;
          const nz = (j: number, o: number) => hash(seed + j, o) * 2 - 1; const lerp = (o: number) => nz(n, o) + (nz(n + 1, o) - nz(n, o)) * f;
          fx.tx += lerp(1) * 0.035 * W * A * v; fx.ty += lerp(2) * 0.035 * W * A * v; fx.rot += lerp(3) * 1.5 * A * v;
          fx.scale *= 1 + 0.06 * A * v; fx.motionBlur = Math.max(fx.motionBlur, 1);
        }
        else if (e.type === "reactGlow") { fx.bloom += A * v; fx.threshold = Math.min(fx.threshold, 0.5); fx.bloomRadius = Math.max(fx.bloomRadius, 0.55); if ((P.tint ?? 0) > 0) { fx.bloomTint = P.color ?? 0xffffff; fx.bloomTintAmt = P.tint; } }
        else if (e.type === "reactFlash") fx.exposure += A * 0.7 * v;
        else if (e.type === "reactRgb") { fx.rgb += A * 18 * px * v; fx.rgbRadial += 0.3 * A * v; }
        else if (e.type === "reactBlur") { const s = post(); s.cx = 0.5; s.cy = 0.5; s.zoomBlur = Math.min(0.95, Math.max(s.zoomBlur || 0, A * 0.6 * v)); }
        else if (e.type === "reactGlitch") { fx.glitch = Math.max(fx.glitch, A * v); fx.glitchRate = 14; fx.rgb += A * 6 * px * v; }
        else if (e.type === "reactTilt") { fx.rotX += -8 * A * v; fx.tz -= 0.06 * H * A * v; fx.scale *= 1 + 0.04 * A * v; }
        else if (e.type === "reactRotate") { const side = Math.floor(T * 2) % 2 ? 1 : -1; fx.rot += side * A * v; fx.scale *= 1 + Math.abs(Math.sin(A * Math.PI / 180)) * 0.8 * v; }
        break;
      }
      case "blur": fx.blur = Math.max(fx.blur, P.amount ?? 0.4); break;
      case "letterbox": fx.letterbox = Math.max(fx.letterbox, P.amount ?? 0.12); break;
      case "mirror": fx.mirror = Math.round(P.mode ?? 1); break;
      case "kaleido": { const s = post(); s.kaleido = Math.max(2, Math.round(P.segments ?? 6)); s.kaleidoAngle = (P.angle ?? 0) + (P.spin ?? 0) * local; break; }
      case "waveWarp": { const s = post(); s.wave = P.amount ?? 0.015; s.waveFreq = P.freq ?? 6; s.waveSpeed = P.speed ?? 1.5; s.t = local; break; }
      case "gradient4": case "gradientOverlay": {
        const s = post(); const four = e.type === "gradient4"; const d = defaultParams(e.type);
        const cols = (four ? ["c1", "c2", "c3", "c4"] : ["c1", "c2"]).flatMap((k) => paramColor(P[k], d[k]));
        s.paint = { ...(s.paint || noPaint()), grad: four ? 1 : P.radial ? 3 : 2, gradAmount: P.amount ?? (four ? 0.5 : 0.75), gradAngle: P.angle ?? 0, gradScale: P.scale ?? 1, gradColors: cols };
        break;
      }
      case "ridges": {
        const s = post(); const d = defaultParams("ridges");
        s.paint = { ...(s.paint || noPaint()), ridges: P.amount ?? 1, ridgesScale: P.scale ?? 1, ridgesEvo: (P.speed ?? 2) * local, ridgesSeed: P.seed ?? 0,
          ridgesColors: [...paramColor(P.c1, d.c1), ...paramColor(P.c2, d.c2)] };
        break;
      }
    }
  }
  // keyframed animations (imported Alight Motion presets, motion transitions)
  if (c.motions?.length || extra?.length) {
    const m = restSample();
    for (const mi of c.motions || []) if (mi.enabled) accumulate(m, mi.tracks, motionTime(mi, local, c.duration), mi.strength ?? 1);
    for (const e of extra || []) accumulate(m, e.tracks, T - e.offset, e.strength ?? 1);
    fx.tx += m.x * W; fx.ty += m.y * H; fx.scale *= m.scale; fx.rot += m.rotation; fx.alpha *= Math.max(0, m.opacity);
    fx.blur = Math.max(fx.blur, Math.max(0, m.blur)); fx.rgb += Math.max(0, m.rgb) * 16 * px; fx.bloom += Math.max(0, m.bloom);
    fx.exposure += m.exposure; fx.motionBlur = Math.max(fx.motionBlur, m.mblur);
    fx.rotX += m.rotX; fx.rotY += m.rotY; fx.tz += m.z * H;
    fx.pivX += m.pivotX * W; fx.pivY += m.pivotY * H; fx.pivZ += m.pivotZ * W + m.pivotZh * H;
  }
  return fx;
}

// ---------------------------------------------------------------- motion tracking
const NO_BEATS: Beats = { beats: [], strong: new Set() };

/** Tracked point at source time s: [x, y, conf] (fractions of the source picture), held at the ends. */
export function samplePath(tr: MotionTrack, s: number): [number, number, number] {
  const P = tr.pts; if (!P.length) return [0.5, 0.5, 0];
  if (s <= P[0][0]) return [P[0][1], P[0][2], P[0][3]];
  const L = P[P.length - 1]; if (s >= L[0]) return [L[1], L[2], L[3]];
  let lo = 0, hi = P.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (P[m][0] <= s) lo = m; else hi = m; }
  const a = P[lo], b = P[hi], f = (s - a[0]) / Math.max(1e-6, b[0] - a[0]);
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f, Math.min(a[3], b[3])];
}

function mediaSize(p: Project, c: Clip): [number, number] {
  const m = p.media.find((x) => x.id === c.mediaId);
  return m && m.width > 0 ? [m.width, m.height] : [p.width, p.height];
}

/** Where a point of the clip's picture (fractions, y down) is on screen at timeline time T (fractions of frame). */
export function mediaToFrame(p: Project, c: Clip, T: number, u: number, v: number, B: Beats = NO_BEATS): [number, number] {
  const W = p.width, H = p.height; const [sw, sh] = mediaSize(p, c);
  const M = invMatrix(W, H, sw, sh, c, evalClip(c, T, W, H, B));
  const a = M[0], b = M[3], cc = M[1], d = M[4], du = u - M[6], dv = 1 - v - M[7];
  const det = a * d - b * cc || 1e-9;
  const X = (d * du - b * dv) / det, Y = (a * dv - cc * du) / det; // centred px, y up
  return [X / W + 0.5, 0.5 - Y / H];
}
/** The reverse: which point of the clip's picture is at screen point (fx, fy) at time T. */
export function frameToMedia(p: Project, c: Clip, T: number, fx: number, fy: number): [number, number] {
  const W = p.width, H = p.height; const [sw, sh] = mediaSize(p, c);
  const M = invMatrix(W, H, sw, sh, c, evalClip(c, T, W, H, NO_BEATS));
  const X = (fx - 0.5) * W, Y = (0.5 - fy) * H;
  return [M[0] * X + M[3] * Y + M[6], 1 - (M[1] * X + M[4] * Y + M[7])];
}
/** On-screen position of a tracked clip's point at timeline time T (held at the clip's first/last frame outside it). */
export function trackScreenPos(p: Project, tc: Clip, T: number, B: Beats = NO_BEATS): [number, number, number] | null {
  if (!tc.track?.pts.length) return null;
  const Tc = Math.max(tc.start, Math.min(tc.start + tc.duration - 1e-3, T));
  const [u, v, conf] = samplePath(tc.track, srcTime(tc, Tc - tc.start));
  const [x, y] = mediaToFrame(p, tc, Tc, u, v, B);
  return [x, y, conf];
}
/** Pixel offset (W, H = render size) a following clip gets at time T. */
function followOffset(p: Project, c: Clip, T: number, W: number, H: number, B: Beats): [number, number] {
  const f = c.follow; if (!f) return [0, 0];
  const tc = p.clips.find((x) => x.id === f.clipId); if (!tc) return [0, 0];
  const pos = trackScreenPos(p, tc, T, B); if (!pos) return [0, 0];
  const k = f.amount ?? 1;
  return [(pos[0] - f.ref[0]) * W * k, (pos[1] - f.ref[1]) * H * k];
}

const noPaint = () => ({ grad: 0, gradAmount: 0, gradAngle: 0, gradScale: 1, gradColors: [], ridges: 0, ridgesScale: 1, ridgesEvo: 0, ridgesSeed: 0, ridgesColors: [] });

// ---------------------------------------------------------------- 3D layers, camera, parenting
/** The camera layer showing at time T (on a visible track), if any. */
export function activeCamera(p: Project, T: number): Clip | null {
  for (const c of p.clips) if (c.kind === "camera" && T >= c.start && T < clipEnd(c) && !trackOff(p, p.tracks.find((t) => t.id === c.trackId))) return c;
  return null;
}
const poseOf = (c: Clip, fx: Fx, W: number, H: number): Pose => {
  // text cards are the whole frame with the words at the style position: turn them around the words
  const tx0 = c.kind === "text" && c.text ? (c.text.style.x - 0.5) * W : 0, ty0 = c.kind === "text" && c.text ? (0.5 - c.text.style.y) * H : 0;
  return { tx: fx.tx, ty: fx.ty, tz: fx.tz, scale: fx.scale, rot: fx.rot, rotX: fx.rotX, rotY: fx.rotY, ax: tx0 + fx.pivX, ay: ty0 - fx.pivY, az: fx.pivZ };
};
/** World matrix of the parents above `c` (identity if none), parents' own effects and keyframes included. */
function parentWorld(p: Project, c: Clip, T: number, W: number, H: number, B: Beats, depth = 0): M4 | null {
  if (!c.parent || depth > 8) return null;
  const par = p.clips.find((x) => x.id === c.parent);
  if (!par || par.id === c.id || par.kind === "camera" || par.kind === "audio") return null;
  const own = localMatrix(poseOf(par, evalClip(par, T, W, H, B), W, H));
  const up = parentWorld(p, par, T, W, H, B, depth + 1);
  return up ? mul(up, own) : own;
}
/** True if the clip (or one of its parents) is a 3D layer. */
function is3D(p: Project, c: Clip, depth = 0): boolean {
  if (c.threeD) return true; if (!c.parent || depth > 8) return false;
  const par = p.clips.find((x) => x.id === c.parent); return !!par && par.id !== c.id && is3D(p, par, depth + 1);
}
/** The camera at time T: the camera layer's pose, or the default camera (which shows z = 0 exactly as 2D). */
export function cameraAt(p: Project, T: number, W: number, H: number, B: Beats): Camera {
  const cam = activeCamera(p, T);
  if (!cam) return cameraFrom(null, W, H);
  const fx = evalClip(cam, T, W, H, B);
  return cameraFrom({ tx: fx.tx, ty: fx.ty, tz: fx.tz, scale: fx.scale, rot: fx.rot, rotX: fx.rotX, rotY: fx.rotY }, W, H);
}
/** The layer shader's matrix for any clip: plain 2D when it's neither 3D nor parented, else through the 3D path. */
function clipMatrix(p: Project, W: number, H: number, sw: number, sh: number, c: Clip, fx: Fx, T: number, B: Beats): Float32Array {
  // a clip is seen in perspective when it's a 3D layer, or while an animation/effect turns it or moves it in depth
  const three = is3D(p, c) || !!(fx.rotX || fx.rotY || fx.tz);
  if (!three && !c.parent && !(fx.pivX || fx.pivY)) return invMatrix(W, H, sw, sh, c, fx);
  const k = c.fit === "fit" ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
  const Rx = sw * k, Ry = sh * k;
  const shiftX = (0.5 - c.focusX) * Math.max(0, Rx - W), shiftY = -(0.5 - c.focusY) * Math.max(0, Ry - H);
  let world = localMatrix(poseOf(c, fx, W, H));
  const up = parentWorld(p, c, T, W, H, B); if (up) world = mul(up, world);
  return layerMatrix(world, three ? cameraAt(p, T, W, H, B) : null, Rx, Ry, -shiftX / Rx + 0.5, -shiftY / Ry + 0.5);
}

/** How much to darken a 3D card turned away from the camera (0 = facing it, so flat layers never change). */
function clipShade(p: Project, W: number, H: number, c: Clip, fx: Fx, T: number, B: Beats): number {
  if (c.kind === "camera" || !(is3D(p, c) || fx.rotX || fx.rotY)) return 0;
  let world = localMatrix(poseOf(c, fx, W, H));
  const up = parentWorld(p, c, T, W, H, B); if (up) world = mul(up, world);
  const k = facing(world, cameraAt(p, T, W, H, B));
  return (p.light3d ?? 0.6) * (1 - k);
}

/** Inverse mapping (centered output px, y-up) -> source uv, as a column-major mat3. */
function invMatrix(W: number, H: number, sw: number, sh: number, c: Clip, fx: Fx): Float32Array {
  const k = c.fit === "fit" ? Math.min(W / sw, H / sh) : Math.max(W / sw, H / sh);
  const Rx = sw * k, Ry = sh * k;
  const shiftX = (0.5 - c.focusX) * Math.max(0, Rx - W), shiftY = -(0.5 - c.focusY) * Math.max(0, Ry - H);
  const th = (-fx.rot * Math.PI) / 180; const co = Math.cos(-th), sn = Math.sin(-th); const s = Math.max(1e-4, fx.scale);
  const a00 = co / (s * Rx), a01 = -sn / (s * Rx), a10 = sn / (s * Ry), a11 = co / (s * Ry);
  const T0 = fx.tx, T1 = -fx.ty;
  const b0 = -(a00 * T0 + a01 * T1) - shiftX / Rx + 0.5, b1 = -(a10 * T0 + a11 * T1) - shiftY / Ry + 0.5;
  return new Float32Array([a00, a10, 0, a01, a11, 0, b0, b1, 1]);
}

function srcSize(src: TexImageSource): [number, number] {
  const a = src as any;
  if (a.videoWidth) return [a.videoWidth, a.videoHeight];
  if (a.naturalWidth) return [a.naturalWidth, a.naturalHeight];
  return [a.width || 1, a.height || 1];
}

function transitionUniforms(type: string) {
  const preset = findTransition(type);
  const sh = preset?.shader ?? 1; const p = preset?.params ?? {};
  let v = [0, 0, 0, 0]; let color = [1, 1, 1];
  switch (sh) {
    case 4: case 10: case 15: v = [p.dirX ?? 1, -(p.dirY ?? 0), p.blur ?? 1, 0]; break;
    case 11: v = [p.dirX ?? 1, -(p.dirY ?? 0), p.softness ?? 0.15, 0]; break;
    case 12: v = [p.softness ?? 0.05, 0, 0, 0]; break;
    case 7: v = [p.turns ?? 1, 0, 0, 0]; break;
    case 9: v = [p.intensity ?? 1, 0, 0, 0]; break;
    case 13: v = [p.warmth ?? 1, 0, 0, 0]; break;
    case 3: color = [p.r ?? 1, p.g ?? 1, p.b ?? 1]; break;
    // 3D + shape wipes. For 17-20 and 27 dirX/dirY is the way the content travels (dirY < 0 = up).
    case 17: case 18: case 20: v = [p.dirX ?? -1, -(p.dirY ?? 0), p.blur ?? 1, p.depth ?? 1]; break;
    case 19: v = [p.dirX ?? -1, -(p.dirY ?? 0), p.doors ?? 1, p.blur ?? 1]; break;
    case 21: v = [p.shape ?? 0, p.softness ?? 0.02, p.glow ?? 0, p.spin ?? 0]; color = [p.r ?? 1, p.g ?? 1, p.b ?? 1]; break;
    case 22: v = [p.dirX ?? 0, -(p.dirY ?? 1), p.count ?? 8, p.softness ?? 0.04]; break;
    case 23: v = [p.vertical ?? 0, p.softness ?? 0.02, p.slide ?? 0, 0]; break;
    case 24: v = [p.softness ?? 0.02, p.glow ?? 0, 0, 0]; color = [p.r ?? 1, p.g ?? 1, p.b ?? 1]; break;
    case 25: v = [p.luma ?? 0, p.softness ?? 0.1, p.glow ?? 0, p.scale ?? 6]; color = [p.r ?? 1, p.g ?? 0.55, p.b ?? 0.15]; break;
    case 27: v = [p.dirX ?? 1, -(p.dirY ?? 0), p.strength ?? 1, 0]; break;
    default: v = [p.strength ?? 1, 0, 0, 0];
  }
  return { shader: sh, v, color };
}

const hexToRgb = (h: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || "#000000"); const n = m ? parseInt(m[1], 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const isEmptyAdjust = (a: Partial<Adjust>) => !a || Object.keys(a).length === 0;

// ---------------------------------------------------------------- renderer
export class Compositor {
  gl: WebGL2RenderingContext; W = 2; H = 2;
  private quad: WebGLVertexArrayObject;
  private P: Record<string, Program>;
  private f: Record<string, FBO>;
  private tex = new Map<string, WebGLTexture>();
  private textCanvas: HTMLCanvasElement; private textCtx: CanvasRenderingContext2D;

  constructor(public canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false, premultipliedAlpha: true, preserveDrawingBuffer: false, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this.quad = createQuad(gl);
    this.P = { layer: new Program(gl, S.LAYER), grade: new Program(gl, S.GRADE), blur: new Program(gl, S.BLUR), combine: new Program(gl, S.COMBINE), copy: new Program(gl, S.COPY), trans: new Program(gl, S.TRANSITION), mask: new Program(gl, S.MASK), matte: new Program(gl, S.MATTE), overlay: new Program(gl, S.OVERLAY) };
    this.postfx = new PostFX(gl, this.quad);
    this.blurrer = new Blur(gl, this.quad);
    this.f = {};
    for (const k of ["a1", "a2", "b1", "b2", "trA", "trB", "lay", "acc", "acc2", "c1", "fr", "ov", "mt", "mo"]) this.f[k] = new FBO(gl, 2, 2);
    for (const k of ["t1", "t2"]) this.f[k] = new FBO(gl, 2, 2);
    this.textCanvas = document.createElement("canvas");
    this.textCtx = this.textCanvas.getContext("2d")!;
    this.glowCanvas = document.createElement("canvas");
    this.glowCtx = this.glowCanvas.getContext("2d")!;
    this.maskCanvas = document.createElement("canvas");
    this.maskCtx = this.maskCanvas.getContext("2d")!;
  }
  private maskCanvas: HTMLCanvasElement; private maskCtx: CanvasRenderingContext2D;
  private glowCanvas: HTMLCanvasElement; private glowCtx: CanvasRenderingContext2D;
  private postfx: PostFX; private blurrer: Blur;

  /** Cut `dst` down to the clip's masks (frame space). Uses a2 as scratch. */
  private applyMask(p: Project, c: Clip, T: number, dst: FBO, fx: Fx, B: Beats) {
    if (!hasMasks(c)) return;
    if (this.maskCanvas.width !== this.W || this.maskCanvas.height !== this.H) { this.maskCanvas.width = this.W; this.maskCanvas.height = this.H; }
    const tp = c.track ? trackScreenPos(p, c, T, B) : null;
    drawMasks(this.maskCtx, c, T - c.start, this.W, this.H, { pose: { tx: fx.tx, ty: fx.ty, scale: fx.scale, rot: fx.rot }, track: tp ? [tp[0] * this.W, tp[1] * this.H] : null });
    upload(this.gl, this.texFor("__mask"), this.maskCanvas);
    this.f.a2.bind(); this.gl.disable(this.gl.BLEND);
    this.P.mask.use().tex("uTex", 0, dst.tex).tex("uMask", 1, this.tex.get("__mask")!); this.draw();
    this.copy(this.f.a2, dst);
  }

  resize(W: number, H: number) {
    W = Math.max(2, Math.round(W)); H = Math.max(2, Math.round(H));
    if (W === this.W && H === this.H) return;
    this.W = W; this.H = H; this.canvas.width = W; this.canvas.height = H;
    for (const k of ["a1", "a2", "b1", "b2", "trA", "trB", "lay", "acc", "acc2", "c1", "fr", "ov", "mt", "mo"]) this.f[k].resize(W, H);
    for (const k of ["t1", "t2"]) this.f[k].resize(Math.max(2, W >> 1), Math.max(2, H >> 1));
    this.textCanvas.width = W; this.textCanvas.height = H;
  }

  dispose() { this.gl.getExtension("WEBGL_lose_context")?.loseContext(); }

  private texFor(key: string) { let t = this.tex.get(key); if (!t) { t = this.gl.createTexture()!; this.tex.set(key, t); } return t; }
  forget(keys: Set<string>) { for (const [k, t] of this.tex) if (!keys.has(k) && k !== "__text" && k !== "__tglow" && k !== "__mask" && k !== "__ov" && k !== "__adj") { this.gl.deleteTexture(t); this.tex.delete(k); } }

  private draw() { this.gl.bindVertexArray(this.quad); this.gl.drawArrays(this.gl.TRIANGLE_STRIP, 0, 4); }
  private clear(f: FBO, r = 0, g = 0, b = 0, a = 0) { f.bind(); this.gl.disable(this.gl.BLEND); this.gl.clearColor(r, g, b, a); this.gl.clear(this.gl.COLOR_BUFFER_BIT); }
  private copyTex(src: WebGLTexture, dst: FBO) { dst.bind(); this.gl.disable(this.gl.BLEND); this.P.copy.use().tex("uTex", 0, src).f("uOpacity", 1); this.draw(); }
  private copy(src: FBO, dst: FBO, opacity = 1) { dst.bind(); this.gl.disable(this.gl.BLEND); this.P.copy.use().tex("uTex", 0, src.tex).f("uOpacity", opacity); this.draw(); }

  private blurPass(src: WebGLTexture, mid: FBO, dst: FBO, radiusPx: number, bright = false, threshold = 0.6) {
    const step = Math.max(0.5, radiusPx / 6);
    const b = this.P.blur.use();
    mid.bind(); b.tex("uTex", 0, src).v2("uStep", step / mid.w, 0).i("uBright", bright ? 1 : 0).f("uThreshold", threshold); this.draw();
    dst.bind(); b.tex("uTex", 0, mid.tex).v2("uStep", 0, step / dst.h).i("uBright", 0); this.draw();
  }

  // curves / HSL / LUT textures for the grade shader (units 1 and 2)
  private curveTex: WebGLTexture | null = null; private curveKey = "";
  private lutTex = new Map<string, WebGLTexture>(); private dummy3d: WebGLTexture | null = null;
  private tex3d(size: number, data: Uint8Array) {
    const gl = this.gl; const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, t);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, size, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, data);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_3D, k, v);
    return t;
  }
  private bindColor(g: Program, adj: Adjust) {
    const gl = this.gl;
    // curves: a 256×1 table, rebuilt only when the curves change
    const useCurves = curvesActive(adj.curves);
    if (!this.curveTex) { this.curveTex = gl.createTexture()!; this.curveKey = "-"; }
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    const key = useCurves ? JSON.stringify(adj.curves) : "";
    if (key !== this.curveKey) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 256, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, curveTable(useCurves ? adj.curves : undefined));
      setParams(gl); this.curveKey = key;
    }
    g.i("uCurves", 1).i("uUseCurves", useCurves ? 1 : 0);
    const useHsl = hslActive(adj.hsl);
    g.i("uUseHsl", useHsl ? 1 : 0); if (useHsl) gl.uniform1fv(g.u("uHsl"), hslUniform(adj.hsl));
    // LUT: a 3D texture per LUT (loaded from the LUT library on first use)
    const lut = adj.lut?.id && (adj.lut.amount ?? 1) > 0 ? getLut(adj.lut.id) : null;
    let t3: WebGLTexture;
    if (lut) { t3 = this.lutTex.get(lut.id) || this.tex3d(lut.size, lut.data); this.lutTex.set(lut.id, t3); }
    else t3 = this.dummy3d ||= this.tex3d(2, new Uint8Array([0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 255, 255, 0, 255, 0, 0, 255, 255, 255, 0, 255, 255, 0, 255, 255, 255, 255, 255, 255, 255]));
    gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_3D, t3);
    g.i("uLut", 2).f("uLutAmt", lut ? Math.max(0, Math.min(1, adj.lut!.amount ?? 1)) : 0).f("uLutSize", lut ? lut.size : 2);
    gl.activeTexture(gl.TEXTURE0);
  }

  /** Grade + bloom/soften `src` into `dst`. Uses a2, b1, b2, t1, t2 as scratch. */
  private gradeChain(src: FBO, adj: Adjust, fx: Partial<Fx> | null, dst: FBO, time: number) {
    const gl = this.gl; gl.disable(gl.BLEND);
    const g = this.P.grade.use(); this.f.a2.bind();
    this.bindColor(g, adj);
    g.tex("uTex", 0, src.tex).v2("uOut", this.W, this.H).f("uTime", time)
      .f("uExposure", adj.exposure + (fx?.exposure || 0)).f("uContrast", adj.contrast).f("uSaturation", adj.saturation).f("uTemp", adj.temperature).f("uTint", adj.tint)
      .f("uFade", adj.fade).f("uVignette", adj.vignette).f("uGrain", adj.grain).f("uMono", adj.mono).f("uSharpen", adj.sharpen)
      .f("uLetterbox", fx?.letterbox || 0).f("uLines", fx?.lines || 0).v3("uMonoTint", adj.monoTint).v3("uLift", adj.lift).v3("uGain", adj.gain);
    this.draw();
    const soften = Math.max(adj.soften, fx?.soften || 0), blurAmt = fx?.blur || 0, bloom = adj.bloom + (fx?.bloom || 0);
    if (soften <= 0.001 && blurAmt <= 0.001 && bloom <= 0.001) { this.copy(this.f.a2, dst); return; }
    let blurTex = this.f.a2.tex, mix = 0;
    // a true Gaussian on a half-float pyramid: smooth at any size, no stepping
    if (blurAmt > 0.001) { this.copyTex(this.blurrer.gaussian(this.f.a2.tex, this.W, this.H, blurAmt * 0.022 * this.H), this.f.b2); blurTex = this.f.b2.tex; mix = 1; }
    else if (soften > 0.001) { this.copyTex(this.blurrer.gaussian(this.f.a2.tex, this.W, this.H, 0.004 * this.H), this.f.b2); blurTex = this.f.b2.tex; mix = Math.min(1, soften * 1.1); }
    let bloomTex = this.f.a2.tex, bloomAmt = 0;
    if (bloom > 0.001) {
      // film-style bloom: bright parts spread over many scales (hot core, long soft falloff), optionally coloured
      const radius = Math.max(0, Math.min(1, fx?.bloomRadius ?? 0.5)), tint = fx?.bloomTint ?? 0xffffff;
      bloomTex = this.blurrer.glow(blurTex === this.f.a2.tex ? this.f.a2.tex : blurTex, this.W, this.H, {
        threshold: fx?.threshold ?? 0.6, radius, tint: [(tint >> 16 & 255) / 255, (tint >> 8 & 255) / 255, (tint & 255) / 255], tintAmt: fx?.bloomTintAmt ?? 0 });
      bloomAmt = bloom * 3.2 / glowNorm(radius);
    }
    dst.bind();
    this.P.combine.use().tex("uBase", 0, this.f.a2.tex).tex("uBlur", 1, blurTex).tex("uBloom", 2, bloomTex).f("uSoften", mix).f("uBloomAmt", bloomAmt);
    this.draw();
  }

  /** Renders one clip (with its transform, effects and grade) into `dst`. Returns false if no frame was available. */
  private lastAlpha = 1;
  private renderClip(p: Project, c: Clip, T: number, src: SourceFn, dst: FBO, B: Beats, extra?: MotionExtra[]): boolean {
    this.lastAlpha = 1;
    const gl = this.gl; const W = this.W, H = this.H;
    let frame: TexImageSource | null = null; let key = c.id; let textGlow: { amt: number; px: number } | null = null;
    if (c.kind === "shape") {
      if (!c.shape) { this.clear(dst); return false; }
      this.textCtx.setTransform(1, 0, 0, 1, 0, 0); this.textCtx.clearRect(0, 0, W, H);
      drawShape(this.textCtx, c, T - c.start, W, H); frame = this.textCanvas; key = "__text";
    } else if (c.kind === "text") {
      if (!c.text) { this.clear(dst); return false; }
      this.textCtx.setTransform(1, 0, 0, 1, 0, 0); this.textCtx.clearRect(0, 0, W, H);
      let tc = c; // animated letter spacing (imported Alight Motion text)
      if (c.motions?.some((m) => m.enabled && m.tracks.tracking)) {
        const m = restSample(); for (const mi of c.motions) if (mi.enabled && mi.tracks.tracking) accumulate(m, { tracking: mi.tracks.tracking }, motionTime(mi, T - c.start, c.duration), mi.strength ?? 1);
        if (m.tracking) tc = { ...c, text: { ...c.text, style: { ...c.text.style, letterSpacing: c.text.style.letterSpacing + m.tracking } } };
      }
      drawText(this.textCtx, tc, T - c.start, W, H); frame = this.textCanvas; key = "__text";
      if (tc.text!.style.glow > 0.001) {
        if (this.glowCanvas.width !== W || this.glowCanvas.height !== H) { this.glowCanvas.width = W; this.glowCanvas.height = H; }
        this.glowCtx.setTransform(1, 0, 0, 1, 0, 0); this.glowCtx.clearRect(0, 0, W, H);
        drawText(this.glowCtx, tc, T - c.start, W, H, "glow");
        upload(gl, this.texFor("__tglow"), this.glowCanvas); textGlow = { amt: tc.text!.style.glow, px: textPx(tc.text!.style, W) };
      }
    } else if (c.kind === "camera") {
      this.clear(dst); return false; // a camera draws nothing itself: it changes how the 3D layers are seen
    } else if (c.kind === "group") {
      const fb = this.groups.get(c.id); if (!fb) { this.clear(dst); return false; }
      key = "__grp"; this.tex.set(key, fb.tex); this.lastSize.set(key, [W, H]);
    } else if (c.kind === "adjust") {
      // an adjustment layer works on everything drawn below it so far
      key = "__adj"; this.tex.set(key, this.f.acc.tex); this.lastSize.set(key, [W, H]);
    } else if (c.kind === "overlay") {
      if (!c.overlay) { this.clear(dst); return false; }
      const o = c.overlay; const g = this.P.overlay.use(); this.f.ov.bind(); gl.disable(gl.BLEND);
      g.v2("uOut", W, H).i("uType", OVERLAY_TYPES[o.type] ?? 0).f("uTime", (T - c.start) * (o.speed ?? 1) + (o.seed ?? 0) * 3.7).f("uIntensity", o.intensity ?? 1)
        .f("uScale", Math.max(0.1, o.scale ?? 1)).f("uSeed", o.seed ?? 0).f("uAngle", o.angle ?? 0).v3("uColor", hexToRgb(o.color)).v3("uColor2", hexToRgb(o.color2)).v2("uPos", o.x ?? 0.5, o.y ?? 0.5);
      this.draw(); key = "__ov"; this.tex.set(key, this.f.ov.tex); this.lastSize.set(key, [W, H]);
    } else frame = src(c);
    const tex = this.tex.get(key);
    if (frame) {
      try { upload(gl, this.texFor(key), frame); } catch { if (!tex) { this.clear(dst); return false; } }
    } else if (!tex) { this.clear(dst); return false; }
    const [sw, sh] = frame ? srcSize(frame) : [this.lastSize.get(key)?.[0] || W, this.lastSize.get(key)?.[1] || H];
    if (frame) this.lastSize.set(key, [sw, sh]);

    // motion blur: the layer is smeared along its own movement during the shutter (amount 1 = a film camera's 180° shutter)
    const fps = p.fps || 30; const mbAmt = Math.max(0, Math.min(3, c.mblur ?? p.mblur ?? 1)); const shutter = Math.max(1e-4, 0.5 / fps * mbAmt);
    const fx1 = evalClip(c, T, W, H, B, extra), fx0 = evalClip(c, T - shutter, W, H, B, extra);
    if (c.follow) {
      const [ax, ay] = followOffset(p, c, T, W, H, B), [bx, by] = followOffset(p, c, T - shutter, W, H, B);
      fx1.tx += ax; fx1.ty += ay; fx0.tx += bx; fx0.ty += by;
    }
    this.lastAlpha = fx1.alpha;
    const M1 = clipMatrix(p, W, H, sw, sh, c, fx1, T, B), M0 = clipMatrix(p, W, H, sw, sh, c, fx0, T - shutter, B);
    // motion estimate in output pixels -> sample count (uv distance over the uv size of one pixel there)
    let motion = 0;
    for (const [x, y] of [[0, 0], [W / 2, H / 2], [-W / 2, H / 2], [W / 2, -H / 2]]) {
      const [u1, v1, w1] = applyM(M1, x, y), [u0, v0, w0] = applyM(M0, x, y); if (w1 <= 0 || w0 <= 0) continue;
      const [ux, vx] = applyM(M1, x + 1, y), [uy, vy] = applyM(M1, x, y + 1);
      motion = Math.max(motion, Math.hypot((u1 - u0) / (Math.hypot(ux - u1, vx - v1) || 1e-9), (v1 - v0) / (Math.hypot(uy - u1, vy - v1) || 1e-9)) / Math.SQRT2);
    }
    const samples = mbAmt <= 0 ? 1 : Math.max(1, Math.min(32, Math.round((motion / 1.5) * fx1.motionBlur / Math.min(1, Math.sqrt(mbAmt)))));

    const L = this.P.layer.use(); this.f.a1.bind(); gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    L.tex("uTex", 0, this.tex.get(key)!).v2("uOut", W, H).m3("uM0", M0).m3("uM1", M1).i("uSamples", samples)
      .f("uRgb", fx1.rgb).v2("uRgbDir", Math.cos(fx1.rgbAngle), Math.sin(fx1.rgbAngle)).f("uRgbRadial", fx1.rgbRadial).f("uGlitch", fx1.glitch).f("uTime", T * fx1.glitchRate / 8)
      .f("uVhs", fx1.vhs).i("uMirror", fx1.mirror).f("uDark", clipShade(p, W, H, c, fx1, T, B))
      .i("uKeyOn", fx1.key >= 0 ? 1 : 0).v3("uKey", [(fx1.key >> 16 & 255) / 255, (fx1.key >> 8 & 255) / 255, (fx1.key & 255) / 255]).v3("uKeyP", [fx1.keySim, fx1.keySoft, fx1.keySpill]);
    this.draw();
    if (textGlow) {
      // the glow shapes, moved exactly like the text, then blurred at three sizes (tight core, halo, wide haze) and added
      this.f.b1.bind(); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      L.tex("uTex", 0, this.tex.get("__tglow")!); this.draw();
      const g = textGlow.amt, px = textGlow.px * Math.max(0.05, Math.abs(fx1.scale));
      const add = (tex: WebGLTexture, amt: number, outsideOnly: boolean) => {
        this.f.a1.bind(); gl.enable(gl.BLEND);
        // light adds to colour only (alpha stays): drawn with premultiplied "over", it then simply brightens what's below
        gl.blendFuncSeparate(outsideOnly ? gl.ONE_MINUS_DST_ALPHA : gl.ONE, gl.ONE, gl.ZERO, gl.ONE);
        this.P.copy.use().tex("uTex", 0, tex).f("uOpacity", amt); this.draw(); gl.disable(gl.BLEND);
      };
      add(this.blurrer.gaussian(this.f.b1.tex, W, H, px * (0.03 + 0.03 * Math.min(g, 2))), 0.55 * Math.min(1.5, g), false);
      add(this.blurrer.gaussian(this.f.b1.tex, W, H, px * 0.22 * Math.max(0.5, g)), 1.1 * g, true);
      add(this.blurrer.gaussian(this.f.b1.tex, W, H, px * 0.7 * Math.max(0.5, g)), 0.6 * g, true);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    }

    let layer = this.f.a1;
    if (fx1.post) { this.postfx.apply(this.f.a1.tex, this.f.c1, fx1.post, W, H); layer = this.f.c1; }
    const hasGrade = c.look || !isEmptyAdjust(c.adjust) || fx1.exposure || fx1.bloom || fx1.blur || fx1.soften || fx1.letterbox || fx1.lines;
    if (!hasGrade || (c.kind === "text" || c.kind === "shape" || c.kind === "overlay") && !c.look && isEmptyAdjust(c.adjust) && !fx1.bloom && !fx1.blur && !fx1.exposure) { this.copy(layer, dst); this.applyMask(p, c, T, dst, fx1, B); return true; }
    const adj = resolveAdjust(c.look, c.adjust, extraLooks());
    this.gradeChain(layer, adj, fx1, dst, T);
    this.applyMask(p, c, T, dst, fx1, B);
    return true;
  }
  private lastSize = new Map<string, [number, number]>();
  /** one picture per group playing now (see render) */
  private groups = new Map<string, FBO>();
  private groupFbo(id: string) {
    let fb = this.groups.get(id);
    if (!fb) { fb = new FBO(this.gl, Math.max(2, this.W), Math.max(2, this.H)); this.groups.set(id, fb); }
    else if (fb.w !== this.W || fb.h !== this.H) fb.resize(this.W, this.H);
    return fb;
  }

  private composite(src: FBO, opacity: number, blend: string) {
    const gl = this.gl; this.f.acc.bind(); gl.enable(gl.BLEND);
    if (blend === "screen") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
    else if (blend === "add") gl.blendFunc(gl.ONE, gl.ONE);
    else if (blend === "multiply") gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
    else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.P.copy.use().tex("uTex", 0, src.tex).f("uOpacity", opacity); this.draw();
    gl.disable(gl.BLEND);
  }

  private clipOpacity(c: Clip, T: number) {
    const local = T - c.start; let o = propAt(c, "opacity", local);
    if (c.fadeIn > 0) o *= smooth(local / c.fadeIn);
    if (c.fadeOut > 0) o *= smooth((c.duration - local) / c.fadeOut);
    return Math.max(0, Math.min(1, o));
  }

  /** Which clips are visible at time T (including transition partners). Used by the player to know what to decode. */
  static visibleClips(p: Project, T: number): Clip[] {
    const out: Clip[] = [];
    for (const tr of p.tracks) {
      if (tr.kind === "audio" || trackOff(p, tr)) continue;
      const clips = p.clips.filter((c) => c.trackId === tr.id);
      const { a, b, cur } = Compositor.trackState(clips, T);
      if (b) { if (a) out.push(a); out.push(b); } else if (cur) out.push(cur);
    }
    return out;
  }
  static trackState(clips: Clip[], T: number): { a?: Clip; b?: Clip; cur?: Clip; prog?: number } {
    for (const b of clips) {
      const d = b.transitionIn?.duration || 0;
      if (d > 0 && b.transitionIn!.type !== "cut" && T >= b.start - d / 2 && T < b.start + d / 2) {
        const a = clips.find((x) => x !== b && Math.abs(clipEnd(x) - b.start) < 0.02);
        if (!a && T < b.start) continue; // nothing to transition from: just start the clip at its start
        return { a, b, prog: (T - (b.start - d / 2)) / d };
      }
    }
    return { cur: clips.find((c) => T >= c.start && T < clipEnd(c)) };
  }

  /** Render the full frame at timeline time T into the internal accumulator (and to the canvas when `present`). */
  render(p: Project, T: number, src: SourceFn, present = true) {
    const gl = this.gl; const B: Beats = { ...timelineBeats(p), level: (t, band, rel) => levelAt(p, t, band, rel) };
    const [r, g, b] = hexToRgb(p.background);
    this.clear(this.f.acc, r, g, b, 1);
    // tracks used as a track matte by some clip only shape that clip: they don't draw themselves
    const matteTracks = new Set(p.clips.filter((c) => c.matte).map((c) => c.matte!.trackId));
    const order = (kind: string, front = false) => p.tracks.filter((t) => t.kind === kind && !trackOff(p, t) && !!t.front === front && !matteTracks.has(t.id)).reverse();
    let matteDepth = 0; // a matte track's own clips don't use mattes while it is drawn as one
    /** Draw the clip's matte track into f.mt (before the clip itself, since drawing uses the shared buffers). */
    const prepMatte = (c: Clip | undefined): Clip["matte"] | null => {
      const m = c?.matte; if (!m || matteDepth > 0 || m.trackId === c!.trackId || !p.tracks.some((t) => t.id === m.trackId)) return null;
      const main = this.f.acc; this.clear(this.f.mt); this.f.acc = this.f.mt; matteDepth++;
      try { drawTrack(m.trackId); } finally { matteDepth--; this.f.acc = main; }
      return m;
    };
    /** Keep `layer` only where the matte is (its alpha or brightness); returns the buffer to composite. */
    const withMatte = (layer: FBO, m: Clip["matte"] | null): FBO => {
      if (!m) return layer;
      const mo = this.f.mo; mo.bind(); gl.disable(gl.BLEND);
      const mode = { alpha: 0, alphaInv: 1, luma: 2, lumaInv: 3 }[m.mode] ?? 0;
      this.P.matte.use().tex("uTex", 0, layer.tex).tex("uMatte", 1, this.f.mt.tex).i("uMode", mode); this.draw();
      return mo;
    };

    // groups (like After Effects precomps): the layers in a group playing now are drawn into the group's own picture first;
    // the group clip then uses that picture as its source, so it moves, takes effects, masks and blends as one layer
    const activeGroups = new Set(p.clips.filter((c) => c.kind === "group" && T >= c.start && T < clipEnd(c)).map((c) => c.id));
    let inGroup: string | null = null;
    const drawTrack = (trackId: string) => {
      const clips = p.clips.filter((c) => c.trackId === trackId && (inGroup ? c.groupId === inGroup : !(c.groupId && activeGroups.has(c.groupId))));
      if (!clips.length) return;
      const st = Compositor.trackState(clips, T);
      if (st.b) {
        const mt = prepMatte(st.b.matte ? st.b : st.a);
        const tp = findTransition(st.b.transitionIn!.type); const cut = st.b.start;
        // "together" moves run on both shots over the whole transition; others play out up to the cut and in from it
        const t0 = cut - (tp?.duration ?? 0) / 2;
        const exA: MotionExtra[] | undefined = tp?.motionOut ? [{ tracks: tp.motionOut.tracks, offset: tp.together ? t0 : cut - tp.motionOut.duration }] : undefined;
        const exB: MotionExtra[] | undefined = tp?.motionIn ? [{ tracks: tp.motionIn.tracks, offset: tp.together ? t0 : cut }] : undefined;
        const okA = st.a ? this.renderClip(p, st.a, T, src, this.f.trA, B, exA) : (this.clear(this.f.trA), false);
        const alphaA = this.lastAlpha;
        if (!okA) this.clear(this.f.trA);
        if (!this.renderClip(p, st.b, T, src, this.f.trB, B, exB)) this.clear(this.f.trB);
        const alphaB = this.lastAlpha;
        const u = transitionUniforms(st.b.transitionIn!.type);
        this.f.lay.bind(); gl.disable(gl.BLEND);
        this.P.trans.use().tex("uA", 0, this.f.trA.tex).tex("uB", 1, this.f.trB.tex).f("uP", st.prog!).i("uType", u.shader)
          .v4("uParams", u.v).v3("uColor", u.color).v2("uOut", this.W, this.H).f("uSeed", (st.b.start * 7.31) % 13);
        this.draw();
        // whole-frame effects keyframed around the cut (Pro / imported Alight Motion transitions)
        let out = this.f.lay;
        if (tp?.post) {
          const span = st.b.transitionIn!.duration || tp.duration; const k = tp.duration > 0 && span > 0 ? tp.duration / span : 1;
          const ps = evalPost(tp.post, (T - cut) * k, (cut * 7.31) % 13);
          if (ps) { this.postfx.apply(this.f.lay.tex, this.f.a2, ps, this.W, this.H); out = this.f.a2; }
        }
        const oa = (st.a ? this.clipOpacity(st.a, Math.min(T, clipEnd(st.a) - 1e-4)) : 1) * alphaA, ob = this.clipOpacity(st.b, Math.max(T, st.b.start)) * alphaB;
        this.composite(withMatte(out, mt), u.shader === 0 ? (st.prog! < 0.5 ? oa : ob) : oa + (ob - oa) * st.prog!, st.b.blend);
      } else if (st.cur) {
        const mt = prepMatte(st.cur);
        if (this.renderClip(p, st.cur, T, src, this.f.lay, B)) this.composite(withMatte(this.f.lay, mt), this.clipOpacity(st.cur, T) * this.lastAlpha, st.cur.blend);
      }
    };

    for (const gid of activeGroups) {
      const fb = this.groupFbo(gid); const main = this.f.acc; this.clear(fb); this.f.acc = fb; inGroup = gid;
      try { for (const t of [...order("video"), ...order("text"), ...order("video", true)]) drawTrack(t.id); }
      finally { inGroup = null; this.f.acc = main; }
    }
    for (const id of [...this.groups.keys()]) if (!activeGroups.has(id) && this.groups.size > 4) { this.groups.get(id)!.dispose(); this.groups.delete(id); }

    for (const t of order("video")) drawTrack(t.id);

    if (p.look || !isEmptyAdjust(p.adjust)) {
      const adj = resolveAdjust(p.look, p.adjust, extraLooks());
      this.gradeChain(this.f.acc, adj, null, this.f.acc2, T);
      const tmp = this.f.acc; this.f.acc = this.f.acc2; this.f.acc2 = tmp;
    }
    for (const t of order("text")) drawTrack(t.id);

    // cutouts in front of the text: drawn on their own layer, given the whole-video look, then laid on top
    const front = order("video", true);
    if (front.length) {
      const main = this.f.acc; this.clear(this.f.fr); this.f.acc = this.f.fr;
      for (const t of front) drawTrack(t.id);
      this.f.acc = main;
      if (p.look || !isEmptyAdjust(p.adjust)) { this.gradeChain(this.f.fr, resolveAdjust(p.look, p.adjust, extraLooks()), null, this.f.acc2, T); this.composite(this.f.acc2, 1, "normal"); }
      else this.composite(this.f.fr, 1, "normal");
    }

    if (present) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, this.W, this.H); gl.disable(gl.BLEND);
      this.P.copy.use().tex("uTex", 0, this.f.acc.tex).f("uOpacity", 1); this.draw();
    }
  }

  /** RGBA pixels of the last rendered frame (bottom-up rows). */
  /** Can readYUV pack this size? (I420 packing needs W % 8 == 0 and H % 4 == 0.) */
  canYUV() { return this.W % 8 === 0 && this.H % 4 === 0; }
  private yuvProg?: Program; private yuvFbo?: FBO; private pbo?: WebGLBuffer; private pboSize = 0;
  /** Convert the last frame to I420 on the GPU (Y, U, V planes, BT.709 limited range, top row first) and start copying it into a pixel buffer, without waiting. */
  beginYUV(): WebGLSync {
    const gl = this.gl;
    if (!this.yuvProg) { this.yuvProg = new Program(gl, S.YUV); this.yuvFbo = new FBO(gl, 2, 2); }
    const tw = this.W / 4, th = (this.H * 3) / 2; this.yuvFbo!.resize(tw, th);
    this.yuvFbo!.bind(); gl.disable(gl.BLEND);
    this.yuvProg.use().tex("uTex", 0, this.f.acc.tex).i("uW", this.W).i("uH", this.H); this.draw();
    const size = tw * th * 4;
    if (!this.pbo || this.pboSize !== size) { if (this.pbo) gl.deleteBuffer(this.pbo); this.pbo = gl.createBuffer()!; gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo); gl.bufferData(gl.PIXEL_PACK_BUFFER, size, gl.STREAM_READ); this.pboSize = size; }
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo);
    gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)!; gl.flush();
    return sync;
  }
  /**
   * Wait for beginYUV's copy (polling, so the page stays responsive) and read it into out (W·H·1.5 bytes).
   * (Chrome logs a harmless "READ-usage buffer … shadow copy" performance note here; this is still ~12% faster than a plain readPixels.)
   */
  async endYUV(sync: WebGLSync, out: Uint8Array) {
    const gl = this.gl;
    for (let i = 0; i < 2000; i++) {
      const st = gl.clientWaitSync(sync, 0, 0);
      if (st === gl.ALREADY_SIGNALED || st === gl.CONDITION_SATISFIED || st === gl.WAIT_FAILED) break;
      await new Promise((r) => setTimeout(r, 0));
    }
    gl.deleteSync(sync);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, this.pbo!); gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, out); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    return out;
  }

  readPixels(out?: Uint8Array) {
    const gl = this.gl; const buf = out && out.length === this.W * this.H * 4 ? out : new Uint8Array(this.W * this.H * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.f.acc.fb); gl.readPixels(0, 0, this.W, this.H, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    return buf;
  }
}
