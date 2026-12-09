// Starting points for adjustment layers (a clip that changes everything below it on the timeline).
import type { Adjust, EffectInst, LookRef } from "../types";
import { defaultParams } from "./effects";

export interface AdjustPreset { id: string; name: string; hint: string; adjust?: Partial<Adjust>; look?: LookRef; effects?: string[]; swatch: string }
export const ADJUST_PRESETS: AdjustPreset[] = [
  { id: "blank", name: "Blank", hint: "Empty: add a look, colour or effects to it yourself", swatch: "linear-gradient(135deg,#3a3f52,#22252f)" },
  { id: "tealOrange", name: "Teal & orange", hint: "Cinematic grade for a section", look: { id: "tealHaze", amount: 1 }, adjust: { contrast: 0.15 }, swatch: "linear-gradient(135deg,#1f6f78,#e08a3c)" },
  { id: "mono", name: "Black & white", hint: "Flashback or a dramatic beat", adjust: { mono: 1, contrast: 0.25 }, swatch: "linear-gradient(135deg,#eee,#222)" },
  { id: "dark", name: "Darker, moodier", hint: "Crushed blacks and less colour", adjust: { exposure: -0.25, contrast: 0.3, saturation: -0.25, vignette: 0.45 }, swatch: "linear-gradient(135deg,#2b2f3a,#07080c)" },
  { id: "film", name: "Film", hint: "Grain, soft fade and vignette", adjust: { grain: 0.35, fade: 0.12, vignette: 0.35 }, swatch: "linear-gradient(135deg,#8a7a5e,#3b3328)" },
  { id: "glow", name: "Glow", hint: "Dreamy bloom on the bright parts", adjust: { bloom: 0.7, soften: 0.2 }, swatch: "linear-gradient(135deg,#ffd7f2,#7d5cff)" },
  { id: "shake", name: "Shake", hint: "Shakes everything below on the beat", effects: ["shake"], swatch: "linear-gradient(135deg,#ff5b5b,#5b1d1d)" },
  { id: "rgb", name: "RGB split", hint: "Colour channels pull apart", effects: ["rgbSplit"], swatch: "linear-gradient(135deg,#ff3b6b,#3bd4ff)" },
  { id: "blur", name: "Blur", hint: "Blurs what's below (put text above it)", effects: ["blur"], swatch: "linear-gradient(135deg,#9aa4c0,#4a5068)" },
];
export const findAdjustPreset = (id: string) => ADJUST_PRESETS.find((p) => p.id === id);
export const presetEffects = (p: AdjustPreset): EffectInst[] =>
  (p.effects || []).map((type) => ({ uid: "fx_" + Math.random().toString(36).slice(2, 9), type, enabled: true, params: defaultParams(type) }));
