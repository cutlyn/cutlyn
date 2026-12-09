import type { TextStyle, TextAnim, MotionAnchor, MotionTracks } from "../types";

export const FONTS = ["Helvetica Neue", "Arial", "Arial Black", "Impact", "Futura", "Avenir Next", "Avenir Next Condensed",
  "Gill Sans", "Georgia", "Didot", "Baskerville", "Copperplate", "Menlo", "American Typewriter", "Marker Felt", "Optima", "Rockwell", "Trebuchet MS"];

export const ANIM_IN: { id: string; name: string; group: string }[] = [
  { id: "none", name: "None", group: "Whole text" }, { id: "fade", name: "Fade", group: "Whole text" }, { id: "blurIn", name: "Blur In", group: "Whole text" },
  { id: "pop", name: "Pop", group: "Whole text" }, { id: "slideUp", name: "Slide Up", group: "Whole text" }, { id: "zoomOut", name: "Zoom Out", group: "Whole text" },
  { id: "flicker", name: "Neon Flicker", group: "Whole text" },
  { id: "wordBuild", name: "Word Build", group: "Word by word" }, { id: "wordPop", name: "Word Pop", group: "Word by word" }, { id: "glitch", name: "Glitch", group: "Word by word" },
  { id: "typewriter", name: "Typewriter", group: "Letter by letter" }, { id: "letterPop", name: "Letter Pop", group: "Letter by letter" },
  { id: "letterDrop", name: "Letter Drop", group: "Letter by letter" }, { id: "letterRise", name: "Letter Rise", group: "Letter by letter" },
  { id: "letterFade", name: "Letter Fade", group: "Letter by letter" }, { id: "letterFlip", name: "Letter Flip", group: "Letter by letter" },
  { id: "letterSpin", name: "Letter Spin", group: "Letter by letter" }, { id: "letterSlide", name: "Letter Slide", group: "Letter by letter" },
  { id: "letterZoom", name: "Letter Zoom", group: "Letter by letter" }, { id: "letterRandom", name: "Random Flicker", group: "Letter by letter" },
  { id: "scramble", name: "Scramble", group: "Letter by letter" },
];
export const ANIM_OUT: { id: string; name: string; group: string }[] = [
  { id: "none", name: "None", group: "Whole text" }, { id: "fade", name: "Fade", group: "Whole text" }, { id: "blurOut", name: "Blur Out", group: "Whole text" },
  { id: "slideDown", name: "Slide Down", group: "Whole text" }, { id: "pop", name: "Pop Out", group: "Whole text" },
  { id: "letterFadeOut", name: "Letter Fade", group: "Letter by letter" }, { id: "letterFall", name: "Letters Fall", group: "Letter by letter" },
  { id: "letterRiseOut", name: "Letters Rise", group: "Letter by letter" }, { id: "letterPopOut", name: "Letter Pop Out", group: "Letter by letter" },
  { id: "letterScatter", name: "Scatter", group: "Letter by letter" }, { id: "scrambleOut", name: "Scramble Out", group: "Letter by letter" },
];
/** Movement while the text is on screen. */
export const TEXT_LOOPS = [
  { id: "none", name: "None" }, { id: "wave", name: "Wave" }, { id: "bounce", name: "Bounce" }, { id: "jitter", name: "Jitter" }, { id: "pulse", name: "Pulse" },
  { id: "swing", name: "Swing" }, { id: "float", name: "Float" }, { id: "rainbow", name: "Rainbow" }, { id: "shine", name: "Shine" },
];
export const LETTER_ORDERS = [{ id: "ltr", name: "Left → right" }, { id: "rtl", name: "Right → left" }, { id: "center", name: "From center" }, { id: "edges", name: "From edges" }, { id: "random", name: "Random" }];

