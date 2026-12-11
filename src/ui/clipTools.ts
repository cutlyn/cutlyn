// Clip-level helpers shared by the right-click menu, keyboard shortcuts and the AI assistant.
import { create } from "zustand";
import { useStore, uid, clipEnd, makeTrack, baseClip } from "../state/store";
import type { Clip, EffectInst, LookRef, MotionInst, TransitionInst, Adjust, Blend, Keyframe, Transform, TextData, ShapeData, MaskData } from "../types";

const st = () => useStore.getState();
const clone = <T,>(x: T): T => structuredClone(x);

// ------------------------------------------------------------------ copy / paste effects
/** Everything that makes a clip "look" a certain way, without its media, timing or content. */
export interface StyleCopy {
  from: string; kind: Clip["kind"]; label: string;
  effects: EffectInst[]; look: LookRef | null; adjust: Partial<Adjust>; blend: Blend;
  motions?: MotionInst[]; transitionIn: TransitionInst | null; keyframes: Partial<Record<keyof Transform, Keyframe[]>>;
  mask?: MaskData; masks?: MaskData[]; matte?: Clip["matte"]; fadeIn: number; fadeOut: number;
  textStyle?: TextData["style"]; textAnim?: TextData["anim"]; shape?: Omit<ShapeData, "x" | "y">;
}

export const useStyleClipboard = create<{ copy: StyleCopy | null }>(() => ({ copy: null }));

const nameOf = (c: Clip) => (c.kind === "text" ? `"${(c.text?.content || "text").replace(/\s+/g, " ").slice(0, 24)}"` : c.label || c.kind);

export function copyEffects(clipId?: string) {
  const id = clipId || st().selection[0]; const c = st().project.clips.find((x) => x.id === id);
  if (!c) { st().notify("Select a clip to copy its effects from"); return false; }
  const copy: StyleCopy = {
    from: c.id, kind: c.kind, label: nameOf(c),
    effects: clone(c.effects), look: clone(c.look), adjust: clone(c.adjust), blend: c.blend,
    motions: clone(c.motions), transitionIn: clone(c.transitionIn), keyframes: clone(c.keyframes), mask: clone(c.mask), masks: clone(c.masks), matte: clone(c.matte),
    fadeIn: c.fadeIn, fadeOut: c.fadeOut,
  };
  if (c.text) { const { x: _x, y: _y, ...style } = c.text.style as any; copy.textStyle = clone(style); copy.textAnim = clone({ ...c.text.anim, wordTimes: undefined }); }
  if (c.shape) { const { x: _x, y: _y, ...shape } = c.shape; copy.shape = clone(shape); }
  useStyleClipboard.setState({ copy });
  const n = c.effects.length + (c.look ? 1 : 0) + (c.motions?.length || 0) + (c.transitionIn ? 1 : 0) + Object.keys(c.adjust || {}).length;
  st().notify(`Copied effects from ${copy.label}${n ? "" : " (it has no effects yet)"}. Select clips and paste with ⌥⌘V.`, "ok");
  return true;
}

/** Paste the copied look onto clips. Text style only goes to text, shape style only to shapes. */
export function pasteEffects(clipIds?: string[]) {
  const copy = useStyleClipboard.getState().copy;
  if (!copy) { st().notify("Copy a clip's effects first (right-click a clip → Copy effects, or ⌥⌘C)"); return 0; }
  const ids = (clipIds && clipIds.length ? clipIds : st().selection).filter((id) => id !== copy.from);
  if (!ids.length) { st().notify("Select the clips to paste the effects onto"); return 0; }
  let n = 0;
  st().commit((p) => {
    for (const id of ids) {
      const c = p.clips.find((x) => x.id === id); if (!c) continue;
      if (c.kind !== "audio") {
        c.effects = copy.effects.map((e) => ({ ...clone(e), uid: uid("e_") }));
        c.look = clone(copy.look); c.adjust = clone(copy.adjust); c.blend = copy.blend;
        c.motions = copy.motions ? copy.motions.map((m) => ({ ...clone(m), uid: uid("mo_") })) : undefined;
        c.transitionIn = clone(copy.transitionIn); c.keyframes = clone(copy.keyframes); c.mask = clone(copy.mask); c.masks = clone(copy.masks); c.matte = clone(copy.matte);
      }
      c.fadeIn = Math.min(copy.fadeIn, c.duration / 2); c.fadeOut = Math.min(copy.fadeOut, c.duration / 2);
      if (c.text && copy.textStyle) c.text.style = { ...c.text.style, ...clone(copy.textStyle) };
      if (c.text && copy.textAnim) c.text.anim = { ...clone(copy.textAnim), wordTimes: c.text.anim.wordTimes };
      if (c.shape && copy.shape) c.shape = { ...c.shape, ...clone(copy.shape) };
      n++;
    }
  });
  if (n) st().notify(`Pasted effects onto ${n} clip${n === 1 ? "" : "s"}`, "ok");
  return n;
}

