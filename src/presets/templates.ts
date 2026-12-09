import type { Project } from "../types";
import { baseClip } from "../state/store";
import { TEXT_PRESETS } from "./text";

export interface Template {
  id: string; name: string; desc: string; width: number; height: number; look: string | null;
  bg: [string, string]; texts: { preset: string; content: string; start: number; duration: number }[]; steps: string;
}

export const TEMPLATES: Template[] = [
  { id: "villain", name: "Villain Edit", desc: "Glowing intro line, Teal Haze grade, hard-hitting cuts", width: 1080, height: 1920, look: "tealHaze",
    bg: ["#0d2a26", "#2c4a2a"], texts: [{ preset: "villainGlow", content: "YOUR LINE HERE", start: 0.2, duration: 2.8 }], steps: "Add clips + a song → Beat Sync → Hype all cuts" },
  { id: "hype", name: "Hype Montage", desc: "Vivid colors and kinetic text that pops on every word", width: 1080, height: 1920, look: "vivid",
    bg: ["#3a0b3d", "#0b3550"], texts: [{ preset: "kinetic", content: "EVERY WORD HITS", start: 0.2, duration: 2.4 }], steps: "Add clips + a song → Beat Sync (every beat)" },
  { id: "cinematic", name: "Cinematic Trailer", desc: "Widescreen teal & orange with a slow serif title", width: 1920, height: 1080, look: "cinematic",
    bg: ["#10303c", "#5a3518"], texts: [{ preset: "cinematic", content: "THE BEGINNING", start: 0.5, duration: 3.5 }], steps: "Add clips → Smooth transitions → Export 4K" },
  { id: "vlog", name: "Clean Vlog", desc: "Natural color with bold captions for talking clips", width: 1080, height: 1920, look: null,
    bg: ["#2a2f3a", "#4a5568"], texts: [{ preset: "hypeSub", content: "Caption goes here", start: 0.2, duration: 2.5 }], steps: "Add clips → type captions → Export" },
  { id: "noir", name: "Noir Story", desc: "Black & white, grain and a typewriter title", width: 1080, height: 1350, look: "noir",
    bg: ["#111111", "#555555"], texts: [{ preset: "typewriter", content: "chapter one", start: 0.4, duration: 3 }], steps: "Add clips → Dip to black transitions" },
  { id: "neon", name: "Neon Nights", desc: "Dreamy glow look with a flickering neon title", width: 1080, height: 1920, look: "dreamy",
    bg: ["#2b0f3d", "#7a1f6b"], texts: [{ preset: "neon", content: "after hours", start: 0.3, duration: 3 }], steps: "Add night clips + a song → Beat Sync" },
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
}
