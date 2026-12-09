// Batch building tools for the assistant: lay out a whole run of shots on the beats in one step, and add
// word-by-word text timed to the beats. Saves dozens of single add/edit calls and keeps cuts exactly on the beat.
import { useStore, clipEnd, makeTrack } from "../state/store";
import { clipFromMedia } from "../engine/media";
import { timelineBeats } from "../engine/time";
import { addTextClip, applyTransition } from "../ui/actions";
import { usePacks, allTexts, allTransitions } from "../state/packs";
import type { Clip, TextStyle, TextAnim } from "../types";
import { textBounds } from "./review";

const st = () => useStore.getState();
const r2 = (n: number) => Math.round(n * 100) / 100;
export class BuildError extends Error {}
const fail = (m: string): never => { throw new BuildError(m); };

/** Beat times with a fractional index (1.5 = halfway between beats 1 and 2), extrapolated past the ends. */
function beatClock() {
  const { beats } = timelineBeats(st().project);
  if (beats.length < 2) return null;
  const period = (beats[beats.length - 1] - beats[0]) / (beats.length - 1);
  const at = (fi: number) => {
    if (fi <= 0) return beats[0] + fi * period;
    if (fi >= beats.length - 1) return beats[beats.length - 1] + (fi - (beats.length - 1)) * period;
    const i = Math.floor(fi); return beats[i] + (beats[i + 1] - beats[i]) * (fi - i);
  };
  const indexOf = (t: number) => { let bi = 0, bd = Infinity; for (let i = 0; i < beats.length; i++) { const d = Math.abs(beats[i] - t); if (d < bd) { bd = d; bi = i; } } return { i: bi, off: t - beats[bi] }; };
  return { beats, period, at, indexOf };
}

export interface ShotSpec { media_id: string; source_in?: number; beats?: number; duration?: number; speed?: number; transition?: string; label?: string }