/** Strip effects, looks, motion and colour changes from clips. */
export function clearEffects(clipIds?: string[]) {
  const ids = clipIds && clipIds.length ? clipIds : st().selection; if (!ids.length) return;
  st().commit((p) => {
    for (const id of ids) {
      const c = p.clips.find((x) => x.id === id); if (!c) continue;
      c.effects = []; c.look = null; c.adjust = {}; c.blend = "normal"; c.motions = undefined; c.keyframes = {}; c.mask = undefined; c.masks = undefined; c.matte = undefined;
    }
  });
  st().notify("Removed effects", "ok");
}

// ------------------------------------------------------------------ speed, audio, labels
/** Change playback speed, keeping the same part of the source (the clip gets shorter or longer). */
export function setSpeed(clipIds: string[], speed: number) {
  const s = Math.max(0.1, Math.min(16, speed));
  st().commit((p) => {
    for (const id of clipIds) {
      const c = p.clips.find((x) => x.id === id); if (!c || c.kind === "text" || c.kind === "shape" || c.kind === "image") continue;
      const src = c.duration * c.speed; c.speed = s; c.duration = Math.max(0.05, src / s);
    }
  });
}

/** Move a video clip's sound onto its own audio clip (so it can be trimmed or faded on its own) and mute the video. */
export function detachAudio(clipId: string) {
  const s = st(); const c = s.project.clips.find((x) => x.id === clipId); const m = c && s.project.media.find((x) => x.id === c.mediaId);
  if (!c || c.kind !== "video" || !m?.hasAudio) { s.notify("This clip has no sound to detach"); return null; }
  let newId: string | null = null;
  s.commit((p) => {
    const v = p.clips.find((x) => x.id === clipId)!;
    const free = (tid: string) => !p.clips.some((x) => x.trackId === tid && x.start < clipEnd(v) - 1e-3 && clipEnd(x) > v.start + 1e-3);
    let tr = p.tracks.find((t) => t.kind === "audio" && t.name !== "Music" && free(t.id)) || p.tracks.find((t) => t.kind === "audio" && free(t.id));
    if (!tr) { tr = makeTrack("audio", `Audio ${p.tracks.filter((t) => t.kind === "audio").length + 1}`); p.tracks.push(tr); }
    const a: Clip = { ...clone(v), id: uid("c_"), kind: "audio", trackId: tr.id, effects: [], look: null, adjust: {}, motions: undefined, keyframes: {}, transitionIn: null, mask: undefined, muted: false, label: (v.label || m.name) + " (audio)" };
    v.muted = true; p.clips.push(a); newId = a.id;
  });
  s.notify("Sound detached onto its own audio clip", "ok");
  return newId;
}

export function toggleMute(clipIds: string[]) {
  const clips = st().project.clips.filter((c) => clipIds.includes(c.id)); const mute = clips.some((c) => !c.muted);
  st().commit((p) => { for (const c of p.clips) if (clipIds.includes(c.id)) c.muted = mute; });
}

export const LABEL_COLORS = [
  { id: "", name: "None" }, { id: "#ff5c7a", name: "Red" }, { id: "#ffb020", name: "Orange" }, { id: "#ffd54a", name: "Yellow" },
  { id: "#3ee58f", name: "Green" }, { id: "#2dd4ef", name: "Cyan" }, { id: "#8b7bff", name: "Purple" },
];
export function setColorLabel(clipIds: string[], color: string) {
  st().commit((p) => { for (const c of p.clips) if (clipIds.includes(c.id)) c.color = color || undefined; });
}

