// Lyric cuts: cut the edit where the singer starts each line (or each word), instead of only on the drum grid.
// The vocals come from the song's captions if it has some, else from separating the voice out of the song
// (on this Mac, cached) and finding where singing starts after a breath and where each word/syllable hits.
import type { Clip, Project } from "../types";
import { useStore, clipEnd, uid } from "../state/store";
import { srcTime, timelineBeats } from "./time";
import { audioCtx, mediaUrl } from "./media";
import { syncTargets } from "./beatsync";
import { fftMag } from "./beats";

const r2 = (n: number) => Math.round(n * 100) / 100;
const FPS = 100;
export type LyricMode = "lines" | "words";
export interface VocalTimes { lines: number[]; words: number[]; source: "captions" | "vocals"; song: string }

/** The song the lyrics come from: the given clip, the beat-source clip, or the longest music clip. */
export function lyricSong(p: Project, clipId?: string): Clip | null {
  const ok = (c?: Clip) => !!c && (c.kind === "audio" || (c.kind === "video" && !!p.media.find((m) => m.id === c.mediaId)?.hasAudio));
  const given = clipId ? p.clips.find((c) => c.id === clipId) : undefined; if (given && ok(given)) return given;
  const src = p.clips.find((c) => c.id === p.beatSourceClipId); if (ok(src)) return src!;
  return p.clips.filter((c) => c.kind === "audio").sort((a, b) => b.duration - a.duration)[0] || null;
}

/** Vocal activity → line starts and word onsets, in seconds of the analysed buffer. */
export function vocalOnsets(buf: AudioBuffer, from = 0, to = buf.duration) {
  const sr = buf.sampleRate, hop = Math.round(sr / FPS), win = hop * 2;
  const ch = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  const f0 = Math.max(0, Math.floor(from * FPS)), f1 = Math.min(Math.floor(buf.length / hop) - 2, Math.floor(to * FPS));
  const n = Math.max(0, f1 - f0); const db = new Float32Array(n), hi = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const a = (f0 + f) * hop; let s = 0, h = 0, prev = 0;
    for (let i = a; i < a + win && i < buf.length; i++) { let x = 0; for (const d of ch) x += d[i]; x /= ch.length; s += x * x; const d1 = x - prev; prev = x; h += d1 * d1; }
    db[f] = 10 * Math.log10(s / win + 1e-10); hi[f] = 10 * Math.log10(h / win + 1e-10);
  }
  const sorted = Float32Array.from(db).sort(); const peak = sorted[Math.floor(sorted.length * 0.99)] ?? -20;
  const thr = Math.max(peak - 24, -55);
  // active = singing; close tiny gaps, drop tiny blips
  const act = new Uint8Array(n); for (let f = 0; f < n; f++) act[f] = db[f] > thr ? 1 : 0;
  const runs = (v: number, maxLen: number, set: number) => { let s = -1; for (let f = 0; f <= n; f++) { const on = f < n && act[f] === v; if (on && s < 0) s = f; else if (!on && s >= 0) { if (f - s < maxLen && s > 0 && f < n) act.fill(set, s, f); s = -1; } } };
  runs(0, 16, 1); runs(1, 10, 0);
  const t = (f: number) => (f0 + f) / FPS;
  const lines: number[] = []; const words: number[] = [];
  // smoothed level, and the level around each moment (70th percentile of ±1.5 s), to find breaths even when the
  // separated vocal never goes fully quiet (bleed, reverb tails)
  const E = new Float32Array(n); for (let f = 0; f < n; f++) { let s = 0, k = 0; for (let j = Math.max(0, f - 3); j <= Math.min(n - 1, f + 3); j++) { s += db[j]; k++; } E[f] = s / k; }
  const around = new Float32Array(n); const STEP = 10, R = 150;
  for (let f = 0; f < n; f += STEP) { const w = Array.from(E.subarray(Math.max(0, f - R), Math.min(n, f + R))).sort((x, y) => x - y); const v = w[Math.floor(w.length * 0.7)] ?? -99; for (let j = f; j < Math.min(n, f + STEP); j++) around[j] = v; }
  const dip = (f: number) => !act[f] || E[f] < around[f] - 9;
  let run = 999;
  for (let f = 0; f < n; f++) {
    if (dip(f)) { run++; continue; }
    // a line starts after a breath (0.12 s dip) or a pause, if singing carries on for a moment
    if (run >= 12) { let on = 0; for (let j = f; j < Math.min(n, f + 30); j++) if (!dip(j)) on++; if (on >= 18) lines.push(t(f)); }
    if (run >= 3 && act[f]) words.push(t(f));
    run = 0;
  }
  // syllable/word hits inside singing: spectral flux of the voice band (new notes and consonants show up as new
  // harmonics even when the loudness stays level), peaks above a local threshold
  const dec = Math.max(1, Math.floor(sr / 11025)), sr2 = sr / dec, N = 512, hop2 = sr2 / FPS;
  const lo = Math.floor((250 / sr2) * N), hiB = Math.min(N / 2 - 1, Math.ceil((4000 / sr2) * N));
  const wnd = new Float32Array(N); for (let i = 0; i < N; i++) wnd[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N);
  const re = new Float32Array(N), im = new Float32Array(N), mag = new Float32Array(N / 2), prevM = new Float32Array(N / 2);
  const flux = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const c0 = Math.round((f0 + f) * hop2) * dec - (N / 2) * dec;
    for (let i = 0; i < N; i++) { const j = c0 + i * dec; let x = 0; if (j >= 0 && j < buf.length) { for (const d of ch) x += d[j]; x /= ch.length; } re[i] = x * wnd[i]; im[i] = 0; }
    fftMag(re, im, mag);
    let s = 0; for (let k = lo; k <= hiB; k++) { const m = Math.log1p(100 * mag[k]); const d = m - prevM[k]; if (d > 0) s += d; prevM[k] = m; }
    flux[f] = act[f] ? s : 0;
  }
  const W2 = 25; let acc = 0; const fl = new Float32Array(n);
  for (let f = 0; f < n; f++) { acc += flux[f] - (f >= 2 * W2 ? flux[f - 2 * W2] : 0); fl[f] = flux[f] - acc / Math.min(2 * W2, f + 1); }
  const pos = Array.from(fl).filter((v) => v > 0).sort((x, y) => x - y); const thrF = pos[Math.floor(pos.length * 0.6)] ?? 0;
  for (let f = 2; f < n - 2; f++) if (act[f] && fl[f] > thrF && fl[f] >= fl[f - 1] && fl[f] >= fl[f - 2] && fl[f] > fl[f + 1] && fl[f] >= fl[f + 2]) words.push(t(f));
  words.sort((a, b) => a - b);
  const thin = (a: number[], gap: number) => a.filter((x, i, arr) => i === 0 || x - arr[i - 1] >= gap);
  // keep lines at least 0.9 s apart: a quick pickup joins the line after it
  const L: number[] = []; for (const x of lines) if (!L.length || x - L[L.length - 1] >= 0.9) L.push(x);
  return { lines: L, words: thin(words, 0.16) };
}

