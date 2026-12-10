import { create } from "zustand";
import { TRANSITIONS, T_SHADER, type TransitionPreset } from "../presets/transitions";
import { LOOKS, type LookPreset } from "../presets/looks";
import { TEXT_PRESETS, type TextPreset } from "../presets/text";
import { COMBOS, EFFECTS, type EffectCombo } from "../presets/effects";
import type { Adjust, MotionAnchor, MotionTracks } from "../types";
import { CHANNELS, sortTracks } from "../engine/motion";

/** A reusable animation: keyframed curves plus (optionally) the effects and color settings that came with it. */
export interface MotionPreset {
  id: string; name: string; hint?: string; anchor: MotionAnchor; duration: number; tracks: MotionTracks;
  effects?: { type: string; params?: Record<string, number> }[]; adjust?: Partial<Adjust>; source?: string; tags?: string;
  /** Extra curves applied together with this one (e.g. a looping shake that came with an entry animation). */
  also?: { name: string; anchor: MotionAnchor; duration: number; tracks: MotionTracks }[];
}

export interface Pack {
  format: "cutlyn-pack"; version: 1; id: string; name: string; author?: string; description?: string;
  transitions?: TransitionPreset[]; looks?: LookPreset[]; texts?: TextPreset[]; combos?: EffectCombo[]; motions?: MotionPreset[]; sequences?: TextSequence[]; source?: string;
}
/** Text styles placed in time (an imported lyric/title sequence), added to the timeline in one go. */
export interface TextSequence { id: string; name: string; items: { textId: string; start: number; duration: number }[] }

const KEY = "cutwave.packs.v1";
const load = (): Pack[] => {
  try {
    const list: Pack[] = JSON.parse(localStorage.getItem(KEY) || "[]");
    // installed copies of the built-in packs pick up renamed items (ids stay the same, so projects still match)
    for (const p of list) {
      const s = STARTER_PACKS.find((x) => x.id === p.id); if (!s) continue;
      for (const k of ["transitions", "looks", "texts", "combos", "motions"] as const) {
        const src = (s as any)[k] as { id: string; name: string; sample?: string }[] | undefined; const dst = (p as any)[k] as typeof src;
        if (src && dst) for (const it of dst) { const n = src.find((x) => x.id === it.id); if (n) { it.name = n.name; if (n.sample !== undefined) it.sample = n.sample; } }
      }
    }
    return list;
  } catch { return []; }
};

interface PackState {
  packs: Pack[];
  install: (p: Pack) => void;
  remove: (id: string) => void;
}
export const usePacks = create<PackState>((set, get) => ({
  packs: load(),
  install: (p) => {
    const packs = [...get().packs.filter((x) => x.id !== p.id), p];
    localStorage.setItem(KEY, JSON.stringify(packs)); set({ packs });
  },
  remove: (id) => { const packs = get().packs.filter((x) => x.id !== id); localStorage.setItem(KEY, JSON.stringify(packs)); set({ packs }); },
}));

const shaderIds = new Set(Object.values(T_SHADER) as number[]);
const effectTypes = new Set(EFFECTS.map((e) => e.type));

