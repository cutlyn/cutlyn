import type { MotionTracks, MotionKey, PostStack, PostChannel, SfxKind } from "../types";

// Transition presets. `shader` selects a branch in the GPU transition shader (engine/shaders.ts).
// A motion transition also animates the two clips: `motionOut` plays on the outgoing clip and ends at the cut,
// `motionIn` plays on the incoming clip from the cut (both in seconds). Imported Alight Motion transitions use these.
export interface TransitionPreset {
  id: string; name: string; category: "Pro" | "Smooth" | "Hype" | "Motion" | "Stylized" | "3D";
  shader: number; duration: number; params: Record<string, number>; hint: string;
  motionOut?: { duration: number; tracks: MotionTracks }; motionIn?: { duration: number; tracks: MotionTracks }; source?: string;
  /** both shots move at the same time over the whole transition (drawn together, the incoming one on top) */
  together?: boolean;
  /** whole-frame effects keyframed around the cut (adjustment-layer style), see PostStack in types.ts */
  post?: PostStack;
  /** how big the transition feels: 1 subtle, 2 normal, 3 big (Beat Sync puts 3s on drops) */
  energy?: 1 | 2 | 3;
  /** sound that suits it, placed on the cut when transition sounds are on */
  sfx?: SfxKind;
}

export const T_SHADER = {
  cut: 0, crossfade: 1, dipBlack: 2, flash: 3, whip: 4, zoomIn: 5, zoomOut: 6, spin: 7, glitch: 8,
  blurDissolve: 9, push: 10, wipe: 11, circle: 12, lightLeak: 13, impact: 14, stretch: 15, pixelate: 16,
  cube: 17, flip: 18, door: 19, tiltPush: 20, shapeIris: 21, blinds: 22, barnDoor: 23, clock: 24, dissolve: 25, zoomBlur: 26, dirBlur: 27, both: 28,
} as const;
// New shaders (17+): dirX/dirY is the way the picture travels (dirY -1 = up). shapeIris `shape`: 0 diamond, 1 star, 2 heart, 3 hexagon.