/** Close every empty gap on the tracks of the given clips (or all tracks), sliding clips left. */
export function closeGaps(trackIds?: string[]) {
  let moved = 0;
  st().commit((p) => {
    for (const t of p.tracks) {
      if (trackIds && !trackIds.includes(t.id)) continue; if (t.locked) continue;
      const cs = p.clips.filter((c) => c.trackId === t.id).sort((a, b) => a.start - b.start);
      let end = 0;
      for (const c of cs) { if (c.start > end + 1e-3) { c.start = end; moved++; } end = Math.max(end, clipEnd(c)); }
    }
  });
  st().notify(moved ? `Closed ${moved} gap${moved === 1 ? "" : "s"}` : "No gaps to close", moved ? "ok" : "info");
}

// ---------------------------------------------------------------- groups (like After Effects precomps / Alight groups)
const GROUPABLE = new Set<Clip["kind"]>(["video", "image", "text", "shape", "overlay", "adjust"]);
/** Can these clips be put into a group (some picture layers that aren't already in one)? */
export function canGroup(ids: string[]) {
  const p = useStore.getState().project;
  return p.clips.filter((c) => ids.includes(c.id) && GROUPABLE.has(c.kind) && !c.groupId).length >= 1;
}
/**
 * Put clips into a new group: a "Group" clip on its own track just above the highest of them, covering their time.
 * They keep their place on the timeline (still editable), but are drawn together into the group's picture, which can
 * then be moved, keyframed and given effects, masks and motion blur as one layer. Returns the group clip's id.
 */
export function groupClips(ids: string[], name = "Group"): string | null {
  const st = useStore.getState(); const p = st.project;
  const members = p.clips.filter((c) => ids.includes(c.id) && GROUPABLE.has(c.kind) && !c.groupId);
  if (!members.length) return null;
  const idx = (tid: string) => p.tracks.findIndex((t) => t.id === tid);
  const onText = members.some((c) => p.tracks[idx(c.trackId)]?.kind === "text");
  const kind = onText ? "text" : "video";
  // tracks[0] draws on top: the group's track goes just above the highest member track of its kind
  const top = Math.min(...members.filter((c) => p.tracks[idx(c.trackId)]?.kind === kind).map((c) => idx(c.trackId)));
  const start = Math.min(...members.map((c) => c.start)), end = Math.max(...members.map(clipEnd));
  const track = makeTrack(kind, name);
  const g = baseClip({ trackId: track.id, kind: "group", start, duration: end - start, label: name });
  st.commit((P) => {
    P.tracks.splice(Math.max(0, top), 0, track);
    P.clips.push(g);
    for (const c of P.clips) if (members.some((m) => m.id === c.id)) c.groupId = g.id;
  });
  st.select([g.id]);
  return g.id;
}
/** Take a group apart: its layers draw on their own again; the group clip (and its track, if left empty) goes. */
export function ungroup(groupId: string) {
  const st = useStore.getState(); const g = st.project.clips.find((c) => c.id === groupId && c.kind === "group"); if (!g) return;
  const members = st.project.clips.filter((c) => c.groupId === groupId).map((c) => c.id);
  st.commit((P) => {
    for (const c of P.clips) if (c.groupId === groupId) delete c.groupId;
    P.clips = P.clips.filter((c) => c.id !== groupId);
    if (!P.clips.some((c) => c.trackId === g.trackId)) P.tracks = P.tracks.filter((t) => t.id !== g.trackId);
  });
  st.select(members);
}
/** The layers inside a group. */
export const groupMembers = (p: { clips: Clip[] }, groupId: string) => p.clips.filter((c) => c.groupId === groupId);
/** `ids` plus the layers inside any groups among them (so moving a group in time moves what's in it). */
export function withGroupMembers(p: { clips: Clip[] }, ids: string[]) {
  const out = new Set(ids);
  for (const c of p.clips) if (c.groupId && ids.includes(c.groupId)) out.add(c.id);
  return [...out];
}
