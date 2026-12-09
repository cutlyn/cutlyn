// Keyframed motion curves that ride on top of a clip: what Alight Motion presets are mostly made of.
// Channels are relative to the clip's own transform, so a curve works on any clip:
//   x, y      offset as a fraction of the frame (y down)
//   scale     multiplier          rotation  degrees added (clockwise)
//   opacity   multiplier          blur / rgb / bloom / exposure / mblur  added on top
//   tracking  letter spacing added to a text clip (em)
import type { MotionInst, MotionKey, MotionTracks } from "../types";

/** rotX / rotY (degrees) and z (frame heights, + = away) turn and move the clip in 3D, seen in perspective. */
/** pivotX / pivotY move the point it turns around (fractions of the frame from the centre: -0.5 = left / top edge);
 *  pivotZ / pivotZh put it behind the picture (frame widths / heights), e.g. 0.5 turns it like the face of a cube. */
export const CHANNELS = ["x", "y", "scale", "rotation", "opacity", "blur", "rgb", "bloom", "exposure", "mblur", "tracking", "rotX", "rotY", "z", "pivotX", "pivotY", "pivotZ", "pivotZh"] as const;
export type Channel = (typeof CHANNELS)[number];
export const REST: Record<Channel, number> = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, blur: 0, rgb: 0, bloom: 0, exposure: 0, mblur: 0, tracking: 0, rotX: 0, rotY: 0, z: 0, pivotX: 0, pivotY: 0, pivotZ: 0, pivotZh: 0 };

// ------------------------------------------------------------------ easing
type Ease = (u: number) => number;
const clamp01 = (u: number) => (u < 0 ? 0 : u > 1 ? 1 : u);

export function cubicBezier(x1: number, y1: number, x2: number, y2: number): Ease {
  if (x1 === y1 && x2 === y2) return (u) => u;
  const cx = 3 * x1, bx = 3 * (x2 - x1) - cx, ax = 1 - cx - bx;
  const cy = 3 * y1, by = 3 * (y2 - y1) - cy, ay = 1 - cy - by;
  const X = (t: number) => ((ax * t + bx) * t + cx) * t, Y = (t: number) => ((ay * t + by) * t + cy) * t;
  const dX = (t: number) => (3 * ax * t + 2 * bx) * t + cx;
  return (u) => {
    if (u <= 0) return 0; if (u >= 1) return 1;
    let t = u;
    for (let i = 0; i < 8; i++) { const e = X(t) - u; if (Math.abs(e) < 1e-6) return Y(t); const d = dX(t); if (Math.abs(d) < 1e-6) break; t -= e / d; }
    let lo = 0, hi = 1; t = u;
    for (let i = 0; i < 30; i++) { const e = X(t) - u; if (Math.abs(e) < 1e-6) break; if (e > 0) hi = t; else lo = t; t = (lo + hi) / 2; }
    return Y(t);
  };
}
const bounceOut: Ease = (u) => {
  const n = 7.5625, d = 2.75;
  if (u < 1 / d) return n * u * u;
  if (u < 2 / d) return n * (u -= 1.5 / d) * u + 0.75;
  if (u < 2.5 / d) return n * (u -= 2.25 / d) * u + 0.9375;
  return n * (u -= 2.625 / d) * u + 0.984375;
};
const elasticOut = (amp: number, period: number): Ease => {
  const p = Math.max(0.05, period * 0.3), a = Math.max(1, amp);
  const s = (p / (2 * Math.PI)) * Math.asin(1 / a);
  return (u) => (u <= 0 ? 0 : u >= 1 ? 1 : a * Math.pow(2, -10 * u) * Math.sin(((u - s) * 2 * Math.PI) / p) + 1);
};
const backOut = (k: number): Ease => (u) => { const v = u - 1; return v * v * ((k + 1) * v + k) + 1; };
const backIn = (k: number): Ease => (u) => u * u * ((k + 1) * u - k);

const easeCache = new Map<string, Ease>();
/** Parse an easing spec as written in Alight Motion files ("cubicBezier .42 0 .58 1", "elastic 0.5 1", "linear", …). */
export function easeFn(spec?: string): Ease {
  if (!spec) return (u) => u;
  let f = easeCache.get(spec);
  if (f) return f;
  const s = spec.trim(); const parts = s.split(/[\s,]+/); const name = parts[0].toLowerCase(); const n = parts.slice(1).map(Number).filter(Number.isFinite);
  const rev = name === "reverse" ? parts[1]?.toLowerCase() : null;
  const base = rev ?? name; const args = rev ? parts.slice(2).map(Number).filter(Number.isFinite) : n;
  let g: Ease;
  switch (base) {
    case "cubicbezier": case "bezier": case "cubic": g = args.length >= 4 ? cubicBezier(args[0], args[1], args[2], args[3]) : cubicBezier(0.42, 0, 0.58, 1); break;
    case "hold": case "step": case "constant": case "none": g = (u) => (u >= 1 ? 1 : 0); break;
    case "easein": g = cubicBezier(0.42, 0, 1, 1); break;
    case "easeout": g = cubicBezier(0, 0, 0.58, 1); break;
    case "ease": case "easeinout": case "smooth": g = cubicBezier(0.42, 0, 0.58, 1); break;
    case "elastic": g = elasticOut(args[0] ?? 1, args[1] ?? 1); break;
    case "bounce": g = bounceOut; break;
    case "back": case "overshoot": g = backOut(1.70158 * (args[0] ?? 1)); break;
    case "anticipate": g = backIn(1.70158 * (args[0] ?? 1)); break;
    default: g = (u) => u;
  }
  f = rev ? (u) => 1 - g(1 - u) : g;
  easeCache.set(spec, f);
  return f;
}