/** Validate + namespace an imported pack. Throws a friendly error if it isn't a Cutlyn pack. */
export function parsePack(text: string): Pack {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error("That file isn't valid JSON."); }
  if (j.format !== "cutlyn-pack" && j.format !== "cutwave-pack") throw new Error("That file isn't a Cutlyn preset pack.");
  const id = String(j.id || j.name || "pack").toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const ns = (x: string) => `${id}:${x}`;
  return {
    format: "cutlyn-pack", version: 1, id, name: String(j.name || "Untitled pack"), author: j.author, description: j.description,
    transitions: (j.transitions || []).filter((t: any) => shaderIds.has(t.shader)).map((t: any) => ({ category: "Stylized", params: {}, hint: "", duration: 0.4, ...t, id: ns(t.id),
      motionOut: t.motionOut?.tracks ? { duration: num(t.motionOut.duration, 0.3), tracks: cleanTracks(t.motionOut.tracks) } : undefined,
      motionIn: t.motionIn?.tracks ? { duration: num(t.motionIn.duration, 0.3), tracks: cleanTracks(t.motionIn.tracks) } : undefined })),
    looks: (j.looks || []).map((l: any) => ({ swatch: ["#333", "#999"], adjust: {}, ...l, id: ns(l.id) })),
    texts: (j.texts || []).filter((t: any) => t.style && t.anim).map((t: any) => ({ sample: t.name, ...t, id: ns(t.id),
      motions: Array.isArray(t.motions) ? t.motions.slice(0, 8).map((m: any) => ({ name: String(m.name || "Animation"), anchor: (["in", "out", "fit", "loop"].includes(m.anchor) ? m.anchor : "in"), duration: Math.max(0.02, num(m.duration, 0.5)), tracks: cleanTracks(m.tracks) })) : undefined,
      effects: Array.isArray(t.effects) ? t.effects.filter((e: any) => effectTypes.has(e?.type)) : undefined })),
    combos: (j.combos || []).map((c: any) => ({ hint: "", ...c, id: ns(c.id), effects: (c.effects || []).filter((e: any) => effectTypes.has(e.type)) })),
    sequences: (j.sequences || []).filter((q: any) => Array.isArray(q?.items)).map((q: any) => ({ id: ns(String(q.id)), name: String(q.name || "Text sequence"),
      items: q.items.slice(0, 200).filter((it: any) => Number.isFinite(it?.start) && Number.isFinite(it?.duration)).map((it: any) => ({ textId: ns(String(it.textId)), start: it.start, duration: Math.max(0.05, it.duration) })) })),
    motions: (j.motions || []).filter((m: any) => m && m.tracks && typeof m.tracks === "object").map((m: any) => cleanMotion({ ...m, id: ns(m.id) })),
  };
}

