// Clip effects. Each param: [label, min, max, step, default, simple?]. The first `simple` params show in Simple mode.
/** `color`: the value is a colour stored as an 0xRRGGBB number. */
export type ParamDef = { key: string; label: string; min: number; max: number; step: number; def: number; simple?: boolean; toggle?: boolean; color?: boolean; options?: readonly string[] };
export interface EffectDef { type: string; name: string; category: "Motion" | "Camera" | "Stylize" | "Light" | "Music"; hint: string; params: ParamDef[]; }

const P = (key: string, label: string, min: number, max: number, step: number, def: number, simple = false, toggle = false): ParamDef =>
  ({ key, label, min, max, step, def, simple, toggle });
const C = (key: string, label: string, def: number, simple = true): ParamDef => ({ key, label, min: 0, max: 0xffffff, step: 1, def, simple, color: true });

const BANDS = ["Bass", "Kick hits", "Vocals / mids", "Highs (hats, snares)", "Whole song"] as const;
/** Music-reactive params: which part of the song drives it, how fast it lets go, and how loud it must get to react. */
const R = (band: number, release: number, amount: ParamDef) => [amount,
  { ...P("band", "Reacts to", 0, 4, 1, band, true), options: BANDS },
  P("release", "Let-go time (s)", 0.02, 0.8, 0.01, release, true), P("gate", "Ignore quiet parts", 0, 0.9, 0.01, 0.15)];

export const MUSIC_EFFECTS: EffectDef[] = [
  { type: "reactZoom", name: "Bass Zoom", category: "Music", hint: "Zooms in with the bass, pulling back as it fades", params: R(0, 0.12, P("amount", "Amount", 0, 0.6, 0.01, 0.12, true)) },
  { type: "reactShake", name: "Bass Shake", category: "Music", hint: "Shakes harder the heavier the bass hits", params: R(1, 0.18, P("amount", "Amount", 0, 2, 0.01, 0.8, true)) },
  { type: "reactGlow", name: "Bass Glow", category: "Music", hint: "Highlights bloom on every bass hit", params: [...R(0, 0.2, P("amount", "Amount", 0, 3, 0.01, 1.2, true)), C("color", "Colour", 0xffffff, false), P("tint", "Colour mix", 0, 1, 0.01, 0)] },
  { type: "reactFlash", name: "Kick Flash", category: "Music", hint: "Brightness flash on every kick", params: R(1, 0.1, P("amount", "Amount", -1, 1, 0.01, 0.45, true)) },
  { type: "reactRgb", name: "Bass RGB Split", category: "Music", hint: "Colour channels tear apart on the bass", params: R(0, 0.1, P("amount", "Amount", 0, 1.5, 0.01, 0.5, true)) },
  { type: "reactBlur", name: "Kick Zoom Blur", category: "Music", hint: "Radial streaks on each kick", params: R(1, 0.12, P("amount", "Amount", 0, 1.5, 0.01, 0.5, true)) },
  { type: "reactGlitch", name: "Snare Glitch", category: "Music", hint: "Digital tears on the hats and snares", params: R(3, 0.08, P("amount", "Amount", 0, 1, 0.01, 0.6, true)) },
  { type: "reactTilt", name: "Bass 3D Punch", category: "Music", hint: "The clip tips toward you in 3D on the bass", params: R(0, 0.15, P("amount", "Amount", 0, 2, 0.01, 1, true)) },
  { type: "reactRotate", name: "Bass Twist", category: "Music", hint: "Small turn on every bass hit, alternating sides", params: R(1, 0.15, P("amount", "Angle (°)", 0, 20, 0.1, 4, true)) },
  { type: "reactFade", name: "Music Fade", category: "Music", hint: "Only shows while the music is loud (fades in the quiet parts)", params: R(4, 0.3, P("amount", "Amount", 0, 1, 0.01, 0.8, true)) },
];

