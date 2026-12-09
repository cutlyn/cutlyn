import { useStore, baseClip, clipEnd, uid } from "../state/store";
import { saveNow, createProject, enterEditor } from "../state/library";
import { usePacks, parsePack, allTexts, allTransitions, allCombos, allLooks, allMotions, type Pack, type MotionPreset } from "../state/packs";
import { convertAlight, clipToAlightXml } from "../presets/alight";
import { evalClip, propAt } from "../engine/compositor";
import { timelineBeats } from "../engine/time";
import { defaultParams as defaultFx } from "../presets/effects";
import { importPaths, addMediaToTimeline, audioBuffers } from "../engine/media";
import { fetchAlightFonts, importFontFiles, FONT_FILE_RE } from "../engine/fonts";
import type { Clip, Project } from "../types";
import { SHAPES, defaultShape } from "../engine/shapes";
import { findOverlay } from "../presets/overlays";
import { findAdjustPreset, presetEffects } from "../presets/adjustments";
import type { ShapeKind } from "../types";
import type { DragItem } from "./controls";
import { findCameraMove, cameraKeyframes } from "../presets/camera";
import { openImportSummary, LIB_TAB, type ImportedItem } from "./ImportSummary";

const st = () => useStore.getState();

export async function importDialog() {
  const paths = await window.cw.importMedia();
  if (paths.length) await importPaths(paths, { addToTimeline: st().project.clips.length === 0 });
}

export async function newProjectAction() {
  if (st().screen === "editor") await saveNow();
  createProject();
}

/** ⌘S saves into the library right away; "as" exports a standalone .cutlyn file. */
export async function saveProject(as = false) {
  const s = st();
  if (!as) { await saveNow(true); s.notify("Project saved", "ok"); return; }
  const fp = await window.cw.saveProject({ json: JSON.stringify(s.project, null, 1), filePath: null, name: s.project.name });
  if (fp) s.notify("Project file exported", "ok");
}

/** Open a .cutlyn file from anywhere; it becomes a library project. */
export async function openProject() {
  if (st().screen === "editor") await saveNow();
  const r = await window.cw.openProject(); if (!r) return;
  try {
    const p = JSON.parse(r.json) as Project;
    if (!p.tracks || !p.clips) throw new Error("bad");
    enterEditor({ ...p, id: uid("p_") });
    await saveNow(true);
    st().notify(`Opened ${p.name}`, "ok");
  } catch { st().notify("That file isn't a Cutlyn project", "error"); }
}

export async function importPackAction() {
  const texts = await window.cw.importPack();
  for (const t of texts) {
    try { const pk = parsePack(t); usePacks.getState().install(pk); st().notify(`Installed “${pk.name}”`, "ok"); }
    catch (e: any) { st().notify(e.message || "Couldn't read that pack", "error"); }
  }
}

/** The clip the user is working on (first selected), if any. */
export const primaryClip = (): Clip | undefined => { const s = st(); return s.project.clips.find((c) => c.id === s.selection[0]); };

export function addTextClip(presetId: string, at?: number, trackId?: string) {
  const s = st(); const p = s.project;
  const preset = allTexts(usePacks.getState().packs).find((t) => t.id === presetId); if (!preset) return;
  const tTrack = trackId ? p.tracks.find((t) => t.id === trackId && t.kind === "text") : p.tracks.find((t) => t.kind === "text");
  let tid = tTrack?.id;
  if (!tid) { s.addTrack("text"); tid = st().project.tracks.find((t) => t.kind === "text")!.id; }
  const start = at ?? s.playhead;
  // avoid overlapping an existing text clip on that track
  const busy = st().project.clips.filter((c) => c.trackId === tid && start < clipEnd(c) && start + 2.5 > c.start);
  const c = baseClip({ trackId: tid!, kind: "text", start: busy.length ? Math.max(...busy.map(clipEnd)) : start, duration: 2.5, label: preset.name,
    text: { content: preset.sample, style: structuredClone(preset.style), anim: structuredClone(preset.anim), presetId: preset.id } });
  attachTextExtras(c, preset);
  s.addClips([c]); s.select([c.id]);
  return c;
}

