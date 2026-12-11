export type TrackKind = "video" | "text" | "audio";
export interface Track {
  id: string; kind: TrackKind; name: string; muted: boolean; hidden: boolean; locked: boolean;
  /** a video track drawn in front of the text tracks (subject cutouts, so text sits behind the person) */
  front?: boolean;
  /** solo: while any track of its group (pictures / sound) is soloed, only soloed ones show or play */
  solo?: boolean;
}

export type MediaKind = "video" | "audio" | "image";
export interface Thumbs { sprite: string; count: number; interval: number; tileW: number; tileH: number; }
export interface BeatInfo { bpm: number; offset: number; beats: number[]; strong: number[]; drops: number[]; confidence: number; }
export interface Media {
  id: string; name: string; path: string; proxy?: string; kind: MediaKind;
  duration: number; width: number; height: number; fps: number; hasAudio: boolean;
  status: "probing" | "proxying" | "ready" | "error"; progress: number; error?: string;
  thumbs?: Thumbs; beats?: BeatInfo;
  /** made by voice separation: which half of the original it holds */
  separated?: "voice" | "music";
  /** made by smooth slow-mo (in-between frames) from this media id */
  smoothOf?: string;
  /** a backwards copy made for a reversed clip */
  reverseOf?: string;
  /** a subject cutout (video with a transparent background), made from this media id */
  cutoutOf?: string;
  /** a sharper (AI upscaled) copy of part of this media id */
  sharpOf?: string;
  /** a stabilised copy of part of this media id */
  steadyOf?: string;
}

/** Sound effects on a clip. */
export interface AudioFx {
  /** reverb: mix 0..1, size 0..1 (room → cathedral) */
  reverb?: { mix: number; size?: number };
  /** low end, dB (−12..+15) */
  bass?: number;
  /** highs, dB (−12..+12) */
  treble?: number;
  /** 0..1: how muffled (through a wall) */
  muffle?: number;
  /** seconds from the clip's start when the muffle lifts (for "muffled until the drop") */
  muffleUntil?: number;
  echo?: { mix: number; time?: number; feedback?: number };
  /** 0..1: sound circles around the listener (8D) */
  pan8d?: number;
  /** thin phone/radio sound */
  phone?: boolean;
  /** which preset it came from (for the panel) */
  preset?: string;
}

export type RampId = "none" | "velocity" | "rampDown" | "smooth" | "bullet" | "freezeEnd" | "custom";
export type Blend = "normal" | "screen" | "add" | "multiply";

export interface Adjust {
  exposure: number; contrast: number; saturation: number; temperature: number; tint: number;
  fade: number; vignette: number; grain: number; soften: number; bloom: number; sharpen: number;
  mono: number; monoTint: [number, number, number];
  lift: [number, number, number]; gain: [number, number, number];
  /** tone curves (points 0..1): m = all channels, then r / g / b */
  curves?: Curves;
  /** per-colour adjustments: 8 ranges (see HSL_RANGES) × [hue shift, saturation, lightness], each −1..1 */
  hsl?: number[];
  /** a 3D LUT from the LUT library, blended in by amount 0..1 */
  lut?: { id: string; name?: string; amount: number };
}
export type CurvePoint = [number, number];
export interface Curves { m?: CurvePoint[]; r?: CurvePoint[]; g?: CurvePoint[]; b?: CurvePoint[] }
export interface LookRef { id: string; amount: number; }
export interface EffectInst { uid: string; type: string; enabled: boolean; params: Record<string, number>;
  /** animated settings: keyframes per param key, times in seconds from the clip's start (see engine/keys.ts) */
  keys?: Record<string, Keyframe[]>; }
export interface TransitionInst { type: string; duration: number; params: Record<string, number>; }

