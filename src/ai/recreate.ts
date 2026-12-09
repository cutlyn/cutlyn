// "Recreate this edit": study a reference edit (its cuts, flashes, black cards, beat timing and colour grade) and
// rebuild the same structure from the user's own footage. The text and finishing touches can then be handed to
// the assistant, which sees the reference's contact sheet.
import { useStore, clipEnd, makeTrack } from "../state/store";
import { clipFromMedia, loadAudio, mediaUrl, playable } from "../engine/media";
import { detectBeats } from "../engine/beats";
import { timelineBeats } from "../engine/time";
import { addAdjustClip, setBeatSource } from "../ui/actions";
import { scanMedia, loadVideo, seek, type ShotDetail } from "./scan";
import type { Adjust, Clip, Media } from "../types";

const st = () => useStore.getState();
const r2 = (n: number) => Math.round(n * 100) / 100;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export interface RefShot { n: number; start: number; end: number; length: number; kind: "shot" | "flash" | "black"; brightness: number; motion: number }
export interface Grade { luma: number; contrast: number; sat: number; warm: number; green: number }
export interface Recipe { mediaId: string; name: string; duration: number; bpm: number | null; shots: RefShot[]; grade: Grade; sheet: string; summary: Record<string, unknown> }

export type Progress = (phase: string, p: number) => void;
const recipes = new Map<string, Recipe>();

/** Average look of a set of shots, weighted by length (black and flash shots left out). */
function gradeOf(ds: ShotDetail[]): Grade | null {
  const use = ds.filter((d) => !d.black && !d.flash && d.length > 0.05); const W = use.reduce((s, d) => s + d.length, 0);
  if (!W) return null;
  const avg = (f: (d: ShotDetail) => number) => use.reduce((s, d) => s + f(d) * d.length, 0) / W;
  return { luma: avg((d) => d.brightness), contrast: avg((d) => d.std), sat: avg((d) => d.sat), warm: avg((d) => d.rgb[0] - d.rgb[2]), green: avg((d) => d.rgb[1] - (d.rgb[0] + d.rgb[2]) / 2) };
}

/** The grade (in the app's Adjust units, see the grade shader) that takes footage looking like `from` to look like `to`. */
export function matchGrade(from: Grade, to: Grade): Partial<Adjust> {
  const a: Partial<Adjust> = {};
  a.exposure = r2(clamp(Math.log2(Math.max(0.02, to.luma) / Math.max(0.02, from.luma)) / 1.6, -0.8, 0.8));
  a.contrast = r2(clamp(to.contrast / Math.max(0.02, from.contrast) - 1, -0.5, 0.6));
  if (to.sat < 0.06) { a.mono = 1; a.saturation = 0; }
  else a.saturation = r2(clamp(to.sat / Math.max(0.03, from.sat) - 1, -0.9, 0.8));
  a.temperature = r2(clamp((to.warm - from.warm) / 0.18, -0.8, 0.8));
  a.tint = r2(clamp(-(to.green - from.green) / 0.07, -0.8, 0.8));
  for (const k of Object.keys(a) as (keyof Adjust)[]) if (k !== "mono" && Math.abs(a[k] as number) < 0.03) delete a[k];
  return a;
}

async function ensureBeats(m: Media) {
  if (m.beats || !(m.kind === "audio" || m.hasAudio)) return st().project.media.find((x) => x.id === m.id)?.beats || null;
  const buf = await loadAudio(m); const beats = detectBeats(buf);
  st().updateMedia(m.id, { beats }); return beats;
}

