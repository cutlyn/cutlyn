// Auto-ducking: the music gets quieter while someone is talking (movie dialogue, voice lines, separated vocals).
// Voice clips are listened to (their loudness every 40 ms) so the music only dips while words are actually heard.
// The same curve drives the preview (Web Audio) and the export (rendered offline), so both sound the same.
import type { Clip, Project } from "../types";
import { audioBuffers } from "./media";
import { clipEnd, trackOff } from "../state/store";

export const DUCK_DEFAULT = { on: false, amount: 12 };
const WIN = 0.04, ATTACK = 0.12, HOLD = 0.3, RELEASE = 0.45, GAP = 0.35;

/** What a clip's sound is, for ducking. */
export function roleOf(p: Project, c: Clip): "music" | "voice" | "none" {
  if (c.audioRole) return c.audioRole;
  if (c.kind === "video") return "voice";
  if (c.kind !== "audio") return "none";
  const m = p.media.find((x) => x.id === c.mediaId);
  return m?.separated === "voice" ? "voice" : "music";
}

const audible = (p: Project, c: Clip) => {
  if (c.kind !== "audio" && c.kind !== "video") return false;
  const tr = p.tracks.find((t) => t.id === c.trackId);
  if (!tr || trackOff(p, tr) || c.muted || c.volume <= 0) return false;
  if (c.kind === "video" && (c.ramp !== "none" || c.freeze !== undefined)) return false; // those play silent
  const m = p.media.find((x) => x.id === c.mediaId);
  return !!m?.hasAudio;
};

// loudness of each media file every 40 ms (cached; worked out from the decoded preview sound)
const envCache = new WeakMap<AudioBuffer, Float32Array>();
function envelope(buf: AudioBuffer) {
  let e = envCache.get(buf); if (e) return e;
  const step = Math.max(1, Math.round(buf.sampleRate * WIN)), n = Math.ceil(buf.length / step);
  e = new Float32Array(n);
  const chs = Array.from({ length: buf.numberOfChannels }, (_, k) => buf.getChannelData(k));
  for (let i = 0; i < n; i++) {
    let s = 0, cnt = 0;
    for (const d of chs) for (let j = i * step, end = Math.min(d.length, j + step); j < end; j += 2) { s += d[j] * d[j]; cnt++; }
    e[i] = Math.sqrt(s / Math.max(1, cnt));
  }
  envCache.set(buf, e); return e;
}

/** Timeline stretches where a voice is heard. */
export function voiceSpans(p: Project): [number, number][] {
  const spans: [number, number][] = [];
  for (const c of p.clips) {
    if (!audible(p, c) || roleOf(p, c) !== "voice") continue;
    const buf = audioBuffers.get(c.mediaId!);
    if (!buf) { spans.push([c.start, clipEnd(c)]); continue; } // not listened to yet: the whole clip counts
    const env = envelope(buf);
    // "talking" = louder than a quiet floor and than a share of this clip's own loud parts
    const i0 = Math.max(0, Math.floor(c.in / WIN)), i1 = Math.min(env.length, Math.ceil((c.in + c.duration * c.speed) / WIN));
    const part = Array.from(env.subarray(i0, i1)).sort((a, b) => a - b);
    if (!part.length) continue;
    const loud = part[Math.floor(part.length * 0.9)] * Math.max(0.05, c.volume);
    const thr = Math.max(0.008, loud * 0.18);
    let open = -1;
    for (let i = i0; i <= i1; i++) {
      const on = i < i1 && env[i] * Math.max(0.05, c.volume) > thr;
      const t = c.start + (i * WIN - c.in) / c.speed;
      if (on && open < 0) open = t;
      else if (!on && open >= 0) { spans.push([Math.max(c.start, open), Math.min(clipEnd(c), t)]); open = -1; }
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  // join words into phrases
  const out: [number, number][] = [];
  for (const s of spans) { const l = out[out.length - 1]; if (l && s[0] - l[1] <= GAP + HOLD) l[1] = Math.max(l[1], s[1]); else out.push([...s]); }
  return out;
}

/** Music volume multiplier over time as points [time, gain] (straight lines between), or null when nothing dips. */
export function duckCurve(p: Project): [number, number][] | null {
  const d = p.duck; if (!d?.on) return null;
  const spans = voiceSpans(p); if (!spans.length) return null;
  const g = Math.pow(10, -Math.max(0, d.amount) / 20);
  const pts: [number, number][] = [[-1e9, 1]];
  for (const [a, b] of spans) {
    const down0 = a - ATTACK, up1 = b + HOLD + RELEASE;
    const last = pts[pts.length - 1];
    if (last[1] < 1 && last[0] > down0) pts.pop(); // still down from the last phrase: stay down
    else pts.push([down0, 1]);
    pts.push([a, g], [b + HOLD, g], [up1, 1]);
  }
  pts.push([1e9, 1]);
  return pts;
}

/** The curve's value at time t. */
export function gainAt(pts: [number, number][], t: number) {
  for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) {
    const [t0, g0] = pts[i - 1], [t1, g1] = pts[i];
    return t1 - t0 < 1e-9 ? g1 : g0 + ((g1 - g0) * (t - t0)) / (t1 - t0);
  }
  return 1;
}

/** Is a music clip dipped anywhere between t0 and t1 (timeline)? */
export function dipsIn(pts: [number, number][] | null, t0: number, t1: number) {
  if (!pts) return false;
  return pts.some(([t, g]) => g < 1 && t >= t0 - RELEASE && t <= t1 + ATTACK);
}

/** Put the curve on a gain: timeline time T plays at context time `ctxAt(T)`; only from timeline time `from` on. */
export function scheduleDuck(gain: AudioParam, pts: [number, number][], from: number, until: number, ctxAt: (T: number) => number) {
  gain.setValueAtTime(gainAt(pts, from), Math.max(0, ctxAt(from)));
  for (const [t, g] of pts) if (t > from && t < until + RELEASE) gain.linearRampToValueAtTime(g, ctxAt(t));
}