export const TRANSITIONS: TransitionPreset[] = [
  { id: "cut", name: "Hard Cut", category: "Smooth", shader: T_SHADER.cut, duration: 0, params: {}, hint: "Instant cut on the beat" },
  { id: "crossfade", name: "Crossfade", category: "Smooth", shader: T_SHADER.crossfade, duration: 0.5, params: {}, hint: "Soft dissolve" },
  { id: "dipBlack", name: "Dip to Black", category: "Smooth", shader: T_SHADER.dipBlack, duration: 0.6, params: {}, hint: "Fade through black" },
  { id: "blurDissolve", name: "Blur Dissolve", category: "Smooth", shader: T_SHADER.blurDissolve, duration: 0.5, params: { intensity: 1 }, hint: "Dreamy blur between shots" },
  { id: "wipe", name: "Soft Wipe", category: "Smooth", shader: T_SHADER.wipe, duration: 0.5, params: { dirX: 1, dirY: 0, softness: 0.15 }, hint: "Feathered wipe" },
  { id: "circle", name: "Circle Reveal", category: "Smooth", shader: T_SHADER.circle, duration: 0.6, params: { softness: 0.05 }, hint: "Iris opens on next shot" },

  { id: "whipLeft", name: "Whip Left", category: "Hype", shader: T_SHADER.whip, duration: 0.3, params: { dirX: -1, dirY: 0, blur: 1 }, hint: "Fast whip pan with motion blur" },
  { id: "whipRight", name: "Whip Right", category: "Hype", shader: T_SHADER.whip, duration: 0.3, params: { dirX: 1, dirY: 0, blur: 1 }, hint: "Fast whip pan with motion blur" },
  { id: "whipUp", name: "Whip Up", category: "Hype", shader: T_SHADER.whip, duration: 0.3, params: { dirX: 0, dirY: -1, blur: 1 }, hint: "Vertical whip" },
  { id: "whipDown", name: "Whip Down", category: "Hype", shader: T_SHADER.whip, duration: 0.3, params: { dirX: 0, dirY: 1, blur: 1 }, hint: "Vertical whip" },
  { id: "zoomIn", name: "Zoom Through", category: "Hype", shader: T_SHADER.zoomIn, duration: 0.3, params: { strength: 1 }, hint: "Rush into the lens, pull out of the next" },
  { id: "zoomOut", name: "Zoom Out", category: "Hype", shader: T_SHADER.zoomOut, duration: 0.35, params: { strength: 1 }, hint: "Shrink away into the next shot" },
  { id: "impact", name: "Impact Cut", category: "Hype", shader: T_SHADER.impact, duration: 0.3, params: { strength: 1 }, hint: "Hard cut with a shake + RGB hit" },
  { id: "flash", name: "Flash", category: "Hype", shader: T_SHADER.flash, duration: 0.3, params: { r: 1, g: 1, b: 1 }, hint: "Bright flash on the cut" },
  { id: "spin", name: "Spin", category: "Motion", shader: T_SHADER.spin, duration: 0.4, params: { turns: 1 }, hint: "Rotational blur spin" },
  { id: "pushLeft", name: "Push Left", category: "Motion", shader: T_SHADER.push, duration: 0.4, params: { dirX: -1, dirY: 0 }, hint: "Next shot pushes the old one off" },
  { id: "pushUp", name: "Push Up", category: "Motion", shader: T_SHADER.push, duration: 0.4, params: { dirX: 0, dirY: -1 }, hint: "Vertical push" },
  { id: "stretch", name: "Stretch", category: "Motion", shader: T_SHADER.stretch, duration: 0.3, params: { dirX: 1, dirY: 0 }, hint: "Elastic squash into the next shot" },

  { id: "glitch", name: "Glitch", category: "Stylized", shader: T_SHADER.glitch, duration: 0.3, params: { strength: 1 }, hint: "Digital slice + RGB tear" },
  { id: "lightLeak", name: "Light Leak", category: "Stylized", shader: T_SHADER.lightLeak, duration: 0.7, params: { warmth: 1 }, hint: "Warm film burn" },
  { id: "pixelate", name: "Pixelate", category: "Stylized", shader: T_SHADER.pixelate, duration: 0.4, params: {}, hint: "Blocks in, blocks out" },
  { id: "redFlash", name: "Red Flash", category: "Stylized", shader: T_SHADER.flash, duration: 0.25, params: { r: 1, g: 0.15, b: 0.1 }, hint: "Villain red pop" },
  { id: "greenFlash", name: "Green Flash", category: "Stylized", shader: T_SHADER.flash, duration: 0.25, params: { r: 0.4, g: 1, b: 0.45 }, hint: "Emerald pop" },

  { id: "cubeLeft", name: "Cube Left", category: "3D", shader: T_SHADER.cube, duration: 0.5, params: { dirX: -1, dirY: 0, blur: 1, depth: 1 }, hint: "Turn the cube to the next side" },
  { id: "cubeRight", name: "Cube Right", category: "3D", shader: T_SHADER.cube, duration: 0.5, params: { dirX: 1, dirY: 0, blur: 1, depth: 1 }, hint: "Turn the cube to the next side" },
  { id: "cubeUp", name: "Cube Up", category: "3D", shader: T_SHADER.cube, duration: 0.5, params: { dirX: 0, dirY: -1, blur: 1, depth: 1 }, hint: "Roll the cube upward" },
  { id: "cubeDown", name: "Cube Down", category: "3D", shader: T_SHADER.cube, duration: 0.5, params: { dirX: 0, dirY: 1, blur: 1, depth: 1 }, hint: "Roll the cube downward" },
  { id: "flip", name: "Card Flip", category: "3D", shader: T_SHADER.flip, duration: 0.5, params: { dirX: -1, dirY: 0, blur: 1, depth: 1 }, hint: "Flip the frame over like a card" },
  { id: "flipV", name: "Flip Over", category: "3D", shader: T_SHADER.flip, duration: 0.5, params: { dirX: 0, dirY: -1, blur: 1, depth: 1 }, hint: "Card flip, top over bottom" },
  { id: "door", name: "Door Swing", category: "3D", shader: T_SHADER.door, duration: 0.6, params: { dirX: -1, dirY: 0, doors: 1, blur: 1 }, hint: "Old shot swings open like a door" },
  { id: "doors", name: "Doors Open", category: "3D", shader: T_SHADER.door, duration: 0.6, params: { dirX: -1, dirY: 0, doors: 2, blur: 1 }, hint: "Two doors swing open onto the next shot" },
  { id: "tiltPush", name: "Tilt Push", category: "3D", shader: T_SHADER.tiltPush, duration: 0.55, params: { dirX: 0, dirY: -1, blur: 1 }, hint: "Old shot tilts back and slides away" },
  { id: "tiltSlide", name: "Tilt Slide", category: "3D", shader: T_SHADER.tiltPush, duration: 0.55, params: { dirX: -1, dirY: 0, blur: 1 }, hint: "Swing sideways in perspective" },

  { id: "diamond", name: "Diamond", category: "Smooth", shader: T_SHADER.shapeIris, duration: 0.6, params: { shape: 0, softness: 0.02 }, hint: "Diamond iris opens on the next shot" },
  { id: "star", name: "Star", category: "Smooth", shader: T_SHADER.shapeIris, duration: 0.6, params: { shape: 1, softness: 0.015, spin: 1 }, hint: "Spinning star reveal" },
  { id: "heart", name: "Heart", category: "Smooth", shader: T_SHADER.shapeIris, duration: 0.7, params: { shape: 2, softness: 0.02 }, hint: "Heart-shaped iris" },
  { id: "hexagon", name: "Hexagon", category: "Smooth", shader: T_SHADER.shapeIris, duration: 0.6, params: { shape: 3, softness: 0.02 }, hint: "Hexagon iris opens up" },
  { id: "blinds", name: "Blinds", category: "Smooth", shader: T_SHADER.blinds, duration: 0.6, params: { dirX: 0, dirY: 1, count: 8, softness: 0.05 }, hint: "Horizontal slats open in a ripple" },
  { id: "bars", name: "Bars", category: "Smooth", shader: T_SHADER.blinds, duration: 0.6, params: { dirX: 1, dirY: 0, count: 10, softness: 0.05 }, hint: "Vertical bars sweep in" },
  { id: "barnDoor", name: "Barn Door", category: "Smooth", shader: T_SHADER.barnDoor, duration: 0.5, params: { vertical: 0, softness: 0.02 }, hint: "Splits open from the center" },
  { id: "clock", name: "Clock Wipe", category: "Smooth", shader: T_SHADER.clock, duration: 0.6, params: { softness: 0.02 }, hint: "Sweeps around like a clock hand" },
  { id: "noiseDissolve", name: "Noise Dissolve", category: "Smooth", shader: T_SHADER.dissolve, duration: 0.6, params: { luma: 0, softness: 0.2, scale: 6 }, hint: "Cloudy organic dissolve" },
  { id: "lumaFade", name: "Luma Fade", category: "Smooth", shader: T_SHADER.dissolve, duration: 0.7, params: { luma: 1, softness: 0.2 }, hint: "Highlights melt away first" },
  { id: "split", name: "Split", category: "Motion", shader: T_SHADER.barnDoor, duration: 0.4, params: { vertical: 0, softness: 0.004, slide: 1 }, hint: "Old shot splits and slides apart" },

  { id: "zoomBlur", name: "Zoom Blur", category: "Hype", shader: T_SHADER.zoomBlur, duration: 0.35, params: { strength: 1 }, hint: "Radial blur bursts from the center" },
  { id: "smearLeft", name: "Smear Left", category: "Hype", shader: T_SHADER.dirBlur, duration: 0.3, params: { dirX: -1, dirY: 0, strength: 1 }, hint: "Directional blur smear" },
  { id: "smearUp", name: "Smear Up", category: "Hype", shader: T_SHADER.dirBlur, duration: 0.3, params: { dirX: 0, dirY: -1, strength: 1 }, hint: "Vertical blur smear" },

  { id: "starGlow", name: "Star Glow", category: "Stylized", shader: T_SHADER.shapeIris, duration: 0.6, params: { shape: 1, softness: 0.008, spin: 1, glow: 1, r: 1, g: 1, b: 1 }, hint: "Star reveal with a white-hot edge" },
  { id: "heartGlow", name: "Love Glow", category: "Stylized", shader: T_SHADER.shapeIris, duration: 0.7, params: { shape: 2, softness: 0.01, glow: 1, r: 1, g: 0.35, b: 0.6 }, hint: "Heart reveal with a pink glow" },
  { id: "neonDiamond", name: "Neon Diamond", category: "Stylized", shader: T_SHADER.shapeIris, duration: 0.6, params: { shape: 0, softness: 0.008, glow: 1, r: 0.2, g: 0.9, b: 1 }, hint: "Diamond with a cyan neon edge" },
  { id: "radar", name: "Radar", category: "Stylized", shader: T_SHADER.clock, duration: 0.6, params: { softness: 0.01, glow: 1, r: 0.4, g: 1, b: 0.6 }, hint: "Clock wipe with a glowing hand" },
  { id: "burn", name: "Burn", category: "Stylized", shader: T_SHADER.dissolve, duration: 0.7, params: { luma: 0, softness: 0.05, scale: 5, glow: 1, r: 1, g: 0.55, b: 0.15 }, hint: "Burns away with hot embers" },
];

