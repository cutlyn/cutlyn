import type { Clip, Project, RampId } from "../types";
import { clipEnd } from "../state/store";

// Speed-ramp profiles: relative speed over normalized clip time u∈[0,1]; normalized so average speed = 1.
const PROFILES: Record<RampId, (u: number) => number> = {
  none: () => 1,
  velocity: (u) => (u < 0.5 ? 0.35 : u < 0.78 ? 0.35 + (2.8 - 0.35) * smooth((u - 0.5) / 0.28) : 2.8),
  rampDown: (u) => PROFILES.velocity(1 - u),
  smooth: (u) => 0.3 + 2.4 * Math.pow(Math.abs(u - 0.5) * 2, 2),
  bullet: (u) => 1.6 - 1.4 * Math.exp(-Math.pow((u - 0.5) / 0.16, 2)),
  freezeEnd: (u) => (u < 0.7 ? 1 : u < 0.78 ? 1 - smooth((u - 0.7) / 0.08) : 0.0001),
  custom: () => 1,
};
function smooth(x: number) { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); }

/** Relative speed of a custom curve at u: smooth (eased in log-speed) between its points, flat beyond the ends. */
export function curveAt(pts: [number, number][], u: number): number {
  if (!pts.length) return 1;
  if (u <= pts[0][0]) return Math.max(0.01, pts[0][1]);
  for (let i = 0; i < pts.length - 1; i++) {
    const [u0, v0] = pts[i], [u1, v1] = pts[i + 1];
    if (u <= u1) { const k = smooth((u - u0) / Math.max(1e-6, u1 - u0)); return Math.exp(Math.log(Math.max(0.01, v0)) * (1 - k) + Math.log(Math.max(0.01, v1)) * k); }
  }
  return Math.max(0.01, pts[pts.length - 1][1]);
}
/** The speed profile of a clip (relative speed over u ∈ [0, 1]) and the key it's cached under. */
function profileOf(c: Clip): [string, (u: number) => number] {
  if (c.ramp === "custom") { const pts = c.curve?.length ? c.curve : [[0, 1], [1, 1]] as [number, number][]; return ["c" + JSON.stringify(pts), (u) => curveAt(pts, u)]; }
  return [c.ramp, PROFILES[c.ramp] || PROFILES.none];
}

const N = 512;
const TABLES = new Map<string, { cum: Float32Array; mean: number }>();
function table(c: Clip) {
  const [key, f] = profileOf(c);
  let t = TABLES.get(key);
  if (!t) {
    if (TABLES.size > 200) TABLES.clear();
    const cum = new Float32Array(N + 1); let acc = 0;
    for (let i = 0; i < N; i++) { acc += f((i + 0.5) / N) / N; cum[i + 1] = acc; }
    for (let i = 0; i <= N; i++) cum[i] /= acc;
    t = { cum, mean: acc }; TABLES.set(key, t);
  }
  return t;
}
export const RAMPS: { id: RampId; name: string; hint: string }[] = [
  { id: "none", name: "Constant", hint: "Same speed the whole clip" },
  { id: "velocity", name: "Velocity", hint: "Slow-mo hold, then whips fast into the next cut" },
  { id: "rampDown", name: "Slam Down", hint: "Fast in, then drops into slow motion" },
  { id: "smooth", name: "Fast · Slow · Fast", hint: "Slow-mo in the middle" },
  { id: "bullet", name: "Bullet Time", hint: "Brief extreme slow-mo moment" },
  { id: "freezeEnd", name: "Freeze End", hint: "Freezes on the last moment" },
  { id: "custom", name: "Custom curve", hint: "Draw your own speed curve" },
];

/** Source-media seconds consumed by a clip. */
export const srcSpan = (c: Clip) => c.duration * c.speed;

/** Map timeline-local seconds -> source seconds (handles ramps; extrapolates outside the clip for transitions). */
export function srcTime(c: Clip, local: number): number {
  if (c.freeze !== undefined) return c.freeze;
  if (c.ramp === "none" || c.duration <= 0) return c.in + local * c.speed;
  const span = srcSpan(c); const [, f0] = profileOf(c);
  if (local <= 0) return c.in + local * c.speed * f0(0) / table(c).mean;
  if (local >= c.duration) return c.in + span + (local - c.duration) * c.speed * f0(1) / table(c).mean;
  const x = (local / c.duration) * N; const i = Math.floor(x); const f = x - i;
  const { cum } = table(c);
  return c.in + span * (cum[i] + (cum[Math.min(N, i + 1)] - cum[i]) * f);
}
/** Instantaneous playback rate at a local time (for preview playback). */
export function rateAt(c: Clip, local: number): number {
  if (c.freeze !== undefined) return 0;
  if (c.ramp === "none") return c.speed;
  const u = Math.max(0, Math.min(1, local / c.duration));
  return Math.max(0.0001, (c.speed * profileOf(c)[1](u)) / table(c).mean);
}
/** The clip's speed shape over [a, b] (fractions of the clip), as curve points over 0..1 (for splitting and editing). */
export function profilePoints(c: Clip, a = 0, b = 1, n = 17): [number, number][] {
  const f = profileOf(c)[1];
  if (c.ramp === "custom" && a === 0 && b === 1 && c.curve?.length) return c.curve.map(([u, v]) => [u, v]);
  return Array.from({ length: n }, (_, i) => { const u = i / (n - 1); return [+u.toFixed(4), +Math.max(0.01, f(a + (b - a) * u)).toFixed(4)] as [number, number]; });
}
/** Timing for the two halves of a clip split `local` seconds in, so together they play exactly like the whole did. */
export function splitTiming(c: Clip, local: number) {
  const k = Math.max(0, Math.min(1, local / c.duration));
  if (c.freeze !== undefined) return { left: {}, right: {} };
  if (c.ramp === "none") return { left: {}, right: { in: c.in + local * c.speed } };
  const mid = srcTime(c, local), end = srcTime(c, c.duration);
  const dl = Math.max(1e-3, local), dr = Math.max(1e-3, c.duration - local);
  return {
    left: { ramp: "custom" as RampId, curve: profilePoints(c, 0, k), speed: Math.max(1e-3, (mid - c.in) / dl) },
    right: { in: mid, ramp: "custom" as RampId, curve: profilePoints(c, k, 1), speed: Math.max(1e-3, (end - mid) / dr) },
  };
}

