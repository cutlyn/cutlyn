// Auto colour match: make shots look like a reference shot (or like each other).
// Frames of each shot are rendered small, then a grade is solved that maps one's colours onto the other's:
// a saturation change plus red/green/blue tone curves from matching the colour distributions (histograms).
import type { Adjust, Clip, CurvePoint, Project } from "../types";
import { useStore, clipEnd } from "../state/store";
import { Compositor } from "./compositor";
import { srcTime } from "./time";
import { images, mediaUrl, playable } from "./media";
import { preloadLuts } from "./color";
import { extraLooks } from "../state/packs";
import { loadVideo, seek } from "../ai/scan";

const r3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** Pixels (RGB 0..255, 3 per pixel) of a shot, pooled over a few moments. */
export interface Pixels { rgb: Uint8Array; n: number }

/** A clip that only shows the picture, filling the frame: no position, effects, masks or (if `raw`) grade. */
function bare(c: Clip, raw: boolean, trackId: string): Clip {
  const x = structuredClone(c);
  x.trackId = trackId; x.effects = []; x.motions = []; x.keyframes = {}; x.transitionIn = null; x.blend = "normal";
  x.transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }; x.fit = "fill"; x.fadeIn = 0; x.fadeOut = 0;
  delete x.masks; delete x.mask; delete x.matte; delete x.parent; delete x.threeD; delete x.follow;
  if (raw) { x.look = null; x.adjust = {}; }
  return x;
}

/** Renders `c` alone at `n` moments, `short` px on the short side. raw = without the clip's own grade. */
export async function shotPixels(c: Clip, raw: boolean, n = 5, short = 120): Promise<Pixels> {
  const p0 = useStore.getState().project;
  const tr = { id: "t_cm", kind: "video" as const, name: "cm", muted: true, hidden: false, locked: false };
  const p: Project = { ...structuredClone(p0), look: null, adjust: {}, background: "#000000", tracks: [tr], clips: [bare(c, raw, tr.id)] };
  const k = short / Math.min(p.width, p.height); const W = Math.max(8, Math.round(p.width * k)), H = Math.max(8, Math.round(p.height * k));
  if (!raw) await preloadLuts(p, extraLooks());
  const canvas = document.createElement("canvas"); const comp = new Compositor(canvas); comp.resize(W, H);
  const m = p.media.find((x) => x.id === c.mediaId);
  if (!m || m.status !== "ready") throw new Error("That clip's footage isn't ready");
  let v: HTMLVideoElement | null = null;
  const out = new Uint8Array(W * H * 3 * n); let k3 = 0;
  try {
    if (c.kind === "video") v = await loadVideo(mediaUrl(playable(m)));
    for (let i = 0; i < n; i++) {
      const T = c.start + c.duration * ((i + 0.5) / n);
      if (v) await seek(v, clamp(srcTime(c, T - c.start), 0, Math.max(0, (m.duration || v.duration) - 0.03)) + 0.0005);
      comp.render(p, T, (x: Clip) => (x.kind === "image" ? images.get(x.mediaId!) || null : v), false);
      const px = comp.readPixels();
      for (let j = 0; j < W * H; j++) {
        const r = px[j * 4], g = px[j * 4 + 1], b = px[j * 4 + 2];
        if (r < 4 && g < 4 && b < 4) continue; // letterbox bars / black frames say nothing about the grade
        out[k3++] = r; out[k3++] = g; out[k3++] = b;
      }
    }
  } finally {
    if (v) { v.removeAttribute("src"); v.load(); }
    comp.dispose();
  }
  if (k3 < 300) throw new Error("That shot is almost all black, so there's no colour to match");
  return { rgb: out.subarray(0, k3), n: k3 / 3 };
}

const pool = (list: Pixels[]): Pixels => {
  const n = list.reduce((s, x) => s + x.n, 0); const rgb = new Uint8Array(n * 3); let o = 0;
  for (const x of list) { rgb.set(x.rgb, o); o += x.rgb.length; }
  return { rgb, n };
};

