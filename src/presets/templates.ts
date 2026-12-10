import type { Project } from "../types";
import { baseClip } from "../state/store";
import { TEXT_PRESETS } from "./text";
import { findOverlay } from "./overlays";

export interface Template {
  id: string; name: string; desc: string; width: number; height: number; look: string | null;
  bg: [string, string]; texts: { preset: string; content: string; start: number; duration: number }[]; steps: string;
  /** a light / weather overlay (an id from presets/overlays.ts) laid over the first seconds */
  overlay?: { id: string; duration: number };
  /** what it's for, for the filter chips on the home screen */
  tag?: "Fan edit" | "Lyrics" | "Mood" | "Story" | "Social";
}

export const TEMPLATES: Template[] = [
  { id: "villain", name: "Villain Edit", tag: "Fan edit", desc: "Glowing intro line, Teal Haze grade, hard-hitting cuts", width: 1080, height: 1920, look: "tealHaze",
    bg: ["#0d2a26", "#2c4a2a"], texts: [{ preset: "villainGlow", content: "YOUR LINE HERE", start: 0.2, duration: 2.8 }], steps: "Add clips + a song → Beat Sync → Hype all cuts" },
  { id: "hype", name: "Hype Montage", tag: "Fan edit", desc: "Vivid colors and kinetic text that pops on every word", width: 1080, height: 1920, look: "vivid",
    bg: ["#3a0b3d", "#0b3550"], texts: [{ preset: "kinetic", content: "EVERY WORD HITS", start: 0.2, duration: 2.4 }], steps: "Add clips + a song → Beat Sync (every beat)" },
  { id: "cinematic", name: "Cinematic Trailer", tag: "Story", desc: "Widescreen teal & orange with a slow serif title", width: 1920, height: 1080, look: "cinematic",
    bg: ["#10303c", "#5a3518"], texts: [{ preset: "cinematic", content: "THE BEGINNING", start: 0.5, duration: 3.5 }], steps: "Add clips → Smooth transitions → Export 4K" },
  { id: "vlog", name: "Clean Vlog", tag: "Social", desc: "Natural color with bold captions for talking clips", width: 1080, height: 1920, look: null,
    bg: ["#2a2f3a", "#4a5568"], texts: [{ preset: "hypeSub", content: "Caption goes here", start: 0.2, duration: 2.5 }], steps: "Add clips → type captions → Export" },
  { id: "noir", name: "Noir Story", tag: "Story", desc: "Black & white, grain and a typewriter title", width: 1080, height: 1350, look: "noir",
    bg: ["#111111", "#555555"], texts: [{ preset: "typewriter", content: "chapter one", start: 0.4, duration: 3 }], steps: "Add clips → Dip to black transitions" },
  { id: "neon", name: "Neon Nights", tag: "Mood", desc: "Dreamy glow look with a flickering neon title", width: 1080, height: 1920, look: "dreamy",
    bg: ["#2b0f3d", "#7a1f6b"], texts: [{ preset: "neon", content: "after hours", start: 0.3, duration: 3 }], steps: "Add night clips + a song → Beat Sync" },
  // ---- fan edits
  { id: "velocity", name: "Velocity Edit", tag: "Fan edit", desc: "Bold impact title, punchy colour, built for speed ramps", width: 1080, height: 1920, look: "vivid",
    bg: ["#1d0b2e", "#5a1a3a"], texts: [{ preset: "impact", content: "WATCH THIS", start: 0.1, duration: 1.6 }], steps: "Add clips + a song → Beat Sync → Velocity ramp on every clip" },
  { id: "flash", name: "Flash Edit", tag: "Fan edit", desc: "Bleached contrast, glitch title and a lens flare hit", width: 1080, height: 1920, look: "bleach",
    bg: ["#151515", "#5b5f6a"], overlay: { id: "flareBlue", duration: 1.2 }, texts: [{ preset: "glitchTitle", content: "NO LIMITS", start: 0.15, duration: 1.8 }], steps: "Add clips + a song → Beat Sync (every beat) → Flash transitions" },
  { id: "powerUp", name: "Power-Up", tag: "Fan edit", desc: "Emerald grade with green energy rays behind a glowing line", width: 1080, height: 1920, look: "emeraldNoir",
    bg: ["#03140c", "#1f6a46"], overlay: { id: "raysGreen", duration: 3 }, texts: [{ preset: "villainGlow", content: "FINAL FORM", start: 0.3, duration: 2.6 }], steps: "Add clips + a song → Beat Sync → Music-reactive glow on the drop" },
  { id: "rage", name: "Rage Edit", tag: "Fan edit", desc: "Crimson grade, burning film edge and heavy caps", width: 1080, height: 1920, look: "crimson",
    bg: ["#1a0202", "#7a1410"], overlay: { id: "burnRed", duration: 1.5 }, texts: [{ preset: "impact", content: "NO MERCY", start: 0.2, duration: 1.8 }], steps: "Add clips + a song → Beat Sync → Shake on strong beats" },
  { id: "sports", name: "Sports Hype", tag: "Fan edit", desc: "Chrome title, flying embers and vivid colour", width: 1080, height: 1920, look: "vivid",
    bg: ["#0b1a3a", "#7a3a0b"], overlay: { id: "embers", duration: 3 }, texts: [{ preset: "chromeShine", content: "GAME TIME", start: 0.2, duration: 2.4 }], steps: "Add highlights + a song → Beat Sync → Hype all cuts" },
  // ---- lyrics
  { id: "lyric", name: "Lyric Edit", tag: "Lyrics", desc: "Lines that pop in word by word, ready for Lyric Cuts", width: 1080, height: 1920, look: "moody",
    bg: ["#14121f", "#3b2f5c"], texts: [{ preset: "letterPop", content: "first line of the song", start: 0.2, duration: 2 }, { preset: "letterPop", content: "second line here", start: 2.3, duration: 2 }], steps: "Add clips + a song → Lyric Cuts → each line gets its own text" },
  { id: "lyricNeon", name: "Neon Lyrics", tag: "Lyrics", desc: "Neon tube words over a dreamy grade", width: 1080, height: 1920, look: "dreamy",
    bg: ["#200a33", "#0a3a4a"], texts: [{ preset: "neonTube", content: "say it again", start: 0.3, duration: 2.4 }], steps: "Add clips + a song → Lyric Cuts" },
  // ---- mood
  { id: "sad", name: "Sad Slow-Mo", tag: "Mood", desc: "Cold, faded colour, floating dust and a soft title", width: 1080, height: 1920, look: "steel",
    bg: ["#0e1620", "#36475a"], overlay: { id: "dust", duration: 4 }, texts: [{ preset: "softShadow", content: "i miss it", start: 0.5, duration: 3 }], steps: "Add clips → Smooth slow-mo → Dip to black transitions" },
  { id: "goldenHour", name: "Golden Hour", tag: "Mood", desc: "Warm gold grade with a light leak and a gold title", width: 1080, height: 1920, look: "golden",
    bg: ["#2a1606", "#a8651a"], overlay: { id: "leakGold", duration: 3 }, texts: [{ preset: "goldTitle", content: "summer", start: 0.4, duration: 2.6 }], steps: "Add clips + a song → Beat Sync (every other beat)" },
  { id: "love", name: "Soft Love", tag: "Mood", desc: "Dreamy glow, floating bokeh and a sunset gradient title", width: 1080, height: 1920, look: "dreamy",
    bg: ["#3a0f2a", "#a8466a"], overlay: { id: "bokeh", duration: 4 }, texts: [{ preset: "sunsetGrad", content: "you & me", start: 0.4, duration: 3 }], steps: "Add clips + a slow song → Smooth transitions" },
  { id: "winter", name: "Winter", tag: "Mood", desc: "Cold steel colour with falling snow and clean caps", width: 1080, height: 1920, look: "steel",
    bg: ["#0c1826", "#6d8aa8"], overlay: { id: "snow", duration: 5 }, texts: [{ preset: "minimalCaps", content: "COLD NIGHTS", start: 0.4, duration: 3 }], steps: "Add clips + a song → Beat Sync" },
  // ---- story
  { id: "retro", name: "Retro Tape", tag: "Story", desc: "VHS colour and a typewriter date stamp", width: 1080, height: 1920, look: "vhs",
    bg: ["#1a1430", "#5a3a2a"], texts: [{ preset: "typewriter", content: "summer '09", start: 0.3, duration: 3 }], steps: "Add clips → Dip to black transitions" },
  { id: "title3d", name: "3D Title Intro", tag: "Story", desc: "A title that flips in in 3D over a cool grade", width: 1920, height: 1080, look: "steel",
    bg: ["#081624", "#24527a"], texts: [{ preset: "flip3dTitle", content: "CHAPTER ONE", start: 0.3, duration: 3 }], steps: "Add clips → Smooth transitions → Export 4K" },
  { id: "film", name: "Vintage Film", tag: "Story", desc: "Old film colour, a warm light leak and a serif title", width: 1920, height: 1080, look: "vintage",
    bg: ["#2a1e10", "#7a5a32"], overlay: { id: "leakWarm", duration: 2.5 }, texts: [{ preset: "cinematic", content: "a long time ago", start: 0.5, duration: 3 }], steps: "Add clips → Dip to black transitions" },
  // ---- social
  { id: "square", name: "Square Post", tag: "Social", desc: "1:1 for feed posts with a bold caption bar", width: 1080, height: 1080, look: null,
    bg: ["#1e2430", "#4a5568"], texts: [{ preset: "lowerThird", content: "Your caption", start: 0.2, duration: 3 }], steps: "Add clips → type captions → Export" },
  { id: "storyTalk", name: "Talking Clip", tag: "Social", desc: "Auto-caption style for talking videos", width: 1080, height: 1920, look: null,
    bg: ["#22262f", "#3f4a5c"], texts: [{ preset: "kinetic", content: "SAY IT LOUD", start: 0.2, duration: 2.4 }], steps: "Add clips → Auto Captions → Export" },
];


export function applyTemplate(t: Template, p: Project) {
  p.width = t.width; p.height = t.height; p.name = t.name;
  p.look = t.look ? { id: t.look, amount: 1 } : null;
  const textTrack = p.tracks.find((x) => x.kind === "text")!;
  for (const tx of t.texts) {
    const preset = TEXT_PRESETS.find((x) => x.id === tx.preset) || TEXT_PRESETS[0];
    p.clips.push(baseClip({ trackId: textTrack.id, kind: "text", start: tx.start, duration: tx.duration, label: preset.name,
      text: { content: tx.content, style: structuredClone(preset.style), anim: structuredClone(preset.anim), presetId: preset.id } }));
  }
  const ov = t.overlay && findOverlay(t.overlay.id);
  const ovTrack = p.tracks.find((x) => x.kind === "video" && x.name === "Overlay") || p.tracks.find((x) => x.kind === "video");
  if (ov && ovTrack) {
    p.clips.push(baseClip({ trackId: ovTrack.id, kind: "overlay", start: 0, duration: t.overlay!.duration, label: ov.name, blend: ov.blend || "screen",
      overlay: { ...structuredClone(ov.data), presetId: ov.id } }));
  }
}