/** The actual speed (× real time) a custom curve's relative value v means on this clip. */
export const curveSpeed = (c: Clip, v: number) => (c.speed * v) / table({ ...c, ramp: "custom" }).mean;

/** Ready-made speed curves (relative speeds; CapCut-style). */
export const CURVE_PRESETS: { id: string; name: string; hint: string; pts: [number, number][] }[] = [
  { id: "montage", name: "Montage", hint: "Fast · slow · fast · slow · fast: punchy action montage", pts: [[0, 3], [0.22, 0.5], [0.42, 2.5], [0.62, 0.4], [0.82, 3], [1, 1.5]] },
  { id: "hero", name: "Hero", hint: "Normal, then a long slow-mo hero moment, then snaps back", pts: [[0, 1.6], [0.25, 1.6], [0.38, 0.25], [0.7, 0.25], [0.85, 2.5], [1, 2.5]] },
  { id: "bulletCurve", name: "Bullet", hint: "Fast into an extreme slow-mo moment and fast out", pts: [[0, 3], [0.35, 3], [0.45, 0.12], [0.58, 0.12], [0.68, 3], [1, 3]] },
  { id: "jumpCut", name: "Jump Cut", hint: "Slow, sudden burst, slow", pts: [[0, 0.6], [0.4, 0.6], [0.5, 6], [0.6, 0.6], [1, 0.6]] },
  { id: "flashIn", name: "Flash In", hint: "Rushes in very fast and lands at normal speed", pts: [[0, 8], [0.25, 1], [1, 1]] },
  { id: "flashOut", name: "Flash Out", hint: "Normal speed, then rushes out very fast", pts: [[0, 1], [0.75, 1], [1, 8]] },
  { id: "slowEnd", name: "Slow Finish", hint: "Normal speed that sinks into slow motion", pts: [[0, 1.5], [0.55, 1.5], [0.8, 0.2], [1, 0.2]] },
  { id: "pulse", name: "Pulse", hint: "Speeds up and slows down four times (for beat-synced action)", pts: [[0, 0.4], [0.125, 2.6], [0.25, 0.4], [0.375, 2.6], [0.5, 0.4], [0.625, 2.6], [0.75, 0.4], [0.875, 2.6], [1, 0.4]] },
];

/** Beats in timeline seconds, from the project's beat-source audio clip. */
let beatCache: { key: any; beats: number[]; strong: Set<number> } | null = null;
export function timelineBeats(p: Project): { beats: number[]; strong: Set<number> } {
  const src = p.clips.find((c) => c.id === p.beatSourceClipId);
  const m = src && p.media.find((x) => x.id === src.mediaId);
  const key = src && m && m.beats ? `${src.id}|${src.start}|${src.in}|${src.duration}|${src.speed}|${m.beats.beats.length}|${m.beats.offset}` : "none";
  if (beatCache && beatCache.key === key) return beatCache;
  const beats: number[] = []; const strong = new Set<number>();
  if (src && m && m.beats) {
    const sset = new Set(m.beats.strong.map((x) => x.toFixed(3)));
    for (const b of m.beats.beats) {
      const t = src.start + (b - src.in) / src.speed;
      if (t >= src.start - 1e-3 && t <= clipEnd(src) + 1e-3) { if (sset.has(b.toFixed(3))) strong.add(beats.length); beats.push(t); }
    }
  }
  beatCache = { key, beats, strong };
  return beatCache;
}
export function nearestBeat(p: Project, t: number) {
  const { beats } = timelineBeats(p); let best = -1, bd = Infinity;
  for (let i = 0; i < beats.length; i++) { const d = Math.abs(beats[i] - t); if (d < bd) { bd = d; best = i; } }
  return best;
}
export const fmtTime = (t: number, fps = 30) => {
  t = Math.max(0, t); const m = Math.floor(t / 60); const s = Math.floor(t % 60); const f = Math.floor((t % 1) * fps);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}:${String(f).padStart(2, "0")}`;
};