/** Study a reference edit: its shots (with flashes and black cards), beat timing and colour grade. Cached per media. */
export async function analyzeReference(refId: string, onProgress?: Progress): Promise<Recipe> {
  const m = st().project.media.find((x) => x.id === refId);
  if (!m) throw new Error("The reference video isn't in this project");
  if (m.kind !== "video") throw new Error("The reference has to be a video");
  if (m.status !== "ready") throw new Error(`${m.name} hasn't finished importing yet`);
  const hit = recipes.get(refId); if (hit) return hit;
  onProgress?.("Studying the reference", 0.05);
  const beats = await ensureBeats(m);
  const dur = m.duration; if (dur > 240) throw new Error("The reference is over 4 minutes long. Use a short edit (trim it first, or download only part of it)");
  const fps = clamp(900 / dur, 8, 24);
  const scan = await scanMedia(refId, { from: 0, to: dur - 0.02, fps, maxFrames: 16 });
  const shots: RefShot[] = scan.detail.map((d) => ({ n: d.n, start: r2(d.start), end: r2(d.end), length: r2(d.length), kind: d.black ? "black" : d.flash && d.length < 0.6 ? "flash" : "shot", brightness: r2(d.brightness), motion: r2(d.motion) }));
  const grade = gradeOf(scan.detail) || { luma: 0.4, contrast: 0.2, sat: 0.3, warm: 0, green: 0 };
  const bpm = beats && beats.confidence > 0.2 ? Math.round(beats.bpm) : null;
  const lens = shots.filter((s) => s.kind === "shot").map((s) => s.length).sort((a, b) => a - b);
  const r: Recipe = {
    mediaId: refId, name: m.name, duration: dur, bpm, shots, grade, sheet: scan.image,
    summary: { reference: m.name, length_s: r2(dur), bpm, shots: lens.length, flashes: shots.filter((s) => s.kind === "flash").length, black_cards: shots.filter((s) => s.kind === "black").length, median_shot_s: lens.length ? lens[lens.length >> 1] : 0, shortest_s: lens[0] ?? 0, longest_s: lens[lens.length - 1] ?? 0, grade: describeGrade(grade) },
  };
  recipes.set(refId, r);
  return r;
}

function describeGrade(g: Grade) {
  const w: string[] = [];
  w.push(g.luma < 0.18 ? "dark" : g.luma > 0.5 ? "bright" : "mid-bright");
  if (g.sat < 0.06) w.push("black and white"); else if (g.sat < 0.2) w.push("low colour"); else if (g.sat > 0.45) w.push("very colourful");
  if (g.warm > 0.06) w.push("warm"); else if (g.warm < -0.06) w.push("cool/teal");
  if (g.green > 0.04) w.push("green tint");
  w.push(g.contrast > 0.24 ? "high contrast" : g.contrast < 0.12 ? "flat" : "normal contrast");
  return w.join(", ");
}

/** Black bars baked into a video (a 2.39:1 film inside a 16:9 file): the share of the height each bar takes, 0 if none. */
export async function letterboxOf(m: Media): Promise<number> {
  if (m.kind !== "video") return 0;
  const v = await loadVideo(mediaUrl(playable(m)));
  try {
    const GW = 64, GH = 120; const cv = document.createElement("canvas"); cv.width = GW; cv.height = GH;
    const g = cv.getContext("2d", { willReadFrequently: true })!; const rowMax = new Float32Array(GH);
    for (let i = 1; i <= 6; i++) {
      await seek(v, (m.duration * i) / 7); g.drawImage(v, 0, 0, GW, GH);
      const d = g.getImageData(0, 0, GW, GH).data;
      for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) { const k = (y * GW + x) * 4; rowMax[y] = Math.max(rowMax[y], (0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2]) / 255); }
    }
    let top = 0, bot = 0; while (top < GH / 2 && rowMax[top] < 0.09) top++; while (bot < GH / 2 && rowMax[GH - 1 - bot] < 0.09) bot++;
    const b = Math.min(top, bot) / GH; // both bars, or it's just a dark shot
    return b >= 0.03 && b <= 0.2 ? b : 0;
  } finally { v.removeAttribute("src"); v.load(); }
}

interface Cand { mediaId: string; name: string; start: number; end: number; length: number; brightness: number; motion: number; uses: number }