/** Add a shape layer (on a text/graphics track) at the playhead. */
/** Add a generated overlay (light leak, flare, embers…) on the top video track (made if needed), Screen-blended. */
export function addOverlayClip(presetId: string, at?: number, trackId?: string) {
  const s = st(); const preset = findOverlay(presetId); if (!preset) return;
  const start = at ?? s.playhead;
  // over the clip under the playhead if there is one, else 3 s
  const under = s.project.clips.filter((c) => (c.kind === "video" || c.kind === "image") && c.start <= start + 1e-3 && clipEnd(c) > start).sort((a, b) => clipEnd(a) - clipEnd(b))[0];
  const dur = under ? Math.max(0.5, clipEnd(under) - start) : 3;
  // a free video track ABOVE every picture it covers (tracks are listed top first); a new one if there is none
  const pick = () => {
    const p = st().project; const vids = p.tracks.filter((t) => t.kind === "video" && !t.front);
    const busy = (tid: string) => p.clips.some((c) => c.trackId === tid && clipEnd(c) > start && c.start < start + dur);
    const firstUsed = vids.findIndex((t) => busy(t.id));
    const free = vids.filter((t, i) => !busy(t.id) && (firstUsed < 0 || i < firstUsed));
    if (trackId && free.some((t) => t.id === trackId)) return trackId;
    return free.length ? free[free.length - 1].id : null;
  };
  let tid = pick();
  if (!tid) { s.addTrack("video"); tid = pick(); }
  if (!tid) return;
  const c = baseClip({ trackId: tid, kind: "overlay", start, duration: dur, label: preset.name, blend: preset.blend || "screen", overlay: { ...structuredClone(preset.data), presetId, seed: Math.round(Math.random() * 90) / 10 + 1 } });
  st().addClips([c]); st().select([c.id]);
  return c;
}

/**
 * Add an adjustment layer: a clip that changes everything below it (look, colour, effects, movement).
 * It goes on a free video track above the pictures it covers, over the clip under the playhead (else 3 s).
 */
export function addAdjustClip(presetId = "blank", at?: number, trackId?: string, duration?: number) {
  const s = st(); const preset = findAdjustPreset(presetId) || findAdjustPreset("blank")!;
  const start = at ?? s.playhead;
  const under = s.project.clips.filter((c) => (c.kind === "video" || c.kind === "image") && c.start <= start + 1e-3 && clipEnd(c) > start).sort((a, b) => clipEnd(a) - clipEnd(b))[0];
  const dur = duration ?? (under ? Math.max(0.5, clipEnd(under) - start) : 3);
  const pick = () => {
    const p = st().project; const vids = p.tracks.filter((t) => t.kind === "video" && !t.front);
    const busy = (tid: string) => p.clips.some((c) => c.trackId === tid && clipEnd(c) > start && c.start < start + dur);
    const firstUsed = vids.findIndex((t) => busy(t.id));
    const free = vids.filter((t, i) => !busy(t.id) && (firstUsed < 0 || i < firstUsed));
    if (trackId && free.some((t) => t.id === trackId)) return trackId;
    return free.length ? free[free.length - 1].id : null;
  };
  let tid = pick();
  if (!tid) { s.addTrack("video"); const p = st().project; const t = p.tracks.filter((x) => x.kind === "video")[0]; if (t) s.updateTrack(t.id, { name: "Adjustments" }); tid = pick(); }
  if (!tid) return;
  const c = baseClip({ trackId: tid, kind: "adjust", start, duration: dur, label: preset.id === "blank" ? "Adjustment" : preset.name,
    look: preset.look ? { ...preset.look } : null, adjust: structuredClone(preset.adjust || {}), effects: presetEffects(preset) });
  st().addClips([c]); st().select([c.id]);
  return c;
}

/**
 * Add a camera layer (on its own "Camera" track at the top) with a ready-made move. While it plays it changes how every
 * 3D layer is seen. `make3D`: also switch on 3D for the pictures and text it covers, so the camera has something to see.
 */
