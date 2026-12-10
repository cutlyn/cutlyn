// Music-reactive effects: how loud the bass, kicks, vocals, highs or the whole song are at any moment.
// Each sound file is split into bands once (filters + 10 ms loudness), scaled so its quiet parts read 0 and its
// hits read 1, and cached. Effects ask `level(T, band, release)` with T in timeline seconds.
import type { Clip, Project } from "../types";
import { clipEnd, trackOff } from "../state/store";
import { srcTime } from "./time";
import { loadAudio, notifyRuntime } from "./media";

export const FPS = 100;
/** Bands, in the order effects' `band` param uses. */
export const BANDS = ["Bass", "Kick hits", "Vocals / mids", "Highs (hats, snares)", "Whole song"] as const;
export const BAND_IDS = ["bass", "kick", "mids", "highs", "loud"] as const;
export type BandId = (typeof BAND_IDS)[number];

export interface Bands { fps: number; frames: number; bands: Float32Array[] /* in BAND_IDS order, 0..1 */ }
const cache = new Map<string, Bands>();
const pending = new Map<string, Promise<Bands | null>>();
const failed = new Set<string>();

/** RBJ biquad, run in place. */
function biquad(x: Float32Array, sr: number, type: "lp" | "hp", f: number, q = 0.7071) {
  const w = (2 * Math.PI * f) / sr, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
  let b0, b1, b2; const a0 = 1 + al, a1 = -2 * cs, a2 = 1 - al;
  if (type === "lp") { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; } else { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; }
  const B0 = b0 / a0, B1 = b1 / a0, B2 = b2 / a0, A1 = a1 / a0, A2 = a2 / a0;
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < x.length; i++) { const v = x[i]; const y = B0 * v + B1 * x1 + B2 * x2 - A1 * y1 - A2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; x[i] = y; }
  return x;
}

/** Loudness every 10 ms (20 ms window). */
function envelope(x: Float32Array, sr: number, frames: number) {
  const hop = sr / FPS, win = Math.round(hop * 2); const out = new Float32Array(frames);
  // running sum of squares
  const cs = new Float64Array(x.length + 1); for (let i = 0; i < x.length; i++) cs[i + 1] = cs[i] + x[i] * x[i];
  for (let f = 0; f < frames; f++) {
    const c = Math.round(f * hop), a = Math.max(0, c - (win >> 1)), b = Math.min(x.length, a + win);
    out[f] = b > a ? Math.sqrt((cs[b] - cs[a]) / (b - a)) : 0;
  }
  return out;
}

function pct(a: Float32Array, q: number) { const s = Float32Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))] || 0; }
/** Scale so the song's quiet parts sit at 0 and its peaks at 1 (in dB, so soft hits still register). */
function normalise(e: Float32Array) {
  const db = e.map((v) => 20 * Math.log10(v + 1e-6));
  const hi = pct(db, 0.985), lo = Math.max(pct(db, 0.3), hi - 30);
  const out = new Float32Array(e.length);
  for (let i = 0; i < e.length; i++) { const v = (db[i] - lo) / Math.max(3, hi - lo); out[i] = v <= 0 ? 0 : v >= 1 ? 1 : v * v * (3 - 2 * v); }
  return out;
}

export function analyseBands(buf: AudioBuffer): Bands {
  const sr0 = buf.sampleRate, dec = Math.max(1, Math.floor(sr0 / 22050)), sr = sr0 / dec, n = Math.floor(buf.length / dec);
  const mono = new Float32Array(n);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < n; i++) mono[i] += d[i * dec] / buf.numberOfChannels; }
  const frames = Math.max(1, Math.floor((n / sr) * FPS));
  const bass = biquad(biquad(Float32Array.from(mono), sr, "lp", 140), sr, "lp", 140);
  const mids = biquad(biquad(Float32Array.from(mono), sr, "hp", 300), sr, "lp", 3200);
  const highs = biquad(biquad(Float32Array.from(mono), sr, "hp", 5000), sr, "hp", 5000);
  const eb = envelope(bass, sr, frames), em = envelope(mids, sr, frames), eh = envelope(highs, sr, frames), el = envelope(mono, sr, frames);
  const B = normalise(eb), M = normalise(em), Hh = normalise(eh), L = normalise(el);
  // kick hits: distinct sharp rises of the bass (local peaks, at least 0.12 s apart), as short impulses;
  // the effect's let-go time turns each into a hit that decays
  const sm = new Float32Array(frames); for (let f = 0; f < frames; f++) sm[f] = (B[f] + (B[f - 1] ?? B[f]) + (B[f + 1] ?? B[f])) / 3;
  const rise = new Float32Array(frames);
  for (let f = 4; f < frames; f++) rise[f] = Math.max(0, sm[f] - Math.min(sm[f - 1], sm[f - 2], sm[f - 3], sm[f - 4]));
  const peaks: number[] = [];
  for (let f = 4; f < frames - 3; f++) { const r = rise[f]; if (r > 0.05 && r >= rise[f - 1] && r >= rise[f - 2] && r >= rise[f - 3] && r > rise[f + 1] && r >= rise[f + 2] && r >= rise[f + 3]) peaks.push(f); }
  const top = Math.max(0.08, pct(Float32Array.from(peaks.map((f) => rise[f])), 0.85));
  const K = new Float32Array(frames); let last = -99;
  for (const f of peaks) {
    const v = Math.min(1, rise[f] / top); if (v < 0.4) continue;
    if (f - last < 12) { if (v > K[last]) { K[last] = K[last + 1] = 0; } else continue; }
    K[f] = v; if (f + 1 < frames) K[f + 1] = v; last = f;
  }
  // a highs envelope reacts mostly to hats/snares: keep only what pokes above its local average
  const Hx = new Float32Array(frames); const W = 25; let s = 0;
  for (let f = 0; f < frames; f++) { s += Hh[f] - (f >= W ? Hh[f - W] : 0); const avg = s / Math.min(W, f + 1); Hx[f] = Math.min(1, Math.max(0, (Hh[f] - avg * 0.85) * 2.2)); }
  return { fps: FPS, frames, bands: [B, K, M, Hx, L] };
}