let sepJob = 0;
/** Lyric line starts and word hits of `song`, in timeline seconds. Separates the vocals if needed. */
export async function vocalTimes(song: Clip, onPhase?: (phase: string, p: number) => void): Promise<VocalTimes> {
  const p = useStore.getState().project;
  const m = p.media.find((x) => x.id === song.mediaId); if (!m || m.status !== "ready") throw new Error("The song isn't ready yet");
  const name = song.label || m.name;
  // 1) captions already made for this song: exact words
  const caps = p.clips.filter((c) => c.kind === "text" && c.captionOf === song.id).sort((a, b) => a.start - b.start);
  if (caps.length >= 2) {
    const lines = caps.map((c) => c.start); const words: number[] = [];
    for (const c of caps) for (const w of c.text?.anim?.wordTimes || [0]) words.push(c.start + w);
    return { lines, words: [...new Set(words.map(r2))].sort((a, b) => a - b), source: "captions", song: name };
  }
  // 2) separate the voice (same range rule as captions/separation so the cache is shared)
  const a = Math.min(srcTime(song, 0), srcTime(song, song.duration)), b = Math.max(srcTime(song, 0), srcTime(song, song.duration));
  let file = m.path, fileStart = 0;
  if (m.separated !== "voice") {
    let s0 = Math.max(0, Math.floor(a - 2)), e0 = Math.min(m.duration || b + 2, Math.ceil(b + 2));
    if (e0 - s0 > 0.85 * m.duration) { s0 = 0; e0 = 0; }
    const jobId = "lyr_" + (++sepJob) + uid("");
    onPhase?.("Separating the vocals", 0);
    const off = window.cw.onSeparateProgress((d) => { if (d.jobId === jobId) onPhase?.("Separating the vocals", d.p); });
    try { const r = await window.cw.separate({ jobId, file: m.path, start: s0, duration: e0 > 0 ? e0 - s0 : 0 }); file = r.voice; fileStart = s0; }
    finally { off(); }
  }
  onPhase?.("Finding the lyrics", 1);
  const buf = await audioCtx().decodeAudioData(await (await fetch(mediaUrl(file))).arrayBuffer());
  const v = vocalOnsets(buf, a - fileStart, b - fileStart);
  const toT = (s: number) => song.start + (s + fileStart - song.in) / (song.speed || 1);
  const inClip = (t: number) => t >= song.start - 1e-3 && t <= clipEnd(song) + 1e-3;
  return { lines: v.lines.map(toT).filter(inClip).map(r2), words: v.words.map(toT).filter(inClip).map(r2), source: "vocals", song: name };
}