export function addCameraClip(moveId = "push3d", at?: number, duration?: number, make3D = true) {
  const s = st(); const move = findCameraMove(moveId) || findCameraMove("static")!;
  const start = at ?? s.playhead;
  const under = s.project.clips.filter((c) => (c.kind === "video" || c.kind === "image") && c.start <= start + 1e-3 && clipEnd(c) > start).sort((a, b) => clipEnd(a) - clipEnd(b))[0];
  const dur = duration ?? (under ? Math.max(0.5, clipEnd(under) - start) : 3);
  let tr = st().project.tracks.find((t) => t.name === "Camera" && t.kind === "video");
  if (!tr) {
    s.commit((p) => { const t = { id: uid("t_"), kind: "video" as const, name: "Camera", muted: false, hidden: false, locked: false }; p.tracks.splice(Math.max(0, p.tracks.findIndex((x) => x.kind === "video")), 0, t); });
    tr = st().project.tracks.find((t) => t.name === "Camera" && t.kind === "video")!;
  }
  // don't overlap another camera
  const busy = st().project.clips.filter((c) => c.trackId === tr!.id && c.start < start + dur && clipEnd(c) > start);
  const s0 = busy.length ? Math.max(...busy.map(clipEnd)) : start;
  const c = baseClip({ trackId: tr.id, kind: "camera", start: s0, duration: dur, label: `Camera · ${move.name}` });
  c.keyframes = cameraKeyframes(move, dur) as Clip["keyframes"];
  s.commit((p) => {
    p.clips.push(c);
    if (make3D) for (const x of p.clips) if ((x.kind === "video" || x.kind === "image" || x.kind === "text" || x.kind === "shape") && x.start < s0 + dur && clipEnd(x) > s0) x.threeD = true;
  });
  st().select([c.id]);
  return c;
}

export function addShapeClip(type: ShapeKind, at?: number, trackId?: string) {
  const s = st(); const p = s.project;
  const tTrack = trackId ? p.tracks.find((t) => t.id === trackId && t.kind === "text") : p.tracks.find((t) => t.kind === "text");
  let tid = tTrack?.id;
  if (!tid) { s.addTrack("text"); tid = st().project.tracks.find((t) => t.kind === "text")!.id; }
  const start = at ?? s.playhead;
  const busy = st().project.clips.filter((c) => c.trackId === tid && start < clipEnd(c) && start + 3 > c.start);
  const name = SHAPES.find((x) => x.id === type)?.name || "Shape";
  const c = baseClip({ trackId: tid!, kind: "shape", start: busy.length ? Math.max(...busy.map(clipEnd)) : start, duration: 3, label: name, shape: defaultShape(type) });
  s.addClips([c]); s.select([c.id]);
  return c;
}

export function applyTextPreset(clipId: string, presetId: string) {
  const preset = allTexts(usePacks.getState().packs).find((t) => t.id === presetId); if (!preset) return;
  st().commit((p) => { const c = p.clips.find((x) => x.id === clipId); if (c?.text) { c.text.style = structuredClone(preset.style); c.text.anim = { ...structuredClone(preset.anim), wordTimes: c.text.anim.wordTimes }; c.text.presetId = preset.id; attachTextExtras(c, preset); } });
}

/** A text style can bring animations and effects with it; switching styles swaps them out. */
function attachTextExtras(c: Clip, preset: { id: string; motions?: { name: string; anchor: any; duration: number; tracks: any }[]; effects?: { type: string; params?: Record<string, number> }[]; source?: string }) {
  c.motions = (c.motions || []).filter((m) => !m.presetId?.endsWith("#textstyle"));
  c.effects = c.effects.filter((e) => !e.uid.startsWith("e_ts"));
  for (const m of preset.motions || []) c.motions.push({ uid: uid("m_"), presetId: preset.id + "#textstyle", name: m.name, enabled: true, anchor: m.anchor, duration: m.duration, speed: 1, strength: 1, tracks: structuredClone(m.tracks), source: preset.source });
  for (const e of preset.effects || []) c.effects.push({ uid: uid("e_ts"), type: e.type, enabled: true, params: { ...defaultFx(e.type), ...(e.params || {}) } });
}