export interface TextStyle {
  font: string; weight: number; size: number; color: string; letterSpacing: number; uppercase: boolean; italic: boolean;
  glow: number; glowColor: string; stroke: number; strokeColor: string; shadow: number;
  box: boolean; boxColor: string; boxOpacity: number; x: number; y: number; align: "left" | "center" | "right"; lineHeight: number;
  accentWords: number[]; accentColor: string;
  /** Gradient fill across the whole text: from `color` (through `gradMid`) to `gradColor`, at `gradAngle` degrees (0 = left→right). */
  gradient?: boolean; gradColor?: string; gradMid?: string; gradAngle?: number;
  /** Drop shadow: distance (× font size), softness 0..1, angle in degrees (90 = straight down), colour. Strength is `shadow`. */
  shadowDist?: number; shadowBlur?: number; shadowAngle?: number; shadowColor?: string;
  /** 3D extrusion: depth (× font size, 0 = off), colour of the sides, direction in degrees (45 = down-right). */
  extrude?: number; extrudeColor?: string; extrudeAngle?: number;
  /** A second, outer outline around the first one (same units as stroke). */
  stroke2?: number; stroke2Color?: string;
}
export interface TextAnim {
  in: string; out: string; inDur: number; outDur: number; wordTimes?: number[];
  /** Letter order for per-letter animations: ltr (default), rtl, center, edges, random. */
  order?: string;
  /** Movement while on screen: wave, bounce, jitter, pulse, swing, float, rainbow, shine. */
  loop?: string; loopAmt?: number; loopSpeed?: number;
}
export interface TextData { content: string; style: TextStyle; anim: TextAnim; presetId?: string; }

/** A user keyframe. `e` is the easing of the move that starts here (an id from EASES in engine/motion.ts); none = Smooth. */
export type ShapeKind = "rect" | "ellipse" | "triangle" | "diamond" | "star" | "heart" | "hexagon" | "ring" | "line" | "arrow";
/** A drawn shape layer. Sizes are fractions of the frame's short side; x/y are the centre as fractions of the frame. */
export interface ShapeData {
  type: ShapeKind; x: number; y: number; w: number; h: number; rotation: number;
  fill: boolean; color: string; gradient?: boolean; gradColor?: string; gradAngle?: number;
  stroke: number; strokeColor: string; corner: number; points: number; inner: number;
  glow: number; glowColor: string;
  /** Seconds to draw the outline on at the start / off at the end (0 = off). */
  drawOn: number; drawOff: number;
}
export type MaskShape = "rect" | "ellipse" | "diamond" | "star" | "heart" | "hexagon" | "triangle" | "text" | "path" | "split";
/** Mask settings that can be keyframed (times are clip-local seconds). */
export type MaskProp = "x" | "y" | "w" | "h" | "rotation" | "feather" | "expand" | "opacity";
/** Shows a clip only inside (or outside) a shape, in frame space. Sizes as for ShapeData. */
export interface MaskData {
  enabled: boolean; shape: MaskShape; x: number; y: number; w: number; h: number; rotation: number; corner: number;
  feather: number; invert: boolean;
  /** For text masks: the words cut out of the clip. */
  text?: string; font?: string; weight?: number;
  /** Animated reveal at the start / hide at the end. */
  reveal: string; revealDur: number; hide: string; hideDur: number;
  /** how it combines with the masks above it in the list (default add) */
  mode?: "add" | "subtract" | "intersect";
  /** 0..1 (default 1) */
  opacity?: number;
  /** grow (+) or shrink (−) the edge, as a fraction of the frame's short side */
  expand?: number;
  /** pen masks: points as offsets from (x, y) in frame fractions (x of the width, y of the height); w/h stretch them */
  points?: [number, number][];
  /** pen masks: a smooth curve through the points instead of straight lines */
  smooth?: boolean;
  /** keyframed settings */
  keys?: Partial<Record<MaskProp, Keyframe[]>>;
  /** moves, scales and turns with the clip's own position / scale / rotation */
  stick?: boolean;
  /** follows the clip's tracked point (see track_motion); `ref` = where that point was on screen when switched on */
  follow?: { ref: [number, number] };
  name?: string;
}
/** Show the clip only where another track draws something (its alpha) or where it's bright (luma), like After Effects. */
export interface TrackMatte { trackId: string; mode: "alpha" | "alphaInv" | "luma" | "lumaInv" }
export interface Keyframe { t: number; v: number; e?: string; }

/** One key on a motion curve: time in seconds, value, and the easing of the segment that starts here. */
export interface MotionKey { t: number; v: number; e?: string; }
export type MotionChannel = "x" | "y" | "scale" | "rotation" | "opacity" | "blur" | "rgb" | "bloom" | "exposure" | "mblur" | "tracking" | "rotX" | "rotY" | "z" | "pivotX" | "pivotY" | "pivotZ" | "pivotZh";
export type MotionTracks = Partial<Record<MotionChannel, MotionKey[]>>;