export function buildSequence(input: { shots: ShotSpec[]; start?: number; track_id?: string; overwrite?: boolean; snap_start?: boolean }) {
  const p = st().project; const shots = input.shots;
  if (!Array.isArray(shots) || !shots.length) fail("shots is empty");
  if (shots.length > 80) fail("At most 80 shots per call");
  const clock = beatClock(); const warnings: string[] = [];
  // which track
  let trackId = input.track_id;
  if (trackId === "new") trackId = undefined;
  else if (trackId) { const t = p.tracks.find((x) => x.id === trackId); if (!t || t.kind !== "video") fail("track_id must be a video track (or 'new')"); }
  else {
    const vids = p.tracks.filter((t) => t.kind === "video" && !t.front);
    trackId = vids.sort((a, b) => p.clips.filter((c) => c.trackId === b.id).length - p.clips.filter((c) => c.trackId === a.id).length)[0]?.id;
  }
  const newTrack = !trackId ? makeTrack("video", `Video ${p.tracks.filter((t) => t.kind === "video").length + 1}`) : null;
  if (newTrack) trackId = newTrack.id;
  // where it starts (snapped to the nearest beat unless told not to)
  let t0 = input.start ?? (newTrack ? 0 : p.clips.filter((c) => c.trackId === trackId).reduce((m, c) => Math.max(m, clipEnd(c)), 0));
  let fi = 0;
  if (clock) { const n = clock.indexOf(t0); if (input.snap_start !== false && Math.abs(n.off) < clock.period / 2) t0 = clock.beats[n.i]; fi = n.i + (t0 - clock.beats[n.i]) / clock.period; }
  // lay out
  const clips: Clip[] = []; const placed: any[] = []; let t = t0;
  for (const [k, s] of shots.entries()) {
    const m = p.media.find((x) => x.id === s.media_id) || fail(`Shot ${k + 1}: no media with id ${s.media_id}`);
    if (m.kind === "audio") fail(`Shot ${k + 1}: ${m.name} is audio`);
    if (m.status !== "ready") fail(`Shot ${k + 1}: ${m.name} is not ready (${m.status})`);
    const speed = Math.max(0.1, Math.min(16, Number(s.speed) || 1));
    let end: number;
    if (s.beats !== undefined) {
      if (!clock) fail("Shots use beats but there is no song with beats on the timeline (give duration instead, or add a song)");
      const b = Number(s.beats); if (!(b > 0)) fail(`Shot ${k + 1}: beats must be > 0`);
      fi += b; end = clock!.at(fi);
    } else if (s.duration !== undefined) { const d = Number(s.duration); if (!(d > 0.03)) fail(`Shot ${k + 1}: duration must be > 0.03`); end = t + d; if (clock) fi = clock.indexOf(end).i + (end - clock.at(clock.indexOf(end).i)) / clock.period; }
    else fail(`Shot ${k + 1}: give beats or duration`);
    const c = clipFromMedia(m, t, trackId!); const srcIn = Math.max(0, Number(s.source_in) || 0);
    c.in = m.kind === "image" ? 0 : Math.min(srcIn, Math.max(0, m.duration - 0.05)); c.speed = speed;
    let dur = end! - t;
    if (m.kind !== "image") { const avail = (m.duration - c.in) / speed; if (dur > avail + 1e-3) { warnings.push(`Shot ${k + 1} (${m.name}) only has ${r2(avail)}s of footage after source_in ${r2(c.in)} at speed ${speed}; it was shortened, leaving a gap. Use an earlier source_in or a faster speed.`); dur = avail; } }
    c.duration = Math.max(0.03, dur); if (s.label) c.label = String(s.label);
    clips.push(c); placed.push({ n: k + 1, clip_id: c.id, start: r2(t), end: r2(t + c.duration), media: m.name, source_in: r2(c.in) });
    t = end!;
  }
  const a = t0, b = t;
  // existing clips in the way
  const inWay = p.clips.filter((c) => c.trackId === trackId && c.start < b - 1e-3 && clipEnd(c) > a + 1e-3);
  if (inWay.length && !input.overwrite) fail(`The track already has ${inWay.length} clip(s) between ${r2(a)}s and ${r2(b)}s. Pass overwrite=true to replace that stretch, use track_id 'new' for a new track on top, or start later.`);
  st().commit((pp) => {
    if (newTrack) { const firstVideo = pp.tracks.findIndex((x) => x.kind === "video"); pp.tracks.splice(Math.max(0, firstVideo), 0, newTrack); }
    if (inWay.length) {
      const extra: Clip[] = [];
      pp.clips = pp.clips.filter((c) => {
        if (c.trackId !== trackId || !(c.start < b - 1e-3 && clipEnd(c) > a + 1e-3)) return true;
        const e = clipEnd(c);
        if (c.start >= a - 1e-3 && e <= b + 1e-3) return false; // fully covered
        if (c.start < a && e > b) { // covers both sides: keep a head and a tail
          const tail = structuredClone(c); tail.id = c.id + "_t"; tail.start = b; tail.in = c.in + (b - c.start) * c.speed; tail.duration = e - b; tail.transitionIn = null; extra.push(tail);
          c.duration = a - c.start; return true;
        }
        if (c.start < a) { c.duration = a - c.start; return true; }
        c.in += (b - c.start) * c.speed; c.duration = e - b; c.start = b; c.transitionIn = null; return true;
      });
      pp.clips.push(...extra);
    }
    pp.clips.push(...clips);
  });
  // transitions per shot
  const known = new Set(allTransitions(usePacks.getState().packs).map((x) => x.id));
  for (const [k, s] of shots.entries()) if (s.transition && s.transition !== "none") { if (!known.has(s.transition)) warnings.push(`Shot ${k + 1}: unknown transition "${s.transition}" skipped`); else { applyTransition([clips[k].id], s.transition); st().commit((pp) => { const x = pp.clips.find((q) => q.id === clips[k].id); if (x?.transitionIn) x.transitionIn.duration = Math.min(x.transitionIn.duration, Math.max(0.08, x.duration * 0.5)); }); } }
  st().select(clips.map((c) => c.id));
  return { track_id: trackId, ...(newTrack ? { new_track: true } : {}), from: r2(a), to: r2(b), shots: placed, ...(inWay.length ? { replaced_clips: inWay.length } : {}), ...(warnings.length ? { warnings } : {}) };
}

