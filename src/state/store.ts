import { create } from "zustand";
import { isLowMem } from "../engine/lowmem";
import type { Clip, Media, Project, Track, TrackKind, TransitionInst, LookRef, EffectInst, TextData } from "../types";
import { defaultParams } from "../presets/effects";
import { splitTiming } from "../engine/time";
import { splitKeys } from "../engine/keys";
import { repairProject } from "./repair";

export const uid = (p = "") => p + Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-3);
export const clipEnd = (c: Clip) => c.start + c.duration;

/** Whether a track is switched off: hidden / muted, or another track of its group (pictures or sound) is soloed. */
export function trackOff(p: Project, t: Track | undefined): boolean {
  if (!t) return true;
  const audio = t.kind === "audio";
  if (audio ? t.muted : t.hidden) return true;
  return !t.solo && p.tracks.some((x) => x.solo && (x.kind === "audio") === audio);
}
export function makeTrack(kind: TrackKind, name: string): Track { return { id: uid("t_"), kind, name, muted: false, hidden: false, locked: false }; }

export function newProject(): Project {
  return {
    version: 1, id: uid("p_"), createdAt: Date.now(), name: "Untitled Edit", width: 1080, height: 1920, fps: 30, background: "#000000",
    tracks: [makeTrack("text", "Text"), makeTrack("video", "Overlay"), makeTrack("video", "Main"), makeTrack("audio", "Music"), makeTrack("audio", "Voice & SFX")],
    clips: [], media: [], look: null, adjust: {}, beatSourceClipId: null, markers: [],
  };
}

export function baseClip(partial: Partial<Clip> & Pick<Clip, "trackId" | "kind" | "start" | "duration">): Clip {
  return {
    id: uid("c_"), in: 0, speed: 1, ramp: "none", volume: 1, muted: false, fadeIn: 0, fadeOut: 0,
    fit: "fill", focusX: 0.5, focusY: 0.5, transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }, keyframes: {},
    blend: "normal", look: null, adjust: {}, effects: [], transitionIn: null, ...partial,
  } as Clip;
}

export const projectDuration = (p: Project) => p.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0);

type Tool = "select" | "razor";
interface State {
  project: Project; filePath: string | null; dirty: boolean;
  past: Project[]; future: Project[]; gesture: Project | null;
  selection: string[]; playhead: number; playing: boolean;
  zoom: number; tool: Tool; snap: boolean; showBeats: boolean; previewScale: number; advanced: boolean;
  libraryTab: string; toast: { id: number; text: string; kind: "info" | "error" | "ok" } | null;
  exportOpen: boolean; beatSyncOpen: boolean; versionsOpen: boolean; assistantOpen: boolean; safeArea: boolean;
  screen: "home" | "editor"; saveState: "saved" | "saving" | "unsaved";

  set: (p: Partial<State>) => void;
  commit: (fn: (p: Project) => void) => void;
  beginGesture: () => void; live: (fn: (p: Project) => void) => void; endGesture: () => void;
  undo: () => void; redo: () => void;
  load: (p: Project, filePath?: string | null) => void;

  updateMedia: (id: string, patch: Partial<Media>) => void;
  addClips: (clips: Clip[]) => void;
  updateClip: (id: string, patch: Partial<Clip>) => void;
  deleteSelection: (ripple?: boolean) => void;
  splitAt: (t: number, ids?: string[]) => void;
  duplicateSelection: () => void;
  setTransition: (clipId: string, t: TransitionInst | null) => void;
  addEffect: (clipId: string, type: string, params?: Record<string, number>) => void;
  updateEffect: (clipId: string, uid: string, patch: Partial<EffectInst>) => void;
  removeEffect: (clipId: string, uid: string) => void;
  setLook: (target: string | "project", look: LookRef | null) => void;
  addTrack: (kind: TrackKind) => void;
  /** move a track one place up (-1) or down (+1) in the layer list */
  moveTrack: (id: string, dir: -1 | 1) => void;
  /** delete a track and its clips */
  removeTrack: (id: string) => void;
  /** a copy of a track and its clips, placed just above it */
  duplicateTrack: (id: string) => void;
  updateTrack: (id: string, patch: Partial<Track>) => void;
  select: (ids: string[], additive?: boolean) => void;
  notify: (text: string, kind?: "info" | "error" | "ok") => void;
  updateText: (clipId: string, patch: Partial<TextData>) => void;
}

