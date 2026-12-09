import type { Adjust } from "../types";

export const IDENTITY: Adjust = {
  exposure: 0, contrast: 0, saturation: 0, temperature: 0, tint: 0, fade: 0, vignette: 0, grain: 0,
  soften: 0, bloom: 0, sharpen: 0, mono: 0, monoTint: [1, 1, 1], lift: [0, 0, 0], gain: [1, 1, 1],
};

export interface LookPreset { id: string; name: string; tags?: string; swatch: [string, string]; adjust: Partial<Adjust>; }

export const LOOKS: LookPreset[] = [
  { id: "none", name: "Original", swatch: ["#3a3f4b", "#6b7280"], adjust: {} },
  { id: "tealHaze", name: "Teal Haze", tags: "soft film green", swatch: ["#1d4a43", "#c9d79a"],
    adjust: { soften: 0.35, bloom: 0.45, temperature: -0.08, tint: -0.18, saturation: -0.1, fade: 0.06, vignette: 0.25, grain: 0.12, gain: [0.93, 1.0, 0.9], lift: [0, 0.015, 0.02] } },
  { id: "emeraldNoir", name: "Emerald Noir", tags: "green mono hype", swatch: ["#07130c", "#7dd98f"],
    adjust: { mono: 0.78, monoTint: [0.72, 1.0, 0.78], contrast: 0.35, exposure: -0.08, vignette: 0.45, bloom: 0.3, grain: 0.14 } },
  { id: "cinematic", name: "Teal & Orange", tags: "blockbuster", swatch: ["#123a4a", "#e0974a"],
    adjust: { contrast: 0.2, saturation: 0.1, lift: [0, 0.02, 0.045], gain: [1.07, 1.0, 0.9], vignette: 0.3 } },
  { id: "noir", name: "Noir", tags: "black white", swatch: ["#0b0b0b", "#d9d9d9"],
    adjust: { mono: 1, contrast: 0.45, grain: 0.2, vignette: 0.5 } },
  { id: "vintage", name: "Vintage Film", tags: "retro faded", swatch: ["#4a3826", "#e3c99a"],
    adjust: { fade: 0.15, temperature: 0.2, saturation: -0.2, grain: 0.35, vignette: 0.35, soften: 0.2, gain: [1.04, 1.0, 0.9] } },
  { id: "golden", name: "Golden Hour", tags: "warm sunset", swatch: ["#6b3a12", "#ffd27a"],
    adjust: { temperature: 0.35, exposure: 0.05, bloom: 0.35, saturation: 0.15 } },
  { id: "steel", name: "Cold Steel", tags: "blue cold", swatch: ["#0f2033", "#9fc3e6"],
    adjust: { temperature: -0.35, contrast: 0.25, saturation: -0.15, vignette: 0.25 } },
  { id: "moody", name: "Moody", tags: "dark", swatch: ["#111318", "#5b6170"],
    adjust: { exposure: -0.18, contrast: 0.25, saturation: -0.2, vignette: 0.5, fade: 0.05 } },
  { id: "dreamy", name: "Dreamy", tags: "soft glow", swatch: ["#5a4a6b", "#f3e1ff"],
    adjust: { bloom: 0.7, soften: 0.3, fade: 0.1, exposure: 0.05, saturation: -0.05 } },
  { id: "bleach", name: "Bleach Bypass", tags: "gritty", swatch: ["#2b2b2b", "#c7c2b8"],
    adjust: { saturation: -0.45, contrast: 0.45, sharpen: 0.35, grain: 0.15 } },
  { id: "vivid", name: "Vivid Pop", tags: "bright colorful", swatch: ["#ff3d7f", "#3dd6ff"],
    adjust: { saturation: 0.45, contrast: 0.2, sharpen: 0.2 } },
  { id: "crimson", name: "Crimson", tags: "red villain", swatch: ["#2a0505", "#ff5a4a"],
    adjust: { mono: 0.65, monoTint: [1.0, 0.55, 0.5], contrast: 0.3, vignette: 0.4, grain: 0.1 } },
  { id: "vhs", name: "VHS Tape", tags: "retro 90s", swatch: ["#3b2b5a", "#7ee0d0"],
    adjust: { soften: 0.4, saturation: 0.2, grain: 0.4, fade: 0.1, lift: [0.02, 0, 0.04] } },
];

export function resolveAdjust(look: { id: string; amount: number } | null, overrides: Partial<Adjust>, extraLooks: LookPreset[] = []): Adjust {
  const out: Adjust = JSON.parse(JSON.stringify(IDENTITY));
  const preset = look ? [...LOOKS, ...extraLooks].find((l) => l.id === look.id) : null;
  if (preset) {
    const a = look!.amount;
    for (const [k, v] of Object.entries(preset.adjust) as [keyof Adjust, any][]) {
      if (k === "curves") { (out as any).curves = v; continue; }
      if (k === "lut") { (out as any).lut = v && { ...v, amount: (v.amount ?? 1) * a }; continue; }
      if (k === "hsl") { (out as any).hsl = (v as number[]).map((x) => x * a); continue; }
      const base = (IDENTITY as any)[k];
      (out as any)[k] = Array.isArray(v) ? v.map((x: number, i: number) => base[i] + (x - base[i]) * a) : base + (v - base) * a;
    }
  }
  for (const [k, v] of Object.entries(overrides) as [keyof Adjust, any][]) {
    if (v === undefined) continue;
    (out as any)[k] = Array.isArray(v) ? [...v] : v && typeof v === "object" ? structuredClone(v) : v;
  }
  return out;
}