/**
 * Whole-frame effects keyframed around a cut — what Alight Motion / After Effects transitions are built from
 * (an adjustment layer over the cut). Rendered by engine/postfx.ts on top of the mixed A/B frame.
 * Key times are seconds relative to the cut (negative = before). Before the first key a channel holds its first
 * value, after the last key its last value; a channel with no keys stays at rest.
 *   zoom      frame scale multiplier about (cx, cy), rest 1     x, y      frame offset, fraction of frame (y down)
 *   rotation  degrees clockwise about (cx, cy)
 *   zoomBlur  radial smear toward (cx, cy), 0..1 (fraction of the distance to the centre)
 *   dirBlur   directional smear length, fraction of frame width; dirAngle its direction in degrees (0 = →, 90 = ↓)
 *   spinBlur  rotational smear about (cx, cy), degrees
 *   twirl     twist at the centre in degrees, fading to 0 at twirlRadius (fraction of frame height, rest 0.5)
 *   bulge     -1..1 fisheye bulge (+) or pinch (−) within bulgeRadius (fraction of frame height, rest 0.6)
 *   wave      horizontal ripple amplitude, fraction of frame width; waveFreq ripples per frame height (rest 6)
 *   lens      barrel (+) / pincushion (−) distortion of the whole frame, about -1..1
 *   rgb       chromatic split in px at 1080 wide; rgbAngle degrees
 *   exposure  brightness in stops added            flash     0..1 mix toward flashColor
 *   shake     random jitter amplitude, fraction of frame (seeded per cut, ~24 Hz, also jitters rotation slightly)
 *   glitch    0..1 horizontal slice displacement + colour tear
 *   vignette  0..1 darkening of the edges
 * Edges are mirrored (no black borders when the frame is zoomed out, moved or warped) unless mirror is false.
 */
export type PostChannel =
  | "zoom" | "x" | "y" | "rotation" | "zoomBlur" | "dirBlur" | "dirAngle" | "spinBlur" | "twirl" | "twirlRadius"
  | "bulge" | "bulgeRadius" | "wave" | "waveFreq" | "lens" | "rgb" | "rgbAngle" | "exposure" | "flash" | "shake" | "glitch" | "vignette"
  /** colour: contrast / saturation −1..1 (0 = unchanged), glow 0..2 (soft bloom), tint 0..1 toward tintColor */
  | "contrast" | "saturation" | "glow" | "tint"
  /** kaleidoscope: number of mirrored segments (0 = off, 2..16) and their rotation in degrees */
  | "kaleido" | "kaleidoAngle";
export interface PostStack {
  /** tint colour 0..1, default warm orange */
  tintColor?: [number, number, number];
  tracks: Partial<Record<PostChannel, MotionKey[]>>;
  /** centre for zoom / rotation / radial effects as a fraction of the frame, default [0.5, 0.5] */
  center?: [number, number];
  /** flash colour 0..1, default white */
  flashColor?: [number, number, number];
  /** mirror the frame's edges instead of showing black (default true) */
  mirror?: boolean;
}
export type SfxKind = "whoosh" | "whooshLong" | "impact" | "hit" | "riser" | "glitch" | "swish";
export type MotionAnchor = "in" | "out" | "fit" | "loop";
/** An animation placed on a clip. The curves are copied in so a project never depends on an installed pack. */
export interface MotionInst {
  uid: string; presetId?: string; name: string; enabled: boolean;
  anchor: MotionAnchor; duration: number; speed: number; strength: number; tracks: MotionTracks; source?: string;
}
export type OverlayKind = "lightLeak" | "flare" | "filmBurn" | "smoke" | "dust" | "embers" | "bokeh" | "rays" | "snow" | "sparkles";
/** A generated overlay (see presets/overlays.ts). x/y = flare / ray source as a fraction of the frame; angle radians. */
export interface OverlayData { type: OverlayKind; color: string; color2: string; intensity: number; scale: number; speed: number; x: number; y: number; angle: number; seed: number; presetId?: string }
export interface Transform {
  x: number; y: number; scale: number; rotation: number; opacity: number;
  /** 3D (used when the clip is a 3D layer, or by a camera): tilt and turn in degrees, depth in frame heights (+ = away; for a camera, + = dolly in). */
  rotX?: number; rotY?: number; z?: number;
}