export function applyTransition(clipIds: string[], id: string) {
  const t = allTransitions(usePacks.getState().packs).find((x) => x.id === id); if (!t) return 0;
  let n = 0;
  st().commit((p) => {
    for (const cid of clipIds) {
      const c = p.clips.find((x) => x.id === cid); if (!c || c.kind === "audio") continue;
      c.transitionIn = { type: t.id, duration: t.id === "cut" ? 0 : Math.min(t.duration, c.duration * 0.9), params: {} }; n++;
    }
  });
  return n;
}

/** Put a transition where it's most likely wanted: the selected clips, else the cut nearest the playhead
 *  (else the clip under / nearest the playhead). Returns the clip it went on, or null when there are no clips. */
export function applyTransitionSmart(id: string): { clipId: string; atCut: boolean } | null {
  const s = st(); const p = s.project;
  const visual = (cid: string) => { const c = p.clips.find((x) => x.id === cid); return !!c && c.kind !== "audio"; };
  const sel = s.selection.filter(visual);
  if (sel.length) { applyTransition(sel, id); return { clipId: sel[0], atCut: true }; }
  const clips = p.clips.filter((c) => c.kind !== "audio" && c.kind !== "text");
  const pool = clips.length ? clips : p.clips.filter((c) => c.kind !== "audio");
  if (!pool.length) return null;
  const cuts = pool.filter((c) => p.clips.some((x) => x.trackId === c.trackId && x !== c && Math.abs(clipEnd(x) - c.start) < 0.02));
  const near = (list: Clip[]) => list.reduce((a, b) => Math.abs(b.start - s.playhead) < Math.abs(a.start - s.playhead) ? b : a);
  const target = cuts.length ? near(cuts) : (pool.find((c) => s.playhead >= c.start && s.playhead < clipEnd(c)) || near(pool));
  applyTransition([target.id], id); s.select([target.id]);
  return { clipId: target.id, atCut: cuts.length > 0 };
}

export function applyCombo(clipIds: string[], id: string) {
  const combo = allCombos(usePacks.getState().packs).find((x) => x.id === id); if (!combo) return;
  for (const cid of clipIds) for (const e of combo.effects) st().addEffect(cid, e.type, e.params);
}

/** Apply a library item to clips (or, for looks with nothing selected, the whole project). */
export function applyItem(item: DragItem, clipIds = st().selection, at?: number, trackId?: string) {
  const s = st();
  const visual = clipIds.filter((id) => { const c = s.project.clips.find((x) => x.id === id); return c && c.kind !== "audio"; });
  switch (item.kind) {
    case "media": {
      const m = s.project.media.find((x) => x.id === item.id); if (!m) return;
      if (m.status !== "ready") { s.notify(`${m.name} is still preparing…`); return; }
      addMediaToTimeline([m], at, trackId); return;
    }
    case "text": addTextClip(item.id, at, trackId); return;
    case "shape": addShapeClip(item.id as ShapeKind, at, trackId); return;
    case "overlay": addOverlayClip(item.id, at, trackId); return;
    case "adjust": addAdjustClip(item.id, at, trackId); return;
    case "transition": {
      if (!visual.length) { s.notify("Select a clip first — the transition plays into it"); return; }
      const n = applyTransition(visual, item.id); s.notify(`Transition added to ${n} clip${n === 1 ? "" : "s"}`, "ok"); return;
    }
    case "effect": {
      if (!visual.length) { s.notify("Select a clip to add the effect to"); return; }
      for (const id of visual) s.addEffect(id, item.id); s.notify("Effect added", "ok"); return;
    }
    case "combo": {
      if (!visual.length) { s.notify("Select a clip to add the combo to"); return; }
      applyCombo(visual, item.id); s.notify("Combo added", "ok"); return;
    }
    case "motion": {
      const targets = clipIds.filter((id) => { const c = s.project.clips.find((x) => x.id === id); return c && c.kind !== "audio"; });
      if (!targets.length) { s.notify("Select a clip (or text) to animate first"); return; }
      const m = allMotions(usePacks.getState().packs).find((x) => x.id === item.id); if (!m) return;
      applyMotion(targets, m); s.notify(`${m.name} added${targets.length > 1 ? ` to ${targets.length} clips` : ""}`, "ok"); return;
    }
    case "look": {
      const look = allLooks(usePacks.getState().packs).find((l) => l.id === item.id);
      const ref = item.id === "none" ? null : { id: item.id, amount: 1 };
      if (!visual.length) { s.setLook("project", ref); s.notify(`${look?.name || "Look"} applied to the whole video`, "ok"); }
      else { for (const id of visual) s.setLook(id, ref); s.notify(`${look?.name || "Look"} applied`, "ok"); }
      return;
    }
  }
}