export const EFFECTS: EffectDef[] = [
  { type: "shake", name: "Impact Shake", category: "Camera", hint: "One hard jolt that settles fast, with real motion blur",
    params: [P("intensity", "Intensity", 0, 2, 0.01, 1, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, true, true),
      P("beatEvery", "Beat spacing", 1, 8, 1, 1), P("decay", "Settle speed", 0.3, 3, 0.05, 1), P("zoom", "Zoom kick", 0, 0.4, 0.01, 0.08),
      P("rotation", "Rotation", 0, 3, 0.05, 1), P("blur", "Motion blur", 0, 1, 0.05, 1), P("rgb", "RGB hit", 0, 1, 0.05, 0.6)] },
  { type: "punch", name: "Zoom Punch", category: "Camera", hint: "Snappy zoom-in that eases back",
    params: [P("amount", "Amount", 0, 0.6, 0.01, 0.15, true), P("everyBeat", "Every beat", 0, 1, 1, 0, true, true),
      P("beatEvery", "Beat spacing", 1, 8, 1, 2), P("length", "Length (s)", 0.05, 1, 0.01, 0.25)] },
  { type: "pushIn", name: "Slow Push In", category: "Camera", hint: "Cinematic slow zoom in",
    params: [P("amount", "Amount", 0, 0.5, 0.01, 0.12, true), P("ease", "Ease", 0, 1, 0.05, 0.5)] },
  { type: "pullOut", name: "Slow Pull Out", category: "Camera", hint: "Starts close, eases out",
    params: [P("amount", "Amount", 0, 0.5, 0.01, 0.12, true), P("ease", "Ease", 0, 1, 0.05, 0.5)] },
  { type: "pan", name: "Pan", category: "Camera", hint: "Drift across the shot",
    params: [P("amountX", "Horizontal", -0.5, 0.5, 0.01, 0.12, true), P("amountY", "Vertical", -0.5, 0.5, 0.01, 0), P("zoom", "Zoom", 0, 0.4, 0.01, 0.1)] },
  { type: "rgbSplit", name: "RGB Split", category: "Stylize", hint: "Chromatic edge split",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.35, true), P("everyBeat", "Pulse on beat", 0, 1, 1, 0, true, true), P("angle", "Angle", 0, 360, 1, 0), P("radial", "Lens fringe", 0, 1, 0.01, 0)] },
  { type: "chromaKey", name: "Green Screen", category: "Stylize", hint: "Removes a green (or blue, or any colour) background so the tracks below show through",
    params: [C("color", "Background colour", 0x00ff00), P("similarity", "Strength", 0, 1, 0.01, 0.4, true), P("softness", "Edge softness", 0.01, 0.5, 0.01, 0.08, true),
      P("spill", "Remove green edges", 0, 1, 0.01, 0.6, true)] },
  { type: "chromatic", name: "Chromatic Aberration", category: "Stylize", hint: "Lens colour fringing that grows toward the edges",
    params: [P("amount", "Amount", 0, 2, 0.01, 0.5, true)] },
  { type: "glitch", name: "Glitch", category: "Stylize", hint: "Digital slices and tears",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.4, true), P("rate", "Rate", 1, 30, 1, 8)] },
  { type: "vhs", name: "VHS", category: "Stylize", hint: "Scanlines, tracking jitter, color bleed",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.6, true), P("lines", "Scanlines", 0, 1, 0.01, 0.5)] },
  { type: "flicker", name: "Flicker", category: "Light", hint: "Old projector flicker",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.3, true), P("speed", "Speed", 1, 30, 1, 12)] },
  { type: "beatPulse", name: "Beat Pulse", category: "Light", hint: "Exposure pump on every beat",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.35, true), P("beatEvery", "Beat spacing", 1, 8, 1, 1)] },
  { type: "glow", name: "Glow", category: "Light", hint: "Highlights bloom outward",
    params: [P("amount", "Intensity", 0, 3, 0.01, 0.8, true), P("threshold", "Threshold", 0, 1, 0.01, 0.55, true), P("radius", "Radius", 0, 1, 0.01, 0.5, true),
      C("color", "Colour", 0xffffff, false), P("tint", "Colour mix", 0, 1, 0.01, 0)] },
  { type: "blur", name: "Gaussian Blur", category: "Stylize", hint: "Smooth soft focus at any size",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.4, true)] },
  { type: "zoomBlur", name: "Zoom Blur", category: "Motion", hint: "Radial streaks toward a centre point",
    params: [P("amount", "Amount", 0, 1.5, 0.01, 0.35, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, true, true), P("x", "Centre X", 0, 1, 0.01, 0.5), P("y", "Centre Y", 0, 1, 0.01, 0.5)] },
  { type: "dirBlur", name: "Directional Blur", category: "Motion", hint: "Motion streaks in one direction",
    params: [P("amount", "Amount", 0, 1, 0.01, 0.3, true), P("angle", "Angle", 0, 360, 1, 0, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, false, true)] },
  { type: "spinBlur", name: "Spin Blur", category: "Motion", hint: "Rotational blur around a centre",
    params: [P("amount", "Angle (°)", 0, 60, 0.5, 8, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, true, true), P("x", "Centre X", 0, 1, 0.01, 0.5), P("y", "Centre Y", 0, 1, 0.01, 0.5)] },
  { type: "twirl", name: "Twirl", category: "Stylize", hint: "Swirls the picture around a point",
    params: [P("amount", "Angle (°)", -720, 720, 1, 90, true), P("radius", "Radius", 0.05, 1.5, 0.01, 0.4, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, false, true), P("x", "Centre X", 0, 1, 0.01, 0.5), P("y", "Centre Y", 0, 1, 0.01, 0.5)] },
  { type: "bulge", name: "Bulge", category: "Stylize", hint: "Swells (or pinches) a round area",
    params: [P("amount", "Amount", -1, 1, 0.01, 0.5, true), P("radius", "Radius", 0.05, 1.5, 0.01, 0.6, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, false, true), P("x", "Centre X", 0, 1, 0.01, 0.5), P("y", "Centre Y", 0, 1, 0.01, 0.5)] },
  { type: "tilt3d", name: "3D Tilt", category: "Camera", hint: "Tilts the clip in 3D with real perspective",
    params: [P("tiltX", "Tilt X (°)", -80, 80, 0.5, 12, true), P("turnY", "Turn Y (°)", -80, 80, 0.5, -18, true), P("depth", "Depth", -0.8, 2, 0.01, 0), P("fill", "Fill the frame", 0, 1, 1, 1, false, true)] },
  { type: "wobble3d", name: "3D Float", category: "Motion", hint: "Gentle 3D sway, like a card floating in space",
    params: [P("amount", "Amount", 0, 3, 0.01, 1, true), P("speed", "Speed", 0.1, 4, 0.05, 1, true), P("fill", "Fill the frame", 0, 1, 1, 1, false, true)] },
  { type: "flip3d", name: "3D Flip", category: "Motion", hint: "Spins all the way round in 3D (on beats if you like)",
    params: [P("turns", "Turns", 0.5, 3, 0.5, 1, true), P("everyBeat", "Flip every beat", 0, 1, 1, 0, true, true), P("beatEvery", "Beat spacing", 1, 8, 1, 4), P("length", "Length (s)", 0.1, 1.5, 0.01, 0.45), P("axis", "Flip vertically", 0, 1, 1, 0, false, true)] },
  { type: "swing3d", name: "3D Swing Hit", category: "Camera", hint: "Swings in 3D on a hit and settles",
    params: [P("amount", "Amount", 0, 2, 0.01, 1, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, true, true), P("beatEvery", "Beat spacing", 1, 8, 1, 2), P("decay", "Settle speed", 0.3, 3, 0.05, 1)] },
  { type: "fisheye", name: "Fisheye", category: "Camera", hint: "Wide-lens barrel distortion",
    params: [P("amount", "Amount", -1, 1, 0.01, 0.5, true), P("everyBeat", "Hit every beat", 0, 1, 1, 0, false, true)] },
  { type: "letterbox", name: "Letterbox", category: "Stylize", hint: "Cinematic bars",
    params: [P("amount", "Bar size", 0, 0.35, 0.005, 0.12, true)] },
  { type: "mirror", name: "Mirror", category: "Stylize", hint: "Kaleido mirror",
    params: [P("mode", "Mode (1=H 2=V 3=Quad)", 1, 3, 1, 1, true)] },
  { type: "kaleido", name: "Kaleidoscope", category: "Stylize", hint: "Mirrored wedges around the centre",
    params: [P("segments", "Segments", 2, 16, 1, 6, true), P("angle", "Angle", 0, 360, 1, 0, true), P("spin", "Spin (°/s)", -180, 180, 1, 0)] },
  { type: "waveWarp", name: "Wave Warp", category: "Stylize", hint: "Ripples the picture side to side",
    params: [P("amount", "Amount", 0, 0.1, 0.001, 0.015, true), P("freq", "Waves", 0.5, 30, 0.5, 6, true), P("speed", "Speed", 0, 6, 0.1, 1.5)] },
  { type: "gradient4", name: "Four Colour Gradient", category: "Light", hint: "Blends four corner colours over the picture",
    params: [P("amount", "Mix", 0, 1, 0.01, 0.5, true), C("c1", "Top left", 0xff2d55), C("c2", "Top right", 0xffcc00), C("c3", "Bottom left", 0x00c2ff), C("c4", "Bottom right", 0x7a3cff)] },
  { type: "gradientOverlay", name: "Gradient Overlay", category: "Light", hint: "Two-colour gradient over the picture (text keeps its shape)",
    params: [P("amount", "Opacity", 0, 1, 0.01, 0.75, true), C("c1", "From", 0xffffff), C("c2", "To", 0xff9525), P("angle", "Angle", 0, 360, 1, 0, true),
      P("scale", "Spread", 0.1, 3, 0.01, 1), P("radial", "Radial", 0, 1, 1, 0, false, true)] },
  { type: "ridges", name: "Ridges", category: "Stylize", hint: "Moving ridged-noise texture in two colours",
    params: [P("amount", "Intensity", 0, 1, 0.01, 1, true), C("c1", "Colour 1", 0xcc0000), C("c2", "Colour 2", 0xffffff), P("scale", "Scale", 0.1, 4, 0.01, 1, true),
      P("speed", "Speed", 0, 10, 0.1, 2), P("seed", "Seed", 0, 100, 1, 0)] },
  ...MUSIC_EFFECTS,
];

