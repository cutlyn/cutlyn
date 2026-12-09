// Listening for the assistant: the loudness shape of a song on the timeline (quiet intro, build, loud drop,
// breakdowns, silences) and the onsets of a voice/vocal clip, all in timeline seconds. Lets it plan sections and
// time word-by-word text to the actual singing instead of only to the beat grid.
import { useStore, clipEnd } from "../state/store";
import { loadAudio } from "../engine/media";
import { timelineBeats } from "../engine/time";

const r2 = (n: number) => Math.round(n * 100) / 100;
const FPS = 100; // analysis frames per second

export async function analyzeAudio(clipId: string, opts: { onsets?: boolean; from?: number; to?: number } = {}) {
  const p = useStore.getState().project;
  const c = p.clips.find((x) => x.id === clipId); if (!c) throw new Error(`No clip with id ${clipId}`);
  const m = p.media.find((x) => x.id === c.mediaId);
  if (!m || (m.kind !== "audio" && !(m.kind === "video" && m.hasAudio))) throw new Error("That clip has no sound");
  if (m.status !== "ready") throw new Error(`${m.name} is not ready yet`);
  const buf = await loadAudio(m);
  const sr = buf.sampleRate; const ch = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  const tl = (s: number) => c.start + (s - c.in) / c.speed; // source seconds → timeline seconds
  const a = Math.max(c.start, opts.from ?? -Infinity), b = Math.min(clipEnd(c), opts.to ?? Infinity);
  if (b - a < 0.5) throw new Error("The range is too short");
  const s0 = c.in + (a - c.start) * c.speed, s1 = c.in + (b - c.start) * c.speed;

  // RMS and a high-passed RMS (consonants/attacks) per frame
  const hop = Math.round(sr / FPS); const f0 = Math.floor(s0 * FPS), f1 = Math.min(Math.floor(s1 * FPS), Math.floor(buf.length / hop) - 1);
  const n = Math.max(0, f1 - f0); const rms = new Float32Array(n), hi = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const i0 = (f0 + f) * hop; let s = 0, h = 0, prev = 0;
    for (let i = i0; i < i0 + hop && i < buf.length; i++) { let x = 0; for (const d of ch) x += d[i]; x /= ch.length; s += x * x; const d1 = x - prev; prev = x; h += d1 * d1; }
    rms[f] = Math.sqrt(s / hop); hi[f] = Math.sqrt(h / hop);
  }
  const db = (x: number) => 20 * Math.log10(x + 1e-7);
  let pk = 0; for (let f = 0; f < n; f++) if (rms[f] > pk) pk = rms[f]; const peakDb = db(pk);

  // loudness map: per bar (4 beats) when the song has beats, else per second
  const { beats } = timelineBeats(p); const isSrc = p.beatSourceClipId === c.id && beats.length > 8;
  const marks: number[] = [];
  if (isSrc) { for (let i = 0; i < beats.length; i += 4) if (beats[i] >= a - 1e-3 && beats[i] < b) marks.push(beats[i]); }
  else for (let t = a; t < b; t += 1) marks.push(t);
  if (!marks.length || marks[0] > a + 0.05) marks.unshift(a);
  const level = (t0: number, t1: number) => {
    const i0 = Math.max(0, Math.round((c.in + (t0 - c.start) * c.speed) * FPS) - f0), i1 = Math.min(n, Math.round((c.in + (t1 - c.start) * c.speed) * FPS) - f0);
    let s = 0, k = 0; for (let i = i0; i < i1; i++) { s += rms[i] * rms[i]; k++; } return k ? db(Math.sqrt(s / k)) - peakDb : -99;
  };
  const map = marks.map((t, i) => ({ t: r2(t), db: Math.round(level(t, marks[i + 1] ?? b)) }));
  // 0..1 loudness relative to the loudest part (−30 dB = 0)
  const lv = map.map((x) => Math.max(0, Math.min(1, 1 + x.db / 30)));

  // sections: runs of similar loudness; hits = big jumps up, breakdowns = big drops
  const cls = (v: number) => (v < 0.45 ? "quiet" : v < 0.75 ? "medium" : "loud");
  const sections: { from: number; to: number; energy: string }[] = [];
  for (let i = 0; i < map.length; i++) {
    const e = cls(lv[i]); const to = r2(map[i + 1]?.t ?? b);
    if (sections.length && sections[sections.length - 1].energy === e) sections[sections.length - 1].to = to; else sections.push({ from: map[i].t, to, energy: e });
  }
  // merge one-unit blips into their neighbours
  for (let i = 1; i < sections.length - 1; i++) if (sections[i].to - sections[i].from < (isSrc ? (beats[4] - beats[0] || 2) * 1.01 : 1.01) && sections[i - 1].energy === sections[i + 1].energy) { sections[i - 1].to = sections[i + 1].to; sections.splice(i, 2); i--; }
  const hits: number[] = [], breakdowns: number[] = [];
  for (let i = 1; i < map.length; i++) {
    const before = Math.max(map[i - 1].db, map[i - 2]?.db ?? -99);
    if (map[i].db - before >= 5 && lv[i] > 0.6) hits.push(map[i].t);
    if (map[i - 1].db - map[i].db >= 6) breakdowns.push(map[i].t);
  }
  // silences (≥ 0.25 s at least 35 dB under the peak)
  const silences: { from: number; to: number }[] = []; let run = -1;
  for (let f = 0; f <= n; f++) {
    const quiet = f < n && db(rms[f]) - peakDb < -35;
    if (quiet && run < 0) run = f; else if (!quiet && run >= 0) { if (f - run >= 25) silences.push({ from: r2(tl((f0 + run) / FPS)), to: r2(tl((f0 + f) / FPS)) }); run = -1; }
  }

  // onsets: sharp rises in the attack envelope (syllables/words on a voice stem, hits on music)
  let onsets: number[] | undefined;
  if (opts.onsets) {
    const env = new Float32Array(n); for (let f = 0; f < n; f++) env[f] = Math.log(1e-4 + hi[f] + 0.5 * rms[f]);
    const flux = new Float32Array(n); for (let f = 3; f < n; f++) flux[f] = Math.max(0, env[f] - Math.max(env[f - 2], env[f - 3]));
    const sorted = Float32Array.from(flux).sort(); const thr = Math.max(0.35, sorted[Math.floor(sorted.length * 0.9)] || 0);
    onsets = [];
    for (let f = 3; f < n - 1; f++) {
      if (flux[f] < thr || flux[f] < flux[f - 1] || flux[f] < flux[f + 1] || db(rms[Math.min(n - 1, f + 3)]) - peakDb < -32) continue;
      const t = tl((f0 + f) / FPS); if (onsets.length && t - onsets[onsets.length - 1] < 0.12) continue;
      onsets.push(r2(t)); if (onsets.length >= 300) break;
    }
  }
  return {
    clip: c.id, media: m.name, range: `${r2(a)}-${r2(b)}s`, unit: isSrc ? "bar (4 beats)" : "second",
    loudness: map.map((x, i) => `${x.t}:${r2(lv[i])}`).join(" "),
    sections, hits, breakdowns, silences,
    ...(onsets ? { onsets, onsets_note: m.separated === "voice" || /voice/i.test(m.name) ? "Onsets of the voice: word/syllable starts" : "On a full song these are mostly drum hits; for words use the voice stem from separate_voice" } : {}),
  };
}