// ------------------------------------------------------------------ Pro: effect-stack transitions
// Built like Alight Motion / After Effects pack transitions: a hard cut hidden inside whole-frame effects that are
// keyframed around it (zoom with mirrored edges, radial/directional/spin blur, warps, RGB split, shake, flash).
// Curves rush into the cut and explode out of it, which is where the "snap" comes from.
const IN = "cubicBezier 0.75 0 0.95 0.4", OUT = "cubicBezier 0.05 0.6 0.25 1";            // hard snap
const IN_S = "cubicBezier 0.5 0 0.85 0.45", OUT_S = "cubicBezier 0.15 0.55 0.4 1";        // softer
const K = (t: number, v: number, e?: string): MotionKey => (e ? { t, v, e } : { t, v });
/** a → b rushing into the cut over h seconds, jump, then c → d settling out over h2 seconds. */
const thru = (h: number, a: number, b: number, c: number, d: number, h2 = h, ein = IN, eout = OUT) => [K(-h, a, ein), K(-0.001, b), K(0, c, eout), K(h2, d)];
/** 0 → v into the cut, back to 0 after it. */
const peak = (hIn: number, hOut: number, v: number, ein = IN, eout = OUT) => [K(-hIn, 0, ein), K(0, v, eout), K(hOut, 0)];
/** Nothing before the cut, then v decaying to 0. */
const hit = (h: number, v: number, rest = 0) => [K(-0.002, rest), K(0, v, OUT), K(h, rest)];
const hold = (v: number) => [K(0, v)];
type Tracks = Partial<Record<PostChannel, MotionKey[]>>;
const pro = (id: string, name: string, duration: number, energy: 1 | 2 | 3, sfx: SfxKind, hint: string, tracks: Tracks, more: Partial<TransitionPreset> & { center?: [number, number]; flashColor?: [number, number, number] } = {}): TransitionPreset => {
  const { center, flashColor, ...rest } = more;
  return { id, name, category: "Pro", shader: T_SHADER.cut, duration, params: {}, hint, energy, sfx, post: { tracks, center, flashColor }, ...rest };
};
const whip = (id: string, name: string, dx: number, dy: number): TransitionPreset => pro(id, name, 0.36, 2, "whoosh", "Whip pan with motion blur; the edges wrap so nothing goes black", {
  x: thru(0.18, 0, 0.6 * dx, -0.6 * dx, 0), y: thru(0.18, 0, 0.6 * dy, -0.6 * dy, 0),
  dirBlur: peak(0.18, 0.18, 0.24), dirAngle: hold(dy ? 90 : 0), rgb: peak(0.12, 0.12, 8),
});