/** Shots inside the user's footage that are worth using (no black or flash frames), plus their overall look. */
async function footageShots(ids: string[], onProgress?: Progress) {
  const cands: Cand[] = []; const details: ShotDetail[] = [];
  for (const [k, id] of ids.entries()) {
    const m = st().project.media.find((x) => x.id === id); if (!m || m.kind !== "video" || m.status !== "ready") continue;
    // long files: scan the first 6 minutes in 2-minute pieces
    for (let a = 0; a < Math.min(m.duration, 360) - 0.3; a += 120) {
      onProgress?.(`Finding the shots in ${m.name.replace(/\.[^.]+$/, "").slice(0, 40)}`, 0.2 + (0.6 * (k + Math.min(1, a / Math.min(m.duration, 360)))) / ids.length);
      const sc = await scanMedia(id, { from: a, to: Math.min(m.duration - 0.02, a + 120), sheet: false });
      for (const d of sc.detail) {
        details.push(d);
        if (d.black || d.flash || d.length < 0.3 || d.brightness < 0.05) continue;
        cands.push({ mediaId: id, name: m.name, start: d.start + 0.04, end: d.end - 0.04, length: d.length - 0.08, brightness: d.brightness, motion: d.motion, uses: 0 });
      }
    }
  }
  return { cands, grade: gradeOf(details) };
}

export interface RecreateOptions {
  referenceId: string;
  footageIds: string[];
  /** "reference" = the reference's own sound; a media id = that song; "timeline" = keep the song already on the timeline */
  song: string;
  grade?: boolean;
  flashes?: boolean;
  start?: number;
}