const clone = <T,>(x: T): T => structuredClone(x);
/** After any edit: links to clips that were removed (parent, beat source) are dropped, so nothing points at a missing clip. */
function tidyLinks(p: Project) {
  if (!p.clips.some((c) => c.parent || c.groupId) && !p.beatSourceClipId) return;
  const ids = new Set(p.clips.map((c) => c.id));
  for (const c of p.clips) if (c.parent && !ids.has(c.parent)) delete c.parent;
  // a deleted group lets its layers go back to drawing on their own
  for (const c of p.clips) if (c.groupId && !p.clips.some((g) => g.id === c.groupId && g.kind === "group")) delete c.groupId;
  if (p.beatSourceClipId && !ids.has(p.beatSourceClipId)) p.beatSourceClipId = null;
}

export const useStore = create<State>((set, get) => ({
  project: newProject(), filePath: null, dirty: false,
  past: [], future: [], gesture: null,
  selection: [], playhead: 0, playing: false,
  zoom: 90, tool: "select", snap: true, showBeats: true, previewScale: isLowMem() ? 0.5 : 1, advanced: false,
  libraryTab: "media", toast: null, exportOpen: false, beatSyncOpen: false, versionsOpen: false, assistantOpen: false, safeArea: false,
  screen: "home", saveState: "saved",

  set: (p) => set(p as any),
  commit: (fn) => {
    const prev = get().project; const next = clone(prev); fn(next); tidyLinks(next);
    set({ project: next, past: [...get().past.slice(-120), prev], future: [], dirty: true });
  },
  beginGesture: () => set({ gesture: get().project }),
  live: (fn) => { const next = clone(get().project); fn(next); set({ project: next }); },
  endGesture: () => {
    const g = get().gesture; if (!g) return;
    if (g !== get().project) set({ past: [...get().past.slice(-120), g], future: [], dirty: true });
    set({ gesture: null });
  },
  undo: () => {
    const { past, project, future } = get(); if (!past.length) return;
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future], dirty: true });
  },
  redo: () => {
    const { past, project, future } = get(); if (!future.length) return;
    set({ project: future[0], future: future.slice(1), past: [...past, project], dirty: true });
  },
  load: (p0, filePath = null) => { const { project: p, fixes } = repairProject(structuredClone(p0)); if (fixes.length) setTimeout(() => get().notify(`This project had some damage, now repaired (${fixes.slice(0, 3).join(", ")}${fixes.length > 3 ? "…" : ""}).`), 300); set({ project: { ...p, id: p.id || uid("p_") }, filePath, saveState: "saved", past: [], future: [], selection: [], playhead: 0, dirty: false, playing: false }); },

  updateMedia: (id, patch) => {
    const p = get().project; const media = p.media.map((m) => (m.id === id ? { ...m, ...patch } : m));
    set({ project: { ...p, media } });
  },
  addClips: (clips) => get().commit((p) => { p.clips.push(...clips); }),
  updateClip: (id, patch) => get().commit((p) => { const c = p.clips.find((x) => x.id === id); if (c) Object.assign(c, clone(patch)); }),
  deleteSelection: (ripple = false) => {
    const ids = new Set(get().selection); if (!ids.size) return;
    get().commit((p) => {
      const removed = p.clips.filter((c) => ids.has(c.id));
      p.clips = p.clips.filter((c) => !ids.has(c.id));
      if (ripple) for (const r of removed) for (const c of p.clips)
        if (c.trackId === r.trackId && c.start >= clipEnd(r) - 1e-6) c.start -= r.duration;
      if (p.beatSourceClipId && ids.has(p.beatSourceClipId)) p.beatSourceClipId = null;
    });
    set({ selection: [] });
  },
  splitAt: (t, ids) => {
    const st = get();
    const targets = (ids && ids.length ? ids : st.selection.length ? st.selection : st.project.clips.map((c) => c.id));
    const newSel: string[] = [];
    st.commit((p) => {
      for (const id of targets) {
        const c = p.clips.find((x) => x.id === id);
        if (!c || c.kind === "group" || t <= c.start + 1 / 60 || t >= clipEnd(c) - 1 / 60) continue;
        const local = t - c.start;
        const tm = splitTiming(c, local); // speed curves carry on across the cut
        const right: Clip = { ...clone(c), id: uid("c_"), start: t, duration: c.duration - local, in: c.in + local * c.speed, transitionIn: null, ...tm.right };
        Object.assign(c, tm.left);
        splitKeys(c, right, local); // animations carry on across the cut
        if (c.text && right.text) right.text.anim = { ...right.text.anim, wordTimes: undefined };
        c.duration = local; c.fadeOut = 0; right.fadeIn = 0;
        p.clips.push(right); newSel.push(right.id);
      }
    });
    if (newSel.length) set({ selection: newSel });
  },
  duplicateSelection: () => {
    const sel = get().selection; const ids: string[] = [];
    get().commit((p) => {
      for (const id of sel) {
        const c = p.clips.find((x) => x.id === id); if (!c) continue;
        const d = { ...clone(c), id: uid("c_") };
        const trackEnd = p.clips.filter((x) => x.trackId === c.trackId).reduce((m, x) => Math.max(m, clipEnd(x)), 0);
        d.start = trackEnd; p.clips.push(d); ids.push(d.id);
      }
    });
    set({ selection: ids });
  },
  setTransition: (clipId, t) => get().commit((p) => { const c = p.clips.find((x) => x.id === clipId); if (c) c.transitionIn = t; }),
  addEffect: (clipId, type, params) => get().commit((p) => {
    const c = p.clips.find((x) => x.id === clipId); if (!c) return;
    c.effects.push({ uid: uid("e_"), type, enabled: true, params: { ...defaultParams(type), ...(params || {}) } });
  }),
  updateEffect: (clipId, euid, patch) => get().commit((p) => {
    const e = p.clips.find((x) => x.id === clipId)?.effects.find((x) => x.uid === euid);
    if (e) { if (patch.params) e.params = { ...e.params, ...patch.params }; if (patch.enabled !== undefined) e.enabled = patch.enabled; }
  }),
  removeEffect: (clipId, euid) => get().commit((p) => { const c = p.clips.find((x) => x.id === clipId); if (c) c.effects = c.effects.filter((e) => e.uid !== euid); }),
  setLook: (target, look) => get().commit((p) => {
    if (target === "project") p.look = look; else { const c = p.clips.find((x) => x.id === target); if (c) c.look = look; }
  }),
  addTrack: (kind) => get().commit((p) => {
    const n = p.tracks.filter((t) => t.kind === kind).length + 1;
    const t = makeTrack(kind, kind === "video" ? `Video ${n}` : kind === "audio" ? `Audio ${n}` : `Text ${n}`);
    const idx = kind === "text" ? 0 : kind === "video" ? p.tracks.findIndex((x) => x.kind === "video") : p.tracks.length;
    p.tracks.splice(idx < 0 ? p.tracks.length : idx, 0, t);
  }),
  updateTrack: (id, patch) => get().commit((p) => { const t = p.tracks.find((x) => x.id === id); if (t) Object.assign(t, patch); }),
  moveTrack: (id, dir) => get().commit((p) => {
    const i = p.tracks.findIndex((x) => x.id === id), j = i + dir;
    if (i < 0 || j < 0 || j >= p.tracks.length) return;
    [p.tracks[i], p.tracks[j]] = [p.tracks[j], p.tracks[i]];
  }),
  removeTrack: (id) => {
    get().commit((p) => {
      const gone = new Set(p.clips.filter((c) => c.trackId === id).map((c) => c.id));
      p.clips = p.clips.filter((c) => !gone.has(c.id));
      for (const c of p.clips) {
        if (c.matte?.trackId === id) delete c.matte;
        if (c.follow && gone.has(c.follow.clipId)) delete c.follow;
        if (c.parent && gone.has(c.parent)) delete c.parent;
      }
      if (p.beatSourceClipId && gone.has(p.beatSourceClipId)) p.beatSourceClipId = null;
      p.tracks = p.tracks.filter((t) => t.id !== id);
    });
    set({ selection: get().selection.filter((s) => get().project.clips.some((c) => c.id === s)) });
  },
  duplicateTrack: (id) => get().commit((p) => {
    const i = p.tracks.findIndex((x) => x.id === id); if (i < 0) return;
    const t = p.tracks[i]; const nt = { ...clone(t), id: uid("t_"), name: `${t.name} copy`, solo: false };
    p.tracks.splice(i, 0, nt);
    const ids = new Map<string, string>();
    const copies = p.clips.filter((c) => c.trackId === id).map((c) => { const n = clone(c); n.id = uid("c_"); n.trackId = nt.id; ids.set(c.id, n.id); return n; });
    // links between clips on the copied track point at the copies
    for (const n of copies) { if (n.parent && ids.has(n.parent)) n.parent = ids.get(n.parent); if (n.follow && ids.has(n.follow.clipId)) n.follow = { ...n.follow, clipId: ids.get(n.follow.clipId)! }; }
    p.clips.push(...copies);
  }),
  select: (ids, additive = false) => set({ selection: additive ? Array.from(new Set([...get().selection, ...ids])) : ids }),
  notify: (text, kind = "info") => { const id = Date.now(); set({ toast: { id, text, kind } }); setTimeout(() => { if (get().toast?.id === id) set({ toast: null }); }, 3600); },
  updateText: (clipId, patch) => get().commit((p) => {
    const c = p.clips.find((x) => x.id === clipId); if (!c || !c.text) return;
    c.text = { ...c.text, ...clone(patch), style: { ...c.text.style, ...(patch.style || {}) }, anim: { ...c.text.anim, ...(patch.anim || {}) } };
  }),
}));

export const getProject = () => useStore.getState().project;
export const mediaById = (p: Project, id?: string) => p.media.find((m) => m.id === id);