export interface LyricCutOptions {
  mode?: LyricMode; songClipId?: string; clipIds?: string[];
  /** shortest shot allowed (s); default 0.8 for lines, 0.3 for words */
  minShot?: number;
  /** pull a cut onto a beat when it's this close (s); 0 = off. Default 0.06 */
  snap?: number;
  /** "cut" (re-time the shots) or "markers" (just mark the lyric moments on the timeline) */
  apply?: "cut" | "markers";
  fitSpeed?: boolean;
}

/** Cut on the lyrics. One undo step. */
export async function lyricCuts(o: LyricCutOptions = {}, onPhase?: (phase: string, p: number) => void) {
  const st = useStore.getState(); const p0 = st.project;
  const song = lyricSong(p0, o.songClipId); if (!song) throw new Error("Put a song on the timeline first");
  const mode = o.mode || "lines";
  const vt = await vocalTimes(song, onPhase);
  let times = mode === "words" ? vt.words : vt.lines;
  if (times.length < 2) throw new Error(vt.source === "vocals" ? "Couldn't hear enough singing in that song. Is it instrumental?" : "The captions have too few lines");
  // snap onto beats that are very close (singers sit a hair ahead/behind the grid)
  const snap = o.snap ?? 0.06; const B = timelineBeats(st.project).beats;
  if (snap > 0 && B.length) times = times.map((t) => { let best = t, bd = snap; for (const b of B) { const d = Math.abs(b - t); if (d < bd) { bd = d; best = b; } } return best; });
  const minShot = o.minShot ?? (mode === "words" ? 0.3 : 0.8);
  const thinned: number[] = []; for (const t of times) if (!thinned.length || t - thinned[thinned.length - 1] >= minShot) thinned.push(r2(t));
  times = thinned;

  if (o.apply === "markers") {
    st.commit((P) => { const set = new Set(P.markers.map(r2)); for (const t of times) set.add(t); P.markers = [...set].sort((a, b) => a - b); });
    return { mode, source: vt.source, song: vt.song, markers: times.length, times, cuts: 0 };
  }

  const targets = (o.clipIds?.length ? o.clipIds.map((id) => p0.clips.find((c) => c.id === id)).filter((c): c is Clip => !!c && (c.kind === "video" || c.kind === "image"))
    : syncTargets(p0, st.selection)).sort((a, b) => a.start - b.start);
  if (!targets.length) throw new Error("Add some video clips to cut");
  let n = 0;
  st.commit((P) => {
    const byTrack = new Map<string, Clip[]>();
    for (const t of targets) { const c = P.clips.find((x) => x.id === t.id); if (c) byTrack.set(c.trackId, [...(byTrack.get(c.trackId) || []), c]); }
    for (const [trackId, clips] of byTrack) {
      clips.sort((a, b) => a.start - b.start);
      const ids = new Set(clips.map((c) => c.id)); const oldEnd = Math.max(...clips.map(clipEnd));
      const first = clips[0].start;
      const cuts = times.filter((t) => t > first + 0.15);
      let t = first;
      clips.forEach((c, i) => {
        const end = cuts[i] ?? t + c.duration; // out of lyrics: later shots keep their length
        c.start = t; c.duration = Math.max(0.05, end - t); t = c.start + c.duration;
        if (c.kind === "video") {
          const med = P.media.find((x) => x.id === c.mediaId);
          if (med && med.duration > 0 && c.freeze === undefined) {
            const avail = med.duration - c.in;
            if (avail < c.duration * c.speed) {
              if (o.fitSpeed !== false && avail / c.duration >= 0.35) c.speed = +(avail / c.duration).toFixed(3);
              else c.in = Math.max(0, med.duration - c.duration * c.speed);
            }
          }
        }
        if (cuts[i] !== undefined) n++;
      });
      const delta = Math.max(...clips.map(clipEnd)) - oldEnd;
      if (Math.abs(delta) > 1e-3) for (const c of P.clips) if (c.trackId === trackId && !ids.has(c.id) && c.start >= oldEnd - 1e-3) c.start += delta;
    }
  });
  const unused = Math.max(0, times.filter((x) => x > targets[0].start + 0.15).length - targets.length);
  return { mode, source: vt.source, song: vt.song, cuts: n, lyric_moments: times.length, unused_moments: unused,
    ...(unused ? { note: `There are ${unused} more lyric moments than shots: add ${unused} more clips to cut on all of them.` } : {}), times: times.slice(0, 80) };
}