export const effectDef = (type: string) => EFFECTS.find((e) => e.type === type);
export function defaultParams(type: string): Record<string, number> {
  const d = effectDef(type); const o: Record<string, number> = {};
  d?.params.forEach((p) => (o[p.key] = p.def)); return o;
}

// One-click combos (also importable in packs)
export interface EffectCombo { id: string; name: string; hint: string; effects: { type: string; params?: Record<string, number> }[]; }
export const COMBOS: EffectCombo[] = [
  { id: "beatShake", name: "Beat Shake", hint: "Shake on every beat", effects: [{ type: "shake", params: { intensity: 0.7, everyBeat: 1 } }] },
  { id: "hypeHit", name: "Hype Hit", hint: "Shake + punch + RGB on entry", effects: [{ type: "shake", params: { intensity: 1.2 } }, { type: "punch", params: { amount: 0.18 } }] },
  { id: "cinematicDrift", name: "Cinematic Drift", hint: "Slow push + letterbox", effects: [{ type: "pushIn", params: { amount: 0.1 } }, { type: "letterbox", params: { amount: 0.1 } }] },
  { id: "dreamGlow", name: "Dream Glow", hint: "Glow + soft blur", effects: [{ type: "glow", params: { amount: 0.8 } }, { type: "blur", params: { amount: 0.15 } }] },
  { id: "retroTape", name: "Retro Tape", hint: "VHS + flicker", effects: [{ type: "vhs" }, { type: "flicker", params: { amount: 0.2 } }] },
  { id: "pumpItUp", name: "Pump It", hint: "Punch + pulse on the beat", effects: [{ type: "punch", params: { amount: 0.1, everyBeat: 1, beatEvery: 1 } }, { type: "beatPulse" }] },
];