/** Snap words of a text clip to the beats inside it. */
export function syncWordsToBeats(clipId: string, beats: number[]) {
  const s = st(); const c = s.project.clips.find((x) => x.id === clipId); if (!c?.text) return;
  const words = c.text.content.split(/\s+/).filter(Boolean).length;
  const inside = beats.filter((b) => b >= c.start - 0.01 && b < clipEnd(c) - 0.1).map((b) => +(b - c.start).toFixed(3));
  if (!inside.length) { s.notify("No beats under this text clip", "error"); return; }
  const times: number[] = [];
  for (let i = 0; i < words; i++) times.push(inside[Math.min(inside.length - 1, i)] + (i >= inside.length ? (i - inside.length + 1) * 0.12 : 0));
  s.updateText(clipId, { anim: { ...c.text.anim, wordTimes: times, in: c.text.anim.in.startsWith("word") || c.text.anim.in === "glitch" ? c.text.anim.in : "wordBuild" } });
  s.notify("Words now land on the beat", "ok");
}

export function setBeatSource(clipId: string | null) {
  st().commit((p) => { p.beatSourceClipId = clipId; });
}

export function hasAudioDecoded(mediaId?: string) { return !!mediaId && audioBuffers.has(mediaId); }
export { uid };

// ------------------------------------------------------------------ animations
export function applyMotion(clipIds: string[], m: MotionPreset) {
  st().commit((p) => {
    for (const id of clipIds) {
      const c = p.clips.find((x) => x.id === id); if (!c || c.kind === "audio") continue;
      const list = (c.motions ||= []);
      // re-applying the same animation replaces it instead of stacking
      for (let i = list.length - 1; i >= 0; i--) if (list[i].presetId === m.id || list[i].presetId === m.id + "#also") list.splice(i, 1);
      list.push({ uid: uid("m_"), presetId: m.id, name: m.name, enabled: true, anchor: m.anchor, duration: m.duration, speed: 1, strength: 1, tracks: structuredClone(m.tracks), source: m.source });
      for (const a of m.also || []) list.push({ uid: uid("m_"), presetId: m.id + "#also", name: a.name, enabled: true, anchor: a.anchor, duration: a.duration, speed: 1, strength: 1, tracks: structuredClone(a.tracks), source: m.source });
      for (const e of m.effects || []) c.effects.push({ uid: uid("e_"), type: e.type, enabled: true, params: { ...(defaultFx(e.type)), ...(e.params || {}) } });
      if (m.adjust && Object.keys(m.adjust).length) c.adjust = { ...c.adjust, ...structuredClone(m.adjust) };
    }
  });
}

// ------------------------------------------------------------------ Alight Motion
const AM_PACK = "alight-motion";
/** Convert Alight Motion files and add what they hold to the "Alight Motion imports" pack.
 *  Google fonts the text uses are downloaded first, so the text keeps its real font (offline → swapped as before). */