const num = (v: any, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
/** Keep only well-formed curves (a pack is a file from someone else). */
export function cleanTracks(t: any): MotionTracks {
  const out: any = {};
  for (const ch of CHANNELS) {
    const k = t?.[ch]; if (!Array.isArray(k)) continue;
    const keys = k.slice(0, 5000).filter((x: any) => x && Number.isFinite(x.t) && Number.isFinite(x.v)).map((x: any) => ({ t: x.t, v: x.v, ...(typeof x.e === "string" ? { e: x.e.slice(0, 80) } : {}) }));
    if (keys.length) out[ch] = keys;
  }
  return sortTracks(out);
}
function cleanMotion(m: any): MotionPreset {
  return {
    id: String(m.id), name: String(m.name || "Animation"), hint: m.hint ? String(m.hint) : "", anchor: (["in", "out", "fit", "loop"].includes(m.anchor) ? m.anchor : "in"),
    duration: Math.max(0.02, num(m.duration, 1)), tracks: cleanTracks(m.tracks), source: m.source, tags: m.tags,
    effects: (m.effects || []).filter((e: any) => effectTypes.has(e?.type)), adjust: m.adjust && typeof m.adjust === "object" ? m.adjust : undefined,
    also: Array.isArray(m.also) ? m.also.slice(0, 8).map((a: any) => ({ name: String(a.name || "Extra"), anchor: (["in", "out", "fit", "loop"].includes(a.anchor) ? a.anchor : "loop"), duration: Math.max(0.02, num(a.duration, 1)), tracks: cleanTracks(a.tracks) })) : undefined,
  };
}

export const allTransitions = (packs: Pack[]) => [...TRANSITIONS, ...packs.flatMap((p) => p.transitions || [])];
export const allLooks = (packs: Pack[]) => [...LOOKS, ...packs.flatMap((p) => p.looks || [])];
export const allTexts = (packs: Pack[]) => [...TEXT_PRESETS, ...packs.flatMap((p) => p.texts || [])];
export const allCombos = (packs: Pack[]) => [...COMBOS, ...packs.flatMap((p) => p.combos || [])];
export const allMotions = (packs: Pack[]) => [...BUILTIN_MOTIONS, ...packs.flatMap((p) => p.motions || [])];
export const extraLooks = () => usePacks.getState().packs.flatMap((p) => p.looks || []);
export const findTransition = (id: string) => allTransitions(usePacks.getState().packs).find((t) => t.id === id);

// ---- Built-in animations (also show what the curves look like)
const E = "cubicBezier 0.2 0 0 1", EI = "cubicBezier 0.6 0 1 1";
export const BUILTIN_MOTIONS: MotionPreset[] = [
  { id: "zoomInEntry", name: "Zoom In Entry", hint: "Punches in from small with motion blur", anchor: "in", duration: 0.45,
    tracks: { scale: [{ t: 0, v: 0.6, e: E }, { t: 0.45, v: 1 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.15, v: 1 }], mblur: [{ t: 0, v: 1.4 }] } },
  { id: "spinEntry", name: "Spin In", hint: "Rotates and scales into place", anchor: "in", duration: 0.5,
    tracks: { rotation: [{ t: 0, v: -90, e: E }, { t: 0.5, v: 0 }], scale: [{ t: 0, v: 1.6, e: E }, { t: 0.5, v: 1 }], blur: [{ t: 0, v: 0.5, e: E }, { t: 0.3, v: 0 }], mblur: [{ t: 0, v: 1.5 }] } },
  { id: "slideUpEntry", name: "Slide Up", hint: "Slides up from below and settles", anchor: "in", duration: 0.4,
    tracks: { y: [{ t: 0, v: 0.6, e: E }, { t: 0.4, v: 0 }], mblur: [{ t: 0, v: 1.2 }] } },
  { id: "zoomOutExit", name: "Zoom Exit", hint: "Rushes into the lens at the end", anchor: "out", duration: 0.35,
    tracks: { scale: [{ t: 0, v: 1, e: EI }, { t: 0.35, v: 2.4 }], blur: [{ t: 0.15, v: 0, e: EI }, { t: 0.35, v: 0.6 }], mblur: [{ t: 0, v: 1.4 }] } },
  { id: "flashExit", name: "Flash Out", hint: "Blows out to white at the end", anchor: "out", duration: 0.3,
    tracks: { exposure: [{ t: 0, v: 0, e: EI }, { t: 0.3, v: 1.6 }], bloom: [{ t: 0, v: 0, e: EI }, { t: 0.3, v: 1.2 }] } },
  // 3D: these turn the clip (or text, around its words) in perspective
  { id: "flipIn3d", name: "3D Flip In", hint: "Flips up into place in 3D", anchor: "in", duration: 0.55,
    tracks: { rotX: [{ t: 0, v: -95, e: E }, { t: 0.55, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.12, v: 1 }], mblur: [{ t: 0, v: 1.3 }] } },
  { id: "swingIn3d", name: "3D Swing In", hint: "Swings in from the side like a door", anchor: "in", duration: 0.6,
    tracks: { rotY: [{ t: 0, v: 75, e: E }, { t: 0.6, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.15, v: 1 }], mblur: [{ t: 0, v: 1.2 }] } },
  { id: "depthIn3d", name: "3D Fly In", hint: "Flies in from far away, tilting flat", anchor: "in", duration: 0.6,
    tracks: { z: [{ t: 0, v: 4, e: E }, { t: 0.6, v: 0 }], rotX: [{ t: 0, v: 40, e: E }, { t: 0.6, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.2, v: 1 }], mblur: [{ t: 0, v: 1.4 }] } },
  { id: "spinIn3d", name: "3D Spin In", hint: "Spins round once in 3D as it lands", anchor: "in", duration: 0.7,
    tracks: { rotY: [{ t: 0, v: -360, e: E }, { t: 0.7, v: 0 }], scale: [{ t: 0, v: 0.6, e: E }, { t: 0.7, v: 1 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.12, v: 1 }], mblur: [{ t: 0, v: 1.6 }] } },
  { id: "tumbleOut3d", name: "3D Tumble Out", hint: "Tumbles away into the distance at the end", anchor: "out", duration: 0.5,
    tracks: { rotX: [{ t: 0, v: 0, e: EI }, { t: 0.5, v: -70 }], rotY: [{ t: 0, v: 0, e: EI }, { t: 0.5, v: 35 }], z: [{ t: 0, v: 0, e: EI }, { t: 0.5, v: 2.5 }], opacity: [{ t: 0.3, v: 1, e: EI }, { t: 0.5, v: 0 }], mblur: [{ t: 0, v: 1.5 }] } },
  { id: "flipOut3d", name: "3D Flip Out", hint: "Flips away at the end", anchor: "out", duration: 0.45,
    tracks: { rotY: [{ t: 0, v: 0, e: EI }, { t: 0.45, v: 90 }], mblur: [{ t: 0, v: 1.3 }] } },
  { id: "sway3d", name: "3D Sway", hint: "Slowly turns side to side in 3D the whole clip", anchor: "loop", duration: 4,
    tracks: { rotY: [{ t: 0, v: -10, e: "ease" }, { t: 2, v: 10, e: "ease" }, { t: 4, v: -10 }], rotX: [{ t: 0, v: 3, e: "ease" }, { t: 2, v: -3, e: "ease" }, { t: 4, v: 3 }] } },
  // 3D with a hinge: pivotX/pivotY move the point it turns on to an edge, pivotZ puts it behind (a cube's centre)
  { id: "doorIn3d", name: "3D Door In", hint: "Swings shut on its left edge like a door", anchor: "in", duration: 0.6,
    tracks: { pivotX: [{ t: 0, v: -0.5 }], rotY: [{ t: 0, v: 88, e: "back 0.9" }, { t: 0.6, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.1, v: 1 }], mblur: [{ t: 0, v: 1.2 }] } },
  { id: "doorOut3d", name: "3D Door Out", hint: "Swings open on its left edge at the end", anchor: "out", duration: 0.5,
    tracks: { pivotX: [{ t: 0, v: -0.5 }], rotY: [{ t: 0, v: 0, e: EI }, { t: 0.5, v: 88 }], opacity: [{ t: 0.4, v: 1, e: EI }, { t: 0.5, v: 0 }], mblur: [{ t: 0, v: 1.2 }] } },
  { id: "cubeIn3d", name: "3D Cube In", hint: "Turns in like the side of a cube", anchor: "in", duration: 0.55,
    tracks: { pivotZ: [{ t: 0, v: 0.5 }], rotY: [{ t: 0, v: -90, e: E }, { t: 0.55, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.08, v: 1 }], mblur: [{ t: 0, v: 1.4 }] } },
  { id: "cubeOut3d", name: "3D Cube Out", hint: "Turns away like the side of a cube at the end", anchor: "out", duration: 0.5,
    tracks: { pivotZ: [{ t: 0, v: 0.5 }], rotY: [{ t: 0, v: 0, e: EI }, { t: 0.5, v: 90 }], opacity: [{ t: 0.42, v: 1, e: EI }, { t: 0.5, v: 0 }], mblur: [{ t: 0, v: 1.4 }] } },
  { id: "flapIn3d", name: "3D Flap Down", hint: "Hinged at the top, falls down into place with a bounce", anchor: "in", duration: 0.7,
    tracks: { pivotY: [{ t: 0, v: -0.5 }], rotX: [{ t: 0, v: -100, e: "bounce" }, { t: 0.7, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.1, v: 1 }], mblur: [{ t: 0, v: 1 }] } },
  { id: "zoomThroughIn3d", name: "3D Zoom Through", hint: "Flies in from behind the camera and lands", anchor: "in", duration: 0.5,
    tracks: { z: [{ t: 0, v: -0.85, e: E }, { t: 0.5, v: 0 }], blur: [{ t: 0, v: 0.6, e: E }, { t: 0.3, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.12, v: 1 }], mblur: [{ t: 0, v: 1.6 }] } },
  { id: "rollIn3d", name: "3D Roll In", hint: "Rolls over once toward you as it arrives", anchor: "in", duration: 0.75,
    tracks: { rotX: [{ t: 0, v: 360, e: E }, { t: 0.75, v: 0 }], z: [{ t: 0, v: 1.5, e: E }, { t: 0.75, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.15, v: 1 }], mblur: [{ t: 0, v: 1.6 }] } },
  { id: "orbitIn3d", name: "3D Orbit In", hint: "Comes round on a wide orbit and faces you", anchor: "in", duration: 0.7,
    tracks: { pivotZ: [{ t: 0, v: 0.9 }], rotY: [{ t: 0, v: 70, e: E }, { t: 0.7, v: 0 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.15, v: 1 }], mblur: [{ t: 0, v: 1.3 }] } },
  { id: "pop3d", name: "3D Pop", hint: "Pops up tilted and snaps flat with an overshoot", anchor: "in", duration: 0.45,
    tracks: { rotX: [{ t: 0, v: 30, e: "back 1.4" }, { t: 0.45, v: 0 }], rotY: [{ t: 0, v: -25, e: "back 1.4" }, { t: 0.45, v: 0 }], scale: [{ t: 0, v: 0.6, e: "back 1.6" }, { t: 0.45, v: 1 }], opacity: [{ t: 0, v: 0, e: E }, { t: 0.1, v: 1 }], mblur: [{ t: 0, v: 1.2 }] } },
  { id: "flyAwayOut3d", name: "3D Fly Away", hint: "Shoots off into the distance at the end", anchor: "out", duration: 0.45,
    tracks: { z: [{ t: 0, v: 0, e: EI }, { t: 0.45, v: 7 }], rotX: [{ t: 0, v: 0, e: EI }, { t: 0.45, v: 25 }], opacity: [{ t: 0.3, v: 1, e: EI }, { t: 0.45, v: 0 }], mblur: [{ t: 0, v: 1.5 }] } },
  { id: "zoomThroughOut3d", name: "3D Rush Out", hint: "Rushes past the camera at the end", anchor: "out", duration: 0.4,
    tracks: { z: [{ t: 0, v: 0, e: EI }, { t: 0.4, v: -0.9 }], blur: [{ t: 0.2, v: 0, e: EI }, { t: 0.4, v: 0.6 }], opacity: [{ t: 0.3, v: 1, e: EI }, { t: 0.4, v: 0 }], mblur: [{ t: 0, v: 1.6 }] } },
  { id: "hover3d", name: "3D Hover", hint: "Floats and tilts gently in 3D the whole clip", anchor: "loop", duration: 6,
    tracks: { rotX: [{ t: 0, v: 5, e: "ease" }, { t: 3, v: -5, e: "ease" }, { t: 6, v: 5 }], rotY: [{ t: 0, v: -7, e: "ease" }, { t: 2, v: 7, e: "ease" }, { t: 4, v: -3, e: "ease" }, { t: 6, v: -7 }], z: [{ t: 0, v: 0, e: "ease" }, { t: 3, v: -0.04, e: "ease" }, { t: 6, v: 0 }] } },
  { id: "turntable3d", name: "3D Turntable", hint: "Keeps spinning round in 3D like a coin on a turntable", anchor: "loop", duration: 3,
    tracks: { rotY: [{ t: 0, v: 0, e: "linear" }, { t: 3, v: 360 }] } },
  { id: "floatLoop", name: "Float", hint: "Gentle up-and-down drift the whole clip", anchor: "loop", duration: 2,
    tracks: { y: [{ t: 0, v: 0, e: "ease" }, { t: 1, v: -0.015, e: "ease" }, { t: 2, v: 0 }], scale: [{ t: 0, v: 1.04 }] } },
];

// ---- Starter packs shipped with the app (one-click install, also a reference for the pack format)
export const STARTER_PACKS: Pack[] = [
  {
    format: "cutlyn-pack", version: 1, id: "villain-arc", name: "Villain Arc", author: "Cutlyn",
    description: "Dark, heavy hits for character edits: emerald and crimson grades, impact whips, glowing caps.",
    transitions: [
      { id: "slamLeft", name: "Slam Left", category: "Hype", shader: T_SHADER.whip, duration: 0.22, params: { dirX: -1, dirY: 0, blur: 1.4 }, hint: "Extra-fast whip" },
      { id: "doomZoom", name: "Power Zoom", category: "Hype", shader: T_SHADER.zoomIn, duration: 0.26, params: { strength: 1.5 }, hint: "Aggressive zoom-through" },
      { id: "emeraldBurst", name: "Emerald Burst", category: "Stylized", shader: T_SHADER.flash, duration: 0.2, params: { r: 0.3, g: 1, b: 0.4 }, hint: "Green energy pop" },
    ],
    looks: [
      { id: "doomGreen", name: "Emerald Dark", swatch: ["#061008", "#9be07a"], adjust: { mono: 0.6, monoTint: [0.7, 1, 0.72], contrast: 0.4, exposure: -0.1, vignette: 0.55, bloom: 0.4, grain: 0.18, soften: 0.15 } },
      { id: "bloodMoon", name: "Blood Moon", swatch: ["#1a0202", "#ff4030"], adjust: { mono: 0.5, monoTint: [1, 0.4, 0.35], contrast: 0.35, vignette: 0.5, bloom: 0.3 } },
    ],
    texts: [
      { id: "doomCaps", name: "Emerald Caps", sample: "NO MERCY", style: { ...TEXT_PRESETS[0].style, size: 100, glow: 1, glowColor: "#7dff9a", color: "#e9ffe9", accentWords: [] }, anim: { in: "blurIn", out: "fade", inDur: 0.45, outDur: 0.3 } },
    ],
    combos: [{ id: "villainEntrance", name: "Villain Entrance", hint: "Slow push + glow + shake hit", effects: [{ type: "pushIn", params: { amount: 0.14 } }, { type: "glow", params: { amount: 0.5 } }, { type: "shake", params: { intensity: 0.9 } }] }],
  },
  {
    format: "cutlyn-pack", version: 1, id: "amv-flow", name: "AMV Flow", author: "Cutlyn",
    description: "Smooth, flowy anime-edit transitions and dreamy looks.",
    transitions: [
      { id: "silkWhip", name: "Silk Whip", category: "Motion", shader: T_SHADER.whip, duration: 0.45, params: { dirX: 1, dirY: 0, blur: 0.7 }, hint: "Softer, longer whip" },
      { id: "dreamSpin", name: "Dream Spin", category: "Motion", shader: T_SHADER.spin, duration: 0.55, params: { turns: 0.5 }, hint: "Half spin" },
      { id: "softIris", name: "Soft Iris", category: "Smooth", shader: T_SHADER.circle, duration: 0.7, params: { softness: 0.2 }, hint: "Feathered iris" },
    ],
    looks: [{ id: "pastel", name: "Pastel Sky", swatch: ["#7aa6d6", "#ffd6ec"], adjust: { fade: 0.18, saturation: -0.1, bloom: 0.5, temperature: -0.05, tint: 0.1, exposure: 0.06 } }],
    texts: [],
    combos: [{ id: "flowPulse", name: "Flow Pulse", hint: "Gentle punch every 2 beats", effects: [{ type: "punch", params: { amount: 0.06, everyBeat: 1, beatEvery: 2, length: 0.4 } }] }],
  },
  {
    format: "cutlyn-pack", version: 1, id: "clean-vlog", name: "Clean Vlog", author: "Cutlyn",
    description: "Bright, friendly captions and soft cuts for vlogs and talking videos.",
    transitions: [{ id: "quickFade", name: "Quick Fade", category: "Smooth", shader: T_SHADER.crossfade, duration: 0.2, params: {}, hint: "Short dissolve" }],
    looks: [{ id: "brightClean", name: "Bright & Clean", swatch: ["#e8eef5", "#ffffff"], adjust: { exposure: 0.08, contrast: 0.08, saturation: 0.12, temperature: 0.05 } }],
    texts: [
      { id: "bubbleCaption", name: "Bubble Caption", sample: "no way this worked", style: { ...TEXT_PRESETS[1].style, italic: false, color: "#111111", boxColor: "#ffffff", boxOpacity: 0.95, font: "Avenir Next", weight: 700 }, anim: { in: "wordPop", out: "none", inDur: 0.15, outDur: 0.2 } },
    ],
    combos: [],
  },
];