/** Quantile function of one channel (0..1 → value 0..1), from a 256-bin histogram. */
function quantiles(v: Float32Array) {
  const h = new Float64Array(1024);
  for (let i = 0; i < v.length; i++) h[Math.max(0, Math.min(1023, Math.round(v[i] * 1023)))]++;
  const cdf = new Float64Array(1024); let s = 0; for (let i = 0; i < 1024; i++) { s += h[i]; cdf[i] = s / v.length; }
  return (q: number) => { let lo = 0, hi = 1023; while (lo < hi) { const m = (lo + hi) >> 1; if (cdf[m] < q) lo = m + 1; else hi = m; } return lo / 1023; };
}
const chroma = (r: Float32Array, g: Float32Array, b: Float32Array) => { let s = 0; for (let i = 0; i < r.length; i++) s += Math.max(r[i], g[i], b[i]) - Math.min(r[i], g[i], b[i]); return s / r.length; };
const channels = (p: Pixels) => { const r = new Float32Array(p.n), g = new Float32Array(p.n), b = new Float32Array(p.n); for (let i = 0; i < p.n; i++) { r[i] = p.rgb[i * 3] / 255; g[i] = p.rgb[i * 3 + 1] / 255; b[i] = p.rgb[i * 3 + 2] / 255; } return [r, g, b]; };

/** Saturation the way the grade shader does it (before the curves). */
function saturate([r, g, b]: Float32Array[], s: number) {
  const R = new Float32Array(r.length), G = new Float32Array(r.length), B = new Float32Array(r.length);
  for (let i = 0; i < r.length; i++) {
    const l = 0.2126 * r[i] + 0.7152 * g[i] + 0.0722 * b[i];
    R[i] = clamp(l + (r[i] - l) * (1 + s), 0, 1); G[i] = clamp(l + (g[i] - l) * (1 + s), 0, 1); B[i] = clamp(l + (b[i] - l) * (1 + s), 0, 1);
  }
  return [R, G, B];
}

const QS = [0.004, 0.03, 0.1, 0.22, 0.38, 0.5, 0.62, 0.78, 0.9, 0.97, 0.996];
/** Tone curve taking the distribution `from` onto `to`. */
function matchCurve(from: Float32Array, to: Float32Array, strength: number): CurvePoint[] {
  const qf = quantiles(from), qt = quantiles(to);
  let pts: CurvePoint[] = [];
  for (const q of QS) {
    const x = qf(q), y0 = qt(q);
    if (pts.length && x - pts[pts.length - 1][0] < 0.015) continue;
    const y = clamp(x + (clamp(y0, x - 0.45, x + 0.45) - x) * strength, 0, 1);
    pts.push([x, y]);
  }
  if (!pts.length) return [[0, 0], [1, 1]];
  const [fx, fy] = pts[0], [lx, ly] = pts[pts.length - 1];
  if (fx > 0.004) pts.unshift([0, clamp(fy - fx, 0, 1)]); else pts[0] = [0, fy];
  if (lx < 0.996) pts.push([1, clamp(ly + (1 - lx), 0, 1)]); else pts[pts.length - 1] = [1, ly];
  // never let the curve fold back (monotone) and keep slopes sane so noise isn't blown up
  for (let i = 1; i < pts.length; i++) {
    const dx = pts[i][0] - pts[i - 1][0];
    pts[i][1] = clamp(pts[i][1], pts[i - 1][1] + dx * 0.25, pts[i - 1][1] + dx * 3.5);
  }
  pts = pts.map(([x, y]) => [r3(x), r3(clamp(y, 0, 1))]);
  return pts;
}
const apply = (v: Float32Array, pts: CurvePoint[]) => {
  const out = new Float32Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const x = v[i]; let j = 0; while (j < pts.length - 2 && x > pts[j + 1][0]) j++;
    const [x0, y0] = pts[j], [x1, y1] = pts[j + 1]; out[i] = y0 + ((y1 - y0) * (x - x0)) / Math.max(1e-6, x1 - x0);
  }
  return out;
};