export async function installAlight(files: { name: string; from: string; text: string; error?: string }[]) {
  const s = st();
  if (!files.length) { s.notify("No Alight Motion presets found in that file", "error"); return { added: 0 }; }
  const fonts = await fetchAlightFonts(files.filter((f) => !f.error && f.text).map((f) => f.text));
  const packs = usePacks.getState().packs;
  const pack: Pack = structuredClone(packs.find((p) => p.id === AM_PACK)) || {
    format: "cutlyn-pack", version: 1, id: AM_PACK, name: "Alight Motion imports", author: "You", source: "alight",
    description: "Transitions, animations, filters and effects converted from Alight Motion presets.", transitions: [], motions: [], looks: [], combos: [], texts: [],
  };
  const put = <T extends { id: string }>(arr: T[] | undefined, items: T[]) => { const a = arr || []; for (const it of items) { const i = a.findIndex((x) => x.id === it.id); if (i >= 0) a[i] = it; else a.push(it); } return a; };
  const made: string[] = []; const seen = new Set<string>(); const missing = new Set<string>(); const notes: string[] = []; const failed: string[] = [];
  const items: ImportedItem[] = []; const fileNotes: string[] = [];
  for (const f of files) {
    if (f.error || !f.text) { failed.push(`${f.name}: not an Alight Motion preset`); continue; }
    try {
      const r = convertAlight(f.text, f.name);
      pack.transitions = put(pack.transitions, r.transitions); pack.motions = put(pack.motions, r.motions);
      pack.looks = put(pack.looks, r.looks); pack.combos = put(pack.combos, r.combos); pack.texts = put(pack.texts, r.texts); pack.sequences = put(pack.sequences, r.sequences);
      const add = (id: string, label: string, it: Omit<ImportedItem, "file">) => { if (!seen.has(id)) { seen.add(id); made.push(label); items.push({ ...it, file: f.name }); } };
      // text styles that are lines of a sequence are shown as part of that sequence
      const lineOf = new Map<string, string>(); for (const q of r.sequences) for (const it of q.items) lineOf.set(it.textId, q.id);
      for (const q of r.sequences) add(q.id, `text sequence “${q.name}” (${q.items.length} lines)`, { kind: "sequence", id: q.id, name: q.name, lines: q.items.length });
      for (const t of r.texts) add(t.id, `text style “${t.name}”`, { kind: "text", id: t.id, name: t.name, partOf: lineOf.get(t.id), sample: t.sample });
      for (const t of r.transitions) add(t.id, `transition “${t.name}”`, { kind: "transition", id: t.id, name: t.name });
      for (const m of r.motions) add(m.id, `animation “${m.name}”`, { kind: "motion", id: m.id, name: m.name, anchor: m.anchor });
      for (const l of r.looks) add(l.id, `look “${l.name}”`, { kind: "look", id: l.id, name: l.name });
      for (const c of r.combos) add(c.id, `effect combo “${c.name}”`, { kind: "combo", id: c.id, name: c.name });
      r.unsupported.forEach((u) => missing.add(u)); notes.push(...r.notes);
      fileNotes.push(...r.notes.map((n) => files.length > 1 ? `${f.name}: ${n}` : n));
    } catch (e: any) { failed.push(`${f.name}: ${e?.message || "couldn't be read"}`); }
  }
  if (made.length) usePacks.getState().install(pack);
  const last = [...(pack.texts || []), ...(pack.transitions || []), ...(pack.motions || []), ...(pack.looks || []), ...(pack.combos || [])];
  const report = { items, notes: [...new Set(fileNotes)], unsupported: [...missing], failed, files: files.map((f) => f.name) };
  if (s.screen === "editor" && (made.length || failed.length)) {
    // the Import summary explains what arrived, where it lives and how to use it
    openImportSummary(report);
    const top = items.find((i) => !i.partOf);
    if (top) s.set({ libraryTab: LIB_TAB[top.kind] });
  } else {
    const parts: string[] = [];
    const seqMade = made.find((m) => m.startsWith("text sequence"));
    if (seqMade) parts.push(`Added ${seqMade} — find it in the Text tab`);
    else if (made.length) parts.push(made.length === 1 ? `Added ${made[0]}` : `Added ${made.length} presets`);
    if (missing.size) parts.push(`skipped ${[...missing].slice(0, 3).join(", ")}${missing.size > 3 ? "…" : ""} (no Cutlyn match)`);
    if (!made.length && failed.length) parts.push(failed[0]);
    s.notify(parts.join(" · ") || "Nothing to import", made.length ? "ok" : "error");
  }
  return { added: made.length, made, missing: [...missing], notes, failed, total: last.length, fonts, items };
}

export async function importAlightAction() {
  const files = await window.cw.importAlight();
  if (files.length) return installAlight(files);
}