/** The bands of a sound file (null while they're being worked out; the preview redraws when ready). */
export function bandsOf(p: Project, mediaId: string): Bands | null {
  const b = cache.get(mediaId); if (b) return b;
  if (!pending.has(mediaId) && !failed.has(mediaId)) ensureBands(p, mediaId);
  return null;
}
export function ensureBands(p: Project, mediaId: string): Promise<Bands | null> {
  if (cache.has(mediaId)) return Promise.resolve(cache.get(mediaId)!);
  if (pending.has(mediaId)) return pending.get(mediaId)!;
  const m = p.media.find((x) => x.id === mediaId);
  if (!m || m.status !== "ready" || !(m.kind === "audio" || m.hasAudio)) return Promise.resolve(null);
  const job = loadAudio(m).then((buf) => { const b = analyseBands(buf); cache.set(mediaId, b); notifyRuntime(); return b; })
    .catch(() => { failed.add(mediaId); return null; }).finally(() => pending.delete(mediaId));
  pending.set(mediaId, job); return job;
}

const hasReact = (c: Clip) => c.effects?.some((e) => e.enabled && e.type.startsWith("react"));
/** Which clip's sound drives the music effects at time T: the beat-source song, else any playing music clip. */
export function reactSource(p: Project, T: number): Clip | null {
  const ok = (c?: Clip) => !!c && T >= c.start - 0.05 && T <= clipEnd(c) + 0.05 && !trackOff(p, p.tracks.find((t) => t.id === c.trackId));
  const src = p.clips.find((c) => c.id === p.beatSourceClipId);
  if (src && ok(src)) return src;
  for (const c of p.clips) if (c.kind === "audio" && !c.muted && ok(c)) return c;
  return null;
}

/** Waits until every sound the music effects use is analysed (before an export or a still). */
export async function preloadReact(p: Project) {
  if (!p.clips.some(hasReact)) return;
  const ids = new Set<string>();
  for (const c of p.clips) if ((c.kind === "audio" || c.id === p.beatSourceClipId) && c.mediaId) ids.add(c.mediaId);
  await Promise.all([...ids].map((id) => ensureBands(p, id)));
}

/**
 * Level 0..1 of `band` at timeline time T, with a release: a hit fades over `release` seconds instead of dropping
 * at once (0.02 = twitchy, 0.5 = slow swell).
 */
export function levelAt(p: Project, T: number, band: number, release = 0.15): number {
  const c = reactSource(p, T); if (!c || !c.mediaId) return 0;
  const b = bandsOf(p, c.mediaId); if (!b) return 0;
  const arr = b.bands[Math.max(0, Math.min(b.bands.length - 1, Math.round(band)))];
  const s = srcTime(c, T - c.start); const x = s * b.fps;
  const at = (f: number) => (f < 0 || f >= b.frames ? 0 : arr[f]);
  const i = Math.floor(x), fr = x - i;
  let v = at(i) * (1 - fr) + at(i + 1) * fr;
  const rel = Math.max(0.01, release) * b.fps * Math.max(0.05, Math.abs(c.speed || 1));
  const back = Math.min(240, Math.ceil(rel * 3));
  for (let k = 1; k <= back; k++) { const w = at(i - k) * Math.exp(-(k - fr) / rel); if (w > v) v = w; }
  return Math.max(0, Math.min(1, v));
}

/** Gate: values under `floor` read 0 and the rest is stretched back to 0..1. */
export const gate = (v: number, floor: number) => (floor <= 0 ? v : v <= floor ? 0 : (v - floor) / (1 - floor));

/** For the assistant/UI: is there any song for music effects to react to? */
export const hasMusic = (p: Project) => p.clips.some((c) => c.kind === "audio" || c.id === p.beatSourceClipId);