export interface Clip {
  id: string; trackId: string; kind: "video" | "image" | "audio" | "text" | "shape" | "overlay" | "adjust" | "camera" | "group";
  mediaId?: string; start: number; duration: number; in: number;
  speed: number; ramp: RampId; volume: number; muted: boolean; fadeIn: number; fadeOut: number;
  fit: "fill" | "fit"; focusX: number; focusY: number; transform: Transform; keyframes: Partial<Record<keyof Transform, Keyframe[]>>;
  blend: Blend; look: LookRef | null; adjust: Partial<Adjust>; effects: EffectInst[]; transitionIn: TransitionInst | null; motions?: MotionInst[];
  text?: TextData; shape?: ShapeData; overlay?: OverlayData; mask?: MaskData; masks?: MaskData[]; matte?: TrackMatte; label?: string; color?: string;
  /** made by a subject cutout of this clip id */
  cutoutFrom?: string;
  /** an auto caption made from this clip's sound */
  captionOf?: string;
  /** a point followed through this (video) clip by motion tracking */
  track?: MotionTrack;
  /**
   * Smooth slow-mo: the clip plays a version with made-up in-between frames. `mediaId` is the original video;
   * `in` was the clip's in-point on the original and `at` its in-point on the smooth version when it was made.
   */
  smooth?: { mediaId: string; in: number; at: number; mode: "flow" | "blend"; fps: number };
  /** stabilised: plays a steadied copy; `mediaId`/`in` are what it played before, `at` the in-point the copy started with */
  stable?: { mediaId: string; in: number; at: number; strength: "light" | "medium" | "strong" | "tripod" };
  /** AI upscaled: the media and in-point it had before (`at` is the in-point the sharp copy started with) */
  sharp?: { mediaId: string; in: number; at: number; from: [number, number]; to: [number, number] };
  /** moves with another clip's tracked point */
  follow?: FollowInfo;
  /** custom speed curve (ramp "custom"): [position 0..1 through the clip, relative speed] points, drawn smooth.
   *  Speeds are relative: the clip keeps its length and uses `duration × speed` seconds of footage in total. */
  curve?: [number, number][];
  /** sound effects (reverb, bass, muffled, echo, 8D…) */
  audioFx?: AudioFx;
  /** for auto-ducking: is this clip's sound music (gets quieter) or a voice (makes the music quieter)? unset = guess */
  audioRole?: "music" | "voice" | "none";
  /** a freeze frame: always shows this source time */
  freeze?: number;
  /** plays backwards: the clip's media is a reversed copy of `mediaId`; time t in the copy is source time `end − t` */
  reversed?: { mediaId: string; end: number };
  /** a 3D layer: it can tilt, turn and move in depth, and the camera layer sees it in perspective */
  threeD?: boolean;
  /** parented: this clip's transform is relative to that clip's (it moves, turns and scales with it) */
  parent?: string;
  /** in a group: drawn into that group clip's picture instead of straight into the frame (see compositor render) */
  groupId?: string;
  /** motion blur amount: 0 off, 1 = film (180° shutter), up to 3; unset = the project's */
  mblur?: number;
}

/**
 * A tracked point. pts are [source time (s), x, y, confidence] with x/y fractions of the source picture (y down),
 * so the track stays right when the clip is trimmed, moved or sped up.
 */
export interface MotionTrack {
  pts: [number, number, number, number][]; fps: number; at: number; name?: string;
  /** the box the user drew around what to follow, [width, height] as fractions of the picture */
  box?: [number, number];
}
/** Follow `clipId`'s tracked point: `ref` is where that point was on screen (fraction of frame) when this was attached. */
export interface FollowInfo { clipId: string; ref: [number, number]; amount?: number }

export interface Project {
  /** how much 3D cards darken as they turn away from the camera (0 = off, default 0.6) */
  light3d?: number;
  /** auto-ducking: the music gets quieter (by `amount` dB) while voices or dialogue are heard */
  duck?: { on: boolean; amount: number };
  /** default motion blur for every clip (see Clip.mblur); unset = 1 */
  mblur?: number;
  version: 1; id: string; createdAt?: number; updatedAt?: number; name: string; width: number; height: number; fps: number; background: string;
  tracks: Track[]; clips: Clip[]; media: Media[]; look: LookRef | null; adjust: Partial<Adjust>;
  beatSourceClipId: string | null; markers: number[];
}

export interface ExportSettings {
  width: number; height: number; fps: number; codec: "h264" | "hevc" | "prores"; container: "mp4" | "mov";
  crf: number; speedPreset: string; range: "all" | "selection";
}