/** Export the selected clip's movement as an Alight Motion preset (.xml). */
export async function exportClipToAlight(clipId: string) {
  const s = st(); const p = s.project; const c = p.clips.find((x) => x.id === clipId); if (!c) return;
  const W = p.width, H = p.height; const B = timelineBeats(p);
  const xml = clipToAlightXml(c, p, (local) => {
    const fx = evalClip(c, c.start + local, W, H, B);
    return { x: fx.tx, y: fx.ty, scale: fx.scale, rotation: fx.rot, opacity: Math.max(0, Math.min(1, propAt(c, "opacity", local) * fx.alpha)) };
  });
  const f = await window.cw.exportAlight({ xml, name: (c.label || p.name) + " motion" });
  if (f) s.notify("Saved for Alight Motion", "ok");
}

const AM_RE = /\.(xml|alight|zip|amproj|amp|amz)$/i;
/** Route dropped files: Alight Motion presets get converted, font files are installed, everything else is media. Returns the media paths. */
export async function routeDroppedPaths(paths: string[]): Promise<string[]> {
  const am = paths.filter((p) => AM_RE.test(p)); const fonts = paths.filter((p) => FONT_FILE_RE.test(p));
  if (fonts.length) await importFontFiles(fonts);
  if (am.length) await installAlight(await window.cw.readAlightPaths(am));
  const cubes = paths.filter((p) => /\.cube$/i.test(p));
  if (cubes.length) {
    // a dropped LUT goes on the selected clips, or on the whole video
    const { importLuts } = await import("./ColorTools");
    const added = await importLuts(cubes);
    if (added[0] && st().screen === "editor") {
      const sel = st().selection; const l = added[0];
      st().commit((p) => { const targets = p.clips.filter((c) => sel.includes(c.id) && c.kind !== "audio"); if (targets.length) for (const c of targets) c.adjust.lut = { id: l.id, name: l.name, amount: 1 }; else p.adjust.lut = { id: l.id, name: l.name, amount: 1 }; });
      st().notify(`Applied the LUT “${l.name}” to ${sel.length ? "the selected clips" : "the whole video"}. Change it under Curves · HSL · LUT.`, "ok");
    }
  }
  return paths.filter((p) => !AM_RE.test(p) && !FONT_FILE_RE.test(p) && !/\.cube$/i.test(p));
}

/** Drop an imported text sequence onto the timeline at the playhead, keeping its timing. Lines that overlap go on extra text tracks. */
export function addTextSequence(seqId: string) {
  const s = st(); const packs = usePacks.getState().packs;
  const seq = packs.flatMap((p) => p.sequences || []).find((q) => q.id === seqId); if (!seq) return;
  const texts = allTexts(packs); const t0 = Math.min(...seq.items.map((i) => i.start)); const at = s.playhead;
  const added: string[] = [];
  s.commit((p) => {
    for (const it of [...seq.items].sort((a, b) => a.start - b.start)) {
      const preset = texts.find((t) => t.id === it.textId); if (!preset) continue;
      const start = at + it.start - t0, end = start + it.duration;
      const free = (tid: string) => !p.clips.some((c) => c.trackId === tid && start < clipEnd(c) - 1e-3 && end > c.start + 1e-3);
      let track = p.tracks.find((t) => t.kind === "text" && !t.locked && free(t.id));
      if (!track) {
        const n = p.tracks.filter((t) => t.kind === "text").length + 1;
        track = { id: uid("t_"), kind: "text", name: `Text ${n}`, muted: false, hidden: false, locked: false };
        const firstText = p.tracks.findIndex((t) => t.kind === "text"); p.tracks.splice(firstText < 0 ? 0 : firstText, 0, track);
      }
      const c = baseClip({ trackId: track.id, kind: "text", start, duration: it.duration, label: preset.name,
        text: { content: preset.sample, style: structuredClone(preset.style), anim: structuredClone(preset.anim), presetId: preset.id } });
      attachTextExtras(c, preset); p.clips.push(c); added.push(c.id);
    }
  });
  st().select(added); st().notify(`Added ${added.length} text lines from “${seq.name}” — select a line to change its words`, "ok");
}