const PRO: TransitionPreset[] = [
  pro("proRushZoom", "Rush Zoom", 0.5, 3, "whooshLong", "Rushes into the lens and bursts out of the next shot", {
    zoom: thru(0.25, 1, 2.6, 0.5, 1), zoomBlur: peak(0.22, 0.22, 0.55), rgb: peak(0.15, 0.2, 14), exposure: peak(0.12, 0.15, 0.35) }),
  pro("proDropHit", "Drop Hit", 0.7, 3, "impact", "Zoom through + white flash + shake: made for the drop", {
    zoom: thru(0.3, 1, 2.2, 0.55, 1, 0.3), zoomBlur: peak(0.25, 0.25, 0.5), flash: peak(0.08, 0.25, 0.85), shake: hit(0.35, 0.03),
    rgb: peak(0.15, 0.3, 24), exposure: peak(0.1, 0.2, 0.6) }),
  pro("proSpinZoom", "Spin Zoom", 0.55, 3, "whooshLong", "Spins and zooms through the cut with spin blur", {
    rotation: thru(0.275, 0, 120, -120, 0), zoom: thru(0.275, 1, 1.8, 0.6, 1), spinBlur: peak(0.25, 0.25, 50), zoomBlur: peak(0.2, 0.2, 0.3), rgb: peak(0.15, 0.15, 12) }),
  pro("proSpin360", "Spin 360", 0.5, 2, "whoosh", "A full turn with heavy spin blur", {
    rotation: thru(0.25, 0, 180, -180, 0), spinBlur: peak(0.22, 0.22, 70), zoom: thru(0.25, 1, 1.15, 1.15, 1) }),
  pro("proPullBack", "Pull Back", 0.5, 2, "whoosh", "Pulls away from the shot and lands in the next one", {
    zoom: thru(0.25, 1, 0.45, 2.2, 1), zoomBlur: peak(0.2, 0.22, 0.45), rgb: peak(0.15, 0.15, 10) }),
  whip("proWhipLeft", "Whip Pan Left", -1, 0),
  whip("proWhipRight", "Whip Pan Right", 1, 0),
  whip("proWhipUp", "Whip Pan Up", 0, -1),
  whip("proWhipDown", "Whip Pan Down", 0, 1),
  pro("proShakeHit", "Shake Hit", 0.9, 3, "impact", "Hard cut that lands with a punch, shake and RGB hit", {
    shake: hit(0.45, 0.035), zoom: hit(0.3, 1.18, 1), rgb: hit(0.3, 22), exposure: hit(0.12, 0.9) }),
  pro("proFisheye", "Fisheye Punch", 0.4, 3, "impact", "Lens bends outward and snaps into the next shot", {
    lens: thru(0.2, 0, 0.9, 0.9, 0), zoom: thru(0.2, 1, 1.6, 1.3, 1), zoomBlur: peak(0.18, 0.18, 0.35), shake: hit(0.2, 0.02) }),
  pro("proTwirl", "Twirl Warp", 0.6, 2, "whoosh", "Twists the picture into a swirl and unwinds into the next", {
    twirl: thru(0.3, 0, 220, -220, 0), twirlRadius: hold(0.75), zoom: thru(0.3, 1, 1.3, 1.3, 1), zoomBlur: peak(0.25, 0.25, 0.2) }),
  pro("proBulge", "Bulge Pop", 0.45, 2, "hit", "The centre swells like a bubble, then pops", {
    bulge: thru(0.225, 0, 0.85, 0.85, 0), zoom: thru(0.225, 1, 1.25, 1.25, 1), rgb: peak(0.15, 0.15, 16), exposure: peak(0.1, 0.15, 0.3) }),
  pro("proPinch", "Pinch Through", 0.5, 2, "whooshLong", "Sucks into the centre and bulges out into the next shot", {
    bulge: thru(0.25, 0, -0.85, 0.85, 0), zoom: thru(0.25, 1, 0.85, 1.3, 1), zoomBlur: peak(0.2, 0.2, 0.25) }),
  pro("proGlitchHit", "Glitch Hit", 0.4, 2, "glitch", "Digital tear, RGB split and jitter on the cut", {
    glitch: peak(0.1, 0.25, 0.9), rgb: peak(0.1, 0.25, 30), shake: peak(0.08, 0.2, 0.015) }),
  pro("proFlashZoom", "Flash Zoom", 0.5, 2, "hit", "White flash that punches into the next shot", {
    flash: peak(0.12, 0.25, 1), zoom: thru(0.25, 1, 1.15, 1.25, 1), exposure: peak(0.12, 0.2, 0.5) }),
  pro("proLiquid", "Liquid Wave", 0.7, 1, "swish", "Ripples and melts into the next shot", {
    wave: peak(0.35, 0.35, 0.045, IN_S, OUT_S), waveFreq: hold(4), exposure: peak(0.3, 0.3, 0.15, IN_S, OUT_S) }, { shader: T_SHADER.crossfade }),
  pro("proSoftSlide", "Soft Slide", 0.6, 1, "swish", "Gentle slide with a touch of motion blur", {
    x: thru(0.3, 0, -0.3, 0.3, 0, 0.3, IN_S, OUT_S), dirBlur: peak(0.25, 0.25, 0.08, IN_S, OUT_S), dirAngle: hold(0) }),
  pro("proDreamZoom", "Dream Zoom", 0.8, 1, "whooshLong", "Soft glowing zoom dissolve", {
    zoom: thru(0.4, 1, 1.25, 0.85, 1, 0.4, IN_S, OUT_S), zoomBlur: peak(0.35, 0.35, 0.25, IN_S, OUT_S), exposure: peak(0.35, 0.35, 0.45, IN_S, OUT_S) }, { shader: T_SHADER.crossfade }),
];
TRANSITIONS.splice(1, 0, ...PRO);