export function addWordText(input: { text?: string; words?: string[]; start?: number; beats_per_word?: number; times?: number[]; mode?: "replace" | "build"; hold_last?: number; style_preset?: string; style?: Partial<TextStyle>; animation?: Partial<TextAnim> }) {
  const words = (Array.isArray(input.words) && input.words.length ? input.words.map(String) : (String(input.text || "").includes("/") ? String(input.text).split("/") : String(input.text || "").split(/\s+/))).map((w) => w.trim()).filter(Boolean);
  if (!words.length) fail("Give text or words");
  if (words.length > 40) fail("At most 40 words per call");
  const clock = beatClock(); const mode = input.mode === "build" ? "build" : "replace";
  // word times
  let times: number[];
  if (Array.isArray(input.times) && input.times.length) {
    if (input.times.length < words.length) fail(`times has ${input.times.length} entries for ${words.length} words`);
    times = input.times.slice(0, words.length).map(Number); if (times.some((x, i) => !Number.isFinite(x) || (i && x <= times[i - 1]))) fail("times must be increasing numbers");
  } else {
    const per = Number(input.beats_per_word ?? 1); if (!(per > 0)) fail("beats_per_word must be > 0");
    let s0 = Number(input.start ?? st().playhead);
    if (clock) { const n = clock.indexOf(s0); if (Math.abs(n.off) < clock.period / 2) s0 = clock.beats[n.i]; const f0 = n.i + (s0 - clock.beats[n.i]) / clock.period; times = words.map((_, i) => clock.at(f0 + i * per)); }
    else { const step = 0.45 * per; times = words.map((_, i) => s0 + i * step); }
  }
  const step = clock ? clock.period * Number(input.beats_per_word ?? 1) : times.length > 1 ? times[1] - times[0] : 0.45;
  const hold = Number(input.hold_last ?? (clock ? clock.period * 2 : 0.9));
  const end = times[times.length - 1] + Math.max(0.2, hold);
  const presets = allTexts(usePacks.getState().packs);
  const pid = presets.some((x) => x.id === input.style_preset) ? input.style_preset! : presets.some((x) => x.id === "minimalCaps") ? "minimalCaps" : presets[0].id;
  // a text track that's free over the whole stretch
  const freeTrack = () => { const p = st().project; return p.tracks.find((t) => t.kind === "text" && !p.clips.some((c) => c.trackId === t.id && c.start < end && clipEnd(c) > times[0])); };
  let tr = freeTrack(); if (!tr) { st().addTrack("text"); tr = freeTrack() || fail("Couldn't find a free text track"); }
  const ids: string[] = [];
  const make = (content: string, a: number, b: number, anim: Partial<TextAnim>) => {
    const c = addTextClip(pid, a, tr!.id) || fail("Couldn't add text");
    st().commit((p) => {
      const x = p.clips.find((q) => q.id === c.id)!; x.start = a; x.duration = Math.max(0.08, b - a); x.text!.content = content; x.label = content.slice(0, 40);
      x.text!.style = { ...x.text!.style, ...(input.style || {}) }; x.text!.anim = { ...x.text!.anim, ...anim, ...(input.animation || {}) };
    });
    ids.push(c.id);
  };
  if (mode === "replace") {
    const quick = Math.min(0.15, step * 0.4);
    words.forEach((w, i) => make(w, times[i], i + 1 < words.length ? times[i + 1] : end, { in: "pop", out: i + 1 < words.length ? "none" : "fade", inDur: quick, outDur: Math.min(0.25, hold / 2) }));
  } else {
    make(words.join(" "), times[0], end, { in: "wordPop", out: "fade", inDur: Math.min(0.15, step * 0.5), outDur: 0.25, wordTimes: times.map((x) => r2(x - times[0])) });
  }
  st().select(ids);
  // other text on screen at the same time in the same place
  const p = st().project; const mine = new Set(ids); const clash = new Set<string>();
  for (const id of ids) {
    const c = p.clips.find((x) => x.id === id)!; const b = textBounds(c, p)!;
    for (const o of p.clips) if (o.kind === "text" && !mine.has(o.id) && o.start < clipEnd(c) && clipEnd(o) > c.start) { const ob = textBounds(o, p)!; if (ob.x0 < b.x1 && ob.x1 > b.x0 && ob.y0 < b.y1 && ob.y1 > b.y0) clash.add(`"${o.text!.content.slice(0, 24)}" (${r2(o.start)}-${r2(clipEnd(o))}s, ${o.id})`); }
  }
  const others = new Set<string>();
  for (const o of p.clips) if (o.kind === "text" && !mine.has(o.id) && o.start < end - 0.05 && clipEnd(o) > times[0] + 0.05 && ![...clash].some((x) => x.includes(o.id))) others.add(`"${o.text!.content.slice(0, 24)}" (${r2(o.start)}-${r2(clipEnd(o))}s, ${o.id})`);
  return { mode, clip_ids: ids, ...(others.size ? { also_on_screen: `Other text shows at the same time elsewhere in the frame: ${[...others].join(", ")}. Two texts at once usually looks cluttered; trim or remove one unless it's deliberate.` } : {}), ...(clash.size ? { warning: `Overlaps other text on screen at the same time: ${[...clash].join(", ")}. Move one (style.y) or trim/delete the old one.` } : {}), track_id: tr!.id, word_times: times.map(r2), end: r2(end), style_preset: pid, ...(clock ? {} : { note: "No beats on the timeline: words are 0.45 s apart" }) };
}