/** Easing choices for the user's own keyframes. `spec` is an Alight-style ease string understood by easeFn. */
export const EASES: { id: string; name: string; spec: string; hint: string }[] = [
  { id: "smooth", name: "Smooth", spec: "cubicBezier 0.42 0 0.58 1", hint: "Gentle start and stop" },
  { id: "linear", name: "Linear", spec: "linear", hint: "Constant speed" },
  { id: "snap", name: "Snap", spec: "cubicBezier 0.16 1 0.3 1", hint: "Fast start, long soft landing — the classic edit zoom" },
  { id: "easeOut", name: "Ease out", spec: "cubicBezier 0 0 0.58 1", hint: "Starts fast, slows down" },
  { id: "easeIn", name: "Ease in", spec: "cubicBezier 0.42 0 1 1", hint: "Starts slow, speeds up" },
  { id: "punch", name: "Punch", spec: "cubicBezier 0.85 0 0.15 1", hint: "Slow – very fast – slow" },
  { id: "rush", name: "Rush in", spec: "cubicBezier 0.7 0 0.84 0", hint: "Accelerates hard into the next key" },
  { id: "overshoot", name: "Overshoot", spec: "back 1.2", hint: "Goes past and settles back" },
  { id: "anticipate", name: "Anticipate", spec: "anticipate 1", hint: "Pulls back before it moves" },
  { id: "bounce", name: "Bounce", spec: "bounce", hint: "Lands with bounces" },
  { id: "elastic", name: "Elastic", spec: "elastic 1 1", hint: "Springy wobble at the end" },
  { id: "hold", name: "Hold", spec: "hold", hint: "Jumps at the next keyframe" },
];
const EASE_SPEC = new Map(EASES.map((e) => [e.id, e.spec]));
/** Easing function for a keyframe ease id (or a raw spec). */
export const keyEase = (id?: string) => easeFn(id ? EASE_SPEC.get(id) ?? id : EASE_SPEC.get("smooth"));

// ------------------------------------------------------------------ sampling
/** Value of one channel at time t (seconds, preset time). Keys must be sorted. The ease on a key shapes the segment that starts at it. */
export function sampleKeys(keys: MotionKey[], t: number): number {
  if (!keys.length) return 0;
  if (t <= keys[0].t) return keys[0].v;
  const last = keys[keys.length - 1]; if (t >= last.t) return last.v;
  let lo = 0, hi = keys.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (keys[m].t <= t) lo = m; else hi = m; }
  const a = keys[lo], b = keys[hi];
  const u = clamp01((t - a.t) / Math.max(1e-6, b.t - a.t));
  return a.v + (b.v - a.v) * easeFn(a.e)(u);
}

/** Map clip-local seconds to preset time for an animation instance. Returns null when the curve has no say (outside its range on a transition half). */
export function motionTime(m: MotionInst, local: number, clipDur: number): number {
  const D = Math.max(1e-4, m.duration); const sp = Math.max(0.05, m.speed || 1);
  switch (m.anchor) {
    case "out": return D - (clipDur - local) * sp;
    case "fit": return (local / Math.max(1e-4, clipDur)) * D;
    case "loop": { const x = local * sp; return ((x % D) + D) % D; }
    default: return local * sp;
  }
}

export interface MotionSample { x: number; y: number; scale: number; rotation: number; opacity: number; blur: number; rgb: number; bloom: number; exposure: number; mblur: number; tracking: number; rotX: number; rotY: number; z: number; pivotX: number; pivotY: number; pivotZ: number; pivotZh: number; }
export const restSample = (): MotionSample => ({ ...REST });

/** Accumulate a set of tracks at preset time t into `acc`, scaled by strength (0 = no effect, 1 = as designed). */
export function accumulate(acc: MotionSample, tracks: MotionTracks, t: number, strength = 1) {
  for (const ch of CHANNELS) {
    const keys = tracks[ch]; if (!keys || !keys.length) continue;
    const v = sampleKeys(keys, t); const r = REST[ch];
    const w = r + (v - r) * strength;
    if (ch === "scale" || ch === "opacity") acc[ch] *= w;
    else if (ch === "mblur") acc.mblur = Math.max(acc.mblur, w);
    else acc[ch] += w;
  }
}

/** Last key time over all channels. */
export function tracksDuration(tracks: MotionTracks) {
  let d = 0; for (const ch of CHANNELS) { const k = tracks[ch]; if (k?.length) d = Math.max(d, k[k.length - 1].t); } return d;
}

export function sortTracks(tracks: MotionTracks): MotionTracks {
  const out: MotionTracks = {};
  for (const ch of CHANNELS) { const k = tracks[ch]; if (k?.length) out[ch] = [...k].sort((a, b) => a.t - b.t); }
  return out;
}