// ------------------------------------------------------------------ Real 3D: the shots themselves turn in perspective
// The outgoing shot animates up to the cut (motionOut), the incoming one from the cut (motionIn); rotX / rotY in
// degrees and z in frame heights go through the 3D renderer, so they get true perspective and motion blur.
const K3 = (t: number, v: number, e?: string) => ({ t, v, ...(e ? { e } : {}) });
const EO3 = "cubicBezier 0.55 0 0.9 0.45", EI3 = "cubicBezier 0.1 0.55 0.45 1";
const r3 = (id: string, name: string, hint: string, d: number, energy: 1 | 2 | 3, sfx: SfxKind, out: MotionTracks, inn: MotionTracks): TransitionPreset =>
  ({ id, name, category: "3D", shader: T_SHADER.cut, duration: d, params: {}, hint, energy, sfx, motionOut: { duration: d / 2, tracks: out }, motionIn: { duration: d / 2, tracks: inn } });
const h2 = 0.5; // keys are fractions of each half, scaled below
const scaleTracks = (t: MotionTracks, d: number): MotionTracks => Object.fromEntries(Object.entries(t).map(([k, ks]) => [k, ks!.map((x) => ({ ...x, t: x.t * d }))]));
const R3 = (id: string, name: string, hint: string, d: number, energy: 1 | 2 | 3, sfx: SfxKind, out: MotionTracks, inn: MotionTracks) =>
  r3(id, name, hint, d, energy, sfx, scaleTracks(out, d * h2), scaleTracks(inn, d * h2));
