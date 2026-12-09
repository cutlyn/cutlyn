// Colour tools used by the grade shader: tone curves, HSL (per-colour hue/saturation/lightness) and 3D LUTs (.cube).
import type { Curves, CurvePoint } from "../types";
import { notifyRuntime } from "./media";

// ------------------------------------------------------------------ curves
export const CURVE_IDENTITY: CurvePoint[] = [[0, 0], [1, 1]];
const isIdentity = (pts?: CurvePoint[]) => !pts || pts.length < 2 || pts.every(([x, y]) => Math.abs(x - y) < 1e-4);
export const curvesActive = (c?: Curves) => !!c && !(isIdentity(c.m) && isIdentity(c.r) && isIdentity(c.g) && isIdentity(c.b));

/** Smooth curve through the points that never overshoots (monotone cubic, Fritsch–Carlson). Returns y for x in 0..1. */
export function curveFn(pts: CurvePoint[] = CURVE_IDENTITY): (x: number) => number {
  const P = [...pts].sort((a, b) => a[0] - b[0]).filter((p, i, a) => i === 0 || p[0] - a[i - 1][0] > 1e-4);
  if (P.length < 2) return (x) => x;
  const n = P.length, d: number[] = [], m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((P[i + 1][1] - P[i][1]) / (P[i + 1][0] - P[i][0]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(d[i]) < 1e-9) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= P[0][0]) return P[0][1];
    if (x >= P[n - 1][0]) return P[n - 1][1];
    let i = 0; while (i < n - 2 && x > P[i + 1][0]) i++;
    const h = P[i + 1][0] - P[i][0], t = (x - P[i][0]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * P[i][1] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * P[i + 1][1] + (t3 - t2) * h * m[i + 1];
  };
}

/** 256×1 RGBA table: channel = channelCurve(masterCurve(x)). */
export function curveTable(c?: Curves): Uint8Array {
  const out = new Uint8Array(256 * 4);
  const M = curveFn(c?.m), R = curveFn(c?.r), G = curveFn(c?.g), B = curveFn(c?.b);
  const q = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 255);
  for (let i = 0; i < 256; i++) {
    const v = M(i / 255);
    out[i * 4] = q(R(v)); out[i * 4 + 1] = q(G(v)); out[i * 4 + 2] = q(B(v)); out[i * 4 + 3] = 255;
  }
  return out;
}

// ------------------------------------------------------------------ HSL
/** The 8 colour ranges of the HSL panel (centre hue in degrees). */
export const HSL_RANGES: { id: string; name: string; hue: number; swatch: string }[] = [
  { id: "red", name: "Reds", hue: 0, swatch: "#ff3b3b" },
  { id: "orange", name: "Oranges", hue: 30, swatch: "#ff9a2e" },
  { id: "yellow", name: "Yellows", hue: 60, swatch: "#ffe03a" },
  { id: "green", name: "Greens", hue: 120, swatch: "#3ddc5a" },
  { id: "aqua", name: "Aquas", hue: 180, swatch: "#2ee6e6" },
  { id: "blue", name: "Blues", hue: 225, swatch: "#3a6bff" },
  { id: "purple", name: "Purples", hue: 275, swatch: "#9b4dff" },
  { id: "magenta", name: "Magentas", hue: 320, swatch: "#ff4dc4" },
];
/** hsl array: for each range [hue shift −1..1 (= ±45°), saturation −1..1, lightness −1..1]. */
export const hslActive = (h?: number[]) => !!h && h.some((v) => Math.abs(v) > 1e-4);
export const hslUniform = (h?: number[]) => { const out = new Float32Array(24); if (h) for (let i = 0; i < 24; i++) out[i] = h[i] || 0; return out; };

// ------------------------------------------------------------------ LUTs
export interface Lut { id: string; name: string; size: number; data: Uint8Array /* RGBA, r fastest */ }
const luts = new Map<string, Lut>();
const loading = new Map<string, Promise<Lut | null>>();
const failed = new Set<string>();

/** Parse an Adobe/Resolve .cube 3D LUT. */
export function parseCube(text: string, id = "", name = "LUT"): Lut {
  let size = 0; let dmin = [0, 0, 0], dmax = [1, 1, 1]; const vals: number[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line[0] === "#") continue;
    const up = line.toUpperCase();
    if (up.startsWith("TITLE")) { const m = /"(.*)"/.exec(line); if (m && m[1]) name = m[1]; continue; }
    if (up.startsWith("LUT_3D_SIZE")) { size = parseInt(line.split(/\s+/)[1], 10); continue; }
    if (up.startsWith("LUT_1D_SIZE")) throw new Error("That's a 1D LUT. Cutlyn reads 3D LUTs (.cube with LUT_3D_SIZE)");
    if (up.startsWith("DOMAIN_MIN")) { dmin = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (up.startsWith("DOMAIN_MAX")) { dmax = line.split(/\s+/).slice(1, 4).map(Number); continue; }
    if (/^[A-Z_]/.test(up)) continue;
    const p = line.split(/\s+/); if (p.length >= 3) vals.push(+p[0], +p[1], +p[2]);
  }
  if (!size || size < 2 || size > 129) throw new Error("That .cube file has no valid LUT_3D_SIZE");
  if (vals.length < size * size * size * 3) throw new Error("That .cube file is incomplete");
  const data = new Uint8Array(size * size * size * 4);
  for (let i = 0; i < size * size * size; i++) {
    for (let k = 0; k < 3; k++) {
      const v = (vals[i * 3 + k] - dmin[k]) / ((dmax[k] - dmin[k]) || 1);
      data[i * 4 + k] = Math.round(Math.max(0, Math.min(1, v)) * 255);
    }
    data[i * 4 + 3] = 255;
  }
  return { id, name, size, data };
}

/** A loaded LUT, or null (starts loading it; the preview redraws when it arrives). */
export function getLut(id: string): Lut | null {
  const l = luts.get(id); if (l) return l;
  if (!loading.has(id) && !failed.has(id)) ensureLut(id);
  return null;
}
export function ensureLut(id: string): Promise<Lut | null> {
  if (luts.has(id)) return Promise.resolve(luts.get(id)!);
  if (loading.has(id)) return loading.get(id)!;
  const p = window.cw.lutRead(id).then((r) => {
    const l = parseCube(r.text, id, r.name); luts.set(id, l); notifyRuntime(); return l;
  }).catch(() => { failed.add(id); return null; }).finally(() => loading.delete(id));
  loading.set(id, p); return p;
}
/** Load every LUT a project uses (before exporting, so no frame renders without its LUT). */
export async function preloadLuts(...things: unknown[]) {
  const ids = new Set<string>();
  for (const t of things) for (const m of JSON.stringify(t ?? null).matchAll(/"lut":\{"id":"([\w-]+)"/g)) ids.add(m[1]);
  await Promise.all([...ids].map(ensureLut));
}