export async function recreateEdit(o: RecreateOptions, onProgress?: Progress) {
  const p0 = st().project;
  const ref = await analyzeReference(o.referenceId, onProgress);
  const refMedia = p0.media.find((m) => m.id === o.referenceId)!;
  const footage = o.footageIds.filter((id) => id !== o.referenceId);
  if (!footage.length) throw new Error("Pick at least one video of your own footage");
  const { cands, grade: footGrade } = await footageShots(footage, onProgress);
  if (!cands.length) throw new Error("Couldn't find usable shots in your footage (it's all black, flashes or too short)");
  onProgress?.("Building the edit", 0.85);
  const T0 = Math.max(0, o.start ?? 0);
  const warnings: string[] = [];

  // ---- song and timing
  let songClipId: string | null = null;
  const refBeats = st().project.media.find((m) => m.id === ref.mediaId)?.beats?.beats || [];
  let mapTime = (t: number) => T0 + t; // reference time -> timeline time
  let timing = "same times as the reference";
  const addSongClip = (m: Media, len: number) => {
    const p = st().project;
    const free = (tid: string) => !p.clips.some((c) => c.trackId === tid && c.start < T0 + len - 1e-3 && clipEnd(c) > T0 + 1e-3);
    let tr = p.tracks.find((t) => t.kind === "audio" && t.name === "Music" && free(t.id)) || p.tracks.find((t) => t.kind === "audio" && free(t.id));
    const newTr = tr ? null : makeTrack("audio", "Music");
    const c = clipFromMedia(m, T0, (tr || newTr)!.id);
    c.kind = "audio"; c.duration = Math.min(len, m.duration); c.label = m.kind === "video" ? `${m.name.replace(/\.[^.]+$/, "")} (sound)` : m.name;
    st().commit((pp) => { if (newTr) pp.tracks.push(newTr); pp.clips.push(c); });
    return c.id;
  };
  if (o.song === "reference") {
    if (!refMedia.hasAudio) throw new Error("The reference video has no sound. Pick a song instead");
    songClipId = addSongClip(refMedia, ref.duration);
    setBeatSource(songClipId);
  } else if (o.song !== "timeline") {
    const sm = st().project.media.find((m) => m.id === o.song);
    if (!sm || !(sm.kind === "audio" || sm.hasAudio)) throw new Error("Pick a song from your media");
    await ensureBeats(sm);
    songClipId = addSongClip(st().project.media.find((m) => m.id === sm.id)!, ref.duration * 1.6);
    setBeatSource(songClipId);
  }
  if (o.song !== "reference") {
    // copy the cuts in beats: a cut on the reference's beat 9.5 lands on the new song's beat 9.5
    const tb = timelineBeats(st().project).beats.filter((b) => b >= T0 - 1e-3);
    if (refBeats.length > 4 && tb.length > 4) {
      const per = (a: number[]) => (a[a.length - 1] - a[0]) / (a.length - 1);
      const pr = per(refBeats), pn = per(tb);
      const frac = (t: number) => { // fractional beat index in the reference
        if (t <= refBeats[0]) return (t - refBeats[0]) / pr;
        for (let i = 0; i < refBeats.length - 1; i++) if (t < refBeats[i + 1]) return i + (t - refBeats[i]) / (refBeats[i + 1] - refBeats[i]);
        return refBeats.length - 1 + (t - refBeats[refBeats.length - 1]) / pr;
      };
      const at = (f: number) => {
        if (f <= 0) return tb[0] + f * pn;
        if (f >= tb.length - 1) return tb[tb.length - 1] + (f - (tb.length - 1)) * pn;
        const i = Math.floor(f); return tb[i] + (tb[i + 1] - tb[i]) * (f - i);
      };
      const lead = refBeats[0]; // time before the reference's first beat stays as it is
      mapTime = (t: number) => Math.max(T0, t < lead ? at(0) - (lead - t) * (pn / pr) : at(Math.round(frac(t) * 4) / 4));
      timing = `copied in beats (reference ${ref.bpm ?? "?"} BPM → your song ${Math.round(60 / pn)} BPM)`;
    } else {
      warnings.push(refBeats.length <= 4 ? "Couldn't find a beat in the reference, so its exact times were copied" : "There's no song with a beat on the timeline, so the reference's exact times were copied");
    }
  }

  // ---- shots: each reference shot gets the most similar unused moment of your footage
  const cuts = ref.shots.map((s) => ({ ...s, a: mapTime(s.start), b: mapTime(s.end) }));
  const plan: { ref: RefShot; a: number; b: number; cand: Cand | null; inPoint: number; flashIn: number }[] = [];
  for (let i = 0; i < cuts.length; i++) {
    const s = cuts[i];
    if (s.b - s.a < 0.02) continue;
    if (s.kind === "black") { plan.push({ ref: s, a: s.a, b: s.b, cand: null, inPoint: 0, flashIn: 0 }); continue; }
    if (s.kind === "flash" && o.flashes !== false) {
      // a flash becomes a white flash transition into the next shot
      const next = cuts[i + 1]; if (next) { next.a = (s.a + s.b) / 2; (next as any).flash = Math.max(0.16, (s.b - s.a) * 2); }
      if (plan.length && plan[plan.length - 1].cand) plan[plan.length - 1].b = (s.a + s.b) / 2;
      continue;
    }
    const need = s.b - s.a;
    let best: Cand | null = null, bs = -Infinity;
    for (const c of cands) {
      let sc = -Math.abs(c.motion - s.motion) * 12 - Math.abs(c.brightness - s.brightness) * 2 - c.uses * 1.2;
      if (c.length < need) sc -= 3 + (need - c.length);
      if (plan.length && plan[plan.length - 1].cand === c) sc -= 5; // never the same shot twice in a row
      if (sc > bs) { bs = sc; best = c; }
    }
    const c = best!;
    // a different part of the shot each time it's used
    const room = Math.max(0, c.length - need);
    const inPoint = c.start + (c.uses === 0 ? room / 2 : (room * ((c.uses * 0.37) % 1)));
    c.uses++;
    plan.push({ ref: s, a: s.a, b: s.b, cand: c, inPoint, flashIn: (s as any).flash || 0 });
  }
  const used = plan.filter((x) => x.cand);
  const reused = cands.filter((c) => c.uses > 1).length;
  if (reused && cands.length < used.length) warnings.push(`Your footage has ${cands.length} usable shots for ${used.length} cuts, so some shots are used more than once (different parts each time). Add more footage for more variety.`);
  const short = used.filter((x) => x.cand!.length < x.b - x.a - 0.05).length;
  if (short) warnings.push(`${short} cut${short > 1 ? "s are" : " is"} longer than any matching shot in your footage, so ${short > 1 ? "they run" : "it runs"} past a cut in the source`);

  // ---- place the clips
  const end = Math.max(...plan.map((x) => x.b));
  const p = st().project;
  const vids = p.tracks.filter((t) => t.kind === "video" && !t.front);
  const freeV = vids.filter((t) => !p.clips.some((c) => c.trackId === t.id && c.start < end - 1e-3 && clipEnd(c) > T0 + 1e-3));
  const target = freeV.length ? freeV[freeV.length - 1] : null; // the lowest free video track
  const newTr = target ? null : makeTrack("video", "Recreated");
  const tid = (target || newTr)!.id;
  const clips: Clip[] = [];
  // footage with black bars baked in: zoom just enough that the bars leave the frame (not in a widescreen project)
  const P = st().project; const zoom = new Map<string, number>();
  if (P.width <= P.height * 1.05) for (const id of new Set(plan.filter((x) => x.cand).map((x) => x.cand!.mediaId))) {
    const m = P.media.find((q) => q.id === id)!; const b = await letterboxOf(m).catch(() => 0);
    if (b && m.width && m.height) { const k = Math.max(P.width / m.width, P.height / m.height); const s2 = P.height / (k * m.height * (1 - 2 * b)); if (s2 > 1.005) zoom.set(id, r2(s2 + 0.01)); }
  }
  if (zoom.size) warnings.push(`Zoomed in on ${zoom.size} video${zoom.size > 1 ? "s" : ""} with black bars baked in, so the bars don't show`);
  for (const x of plan) {
    if (!x.cand) continue;
    const m = st().project.media.find((q) => q.id === x.cand!.mediaId)!;
    const c = clipFromMedia(m, x.a, tid);
    c.in = Math.max(0, Math.min(x.inPoint, m.duration - (x.b - x.a) - 0.02)); c.duration = Math.max(0.04, x.b - x.a); c.muted = true;
    c.label = `${m.name.replace(/\.[^.]+$/, "").slice(0, 30)} (ref #${x.ref.n})`;
    const z = zoom.get(m.id); if (z) c.transform = { ...c.transform, scale: z };
    if (x.flashIn) c.transitionIn = { type: "flash", duration: r2(Math.min(x.flashIn, c.duration * 0.8, 0.5)), params: { r: 1, g: 1, b: 1 } };
    clips.push(c);
  }
  st().commit((pp) => {
    if (newTr) { const i = pp.tracks.findIndex((t) => t.kind === "video"); pp.tracks.splice(Math.max(0, i), 0, newTr); }
    pp.clips.push(...clips);
  });

  // ---- grade
  let gradeAdj: Partial<Adjust> | null = null, gradeClip: string | null = null;
  if (o.grade !== false && footGrade) {
    gradeAdj = matchGrade(footGrade, ref.grade);
    if (Object.keys(gradeAdj).length) {
      const c = addAdjustClip("blank", T0, undefined, end - T0);
      if (c) { gradeClip = c.id; st().commit((pp) => { const x = pp.clips.find((y) => y.id === c.id)!; x.adjust = { ...gradeAdj! }; x.label = "Reference grade"; }); }
    }
  }
  st().select(clips.map((c) => c.id)); st().set({ playhead: T0 });
  onProgress?.("Done", 1);
  return {
    reference: ref.summary, timing, track_id: tid,
    shots_placed: clips.length, flashes: clips.filter((c) => c.transitionIn?.type === "flash").length, black_cards: plan.filter((x) => !x.cand).length,
    from: r2(T0), to: r2(end), footage_shots_found: cands.length,
    ...(songClipId ? { song_clip_id: songClipId } : {}),
    ...(gradeClip ? { grade_clip_id: gradeClip, grade: gradeAdj } : {}),
    clip_ids: clips.map((c) => c.id),
    ...(warnings.length ? { warnings } : {}),
  };
}

export function forgetRecipe(id?: string) { if (id) recipes.delete(id); else recipes.clear(); }