// both shots turn at once over the whole transition (keys are fractions of it): a real cube
const EC = "cubicBezier 0.6 0 0.3 1";
const RT = (id: string, name: string, hint: string, d: number, energy: 1 | 2 | 3, sfx: SfxKind, out: MotionTracks, inn: MotionTracks): TransitionPreset =>
  ({ ...r3(id, name, hint, d, energy, sfx, scaleTracks(out, d), scaleTracks(inn, d)), shader: T_SHADER.both, together: true, motionOut: { duration: d, tracks: scaleTracks(out, d) }, motionIn: { duration: d, tracks: scaleTracks(inn, d) } });
export const TRANSITIONS_3D: TransitionPreset[] = [
  R3("real3dFlip", "3D Card Flip", "The shot flips over like a card to reveal the next one", 0.5, 2, "whoosh",
    { rotY: [K3(0, 0, EO3), K3(1, 90)], mblur: [K3(0, 1.4)] }, { rotY: [K3(0, -90, EI3), K3(1, 0)], mblur: [K3(0, 1.4)] }),
  R3("real3dFlipV", "3D Flip Over", "Flips top over bottom", 0.5, 2, "whoosh",
    { rotX: [K3(0, 0, EO3), K3(1, -90)], mblur: [K3(0, 1.4)] }, { rotX: [K3(0, 90, EI3), K3(1, 0)], mblur: [K3(0, 1.4)] }),
  R3("real3dSpin", "3D Spin Turn", "Spins round in depth with a zoom back", 0.6, 3, "whooshLong",
    { rotY: [K3(0, 0, EO3), K3(1, 90)], z: [K3(0, 0, EO3), K3(1, 0.6)], mblur: [K3(0, 1.6)] }, { rotY: [K3(0, -90, EI3), K3(1, 0)], z: [K3(0, 0.6, EI3), K3(1, 0)], mblur: [K3(0, 1.6)] }),
  R3("real3dDoor", "3D Door Swing", "Swings away like a door on its left edge, the next shot swings in on its right", 0.6, 2, "swish",
    { pivotX: [K3(0, -0.5)], rotY: [K3(0, 0, EO3), K3(1, 90)], mblur: [K3(0, 1.2)] }, { pivotX: [K3(0, 0.5)], rotY: [K3(0, 90, EI3), K3(1, 0)], mblur: [K3(0, 1.2)] }),
  RT("real3dCube", "3D Cube", "Turns like a cube to the next side (to the left)", 0.6, 2, "whoosh",
    { pivotZ: [K3(0, 0.5)], rotY: [K3(0, 0, EC), K3(1, -90)], scale: [K3(0, 1, "smooth"), K3(0.5, 0.9, "smooth"), K3(1, 1)], mblur: [K3(0, 1.4)] }, { pivotZ: [K3(0, 0.5)], rotY: [K3(0, 90, EC), K3(1, 0)], scale: [K3(0, 1, "smooth"), K3(0.5, 0.9, "smooth"), K3(1, 1)], mblur: [K3(0, 1.4)] }),
  RT("real3dCubeR", "3D Cube Right", "Turns like a cube to the right", 0.6, 2, "whoosh",
    { pivotZ: [K3(0, 0.5)], rotY: [K3(0, 0, EC), K3(1, 90)], scale: [K3(0, 1, "smooth"), K3(0.5, 0.9, "smooth"), K3(1, 1)], mblur: [K3(0, 1.4)] }, { pivotZ: [K3(0, 0.5)], rotY: [K3(0, -90, EC), K3(1, 0)], scale: [K3(0, 1, "smooth"), K3(0.5, 0.9, "smooth"), K3(1, 1)], mblur: [K3(0, 1.4)] }),
  RT("real3dCubeUp", "3D Cube Up", "Rolls up like a cube to the next side", 0.6, 2, "whoosh",
    { pivotZh: [K3(0, 0.5)], rotX: [K3(0, 0, EC), K3(1, 90)], scale: [K3(0, 1, "smooth"), K3(0.5, 0.9, "smooth"), K3(1, 1)], mblur: [K3(0, 1.4)] }, { pivotZh: [K3(0, 0.5)], rotX: [K3(0, -90, EC), K3(1, 0)], scale: [K3(0, 1, "smooth"), K3(0.5, 0.9, "smooth"), K3(1, 1)], mblur: [K3(0, 1.4)] }),
  R3("real3dZoomThrough", "3D Zoom Through", "Rushes past the camera into the next shot coming from far away — drop energy", 0.45, 3, "whooshLong",
    { z: [K3(0, 0, EO3), K3(1, -0.85)], opacity: [K3(0.6, 1), K3(1, 0)], blur: [K3(0.4, 0), K3(1, 0.5)], mblur: [K3(0, 1.8)] },
    { z: [K3(0, 2.5, EI3), K3(1, 0)], rotX: [K3(0, 12, EI3), K3(1, 0)], mblur: [K3(0, 1.8)] }),
  R3("real3dPage", "3D Page Flip", "Flips up and over like a calendar page", 0.55, 2, "swish",
    { pivotY: [K3(0, -0.5)], rotX: [K3(0, 0, EO3), K3(1, -95)], mblur: [K3(0, 1.2)] }, { opacity: [K3(0, 1), K3(1, 1)] }),
  R3("real3dFold", "3D Fold Down", "Folds down and away, the next shot rises in", 0.5, 2, "whoosh",
    { rotX: [K3(0, 0, EO3), K3(1, 80)], y: [K3(0, 0, EO3), K3(1, 0.35)], mblur: [K3(0, 1.3)] }, { rotX: [K3(0, -80, EI3), K3(1, 0)], y: [K3(0, -0.35, EI3), K3(1, 0)], mblur: [K3(0, 1.3)] }),
  R3("real3dPushBack", "3D Push Back", "The shot tilts and falls back into the distance", 0.6, 2, "whooshLong",
    { z: [K3(0, 0, EO3), K3(1, 2.5)], rotX: [K3(0, 0, EO3), K3(1, 25)], opacity: [K3(0.6, 1), K3(1, 0.4)], mblur: [K3(0, 1.2)] }, { z: [K3(0, -0.5, EI3), K3(1, 0)], opacity: [K3(0, 0.5), K3(0.3, 1)], mblur: [K3(0, 1.2)] }),
  R3("real3dTumble", "3D Tumble", "Tumbles away on two axes — big drop energy", 0.55, 3, "impact",
    { rotY: [K3(0, 0, EO3), K3(1, 70)], rotX: [K3(0, 0, EO3), K3(1, -40)], z: [K3(0, 0, EO3), K3(1, 0.8)], mblur: [K3(0, 1.8)] },
    { rotY: [K3(0, -70, EI3), K3(1, 0)], rotX: [K3(0, 40, EI3), K3(1, 0)], z: [K3(0, 0.8, EI3), K3(1, 0)], mblur: [K3(0, 1.8)] }),
  R3("real3dSwingIn", "3D Swing In", "The next shot swings in from the side and settles", 0.5, 1, "swish",
    { opacity: [K3(0, 1), K3(1, 1)] }, { rotY: [K3(0, 60, EI3), K3(1, 0)], x: [K3(0, 0.3, EI3), K3(1, 0)], scale: [K3(0, 0.85, EI3), K3(1, 1)], mblur: [K3(0, 1)] }),
];
TRANSITIONS.push(...TRANSITIONS_3D);