const base: TextStyle = {
  font: "Helvetica Neue", weight: 700, size: 96, color: "#ffffff", letterSpacing: 0.05, uppercase: false, italic: false,
  glow: 0, glowColor: "#ffffff", stroke: 0, strokeColor: "#000000", shadow: 0.4, box: false, boxColor: "#000000", boxOpacity: 0.7,
  x: 0.5, y: 0.5, align: "center", lineHeight: 1.15, accentWords: [], accentColor: "#ff4b3a",
};
export interface TextPreset {
  id: string; name: string; sample: string; style: TextStyle; anim: TextAnim;
  /** Keyframed animations added along with the style (imported Alight Motion text). */
  motions?: { name: string; anchor: MotionAnchor; duration: number; tracks: MotionTracks }[];
  effects?: { type: string; params?: Record<string, number> }[]; source?: string;
}
const T = (id: string, name: string, sample: string, s: Partial<TextStyle>, a: Partial<TextAnim>): TextPreset =>
  ({ id, name, sample, style: { ...base, ...s }, anim: { in: "fade", out: "fade", inDur: 0.35, outDur: 0.25, ...a } });

export const TEXT_PRESETS: TextPreset[] = [
  T("villainGlow", "Villain Glow", "HELL ANSWERS TO ME", { font: "Arial", weight: 800, size: 92, letterSpacing: 0.36, uppercase: true, glow: 0.8, glowColor: "#ffffff", shadow: 0, accentWords: [0], accentColor: "#ff4b3a" }, { in: "wordBuild", out: "fade" }),
  T("hypeSub", "Hype Subtitle", "But there are just", { font: "Helvetica Neue", weight: 800, size: 84, italic: true, color: "#f5d90a", box: true, boxColor: "#0b0b0b", boxOpacity: 0.75, y: 0.82, letterSpacing: 0, shadow: 0 }, { in: "wordPop", out: "none", inDur: 0.18 }),
  T("minimalCaps", "Minimal Caps", "ALL OF YOU", { font: "Helvetica Neue", weight: 700, size: 44, letterSpacing: 0.28, uppercase: true, shadow: 0.6 }, { in: "wordBuild", out: "fade" }),
  T("impact", "Impact Bold", "LET'S GO", { font: "Impact", weight: 400, size: 150, uppercase: true, stroke: 8, strokeColor: "#000000", shadow: 0.8, letterSpacing: 0.02 }, { in: "pop", out: "pop", inDur: 0.22 }),
  T("neon", "Neon Sign", "after hours", { font: "Avenir Next", weight: 600, size: 110, color: "#ff5ad8", glow: 1.4, glowColor: "#ff3dc8", letterSpacing: 0.06, shadow: 0 }, { in: "flicker", out: "fade", inDur: 0.6 }),
  T("cinematic", "Cinematic Serif", "THE BEGINNING", { font: "Didot", weight: 400, size: 80, letterSpacing: 0.45, uppercase: true, shadow: 0.3 }, { in: "blurIn", out: "blurOut", inDur: 0.9, outDur: 0.6 }),
  T("glitchTitle", "Glitch Title", "SYSTEM FAILURE", { font: "Menlo", weight: 700, size: 76, letterSpacing: 0.12, uppercase: true, color: "#7cffb0", glow: 0.4, glowColor: "#00ff88" }, { in: "glitch", out: "fade", inDur: 0.5 }),
  T("kinetic", "Kinetic Pop", "every word hits", { font: "Avenir Next Condensed", weight: 800, size: 120, uppercase: true, letterSpacing: 0.01, stroke: 0, shadow: 0.7 }, { in: "wordPop", out: "fade", inDur: 0.15 }),
  T("lowerThird", "Lower Third", "Victor Von Doom", { font: "Avenir Next", weight: 600, size: 56, box: true, boxColor: "#111111", boxOpacity: 0.8, y: 0.78, x: 0.5, letterSpacing: 0.04, shadow: 0 }, { in: "slideUp", out: "slideDown" }),
  T("typewriter", "Typewriter", "loading memories...", { font: "American Typewriter", weight: 400, size: 70, letterSpacing: 0.02, shadow: 0.5 }, { in: "typewriter", out: "fade", inDur: 1.2 }),
  T("outline", "Outline", "OUTLINE", { font: "Arial Black", weight: 900, size: 130, color: "rgba(0,0,0,0)", stroke: 4, strokeColor: "#ffffff", letterSpacing: 0.08, uppercase: true, shadow: 0 }, { in: "zoomOut", out: "fade" }),
  T("letterPop", "Letter Pop", "POP OFF", { font: "Avenir Next", weight: 800, size: 130, uppercase: true, letterSpacing: 0.04, shadow: 0.6 }, { in: "letterPop", out: "letterPopOut", inDur: 0.6, outDur: 0.4 }),
  T("dropIn", "Drop In", "LANDED", { font: "Impact", weight: 400, size: 150, uppercase: true, letterSpacing: 0.04, stroke: 6, strokeColor: "#000000", shadow: 0.7 }, { in: "letterDrop", out: "letterFall", inDur: 0.8, outDur: 0.6 }),
  T("sunsetGrad", "Sunset Gradient", "golden hour", { font: "Avenir Next", weight: 800, size: 120, color: "#ffd36e", gradient: true, gradMid: "#ff7a59", gradColor: "#c13cff", gradAngle: 0, glow: 0.35, glowColor: "#ff6a5a", letterSpacing: 0.02, shadow: 0 }, { in: "letterRise", out: "letterFadeOut", inDur: 0.9, outDur: 0.5 }),
  T("chromeShine", "Chrome Shine", "LEGEND", { font: "Futura", weight: 800, size: 140, color: "#ffffff", gradient: true, gradMid: "#8c96a8", gradColor: "#e9eef7", gradAngle: 90, letterSpacing: 0.12, uppercase: true, shadow: 0.6 }, { in: "letterZoom", out: "fade", inDur: 0.7, loop: "shine", loopSpeed: 1 }),
  T("decode", "Decode", "ACCESS GRANTED", { font: "Menlo", weight: 700, size: 70, color: "#7cffb0", glow: 0.5, glowColor: "#00ff88", letterSpacing: 0.1, uppercase: true, shadow: 0 }, { in: "scramble", out: "scrambleOut", inDur: 1.1, outDur: 0.5, order: "random" }),
  T("wavy", "Wavy", "vibes only", { font: "Marker Felt", weight: 700, size: 120, color: "#7cf0ff", stroke: 5, strokeColor: "#001040", shadow: 0.5, letterSpacing: 0.02 }, { in: "letterFlip", out: "letterScatter", inDur: 0.7, outDur: 0.5, loop: "wave" }),
  T("rainbow", "Rainbow", "PARTY", { font: "Arial Black", weight: 900, size: 140, uppercase: true, letterSpacing: 0.06, glow: 0.4, glowColor: "#ffffff", shadow: 0.5 }, { in: "letterSpin", out: "letterPopOut", inDur: 0.7, outDur: 0.4, loop: "rainbow", order: "center" }),
  T("block3d", "3D Block", "BIG NEWS", { font: "Arial Black", weight: 900, size: 140, uppercase: true, color: "#ffd400", stroke: 3, strokeColor: "#1a1a1a", extrude: 0.12, extrudeColor: "#d83a00", extrudeAngle: 60, shadow: 0.6, shadowDist: 0.1, shadowBlur: 0.5, letterSpacing: 0.03 }, { in: "pop", out: "pop", inDur: 0.3 }),
  T("neonTube", "Neon Tube", "OPEN LATE", { font: "Avenir Next", weight: 500, size: 120, color: "#fff3fb", stroke: 2.5, strokeColor: "#ff4fd8", glow: 1.2, glowColor: "#ff2bd0", shadow: 0, uppercase: true, letterSpacing: 0.08 }, { in: "flicker", out: "fade", inDur: 0.7 }),
  T("doubleOutline", "Double Outline", "NO MERCY", { font: "Impact", weight: 400, size: 150, uppercase: true, color: "#ffffff", stroke: 6, strokeColor: "#000000", stroke2: 5, stroke2Color: "#ff2d55", shadow: 0.5, letterSpacing: 0.03 }, { in: "wordPop", out: "fade", inDur: 0.2 }),
  T("softShadow", "Soft Shadow Title", "the last stand", { font: "Didot", weight: 700, size: 110, color: "#ffffff", shadow: 0.9, shadowDist: 0.08, shadowBlur: 0.8, shadowAngle: 100, letterSpacing: 0.04 }, { in: "blurIn", out: "blurOut", inDur: 0.8, outDur: 0.5 }),
  // 3D titles: real 3D in-animations (turn in perspective around the words) on chunky styles
  { ...T("flip3dTitle", "3D Flip Title", "LEGENDARY", { font: "Arial Black", weight: 900, size: 130, uppercase: true, color: "#ffffff", extrude: 0.08, extrudeColor: "#5a5a6a", extrudeAngle: 90, shadow: 0.7, shadowDist: 0.12, shadowBlur: 0.6, letterSpacing: 0.04 }, { in: "fade", out: "fade", inDur: 0.05, outDur: 0.3 }),
    motions: [{ name: "3D Flip In", anchor: "in", duration: 0.6, tracks: { rotX: [{ t: 0, v: -100, e: "cubicBezier 0.2 0 0 1" }, { t: 0.6, v: 0 }], mblur: [{ t: 0, v: 1.3 }] } }] },
  { ...T("swing3dTitle", "3D Swing Title", "NO WAY HOME", { font: "Impact", weight: 400, size: 140, uppercase: true, color: "#ffd400", stroke: 4, strokeColor: "#111111", extrude: 0.1, extrudeColor: "#b33a00", extrudeAngle: 60, shadow: 0.6, letterSpacing: 0.03 }, { in: "fade", out: "fade", inDur: 0.05, outDur: 0.3 }),
    motions: [{ name: "3D Swing In", anchor: "in", duration: 0.7, tracks: { rotY: [{ t: 0, v: 80, e: "cubicBezier 0.2 0 0 1" }, { t: 0.7, v: 0 }], mblur: [{ t: 0, v: 1.2 }] } },
      { name: "3D Sway", anchor: "loop", duration: 4, tracks: { rotY: [{ t: 0, v: -6, e: "ease" }, { t: 2, v: 6, e: "ease" }, { t: 4, v: -6 }] } }] },
  { ...T("depth3dTitle", "3D Fly-In Title", "CHAPTER ONE", { font: "Didot", weight: 700, size: 120, uppercase: true, color: "#f4f1ea", glow: 0.5, glowColor: "#ffd9a0", letterSpacing: 0.25, shadow: 0 }, { in: "fade", out: "blurOut", inDur: 0.05, outDur: 0.5 }),
    motions: [{ name: "3D Fly In", anchor: "in", duration: 1, tracks: { z: [{ t: 0, v: 5, e: "cubicBezier 0.16 1 0.3 1" }, { t: 1, v: 0 }], rotX: [{ t: 0, v: 55, e: "cubicBezier 0.16 1 0.3 1" }, { t: 1, v: 0 }], opacity: [{ t: 0, v: 0 }, { t: 0.3, v: 1 }] } }] },
  { ...T("tilt3dTitle", "3D Perspective Title", "DOOMSDAY", { font: "Arial Black", weight: 900, size: 160, uppercase: true, color: "#e8f6ff", glow: 0.8, glowColor: "#3fb6ff", extrude: 0.06, extrudeColor: "#0a2a4a", extrudeAngle: 90, letterSpacing: 0.02, shadow: 0 }, { in: "blurIn", out: "fade", inDur: 0.4 }),
    motions: [{ name: "3D Tilt", anchor: "loop", duration: 6, tracks: { rotX: [{ t: 0, v: 28 }, { t: 6, v: 22 }], rotY: [{ t: 0, v: -14, e: "ease" }, { t: 6, v: 10 }] } }] },
  T("goldTitle", "Gold Title", "KNEEL", { font: "Copperplate", weight: 700, size: 120, color: "#ffcf6a", glow: 0.55, glowColor: "#ffb020", letterSpacing: 0.3, uppercase: true }, { in: "blurIn", out: "fade" }),
];