/** The grade (saturation + RGB curves) that makes `src` look like `ref`. strength 0..1. */
export function solveMatch(src: Pixels, ref: Pixels, strength = 1): { saturation: number; curves: { r: CurvePoint[]; g: CurvePoint[]; b: CurvePoint[] }; diff: number } {
  const S = channels(src), R = channels(ref);
  const cr = chroma(R[0], R[1], R[2]);
  let sat = clamp(cr / Math.max(0.01, chroma(S[0], S[1], S[2])) - 1, -0.8, 1);
  let curves = { r: [] as CurvePoint[], g: [] as CurvePoint[], b: [] as CurvePoint[] };
  for (let it = 0; it < 3; it++) {
    const A = saturate(S, sat);
    curves = { r: matchCurve(A[0], R[0], 1), g: matchCurve(A[1], R[1], 1), b: matchCurve(A[2], R[2], 1) };
    const out = [apply(A[0], curves.r), apply(A[1], curves.g), apply(A[2], curves.b)];
    const got = chroma(out[0], out[1], out[2]);
    sat = clamp((1 + sat) * (cr / Math.max(0.01, got)) - 1, -0.8, 1);
  }
  // how far apart the two looks were (mean channel-quantile gap, 0..1), for the report
  let d = 0; for (let ch = 0; ch < 3; ch++) { const qa = quantiles(S[ch]), qb = quantiles(R[ch]); for (const q of QS) d += Math.abs(qa(q) - qb(q)); }
  const A = saturate(S, sat);
  const final = { r: matchCurve(A[0], R[0], strength), g: matchCurve(A[1], R[1], strength), b: matchCurve(A[2], R[2], strength) };
  return { saturation: r3(sat * strength), curves: final, diff: r3(d / (3 * QS.length)) };
}

const isShot = (c: Clip) => (c.kind === "video" || c.kind === "image") && !!c.mediaId;

export interface MatchResult { matched: string[]; reference: string; skipped: { id: string; why: string }[]; changes: Record<string, number> }

/**
 * Grade `clipIds` so they look like the reference: a clip id, or "average" = the average look of all of them
 * (evens out shots from different sources). Replaces each clip's own grade (look/colour settings). One undo step.
 */
export async function matchColors(clipIds: string[], reference: string, strength = 1, onProgress?: (p: number) => void): Promise<MatchResult> {
  const st = useStore.getState(); const p = st.project;
  const targets = clipIds.map((id) => p.clips.find((c) => c.id === id)).filter((c): c is Clip => !!c && isShot(c) && c.id !== reference);
  if (!targets.length) throw new Error("Pick video or image clips to colour match (other than the reference)");
  strength = clamp(strength, 0, 1);
  const skipped: MatchResult["skipped"] = []; const raw = new Map<string, Pixels>();
  let done = 0; const total = targets.length + (reference === "average" ? 0 : 1);
  for (const c of targets) {
    try { raw.set(c.id, await shotPixels(c, true)); } catch (e: any) { skipped.push({ id: c.id, why: String(e?.message || e) }); }
    onProgress?.(++done / total);
  }
  let ref: Pixels; let refName: string;
  if (reference === "average") {
    if (raw.size < 2) throw new Error("Matching to the average needs at least 2 shots");
    ref = pool([...raw.values()]); refName = "the average of the shots";
  } else {
    const rc = p.clips.find((c) => c.id === reference);
    if (!rc || !isShot(rc)) throw new Error("The reference must be a video or image clip");
    ref = await shotPixels(rc, false); onProgress?.(1);
    refName = rc.label || p.media.find((m) => m.id === rc.mediaId)?.name || rc.id;
  }
  const grades = new Map<string, ReturnType<typeof solveMatch>>();
  for (const [id, px] of raw) grades.set(id, solveMatch(px, ref, strength));
  if (!grades.size) throw new Error(skipped[0]?.why || "Nothing could be matched");
  st.commit((P) => {
    for (const [id, g] of grades) {
      const x = P.clips.find((c) => c.id === id); if (!x) continue;
      const keep: Partial<Adjust> = {};
      for (const k of ["vignette", "grain", "sharpen", "soften"] as const) if (x.adjust?.[k] !== undefined) (keep as any)[k] = x.adjust[k];
      x.look = null; x.adjust = { ...keep, saturation: g.saturation, curves: g.curves };
    }
  });
  const changes: Record<string, number> = {}; for (const [id, g] of grades) changes[id] = g.diff;
  return { matched: [...grades.keys()], reference: refName, skipped, changes };
}

/** Visual clips on the timeline other than `except`, in time order (candidates for "match all"). */
export function shotsExcept(p: Project, except?: string) {
  return p.clips.filter((c) => isShot(c) && c.id !== except && !c.cutoutFrom && p.tracks.find((t) => t.id === c.trackId)?.kind === "video").sort((a, b) => a.start - b.start || clipEnd(a) - clipEnd(b));
}