// how big each older transition feels, and the sound that suits it
const OLD_FEEL: Record<number, [1 | 2 | 3, SfxKind]> = {
  [T_SHADER.whip]: [2, "whoosh"], [T_SHADER.push]: [2, "swish"], [T_SHADER.stretch]: [2, "swish"], [T_SHADER.zoomIn]: [3, "whooshLong"], [T_SHADER.zoomOut]: [2, "whoosh"],
  [T_SHADER.spin]: [3, "whooshLong"], [T_SHADER.impact]: [3, "impact"], [T_SHADER.flash]: [2, "hit"], [T_SHADER.glitch]: [2, "glitch"], [T_SHADER.pixelate]: [2, "glitch"],
  [T_SHADER.zoomBlur]: [3, "whooshLong"], [T_SHADER.dirBlur]: [2, "whoosh"], [T_SHADER.cube]: [2, "whoosh"], [T_SHADER.flip]: [2, "whoosh"], [T_SHADER.door]: [2, "swish"], [T_SHADER.tiltPush]: [2, "whoosh"],
};
for (const t of TRANSITIONS) {
  if (t.energy && t.sfx) continue;
  const f = OLD_FEEL[t.shader] || [1, "swish"];
  t.energy ??= t.id === "cut" ? 1 : f[0]; t.sfx ??= f[1];
}
