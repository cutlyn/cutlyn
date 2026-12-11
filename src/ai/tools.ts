// The editing tools the AI assistant can call. Each one changes the project through the store,
// so every edit lands in undo history like a normal edit.
import { useStore, clipEnd, projectDuration, makeTrack } from "../state/store";
import { separateVoice, canSeparate } from "../ui/Separate";
import { smoothSlowMo, removeSmoothing } from "../ui/SlowMo";
import { setCurve, freezeFrame, reverseClip, unreverse } from "../ui/Speed";
import { applyAudioPreset } from "../ui/AudioFx";
import { AUDIO_PRESETS, hasAudioFx } from "../engine/audiofx";
import { CURVE_PRESETS, rateAt, srcTime } from "../engine/time";
import { autoCaptions } from "../ui/Captions";
import { cutoutSubject, canCutout } from "../ui/Cutout";
import { upscaleClip, removeUpscale, upscalePlan, fmtWait } from "../ui/Upscale";
import { scanAll, currentPeople, stepOf, facesSheet, addMoments, useCharacters } from "../ui/Characters";
import { momentsOf, personIn } from "../engine/faces";
import { stabilizeClip, removeStabilize, canStabilize } from "../ui/Stabilize";
import { searchShots, useShots, shotsSheet } from "../ui/Shots";
import type { ShotHit } from "../engine/shots";
import { trackPoint, followTrack, addFollowingText, canTrack } from "../ui/Tracking";
import { importFromLink } from "../ui/LinkImport";
import { timelineOverview, contactSheet, reviewTimes, frameFindings } from "./review";
import { searchVideos } from "./search";
import { scanMedia } from "./scan";
import { recreateEdit, analyzeReference } from "./recreate";
import { buildSequence, addWordText, BuildError } from "./build";
import { analyzeAudio } from "./audio";
import type { Clip, Project, TextStyle, TextAnim, Adjust, MaskProp } from "../types";
import { trackScreenPos } from "../engine/compositor";
import { usePacks, allTransitions, allLooks, allTexts, allCombos, allMotions } from "../state/packs";
import { EFFECTS, defaultParams } from "../presets/effects";
import { matchColors } from "../engine/colormatch";
import { lyricCuts } from "../engine/lyrics";
import { ANIM_IN, ANIM_OUT, TEXT_LOOPS, FONTS } from "../presets/text";
import { SHAPES } from "../engine/shapes";
import { addMediaToTimeline } from "../engine/media";
import { OVERLAYS, findOverlay, OVERLAY_TYPES } from "../presets/overlays";
import { findAdjustPreset } from "../presets/adjustments";
import { addCameraClip } from "../ui/actions";
import { CAMERA_MOVES, findCameraMove } from "../presets/camera";
import { clipMasks, defaultMask, MASK_SHAPES } from "../engine/shapes";

import { EASES } from "../engine/motion";
import { addAdjustClip, addOverlayClip, addTextClip, addShapeClip, applyTransition, applyMotion, applyCombo, setBeatSource } from "../ui/actions";
import { autoSync, transitionsOnCuts, smartTransitionsOnCuts, cutAtBeats, PATTERNS, type SyncPattern } from "../engine/beatsync";
import { addTransitionSounds } from "../engine/sfx";
import { timelineBeats } from "../engine/time";
import { player } from "../engine/player";
import { renderStill } from "../engine/exporter";
import { copyEffects, pasteEffects, clearEffects, setSpeed, detachAudio, closeGaps, canGroup, groupClips, ungroup } from "../ui/clipTools";

const st = () => useStore.getState();
const r2 = (n: number) => Math.round(n * 100) / 100;
const packs = () => usePacks.getState().packs;

export class ToolError extends Error {}

/** Beat tools need a beat source: use the first song on the timeline whose beats are analysed. */
function ensureBeats() {
  if (timelineBeats(st().project).beats.length) return true;
  const p = st().project; const c = p.clips.find((x) => x.kind === "audio" && p.media.find((m) => m.id === x.mediaId)?.beats?.beats.length);
  if (c) { setBeatSource(c.id); return timelineBeats(st().project).beats.length > 0; }
  return false;
}
const fail = (m: string): never => { throw new ToolError(m); };

function clipsById(ids: unknown): Clip[] {
  const list = Array.isArray(ids) ? ids : typeof ids === "string" ? [ids] : [];
  if (!list.length) fail("clip_ids is empty");
  const p = st().project;
  const found = list.map((id) => p.clips.find((c) => c.id === id) || fail(`No clip with id ${id}. Call get_project for current ids.`));
  return found as Clip[];
}
const num = (v: unknown, name: string, min = -Infinity, max = Infinity) => {
  if (v === undefined || v === null) return undefined;
  const n = Number(v); if (!Number.isFinite(n)) fail(`${name} must be a number`);
  return Math.min(max, Math.max(min, n));
};

// ------------------------------------------------------------------ project summary
function describeClip(c: Clip, p: Project) {
  const tr = p.tracks.find((t) => t.id === c.trackId); const m = p.media.find((x) => x.id === c.mediaId);
  const o: Record<string, unknown> = { id: c.id, kind: c.kind, track: tr?.name, track_id: c.trackId, start: r2(c.start), end: r2(clipEnd(c)), duration: r2(c.duration) };
  if (m) { o.media = m.name; o.media_id = m.id; o.source_in = r2(c.in); }
  if (c.label && c.label !== m?.name) o.label = c.label;
  if (c.kind === "video" || c.kind === "audio") { if (c.speed !== 1) o.speed = c.speed; if (c.muted) o.muted = true; if (c.volume !== 1) o.volume = r2(c.volume); }
  if (c.freeze !== undefined) o.freeze_frame_at = r2(c.freeze);
  else if (c.ramp === "custom" && c.curve) { o.speed_curve = c.curve; o.speed_range = (() => { let lo = Infinity, hi = 0; for (let i = 0; i <= 32; i++) { const r = rateAt(c, (i / 32) * c.duration); lo = Math.min(lo, r); hi = Math.max(hi, r); } return [r2(lo), r2(hi)]; })(); }
  else if (c.ramp !== "none") o.speed_ramp = c.ramp;
  if (c.reversed) o.reversed = true;
  if (hasAudioFx(c)) { const { preset, ...fx } = c.audioFx!; o.sound_fx = { ...(preset ? { preset } : {}), ...fx }; }
  if (c.fadeIn) o.fade_in = c.fadeIn; if (c.fadeOut) o.fade_out = c.fadeOut;
  const t = c.transform; if (t.x || t.y || t.scale !== 1 || t.rotation || t.opacity !== 1) o.transform = { x: r2(t.x), y: r2(t.y), scale: r2(t.scale), rotation: r2(t.rotation), opacity: r2(t.opacity) };
  if (c.text) o.text = { content: c.text.content, font: c.text.style.font, size: c.text.style.size, color: c.text.style.color, x: r2(c.text.style.x), y: r2(c.text.style.y), anim_in: c.text.anim.in, anim_out: c.text.anim.out, loop: c.text.anim.loop || "none" };
  if (c.shape) o.shape = { type: c.shape.type, color: c.shape.color, x: r2(c.shape.x), y: r2(c.shape.y), w: r2(c.shape.w), h: r2(c.shape.h) };
  if (c.transitionIn) o.transition_in = { id: c.transitionIn.type, duration: r2(c.transitionIn.duration) };
  if (c.effects.length) o.effects = c.effects.map((e) => (e.keys && Object.keys(e.keys).length ? `${e.type} (animated: ${Object.keys(e.keys).join(", ")})` : e.type));
  if (c.mblur !== undefined) o.motion_blur = c.mblur;
  if (c.kind === "group") o.group_layers = p.clips.filter((x) => x.groupId === c.id).map((x) => x.id);
  if (c.groupId) o.in_group = c.groupId;
  if (c.stable) o.stabilised = c.stable.strength === "tripod" ? "locked" : c.stable.strength;
  if (c.motions?.length) o.animations = c.motions.map((mo) => mo.name);
  if (c.look) o.look = c.look; if (Object.keys(c.adjust || {}).length) o.color_adjust = c.adjust;
  const mks = clipMasks(c);
  if (mks.length) o.masks = mks.map((k, i) => ({ index: i + 1, shape: k.shape, on: k.enabled, ...(i ? { mode: k.mode ?? "add" } : {}), x: r2(k.x), y: r2(k.y), w: r2(k.w), h: r2(k.h), ...(k.rotation ? { rotation: r2(k.rotation) } : {}), feather: r2(k.feather), ...(k.invert ? { invert: true } : {}), ...(k.expand ? { expand: r2(k.expand) } : {}), ...(k.opacity !== undefined && k.opacity !== 1 ? { opacity: r2(k.opacity) } : {}), ...(k.text && k.shape === "text" ? { text: k.text } : {}), ...(k.points ? { points: k.points.length } : {}), ...(k.keys && Object.keys(k.keys).length ? { animated: Object.keys(k.keys) } : {}), ...(k.stick ? { moves_with_clip: true } : {}), ...(k.follow ? { follows_track: true } : {}) }));
  if (c.matte) o.track_matte = { track_id: c.matte.trackId, mode: c.matte.mode };
  if (c.track) o.motion_tracked = true;
  if (c.overlay) o.overlay = { type: c.overlay.type, preset: c.overlay.presetId, color: c.overlay.color, color2: c.overlay.color2, intensity: c.overlay.intensity };
  if (c.follow) o.follows_clip = c.follow.clipId;
  if (c.threeD) o.three_d = { rot_x: r2(t.rotX ?? 0), rot_y: r2(t.rotY ?? 0), z: r2(t.z ?? 0) };
  if (c.kind === "camera") o.camera = { orbit: r2(t.rotY ?? 0), tilt: r2(t.rotX ?? 0), roll: r2(t.rotation), dolly: r2(t.z ?? 0), pan_x: r2(t.x), pan_y: r2(t.y), zoom: r2(t.scale) };
  if (c.parent) o.parent = c.parent;
  const kf = Object.entries(c.keyframes || {}).filter(([, k]) => k && k.length);
  if (kf.length) o.keyframes = Object.fromEntries(kf.map(([k, v]) => [k, v!.map((f) => [r2(f.t), r2(f.v)])]));
  if (p.beatSourceClipId === c.id) o.beat_source = true;
  return o;
}

export function projectSummary() {
  const s = st(); const p = s.project; const { beats, strong } = timelineBeats(p);
  return {
    name: p.name, format: `${p.width}x${p.height}`, fps: p.fps, duration: r2(projectDuration(p)), background: p.background,
    whole_video_look: p.look, whole_video_color_adjust: p.adjust,
    playhead: r2(s.playhead), selected_clip_ids: s.selection,
    tracks: p.tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind, ...(t.muted ? { muted: true } : {}), ...(t.hidden ? { hidden: true } : {}), ...(t.locked ? { locked: true } : {}), ...(t.front ? { in_front_of_text: true } : {}) })),
    clips: [...p.clips].sort((a, b) => a.start - b.start).map((c) => describeClip(c, p)),
    media: p.media.map((m) => ({ id: m.id, name: m.name, kind: m.kind, duration: r2(m.duration), ...(m.width ? { size: `${m.width}x${m.height}` } : {}), status: m.status, on_timeline: p.clips.some((c) => c.mediaId === m.id), ...(m.beats ? { bpm: Math.round(m.beats.bpm) } : {}) })),
    beats: beats.length ? { count: beats.length, first_32: beats.slice(0, 32).map(r2), strong_beats_first_16: beats.filter((_, i) => strong.has(i)).slice(0, 16).map(r2) }
      : p.clips.some((c) => c.kind === "audio" && p.media.find((m) => m.id === c.mediaId)?.beats) ? "A song with beats is on the timeline but not set as beat source; beat tools will use it automatically" : "No song with beats on the timeline yet",
  };
}

// ------------------------------------------------------------------ catalog
function catalog(category: string) {
  const ps = packs();
  switch (category) {
    case "transitions": return allTransitions(ps).map((t) => ({ id: t.id, name: t.name, category: t.category, default_duration: t.duration, hint: t.hint }));
    case "effects": return EFFECTS.map((e) => ({ id: e.type, name: e.name, category: e.category, hint: e.hint, params: e.params.map((x) => `${x.key} (${x.min}..${x.max}, default ${x.def})${x.toggle ? " 0/1" : ""}${x.color ? " colour as a number 0xRRGGBB" : ""}`) }));
    case "effect_combos": return allCombos(ps).map((c) => ({ id: c.id, name: c.name, hint: c.hint }));
    case "looks": return allLooks(ps).map((l) => ({ id: l.id, name: l.name, tags: l.tags }));
    case "text_styles": return allTexts(ps).map((t) => ({ id: t.id, name: t.name, font: t.style.font, anim_in: t.anim.in }));
    case "text_animations": return { in: ANIM_IN.map((a) => a.id), out: ANIM_OUT.map((a) => a.id), loops: TEXT_LOOPS.map((a) => a.id), letter_orders: ["ltr", "rtl", "center", "edges", "random"] };
    case "animations": return allMotions(ps).map((m) => ({ id: m.id, name: m.name, hint: m.hint, anchor: m.anchor }));
    case "shapes": return SHAPES.map((x) => x.id);
    case "overlays": return OVERLAYS.map((o) => ({ id: o.id, name: o.name, hint: o.hint, category: o.category }));
    case "fonts": return FONTS;
    case "beat_sync_patterns": return PATTERNS;
    default: return fail("Unknown category. Use one of: transitions, effects, effect_combos, looks, text_styles, text_animations, animations, shapes, overlays, fonts, beat_sync_patterns");
  }
}

// ------------------------------------------------------------------ tool definitions (sent to Claude)
const ids = { type: "array", items: { type: "string" }, description: "Clip ids from get_project" };
const obj = (properties: Record<string, any>, required: string[] = []) => ({ type: "object", properties, required, additionalProperties: false });

export const TOOLS = [
  { name: "get_project", description: "Get the current edit: tracks, every clip (id, timing, text, effects…), imported media, beats, playhead and selection. Call this before editing, and again after big changes if you need fresh ids.", input_schema: obj({}) },
  { name: "list_presets", description: "List the ids of built-in and installed presets in one category.", input_schema: obj({ category: { type: "string", enum: ["transitions", "effects", "effect_combos", "looks", "text_styles", "text_animations", "animations", "shapes", "overlays", "fonts", "beat_sync_patterns"] } }, ["category"]) },
  { name: "look_at_frame", description: "Render the video at a time and look at it (an image comes back). Use it to check how something looks before or after you change it.", input_schema: obj({ time: { type: "number", description: "Seconds on the timeline" } }, ["time"]) },
  { name: "look_at_frames", description: "Render several moments at once into one labelled contact sheet (one image, each frame tagged with its time) plus brightness/colour numbers per frame and readability warnings for text. Give `times` (up to 16), or `from`+`to`(+`count`, default 8) to sample a stretch evenly. Cheaper and better than many look_at_frame calls when checking a sequence: a run of fast cuts, word-by-word text, a transition (sample just before, on, and after the cut).", input_schema: obj({ times: { type: "array", items: { type: "number" } }, from: { type: "number" }, to: { type: "number" }, count: { type: "number" } }) },
  { name: "timeline_overview", description: "Analyse the edit's structure without rendering: music (bpm, drops), sections with average shot length, every cut with its transition and how many ms it is off the nearest beat, empty stretches, every text's on-screen box (fractions of the frame) checked against the phone safe area, grade consistency, and a list of detected problems. Use it to plan before a big edit and to check yourself after.", input_schema: obj({}) },
  { name: "review_edit", description: "Critique the current edit like an editor: runs timeline_overview's checks AND renders a frame from the middle of every shot and every text (up to `max_frames`, default 15) into one contact sheet, with automatic findings (black frames, grade outliers, low-contrast text). Look at the sheet yourself too: faces covered by text, text that's unreadable or clipped, shots that look wrong, weak first frame. Use it when the user asks for a review/feedback, and before you finish any big edit.", input_schema: obj({ max_frames: { type: "number" }, from: { type: "number" }, to: { type: "number" } }) },
  { name: "search_videos", description: "Search YouTube for footage or songs (nothing is downloaded). Returns the results BEST FOOTAGE FIRST: title, channel, length, views, url, quality (the best resolution it really has, e.g. 4K, 1080p, 1080p60), score (higher = better footage) and notes (why it may be bad: fan-made/AI, a reaction, someone else's edit with text baked in, only 720p, low bitrate, says 4K but isn't, HDR only…), plus a numbered sheet of the thumbnails in the same order. Pick footage with a high score and no bad notes; avoid anything fan-made, AI-generated, a reaction, a meme, or an existing edit. Good queries: '<character> 4k scene pack', '<movie> <scene> 4k', '<movie> official trailer 4k', '<character> twixtor', '<song> audio'. For songs set details false (faster). Then download with import_from_link (start/end to grab just the part you need).", input_schema: obj({ query: { type: "string" }, count: { type: "number", description: "1..20, default 8" }, thumbnails: { type: "boolean", description: "default true" }, details: { type: "boolean", description: "Check each result's real resolution and bitrate (default true; ~5-15 s more). False for songs." } }, ["query"]) },
  { name: "analyze_audio", description: "Listen to an audio (or video-with-sound) clip on the timeline. Returns, in timeline seconds: its loudness per bar (or per second) as 't:level' pairs (level 0..1), sections (quiet/medium/loud), hits (big jumps in loudness: drops and hits worth a cut + flash), breakdowns (sudden drops in energy: good spots for a black title card or slow motion), silences, and with onsets=true the starts of sounds. On a voice stem (from separate_voice) onsets are the word/syllable starts: use them as add_word_text times for lyric text that matches the singing. Default clip = the beat source song.", input_schema: obj({ clip_id: { type: "string" }, onsets: { type: "boolean" }, from: { type: "number" }, to: { type: "number" } }) },
  { name: "scan_media", description: "Find the shots inside a video file from the media list (not the timeline): steps through it, detects every cut, and returns each shot's source time range (start/end seconds in the file), length, motion (still/moving/fast) and look (dark, flash, cool/teal…), plus a contact sheet of the shots labelled #n start-end. Use it to pick the best moments from footage/scene packs (then use those times as source_in in build_sequence/add_media), and to study a REFERENCE edit the user gives you: its shot lengths, where it uses flashes/black, its grade and text styling (look at the sheet). from/to limit the scan for long videos. Takes ~5-15 s.", input_schema: obj({ media_id: { type: "string" }, from: { type: "number" }, to: { type: "number" }, max_frames: { type: "number", description: "Frames in the contact sheet, 4..20 (default 16)" } }, ["media_id"]) },
  { name: "build_sequence", description: "Lay out a run of shots back-to-back on one video track in ONE step, with every cut on the beat. Each shot: media_id, source_in (seconds into the file; use scan_media to find good moments), and its length as beats (1 = one beat, 0.5 = half, 2 = two beats; needs a song with beats) or duration (seconds); optional speed, transition (id) and label. start is snapped to the nearest beat (snap_start false to keep it exact). Default track = the main video track, appending at its end; track_id 'new' makes a new track on top. If clips are in the way it refuses unless overwrite=true (which replaces that stretch). The best way to build a fast-cut section.", input_schema: obj({ shots: { type: "array", items: { type: "object", properties: { media_id: { type: "string" }, source_in: { type: "number" }, beats: { type: "number" }, duration: { type: "number" }, speed: { type: "number" }, transition: { type: "string" }, label: { type: "string" } }, required: ["media_id"] } }, start: { type: "number" }, track_id: { type: "string" }, overwrite: { type: "boolean" }, snap_start: { type: "boolean" } }, ["shots"]) },
  { name: "add_word_text", description: "Add text that appears word by word in time with the music (lyrics, 'YOU / SHALL / ALL / KNEEL' style). mode 'replace' (default) = each word on its own, replacing the previous one; 'build' = one line whose words pop in one after another. Words come from `words` or `text` (split on spaces or '/'). Timing: from `start` (snapped to the nearest beat) one word every beats_per_word beats (default 1; 0.5 for fast vocals), or explicit `times` (timeline seconds, one per word). hold_last = seconds the last word stays (default 2 beats). style_preset/style/animation as in add_text. Finds or makes a free text track, so it never shifts the words.", input_schema: obj({ text: { type: "string" }, words: { type: "array", items: { type: "string" } }, start: { type: "number" }, beats_per_word: { type: "number" }, times: { type: "array", items: { type: "number" } }, mode: { type: "string", enum: ["replace", "build"] }, hold_last: { type: "number" }, style_preset: { type: "string" }, style: { type: "object" }, animation: { type: "object" } }) },
  { name: "add_media", description: "Put an imported media file (video, image or audio from get_project.media) on the timeline. Videos/images go on a video track, audio on an audio track.", input_schema: obj({ media_id: { type: "string" }, start: { type: "number", description: "Timeline seconds; default = end of the track" }, track_id: { type: "string" }, source_in: { type: "number", description: "Seconds into the source file to start from" }, duration: { type: "number", description: "Clip length on the timeline in seconds" } }, ["media_id"]) },
  { name: "add_text", description: "Add a text clip. Style comes from a text_styles preset; you can override style and animation.", input_schema: obj({ text: { type: "string" }, start: { type: "number" }, duration: { type: "number" }, style_preset: { type: "string", description: "Id from list_presets text_styles" }, style: { type: "object", description: "Overrides: font, weight (100-900), size (px at 1080 wide), color '#rrggbb', x/y (0..1 centre position in the frame), uppercase, italic, stroke, strokeColor, glow, glowColor, shadow (0..1 strength) with shadowDist (×font size, ~0.05), shadowBlur (0..1 softness), shadowAngle (deg, 90 = down), shadowColor; extrude (3D depth ×font size, 0.05-0.2) with extrudeColor, extrudeAngle (deg, 45 = down-right); stroke2 + stroke2Color (second outer outline); letterSpacing (em), box, boxColor, gradient, gradColor, gradAngle, align" }, animation: { type: "object", description: "in, out (ids from text_animations), inDur, outDur (seconds), loop, loopAmt (0..2), loopSpeed (0.2..3), order (letter order)" } }, ["text"]) },
  { name: "add_mask", description: "Add a mask to clips so they show only inside (or, inverted, outside) a shape. Several masks stack (mode add/subtract/intersect). Uses: split screens (shape split, one clip per side on two tracks), spotlight/vignette (soft ellipse), video inside letters (text), cutting a hole to show the clip below (invert), wipe reveals (split + keys on x, or reveal), framing a subject (rect/ellipse following a tracked point). Check the result with look_at_frame.", input_schema: obj({ clip_ids: ids, ...{ shape: { type: "string", enum: ["rect", "ellipse", "diamond", "star", "heart", "hexagon", "triangle", "text", "path", "split"], description: "split = everything on one side of a line through x,y (rotation 0 keeps the right side; 90 keeps the bottom, 180 the left, -90 the top): for split screens and wipes. path = your own outline from points. text = the clip shows inside letters." },
    x: { type: "number", description: "Centre, fraction of the frame width (0.5 = middle)" }, y: { type: "number", description: "Centre, fraction of the frame height" },
    w: { type: "number", description: "Width as a fraction of the frame's short side (for path: stretch, 1 = as drawn)" }, h: { type: "number", description: "Height, same units" },
    rotation: { type: "number", description: "Degrees" }, feather: { type: "number", description: "Soft edge 0-1 (0.03 crisp-ish, 0.3 soft, 0.6 very soft)" }, expand: { type: "number", description: "Grow (+) / shrink (−) the edge, fraction of the short side, -0.2…0.2" },
    opacity: { type: "number" }, invert: { type: "boolean", description: "Show everything except the shape" },
    mode: { type: "string", enum: ["add", "subtract", "intersect"], description: "How it combines with the masks before it" },
    corner: { type: "number", description: "rect corner rounding 0-0.5" },
    points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "path: [x, y] points as offsets from the centre in frame fractions, e.g. [[-0.2,-0.1],[0.2,-0.1],[0,0.2]]" },
    smooth: { type: "boolean", description: "path: curve through the points" },
    text: { type: "string" }, font: { type: "string" },
    stick: { type: "boolean", description: "Moves with the clip's position/scale/rotation (default true)" },
    follow_track: { type: "boolean", description: "Follow the clip's tracked point (track_motion first)" },
    reveal: { type: "string", enum: ["none", "grow", "pop", "spin", "wipeLeft", "wipeRight", "wipeUp", "wipeDown", "feather"] }, reveal_time: { type: "number" },
    hide: { type: "string", enum: ["none", "grow", "pop", "spin", "wipeLeft", "wipeRight", "wipeUp", "wipeDown", "feather"] }, hide_time: { type: "number" },
    keys: { type: "object", description: "Animate settings: { x: [{t, v, ease}], w: [...], feather: [...], rotation, y, h, expand, opacity }; t = seconds from the clip's start; ease = an ease id (smooth, snap, linear, ...)", additionalProperties: { type: "array", items: { type: "object", properties: { t: { type: "number" }, v: { type: "number" }, ease: { type: "string" } }, required: ["t", "v"] } } } } }, ["clip_ids", "shape"]) },
  { name: "edit_mask", description: "Change one mask of a clip (index from get_project's masks, starting at 1). Only the fields you give change; keys replaces the keyframes of the settings you list (an empty list removes them).", input_schema: obj({ clip_id: { type: "string" }, index: { type: "number" }, enabled: { type: "boolean" }, ...{ shape: { type: "string", enum: ["rect", "ellipse", "diamond", "star", "heart", "hexagon", "triangle", "text", "path", "split"], description: "split = everything on one side of a line through x,y (rotation 0 keeps the right side; 90 keeps the bottom, 180 the left, -90 the top): for split screens and wipes. path = your own outline from points. text = the clip shows inside letters." },
    x: { type: "number", description: "Centre, fraction of the frame width (0.5 = middle)" }, y: { type: "number", description: "Centre, fraction of the frame height" },
    w: { type: "number", description: "Width as a fraction of the frame's short side (for path: stretch, 1 = as drawn)" }, h: { type: "number", description: "Height, same units" },
    rotation: { type: "number", description: "Degrees" }, feather: { type: "number", description: "Soft edge 0-1 (0.03 crisp-ish, 0.3 soft, 0.6 very soft)" }, expand: { type: "number", description: "Grow (+) / shrink (−) the edge, fraction of the short side, -0.2…0.2" },
    opacity: { type: "number" }, invert: { type: "boolean", description: "Show everything except the shape" },
    mode: { type: "string", enum: ["add", "subtract", "intersect"], description: "How it combines with the masks before it" },
    corner: { type: "number", description: "rect corner rounding 0-0.5" },
    points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "path: [x, y] points as offsets from the centre in frame fractions, e.g. [[-0.2,-0.1],[0.2,-0.1],[0,0.2]]" },
    smooth: { type: "boolean", description: "path: curve through the points" },
    text: { type: "string" }, font: { type: "string" },
    stick: { type: "boolean", description: "Moves with the clip's position/scale/rotation (default true)" },
    follow_track: { type: "boolean", description: "Follow the clip's tracked point (track_motion first)" },
    reveal: { type: "string", enum: ["none", "grow", "pop", "spin", "wipeLeft", "wipeRight", "wipeUp", "wipeDown", "feather"] }, reveal_time: { type: "number" },
    hide: { type: "string", enum: ["none", "grow", "pop", "spin", "wipeLeft", "wipeRight", "wipeUp", "wipeDown", "feather"] }, hide_time: { type: "number" },
    keys: { type: "object", description: "Animate settings: { x: [{t, v, ease}], w: [...], feather: [...], rotation, y, h, expand, opacity }; t = seconds from the clip's start; ease = an ease id (smooth, snap, linear, ...)", additionalProperties: { type: "array", items: { type: "object", properties: { t: { type: "number" }, v: { type: "number" }, ease: { type: "string" } }, required: ["t", "v"] } } } } }, ["clip_id", "index"]) },
  { name: "remove_masks", description: "Remove masks from clips: one (index) or all.", input_schema: obj({ clip_ids: ids, index: { type: "number", description: "Omit to remove all" } }, ["clip_ids"]) },
  { name: "set_track_matte", description: "Track matte (After Effects style): show these clips only where another track draws something (mode alpha), outside it (alphaInv), where it's bright (luma) or dark (lumaInv). The matte track then works only as a stencil and doesn't show itself. Classic use: put a big text on its own text track, then set the video clip's matte to that track with alpha = the video plays inside the letters. Use matte_track_id null to remove.", input_schema: obj({ clip_ids: ids, matte_track_id: { type: ["string", "null"] }, mode: { type: "string", enum: ["alpha", "alphaInv", "luma", "lumaInv"] } }, ["clip_ids", "matte_track_id"]) },
  { name: "add_shape", description: "Add a shape layer (rect, ellipse, star, heart, …) at a time.", input_schema: obj({ type: { type: "string" }, start: { type: "number" }, duration: { type: "number" }, color: { type: "string" }, x: { type: "number" }, y: { type: "number" }, w: { type: "number", description: "Width as a fraction of the frame's short side" }, h: { type: "number" } }, ["type"]) },
  { name: "add_overlay", description: "Add an animated overlay layer (light leak, lens flare, light rays, film burn, film dust, smoke/fog, bokeh, embers, snow, sparkles; ids from list_presets overlays) over the video, blended with Screen so it only adds light. Default: at the playhead, lasting to the end of the shot under it. Overrides: color/color2 '#rrggbb', intensity (0..2), scale (0.2..3), speed (0..4), x/y (0..1, where a flare or rays come from), angle (radians, the direction burns/smoke drift), blend (screen/add/normal). Use sparingly: a leak or flare on a drop or transition, embers/sparkles on a hype section, dust on a vintage look. Edit later with edit_overlay.", input_schema: obj({ overlay_id: { type: "string" }, start: { type: "number" }, duration: { type: "number" }, color: { type: "string" }, color2: { type: "string" }, intensity: { type: "number" }, scale: { type: "number" }, speed: { type: "number" }, x: { type: "number" }, y: { type: "number" }, angle: { type: "number" }, blend: { type: "string", enum: ["screen", "add", "normal"] } }, ["overlay_id"]) },
  { name: "add_adjustment_layer", description: "Add an adjustment layer: a clip that changes everything on the tracks BELOW it (not text or clips above) for its stretch of time, like After Effects. Use it to grade or affect a whole section at once (a black-and-white flashback, a shake on a drop, a blur behind a title) instead of editing each clip. preset: blank, tealOrange, mono, dark, film, glow, shake, rgb, blur. Default: at the playhead, lasting to the end of the shot under it. strength 0..1 (its opacity), fade_in/fade_out in seconds. Afterwards it is a normal clip: change it with set_look, adjust_color, add_effect, edit_clips (start/duration/opacity) using its clip id.", input_schema: obj({ preset: { type: "string", enum: ["blank", "tealOrange", "mono", "dark", "film", "glow", "shake", "rgb", "blur"] }, start: { type: "number" }, duration: { type: "number" }, strength: { type: "number" }, fade_in: { type: "number" }, fade_out: { type: "number" } }) },
  { name: "edit_overlay", description: "Change an overlay clip's look: same overrides as add_overlay (color, color2, intensity, scale, speed, x, y, angle, blend) plus type (lightLeak, flare, rays, filmBurn, dust, smoke, bokeh, embers, snow, sparkles) and seed (any number: a different random variation).", input_schema: obj({ clip_id: { type: "string" }, type: { type: "string" }, color: { type: "string" }, color2: { type: "string" }, intensity: { type: "number" }, scale: { type: "number" }, speed: { type: "number" }, x: { type: "number" }, y: { type: "number" }, angle: { type: "number" }, seed: { type: "number" }, blend: { type: "string", enum: ["screen", "add", "normal"] } }, ["clip_id"]) },
  { name: "remember", description: "Save a lasting fact about the user's taste or setup so future chats use it: their signature/watermark text, favourite fonts, colours, grades, transition style, pacing, things they dislike ('no glitch effects'), the kinds of edits they make. Only lasting preferences, not one-off instructions. Notes are shown to you at the start of every chat; keep each one short. Use forget to drop a note that's wrong or outdated.", input_schema: obj({ note: { type: "string" } }, ["note"]) },
  { name: "forget", description: "Delete a saved note about the user (by its number in the list you were shown, starting at 1).", input_schema: obj({ number: { type: "number" } }, ["number"]) },
  { name: "undo_my_changes", description: "Undo your own most recent edits in this request (steps = how many of your edit tool calls to take back, newest first). Use it when something you just did looks wrong in look_at_frame and is easier to take back than to fix.", input_schema: obj({ steps: { type: "number", description: "Default 1" } }) },
  { name: "add_camera", description: `Add a 3D camera layer (its own "Camera" track) for a stretch of time, like After Effects' camera. While it plays it changes how the 3D layers are seen: orbit, tilt, dolly and zoom with real perspective. By default it also makes the video, image, text and shape clips it covers 3D layers. Give depth with edit_clips z (text at z −0.2…−0.4 floats in front and shifts against the footage as the camera moves). Moves: ${CAMERA_MOVES.map((m) => `${m.id} (${m.hint})`).join("; ")}. Default: at the playhead, over the shot under it. Shape the move afterwards with set_keyframes on the camera clip (properties rotY = orbit, rotX = tilt, rotation = roll, z = dolly in, x/y = pan, scale = zoom).`, input_schema: obj({ move: { type: "string", enum: CAMERA_MOVES.map((m) => m.id) }, start: { type: "number" }, duration: { type: "number" }, make_3d: { type: "boolean", description: "Also make the clips under it 3D (default true)" } }) },
  { name: "set_keyframes", description: "Animate one property of a clip with keyframes (replaces that property's keyframes; an empty list removes them). times are seconds from the clip's start. Properties: x, y (fractions of the frame), scale, rotation (degrees), opacity (0..1); 3D layers and cameras also rotX, rotY (degrees) and z (frame heights). Any effect setting too: 'effect:<n>:<setting>', n = the effect's number in the clip's effects list (1 = first), setting = one of its settings (list_presets effects shows them), e.g. 'effect:1:amount' to make a glow pulse or a blur ramp in. ease (per key: the move that starts at it) is an easing id: " + EASES.map((e) => e.id).join(", ") + ".", input_schema: obj({ clip_id: { type: "string" }, property: { type: "string", description: "x, y, scale, rotation, opacity, rotX, rotY, z, or effect:<n>:<setting>" }, keys: { type: "array", items: { type: "object", properties: { t: { type: "number" }, v: { type: "number" }, ease: { type: "string" } }, required: ["t", "v"] } } }, ["clip_id", "property", "keys"]) },
  { name: "edit_clips", description: "Change timing, placement or audio of clips. Only the fields you give change.", input_schema: obj({ clip_ids: ids, start: { type: "number", description: "New start (seconds). With several clips, they keep their spacing relative to the first." }, duration: { type: "number" }, source_in: { type: "number" }, speed: { type: "number", description: "0.1..16; keeps the same source footage (clip length changes)" }, volume: { type: "number", description: "0..2" }, muted: { type: "boolean" }, motion_blur: { type: "number", description: "Motion blur on this clip when it moves, 0-3 (1 = natural); overrides the project setting" }, fade_in: { type: "number" }, fade_out: { type: "number" }, x: { type: "number", description: "Horizontal offset, fraction of frame width (0 = centred)" }, y: { type: "number", description: "Vertical offset, fraction of frame height (down is positive)" }, scale: { type: "number" }, rotation: { type: "number", description: "Degrees" }, opacity: { type: "number", description: "0..1" }, three_d: { type: "boolean", description: "Make it a 3D layer (can tilt, turn and move in depth; a camera layer sees it in perspective)" }, rot_x: { type: "number", description: "3D tilt, degrees (+ = top edge away)" }, rot_y: { type: "number", description: "3D turn, degrees (+ = right edge away)" }, z: { type: "number", description: "3D depth in frame heights: − = closer/in front (bigger), + = further (smaller). For a camera: dolly in (+)" }, parent_id: { type: "string", description: "Parent clip id: this clip then moves, turns and scales with it ('' removes the parent)" }, track_id: { type: "string", description: "Move to another track of the same kind" }, speed_ramp: { type: "string", enum: ["none", "velocity", "rampDown", "smooth", "bullet", "freezeEnd"], description: "Ready-made ramps; for anything else use set_speed_curve" }, label: { type: "string" }, audio_role: { type: "string", enum: ["music", "voice", "none"], description: "For auto-ducking: voices make the music dip" } }, ["clip_ids"]) },
  { name: "edit_text", description: "Change a text clip's words, style or animation.", input_schema: obj({ clip_id: { type: "string" }, text: { type: "string" }, style: { type: "object", description: "Same keys as add_text.style" }, animation: { type: "object", description: "Same keys as add_text.animation" } }, ["clip_id"]) },
  { name: "split_clips", description: "Cut clips in two at a time. With no clip_ids, every clip under that time is cut.", input_schema: obj({ time: { type: "number" }, clip_ids: ids }, ["time"]) },
  { name: "delete_clips", description: "Delete clips. ripple=true slides later clips on the same track left to close the hole.", input_schema: obj({ clip_ids: ids, ripple: { type: "boolean" } }, ["clip_ids"]) },
  { name: "duplicate_clips", description: "Copy clips; each copy goes at the end of its track.", input_schema: obj({ clip_ids: ids }, ["clip_ids"]) },
  { name: "set_transition", description: "Set the transition INTO each clip (it plays across the cut before the clip). transition_id 'none' removes it.", input_schema: obj({ clip_ids: ids, transition_id: { type: "string" }, duration: { type: "number" } }, ["clip_ids", "transition_id"]) },
  { name: "add_effect", description: "Add an effect (id from list_presets effects) or an effect combo to clips.", input_schema: obj({ clip_ids: ids, effect_id: { type: "string" }, combo_id: { type: "string" }, params: { type: "object", description: "Effect parameter overrides" } }, ["clip_ids"]) },
  { name: "remove_effects", description: "Remove effects from clips: the listed effect ids, or with all=true every effect, animation, look and color change.", input_schema: obj({ clip_ids: ids, effect_ids: { type: "array", items: { type: "string" } }, all: { type: "boolean" } }, ["clip_ids"]) },
  { name: "apply_animation", description: "Add a keyframed animation preset (id from list_presets animations) to clips.", input_schema: obj({ clip_ids: ids, animation_id: { type: "string" } }, ["clip_ids", "animation_id"]) },
  { name: "set_look", description: "Apply a color look (id from list_presets looks, or 'none') to clips or, with no clip_ids, the whole video.", input_schema: obj({ clip_ids: ids, look_id: { type: "string" }, amount: { type: "number", description: "0..1 strength" } }, ["look_id"]) },
  { name: "adjust_color", description: "Fine color changes on clips or, with no clip_ids, the whole video. Values add to the current ones' scale: exposure (-2..2), contrast, saturation, temperature, tint, fade, vignette, grain, soften, bloom, sharpen, mono (each roughly -1..1 or 0..1).", input_schema: obj({ clip_ids: ids, changes: { type: "object" }, reset: { type: "boolean" } }, ["changes"]) },
  { name: "copy_effects", description: "Copy all effects/look/animation/text style from one clip onto others.", input_schema: obj({ from_clip_id: { type: "string" }, to_clip_ids: ids }, ["from_clip_id", "to_clip_ids"]) },
  { name: "beat_sync", description: "Re-time video clips so every cut lands on the music's beats (needs a song with beats). Uses selected clips or the busiest video track.", input_schema: obj({ pattern: { type: "string", enum: ["dynamic", "every1", "every2", "every4"] }, fit_speed: { type: "boolean" }, clip_ids: ids }, ["pattern"]) },
  { name: "transitions_on_cuts", description: "Put one transition on every cut of the main video track (or just the given clips).", input_schema: obj({ transition_id: { type: "string" }, clip_ids: ids }, ["transition_id"]) },
  { name: "smart_transitions", description: "Put a transition on every cut of the visual tracks, chosen by the music at that moment: big ones (zoom-throughs, impacts) on drops and strong downbeats, medium ones on other downbeats, subtle ones or hard cuts on regular beats. Never repeats the same transition twice in a row, alternates directions, and keeps each transition at most half as long as the clips next to it. The best default when the user just wants 'transitions' on a beat edit. One undo step.", input_schema: obj({ only_selection: { type: "boolean", description: "Only the cuts into the currently selected clips (default false = every cut)" } }) },
  { name: "add_transition_sounds", description: "Add a matching sound effect (whoosh, long whoosh, swish, impact, hit, riser or glitch, picked per transition) to every cut that has a transition, lined up so the sound's peak lands on the cut, on audio tracks named SFX. Cuts that already have a transition sound are skipped, so it is safe to run again after changing transitions. One undo step.", input_schema: obj({ only_selection: { type: "boolean", description: "Only the cuts into the currently selected clips (default false = every cut)" } }) },
  { name: "cut_on_beats", description: "Chop a video/image clip into shots on every Nth beat.", input_schema: obj({ clip_id: { type: "string" }, every: { type: "number" } }, ["clip_id"]) },
  { name: "set_beat_source", description: "Choose which audio clip's beats drive beat sync and beat effects.", input_schema: obj({ clip_id: { type: "string" } }, ["clip_id"]) },
  { name: "detach_audio", description: "Move a video clip's sound to its own audio clip and mute the video.", input_schema: obj({ clip_id: { type: "string" } }, ["clip_id"]) },
  { name: "remove_media", description: "Remove a media item from the project (and every clip that uses it), e.g. a download that turned out low quality. The file stays on the Mac.", input_schema: obj({ media_id: { type: "string" } }, ["media_id"]) },
  { name: "recreate_edit", description: "Copy the structure of a reference edit onto the user's own footage in one step: Cutlyn scans the reference (every cut, white flash and black card, its beat timing and colour grade), finds the shots in the footage, gives each reference shot the most similar moment (movement and brightness), places them at the same times (or on the same beats of a different song), turns flashes into flash transitions, and adds a 'Reference grade' adjustment layer. song: 'reference' (its own sound), a media id of a song, or 'timeline' (keep the song that's there). Returns what it placed plus the reference's contact sheet. Afterwards YOU copy what it can't: the text (look at the sheet / look_at_frames), zooms, shakes, speed ramps, overlays; then review_edit. Takes ~10-60 s.", input_schema: obj({ reference_media_id: { type: "string" }, footage_media_ids: { type: "array", items: { type: "string" } }, song: { type: "string" }, grade: { type: "boolean", description: "copy the colour grade (default true)" }, flashes: { type: "boolean", description: "copy white flashes (default true)" }, start: { type: "number", description: "timeline time to start at (default 0)" } }, ["reference_media_id", "footage_media_ids"]) },
  { name: "import_from_link", description: "Download a video from a link (YouTube, TikTok, Instagram, X, Vimeo and most video sites) and add it to the project. mode 'both' (default) = picture and sound as .mp4, 'audio' = sound only (.m4a, e.g. a song or voice line), 'video' = picture only. max_height caps the quality (default 2160 in a vertical project, since a 9:16 crop of 1080p footage gets blurry; 1080 otherwise). start/end (seconds into the source video) download just that part, much faster for long videos and scene packs. Added on the timeline at the playhead unless add_to_timeline is false. For video it returns a quality report (verdict good/ok/poor, resolution, bits per pixel, issues) and an image: a full-resolution 640x640 crop of a middle frame. LOOK at the crop: if it is soft, smeared, blocky, has a watermark/logo/burned-in subtitles or text, or isn't the real film, or the verdict is poor, remove it with remove_media and download a better result instead. Use it for links the user gave you or results you found with search_videos.", input_schema: obj({ url: { type: "string" }, mode: { type: "string", enum: ["both", "audio", "video"] }, max_height: { type: "number" }, start: { type: "number", description: "Seconds into the source to start the download" }, end: { type: "number", description: "Seconds into the source to stop" }, add_to_timeline: { type: "boolean" } }, ["url"]) },
  { name: "track_motion", description: "Motion-track a spot in a video clip (a chest, face, hand, logo, car) so other clips can move with it. x, y = where the spot is ON SCREEN as fractions of the frame (0,0 top-left) at timeline time `time` (default: the playhead if it is inside the clip, else the clip start). Pick a spot with texture/contrast, not flat sky or skin. Takes about a second per 10 s of clip. Returns lost_fraction (share of the clip where it lost the spot).", input_schema: obj({ clip_id: { type: "string" }, x: { type: "number" }, y: { type: "number" }, time: { type: "number" } }, ["clip_id", "x", "y"]) },
  { name: "follow_track", description: "Make a clip (text, shape, image, video) move with another clip's motion-tracked spot, keeping its current position as its place relative to the spot. target_clip_id null stops following. With add_text, adds a new text clip on the tracked spot that follows it (target_clip_id = the tracked video clip; clip_id not needed), e.g. lyrics stuck to a person's chest.", input_schema: obj({ clip_id: { type: "string" }, target_clip_id: { type: ["string", "null"] }, add_text: { type: "string" } }, []) },
  { name: "upscale_clip", description: "AI upscale: redraw a blurry low-resolution video clip (under ~1000p, e.g. 360p/480p/720p downloads) sharper at up to 1080p, with a model that runs on this computer. Slow: about 1.5 s per frame of 360p (a 2 s clip takes about a minute and a half), so only do it when asked or when a clip is clearly low-res. off: true goes back to the original.", input_schema: obj({ clip_id: { type: "string" }, off: { type: "boolean" } }, ["clip_id"]) },
  { name: "group_clips", description: "Group layers into one (like a pre-comp): the group gets its own transform, effects, motion, look, mask and transition, applied to all its layers together; moving the group in time moves them all. Members keep their own settings. Returns the group clip id.", input_schema: obj({ clip_ids: ids, name: { type: "string" } }, ["clip_ids"]) },
  { name: "ungroup", description: "Undo a group: its layers go back to being separate (the group's own transform/effects are dropped).", input_schema: obj({ group_id: { type: "string" } }, ["group_id"]) },
  { name: "stabilize_clip", description: "Steady shaky handheld footage (on this computer, a few seconds for a short clip). strength: light (small jitters, keeps the camera's own moves), medium (default, smooth handheld), strong (gimbal-smooth), locked (holds the camera still like a tripod). Zooms in slightly to hide moving edges. off: true goes back to the original.", input_schema: obj({ clip_id: { type: "string" }, strength: { type: "string", enum: ["light", "medium", "strong", "locked"] }, off: { type: "boolean" } }, ["clip_id"]) },
  { name: "find_shot", description: "Find shots by describing them, in every video in the project ('an explosion', 'a close-up of a crying face', 'a car at night', 'someone in a red cape'). An AI model on this computer (CLIP) looks at a frame every second (fast: a 1-minute video takes ~2 s the first time). Returns the best moments, best first, with an IMAGE of numbered thumbnails — look at it to check they really match before using them; CLIP can't recognise who someone is (use find_character for people). add: put the results with these numbers on the timeline one after another (at 'at' seconds, or the end of the main video track).", input_schema: obj({ description: { type: "string" }, max_results: { type: "number", description: "1-24, default 8" }, add: { type: "array", items: { type: "number" } }, at: { type: "number" } }, ["description"]) },
  { name: "find_character", description: "Character finder: finds the faces in every video in the project (on this computer, fast: a 1-minute trailer takes ~5 s), groups them into people and lists the moments each person is on screen. action 'list' (default) returns the people with their shots and an IMAGE of numbered faces (#1, #2…) — look at it to tell who is who. With clip_id it also says which person is most in that clip. action 'add' puts a person's shots on the timeline one after another (at the end of the main video track, or at 'at' seconds); person is the number from the list; max_shots and min_length (seconds) filter them. Use it for 'make an edit of <character>', 'find more shots of him/her'.", input_schema: obj({ action: { type: "string", enum: ["list", "add"] }, person: { type: "number" }, clip_id: { type: "string" }, max_shots: { type: "number" }, min_length: { type: "number" }, at: { type: "number" } }) },
  { name: "cutout_subject", description: "Cut the person/subject out of a video clip with an AI model that runs on this Mac (takes roughly 5x the clip's length). mode 'behind' (default) puts a cut-out copy on a 'Cutout' track drawn in front of the text tracks, so text sits BEHIND the person (adds a 'BEHIND' title if no text overlaps the clip; edit it afterwards). mode 'remove' makes the clip's own background transparent so the tracks below show through. Works best with clearly visible people.", input_schema: obj({ clip_id: { type: "string" }, mode: { type: "string", enum: ["behind", "remove"] } }, ["clip_id"]) },
  { name: "separate_voice", description: "Split a video or audio clip's sound into the voice (dialogue, vocals) and the music/everything else with an AI model that runs on this Mac. Takes about as long as the audio itself. mode 'split' puts both on their own audio tracks, 'voice' keeps only the voice (e.g. a movie line without the score), 'music' removes the voice (e.g. an instrumental). The original clip is muted, not deleted.", input_schema: obj({ clip_id: { type: "string" }, mode: { type: "string", enum: ["split", "voice", "music"] } }, ["clip_id"]) },
  { name: "auto_captions", description: "Turn the words in a clip's sound into captions (text clips timed to each word) on a 'Captions' track, using speech recognition that runs on this Mac. source 'speech' for talking/dialogue, 'song' for lyrics (the vocals are separated from the music first; slower). max_words = words on screen at once (1 = one word at a time, the TikTok style; 3 default). anim 'build' pops words in as they're said, 'line' shows the whole line. Returns the words it heard, so check them: speech recognition can mishear lyrics, fix with edit_text. Default clip = the best clip with sound.", input_schema: obj({ clip_id: { type: "string" }, source: { type: "string", enum: ["speech", "song"] }, max_words: { type: "number" }, anim: { type: "string", enum: ["build", "line"] }, style_preset: { type: "string", description: "Text preset id, e.g. hypeSub, kinetic, minimalCaps, impact" }, uppercase: { type: "boolean" }, language: { type: "string", description: "e.g. en-US, es-ES" } }) },
  { name: "set_speed_curve", description: `Give a video clip a speed curve (CapCut-style): how fast it plays at each point of its length. The clip keeps its length and start, so cuts stay on the beat; the curve only changes WHICH moments are slow or fast. Either a preset (${CURVE_PRESETS.map((p) => `${p.id}: ${p.hint}`).join("; ")}) or points [[u, speed], ...] where u = 0..1 through the clip and speed is relative (1 = average, 0.2 = slow-mo, 4 = rush); points are joined smoothly. Use 'none' as the preset to go back to steady speed. Line the slow part up with the moment that matters (an impact, a look, a beat drop): u = (moment − clip start) / duration. Combine with edit_clips speed to change how much footage the clip covers overall. Afterwards smooth_slowmo makes the slow parts smooth.`, input_schema: obj({ clip_ids: ids, preset: { type: "string", enum: ["none", ...CURVE_PRESETS.map((p) => p.id)] }, points: { type: "array", items: { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 }, description: "[[u, relative speed], ...], u from 0 to 1" } }, ["clip_ids"]) },
  { name: "set_audio_fx", description: `Sound effects on a music, voice or video clip. Either a preset (${AUDIO_PRESETS.map((p) => `${p.id}: ${p.hint}`).join("; ")}) and/or fine values (they override the preset's). slowedReverb / spedUp also change the speed (pitch follows) of music clips; the clip gets longer/shorter, so re-check cuts that sit on its beats afterwards (get_beats). 'clean' removes all effects. muffle_until: seconds from the clip's start where a muffled sound opens up (put it on the drop). The export sounds exactly like the preview.`, input_schema: obj({ clip_ids: ids, preset: { type: "string", enum: AUDIO_PRESETS.map((p) => p.id) }, reverb: { type: "number", description: "0..1" }, room_size: { type: "number", description: "0..1 room → huge" }, bass: { type: "number", description: "dB −12..15" }, treble: { type: "number", description: "dB −12..12" }, muffle: { type: "number", description: "0..1" }, muffle_until: { type: "number", description: "seconds from the clip start; -1 = stays muffled" }, echo: { type: "number", description: "0..1" }, echo_time: { type: "number", description: "seconds 0.05..1.2" }, pan_8d: { type: "number", description: "0..1" }, phone: { type: "boolean" } }, ["clip_ids"]) },
  { name: "match_color", description: "Auto colour match: grade shots so their colours look like a reference shot (same contrast, brightness, saturation and colour cast), solved from the actual pixels as RGB curves + saturation. reference: a clip id (its look as it is now, grade included), or 'average' to even out all the given shots so footage from different sources looks like one film. Replaces each matched clip's own look/colour settings. Afterwards look_at_frames to check. strength 0..1 (default 0.85).", input_schema: obj({ clip_ids: ids, reference: { type: "string", description: "a clip id, or 'average'" }, strength: { type: "number" } }, ["clip_ids", "reference"]) },
  { name: "lyric_cuts", description: "Cut on the lyrics instead of the drums: re-times video clips so each new shot starts when the singer starts a line (mode 'lines') or on the sung words (mode 'words'). The vocals come from the song's captions if it has some, else they are separated out of the song on this Mac (can take a minute the first time, then cached). apply 'markers' only marks the lyric moments on the timeline (to place text or cuts yourself). Cuts very close to a beat snap onto it (snap seconds, default 0.06). Targets: clip_ids, else the selection, else the main video track. min_shot: shortest shot (default 0.8 lines / 0.3 words). Returns the lyric times.", input_schema: obj({ mode: { type: "string", enum: ["lines", "words"] }, song_clip_id: { type: "string" }, clip_ids: ids, apply: { type: "string", enum: ["cut", "markers"] }, min_shot: { type: "number" }, snap: { type: "number" }, fit_speed: { type: "boolean" } }) },
  { name: "freeze_frame", description: "Hold one frame of a video clip still (a freeze frame) for `hold` seconds at timeline time `at` (default: the playhead): the clip is cut there, the still goes in, and later clips on the same track move later by `hold`. Great on a hit or a look, often with a flash, zoom or text on top. Returns the freeze clip's id.", input_schema: obj({ clip_id: { type: "string" }, at: { type: "number", description: "timeline seconds (inside the clip)" }, hold: { type: "number", description: "seconds, default 1" } }, ["clip_id"]) },
  { name: "reverse_clip", description: "Make a video clip play backwards (picture and sound) or forwards again (reverse: false). A reversed copy of its footage is made on this Mac (a few seconds per second of footage). Do this before smooth_slowmo; a smoothed clip must have smoothing turned off first.", input_schema: obj({ clip_id: { type: "string" }, reverse: { type: "boolean", description: "default true" } }, ["clip_id"]) },
  { name: "smooth_slowmo", description: "Make a slowed-down video clip play smoothly by drawing in-between frames (runs on this Mac). Use it after slowing a clip below 1× or giving it a speed ramp, when its footage would stutter. mode 'flow' (optical flow, best, about 10-60 s per second of footage) or 'blend' (fast cross-fade between frames). mode 'off' goes back to the original frames.", input_schema: obj({ clip_id: { type: "string" }, mode: { type: "string", enum: ["flow", "blend", "off"] } }, ["clip_id"]) },
  { name: "close_gaps", description: "Slide clips left to remove empty gaps, on the given tracks or all tracks.", input_schema: obj({ track_ids: { type: "array", items: { type: "string" } } }) },
  { name: "add_track", description: "Add a new track.", input_schema: obj({ kind: { type: "string", enum: ["video", "text", "audio"] } }, ["kind"]) },
  { name: "edit_track", description: "Rename, mute, hide or lock a track.", input_schema: obj({ track_id: { type: "string" }, name: { type: "string" }, muted: { type: "boolean" }, hidden: { type: "boolean" }, locked: { type: "boolean" } }, ["track_id"]) },
  { name: "set_project", description: "Change project settings.", input_schema: obj({ name: { type: "string" }, motion_blur: { type: "number", description: "Motion blur for everything that moves, 0-3 (1 = natural, like a 180° shutter; 0 = off). Clips can override it with edit_clips motion_blur." }, format: { type: "string", enum: ["9:16", "16:9", "1:1", "4:5"] }, fps: { type: "number", enum: [24, 25, 30, 60] }, background: { type: "string" }, light_3d: { type: "number", description: "How much 3D cards darken as they turn from the camera, 0-1 (default 0.6, 0 = off)" }, auto_ducking: { type: "boolean", description: "Music gets quieter while voices/dialogue are heard (video clips' sound and separated vocals count as voices; a clip's audio_role can override)" }, ducking_db: { type: "number", description: "How much quieter the music gets, 3-30 dB (default 12)" } }) },
  { name: "select_and_seek", description: "Select clips and/or move the playhead so the user sees what you mean.", input_schema: obj({ clip_ids: ids, time: { type: "number" } }) },
];

// ------------------------------------------------------------------ execution
export type ToolOutput = { text: string; image?: string };
const timesBetween = (from: number, to: number, n: number) => Array.from({ length: n }, (_, i) => from + ((to - from) * (i + 0.5)) / n);

const STYLE_KEYS = new Set(["font", "weight", "size", "color", "letterSpacing", "uppercase", "italic", "glow", "glowColor", "stroke", "strokeColor", "shadow", "box", "boxColor", "boxOpacity", "x", "y", "align", "lineHeight", "accentWords", "accentColor", "gradient", "gradColor", "gradMid", "gradAngle", "shadowDist", "shadowBlur", "shadowAngle", "shadowColor", "extrude", "extrudeColor", "extrudeAngle", "stroke2", "stroke2Color"]);
const ANIM_KEYS = new Set(["in", "out", "inDur", "outDur", "order", "loop", "loopAmt", "loopSpeed"]);
function pick(o: any, keys: Set<string>, what: string) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o || {})) { if (!keys.has(k)) fail(`Unknown ${what} key "${k}". Allowed: ${[...keys].join(", ")}`); out[k] = v; }
  return out;
}
function checkAnim(a: Partial<TextAnim>) {
  if (a.in && !ANIM_IN.some((x) => x.id === a.in)) fail(`Unknown in-animation "${a.in}"`);
  if (a.out && !ANIM_OUT.some((x) => x.id === a.out)) fail(`Unknown out-animation "${a.out}"`);
  if (a.loop && !TEXT_LOOPS.some((x) => x.id === a.loop)) fail(`Unknown loop "${a.loop}"`);
}

export async function runTool(name: string, input: any): Promise<ToolOutput> {
  const s = st();
  const json = (x: unknown) => ({ text: JSON.stringify(x) });
  switch (name) {
    case "get_project": return json(projectSummary());
    case "list_presets": return json(catalog(input.category));
    case "look_at_frames": {
      if (!s.project.clips.some((c) => c.kind !== "audio")) fail("There is nothing visual on the timeline yet");
      const end = Math.max(0, projectDuration(s.project) - 0.01);
      let times: number[] = Array.isArray(input.times) ? input.times.map((t: unknown) => num(t, "times", 0, end)!) : [];
      if (!times.length) { const a = num(input.from, "from", 0, end) ?? 0, b = num(input.to, "to", 0, end) ?? end; if (b <= a) fail("to must be after from"); times = timesBetween(a, b, Math.round(num(input.count, "count", 1, 16) ?? 8)); }
      times = times.slice(0, 16);
      const sh = await contactSheet(times);
      return { text: JSON.stringify({ frames: sh.stats, text_warnings: sh.textChecks, findings: frameFindings(sh.stats), note: "stats: luma 0..1 average brightness, black/white = share of near-black/blown pixels, sat = saturation, rgb = average colour" }), image: sh.image };
    }
    case "timeline_overview": return json(timelineOverview());
    case "review_edit": {
      if (!s.project.clips.some((c) => c.kind !== "audio")) fail("There is nothing visual on the timeline yet");
      const ov = timelineOverview(); const pts = reviewTimes(Math.round(num(input.max_frames, "max_frames", 4, 20) ?? 15), num(input.from, "from", 0) ?? 0, num(input.to, "to", 0) ?? Infinity);
      const sh = await contactSheet(pts.map((x) => x.t), pts.map((x) => x.label));
      const { cuts, ...rest } = ov;
      return { text: JSON.stringify({ ...rest, cuts_count: cuts.length, frames: sh.stats.map((f, i) => ({ ...f, of: pts[i].label })), problems_from_frames: [...frameFindings(sh.stats), ...sh.textChecks],
        next: "Look at the sheet: check faces aren't covered, text is readable and inside the frame, shots match in colour, nothing looks broken. Then list the most important fixes (max ~6), and fix them if the user wants changes." }), image: sh.image };
    }
    case "analyze_audio": {
      ensureBeats();
      const id = input.clip_id || st().project.beatSourceClipId || st().project.clips.find((c) => c.kind === "audio")?.id || fail("There's no audio on the timeline");
      try { return json(await analyzeAudio(id, { onsets: !!input.onsets, from: num(input.from, "from", 0), to: num(input.to, "to", 0) })); }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "scan_media": {
      try { const r = await scanMedia(String(input.media_id || ""), { from: num(input.from, "from", 0), to: num(input.to, "to", 0), maxFrames: num(input.max_frames, "max_frames", 4, 20) }); return { text: JSON.stringify({ ...r.summary, shots: r.shots }), image: r.image }; }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "build_sequence": {
      ensureBeats();
      try { return json(buildSequence(input)); } catch (e: any) { if (e instanceof BuildError) fail(e.message); throw e; }
    }
    case "add_word_text": {
      const style = pick(input.style, STYLE_KEYS, "style") as Partial<TextStyle>; const anim = pick(input.animation, ANIM_KEYS, "animation") as Partial<TextAnim>; checkAnim(anim);
      ensureBeats();
      try { return json(addWordText({ ...input, style, animation: anim })); } catch (e: any) { if (e instanceof BuildError) fail(e.message); throw e; }
    }
    case "search_videos": {
      const q = String(input.query || "").trim(); if (!q) fail("query is empty");
      try { const r = await searchVideos(q, Math.round(num(input.count, "count", 1, 20) ?? 8), input.thumbnails !== false, input.details !== false); if (!r.list.length) fail("No results. Try other words."); return { text: JSON.stringify({ results: r.list, ...(r.image ? { note: "The image shows the thumbnails numbered like the results" } : {}) }), image: r.image }; }
      catch (e: any) { if (e instanceof ToolError) throw e; fail(String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "")); }
    }
    case "look_at_frame": {
      const t = num(input.time, "time", 0, Math.max(0, projectDuration(s.project) - 0.01))!;
      if (!s.project.clips.some((c) => c.kind !== "audio")) fail("There is nothing visual on the timeline yet");
      const still = await renderStill(t, 540);
      return { text: `Frame at ${r2(t)}s`, image: still.dataUrl(720).split(",")[1] };
    }
    case "add_media": {
      const m = s.project.media.find((x) => x.id === input.media_id) || fail(`No media with id ${input.media_id}`);
      if (m.status !== "ready") fail(`${m.name} is not ready (${m.status}${m.error ? ": " + m.error : ""})`);
      const before = new Set(s.project.clips.map((c) => c.id));
      addMediaToTimeline([m], num(input.start, "start", 0), input.track_id);
      const added = st().project.clips.find((c) => !before.has(c.id)) || fail("The clip couldn't be added");
      const srcIn = num(input.source_in, "source_in", 0, Math.max(0, m.duration - 0.1)); const dur = num(input.duration, "duration", 0.05);
      if (srcIn !== undefined || dur !== undefined) st().commit((p) => {
        const c = p.clips.find((x) => x.id === added.id)!;
        if (srcIn !== undefined) { c.in = srcIn; if (m.kind !== "image") c.duration = Math.min(c.duration, m.duration - srcIn); }
        if (dur !== undefined) c.duration = m.kind === "image" ? dur : Math.min(dur, (m.duration - c.in) / c.speed);
      });
      return json({ added: describeClip(st().project.clips.find((c) => c.id === added.id)!, st().project) });
    }
    case "add_text": {
      const preset = input.style_preset || "minimalCaps";
      const known = allTexts(packs()); const pid = known.some((t) => t.id === preset) ? preset : known[0].id;
      const c = addTextClip(pid, num(input.start, "start", 0)) || fail("Couldn't add text");
      const style = pick(input.style, STYLE_KEYS, "style") as Partial<TextStyle>; const anim = pick(input.animation, ANIM_KEYS, "animation") as Partial<TextAnim>; checkAnim(anim);
      st().commit((p) => {
        const x = p.clips.find((q) => q.id === c.id)!; x.text!.content = String(input.text); x.label = String(input.text).slice(0, 40);
        x.text!.style = { ...x.text!.style, ...style }; x.text!.anim = { ...x.text!.anim, ...anim };
        const d = num(input.duration, "duration", 0.1); if (d) x.duration = d;
      });
      return json({ added: describeClip(st().project.clips.find((q) => q.id === c.id)!, st().project), ...(pid !== preset ? { note: `Unknown style_preset "${preset}", used "${pid}"` } : {}) });
    }
    case "add_shape": {
      if (!SHAPES.some((x) => x.id === input.type)) fail(`Unknown shape. Use one of ${SHAPES.map((x) => x.id).join(", ")}`);
      const c = addShapeClip(input.type, num(input.start, "start", 0)) || fail("Couldn't add the shape");
      st().commit((p) => {
        const x = p.clips.find((q) => q.id === c.id)!; const sh = x.shape!;
        if (input.color) sh.color = String(input.color);
        for (const k of ["x", "y", "w", "h"] as const) { const v = num(input[k], k, -1, 3); if (v !== undefined) sh[k] = v; }
        const d = num(input.duration, "duration", 0.1); if (d) x.duration = d;
      });
      return json({ added: describeClip(st().project.clips.find((q) => q.id === c.id)!, st().project) });
    }
    case "edit_clips": {
      const cs = clipsById(input.clip_ids); const first = Math.min(...cs.map((c) => c.start));
      const start = num(input.start, "start", 0); const speed = num(input.speed, "speed", 0.1, 16);
      if (input.track_id) { const t = s.project.tracks.find((x) => x.id === input.track_id) || fail("No such track"); for (const c of cs) if ((t.kind === "audio") !== (c.kind === "audio") || (t.kind === "text" && c.kind !== "text" && c.kind !== "shape")) fail(`Clip ${c.id} can't go on a ${t.kind} track`); }
      if (speed !== undefined) setSpeed(cs.map((c) => c.id), speed);
      st().commit((p) => {
        for (const c0 of cs) {
          const c = p.clips.find((x) => x.id === c0.id)!; const m = p.media.find((x) => x.id === c.mediaId);
          if (start !== undefined) c.start = start + (c0.start - first);
          const srcIn = num(input.source_in, "source_in", 0); if (srcIn !== undefined && m && m.kind !== "image") c.in = Math.min(srcIn, Math.max(0, m.duration - 0.05));
          const d = num(input.duration, "duration", 0.05); if (d !== undefined) c.duration = m && m.kind !== "image" ? Math.min(d, (m.duration - c.in) / c.speed) : d;
          const v = num(input.volume, "volume", 0, 2); if (v !== undefined) c.volume = v;
          if (typeof input.muted === "boolean") c.muted = input.muted;
          if (input.audio_role === "music" || input.audio_role === "voice" || input.audio_role === "none") c.audioRole = input.audio_role;
          const fi = num(input.fade_in, "fade_in", 0, c.duration); if (fi !== undefined) c.fadeIn = fi;
          const fo = num(input.fade_out, "fade_out", 0, c.duration); if (fo !== undefined) c.fadeOut = fo;
          for (const k of ["x", "y", "scale", "rotation", "opacity"] as const) { const n = num(input[k], k); if (n !== undefined) c.transform[k] = k === "opacity" ? Math.max(0, Math.min(1, n)) : n; }
          for (const [k, key] of [["rot_x", "rotX"], ["rot_y", "rotY"], ["z", "z"]] as const) { const n = num(input[k], k); if (n !== undefined) { c.transform[key] = n; if (c.kind !== "camera") c.threeD = true; } }
          if (typeof input.three_d === "boolean") c.threeD = input.three_d || undefined;
          if (typeof input.parent_id === "string") {
            if (!input.parent_id) c.parent = undefined;
            else { const par = p.clips.find((x) => x.id === input.parent_id); if (!par || par.id === c.id || par.kind === "audio" || par.kind === "camera") fail(`Can't parent to "${input.parent_id}"`); c.parent = par!.id; }
          }
          if (input.track_id) c.trackId = input.track_id;
          if (input.speed_ramp) c.ramp = input.speed_ramp;
          if (typeof input.label === "string") c.label = input.label;
          const mb = num(input.motion_blur, "motion_blur", 0, 3); if (mb !== undefined) c.mblur = mb;
        }
      });
      const p = st().project; return json({ updated: cs.map((c) => describeClip(p.clips.find((x) => x.id === c.id)!, p)) });
    }
    case "edit_text": {
      const [c] = clipsById([input.clip_id]); if (!c.text) fail("That clip isn't text");
      const style = pick(input.style, STYLE_KEYS, "style") as Partial<TextStyle>; const anim = pick(input.animation, ANIM_KEYS, "animation") as Partial<TextAnim>; checkAnim(anim);
      s.updateText(c.id, { ...(typeof input.text === "string" ? { content: input.text } : {}), style: style as TextStyle, anim: anim as TextAnim });
      if (typeof input.text === "string") st().commit((p) => { const x = p.clips.find((q) => q.id === c.id)!; x.label = input.text.slice(0, 40); });
      return json({ updated: describeClip(st().project.clips.find((x) => x.id === c.id)!, st().project) });
    }
    case "split_clips": {
      const t = num(input.time, "time", 0)!; const before = st().project.clips.length;
      s.splitAt(t, input.clip_ids?.length ? clipsById(input.clip_ids).map((c) => c.id) : st().project.clips.filter((c) => t > c.start && t < clipEnd(c)).map((c) => c.id));
      return json({ split: st().project.clips.length - before, new_clip_ids: st().selection });
    }
    case "delete_clips": { const cs = clipsById(input.clip_ids); s.select(cs.map((c) => c.id)); st().deleteSelection(!!input.ripple); return json({ deleted: cs.length }); }
    case "duplicate_clips": { const cs = clipsById(input.clip_ids); s.select(cs.map((c) => c.id)); st().duplicateSelection(); return json({ new_clip_ids: st().selection }); }
    case "set_transition": {
      const cs = clipsById(input.clip_ids);
      if (input.transition_id === "none") { for (const c of cs) st().setTransition(c.id, null); return json({ removed: cs.length }); }
      if (!allTransitions(packs()).some((t) => t.id === input.transition_id)) fail(`Unknown transition "${input.transition_id}". Use list_presets transitions.`);
      const n = applyTransition(cs.map((c) => c.id), input.transition_id);
      const d = num(input.duration, "duration", 0.05, 3);
      if (d !== undefined) st().commit((p) => { for (const c of cs) { const x = p.clips.find((q) => q.id === c.id); if (x?.transitionIn) x.transitionIn.duration = Math.min(d, x.duration * 0.9); } });
      return json({ applied_to: n });
    }
    case "add_effect": {
      const cs = clipsById(input.clip_ids).filter((c) => c.kind !== "audio"); if (!cs.length) fail("Effects only work on visual clips");
      if (input.combo_id) { if (!allCombos(packs()).some((c) => c.id === input.combo_id)) fail(`Unknown combo "${input.combo_id}"`); applyCombo(cs.map((c) => c.id), input.combo_id); return json({ added_combo_to: cs.length }); }
      const def = EFFECTS.find((e) => e.type === input.effect_id) || fail(`Unknown effect "${input.effect_id}". Use list_presets effects.`);
      const params: Record<string, number> = {};
      for (const [k, v] of Object.entries(input.params || {})) { const pd = def.params.find((x) => x.key === k) || fail(`Effect ${def.type} has no param "${k}"`); params[k] = num(v, k, pd.min, pd.max)!; }
      for (const c of cs) st().addEffect(c.id, def.type, { ...defaultParams(def.type), ...params });
      return json({ added_to: cs.length });
    }
    case "remove_effects": {
      const cs = clipsById(input.clip_ids);
      if (input.all) { clearEffects(cs.map((c) => c.id)); return json({ cleared: cs.length }); }
      const types: string[] = input.effect_ids || fail("Give effect_ids or all=true");
      st().commit((p) => { for (const c of cs) { const x = p.clips.find((q) => q.id === c.id)!; x.effects = x.effects.filter((e) => !types.includes(e.type)); x.motions = x.motions?.filter((m) => !types.includes(m.presetId || "") && !types.includes(m.name)); } });
      return json({ ok: true });
    }
    case "apply_animation": {
      const cs = clipsById(input.clip_ids).filter((c) => c.kind !== "audio");
      const m = allMotions(packs()).find((x) => x.id === input.animation_id) || fail(`Unknown animation "${input.animation_id}". Use list_presets animations.`);
      applyMotion(cs.map((c) => c.id), m); return json({ applied_to: cs.length });
    }
    case "set_look": {
      const ref = input.look_id === "none" ? null : { id: input.look_id, amount: num(input.amount, "amount", 0, 1) ?? 1 };
      if (ref && !allLooks(packs()).some((l) => l.id === ref.id)) fail(`Unknown look "${input.look_id}". Use list_presets looks.`);
      if (input.clip_ids?.length) { for (const c of clipsById(input.clip_ids)) st().setLook(c.id, ref); } else st().setLook("project", ref);
      return json({ ok: true });
    }
    case "adjust_color": {
      const KEYS = ["exposure", "contrast", "saturation", "temperature", "tint", "fade", "vignette", "grain", "soften", "bloom", "sharpen", "mono"];
      const ch: Partial<Adjust> = {};
      for (const [k, v] of Object.entries(input.changes || {})) { if (!KEYS.includes(k)) fail(`Unknown color key "${k}". Use: ${KEYS.join(", ")}`); (ch as any)[k] = num(v, k, -2, 2); }
      st().commit((p) => {
        const targets = input.clip_ids?.length ? clipsById(input.clip_ids).map((c) => p.clips.find((x) => x.id === c.id)!) : null;
        if (targets) for (const c of targets) c.adjust = { ...(input.reset ? {} : c.adjust), ...ch };
        else p.adjust = { ...(input.reset ? {} : p.adjust), ...ch };
      });
      return json({ ok: true });
    }
    case "copy_effects": {
      const [from] = clipsById([input.from_clip_id]); const to = clipsById(input.to_clip_ids);
      copyEffects(from.id); const n = pasteEffects(to.map((c) => c.id)); return json({ pasted_onto: n });
    }
    case "beat_sync": {
      if (!ensureBeats()) fail("No beats yet: the project needs a song on an audio track (and its beats analysed).");
      if (input.clip_ids?.length) s.select(clipsById(input.clip_ids).map((c) => c.id)); else s.select([]);
      const n = autoSync(input.pattern as SyncPattern, { fitSpeed: input.fit_speed !== false }); return json({ synced_clips: n });
    }
    case "transitions_on_cuts": {
      if (!allTransitions(packs()).some((t) => t.id === input.transition_id)) fail(`Unknown transition "${input.transition_id}"`);
      if (input.clip_ids?.length) s.select(clipsById(input.clip_ids).map((c) => c.id));
      transitionsOnCuts(input.transition_id, !!input.clip_ids?.length); return json({ ok: true });
    }
    case "smart_transitions": {
      if (input.only_selection !== undefined && typeof input.only_selection !== "boolean") fail("only_selection must be true or false");
      if (input.only_selection && !s.selection.length) fail("Nothing is selected. Select clips first (select_and_seek) or leave only_selection out.");
      ensureBeats();
      const r = smartTransitionsOnCuts(!!input.only_selection);
      if (!r.cuts) fail("No cuts found: clips on a video track need to touch end-to-start");
      return json({ cuts: r.cuts, transitions: r.transitions, hard_cuts: r.hardCuts, big: r.byEnergy[3], medium: r.byEnergy[2], subtle: r.byEnergy[1], cuts_on_drops: r.dropCuts, beats_known: timelineBeats(st().project).beats.length > 0 });
    }
    case "add_transition_sounds": {
      if (input.only_selection !== undefined && typeof input.only_selection !== "boolean") fail("only_selection must be true or false");
      if (input.only_selection && !s.selection.length) fail("Nothing is selected. Select clips first (select_and_seek) or leave only_selection out.");
      if (!st().project.clips.some((c) => c.kind !== "audio" && c.transitionIn && c.transitionIn.type !== "cut")) fail("No cut has a transition yet. Add transitions first (smart_transitions or transitions_on_cuts).");
      let n = 0;
      try { n = await addTransitionSounds(!!input.only_selection); } catch (e: any) { fail(String(e?.message || e)); }
      return json({ sounds_added: n, note: n ? undefined : "Every transition already had a sound" });
    }
    case "cut_on_beats": { const [c] = clipsById([input.clip_id]); if (!ensureBeats()) fail("No beats yet: add a song to an audio track first"); cutAtBeats(c.id, Math.max(1, Math.round(num(input.every, "every", 1, 16) ?? 1))); return json({ ok: true }); }
    case "set_beat_source": { const [c] = clipsById([input.clip_id]); if (c.kind !== "audio") fail("Pick an audio clip"); setBeatSource(c.id); return json({ ok: true }); }
    case "detach_audio": { const [c] = clipsById([input.clip_id]); const id = detachAudio(c.id) || fail("That clip has no sound to detach"); return json({ new_audio_clip_id: id }); }
    case "remove_media": {
      const m = s.project.media.find((x) => x.id === input.media_id); if (!m) fail(`No media with id ${input.media_id}`);
      const n = s.project.clips.filter((c) => c.mediaId === m!.id).length;
      st().commit((p) => { p.clips = p.clips.filter((c) => c.mediaId !== m!.id); p.media = p.media.filter((x) => x.id !== m!.id); if (p.beatSourceClipId && !p.clips.some((c) => c.id === p.beatSourceClipId)) p.beatSourceClipId = null; });
      return json({ removed: m!.name, clips_removed: n });
    }
    case "recreate_edit": {
      const ids = Array.isArray(input.footage_media_ids) ? input.footage_media_ids.map(String) : [];
      try {
        const r = await recreateEdit({ referenceId: String(input.reference_media_id || ""), footageIds: ids, song: String(input.song || "reference"), grade: input.grade !== false, flashes: input.flashes !== false, start: num(input.start, "start", 0) });
        const sheet = (await analyzeReference(String(input.reference_media_id))).sheet;
        return { text: JSON.stringify({ ...r, note: "The image is the reference's contact sheet (#shot start-end in the reference). Copy its text, zooms and effects next." }), image: sheet };
      } catch (e: any) { if (e instanceof ToolError) throw e; fail(String(e?.message || e)); }
    }
    case "import_from_link": {
      const a0 = num(input.start, "start", 0), b0 = num(input.end, "end", 0);
      if ((a0 === undefined) !== (b0 === undefined) && b0 === undefined) fail("Give both start and end, or neither");
      const section = b0 !== undefined ? { start: a0 ?? 0, end: b0 } : null;
      if (section && section.end <= section.start) fail("end must be after start");
      if (!/^\s*(https?:\/\/)?[\w.-]+\.[a-z]{2,}\S*\s*$/i.test(String(input.url || ""))) fail("That doesn't look like a link");
      try {
        const vertical = s.project.height > s.project.width;
        const r = await importFromLink(String(input.url), { mode: input.mode, maxHeight: num(input.max_height, "max_height", 144, 4320) ?? (vertical && input.mode !== "audio" ? 2160 : 1080), addToTimeline: input.add_to_timeline !== false, check: input.mode !== "audio", ...(section ? { section } : {}) });
        const q = r.quality;
        const note = q ? (q.verdict === "poor" ? "This download is poor quality. Unless nothing better exists, remove it (remove_media) and pick another result." : vertical && q.p < 1440 ? `It is ${q.p}p: in a 9:16 crop it gets enlarged about ${(1920 / q.p).toFixed(1)}x and looks soft. Prefer a 4K source if one exists.` : "Check the crop image for softness, blockiness, watermarks or burned-in text.") : undefined;
        return { text: JSON.stringify({ media_id: r.mediaId, new_clip_ids: r.clipIds, ...(section ? { downloaded_part: `${section.start}-${section.end}s of the source` } : {}), ...(q ? { quality: q, note } : {}) }), ...(r.crop ? { image: r.crop } : {}) };
      }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "track_motion": {
      const [c] = clipsById([input.clip_id]);
      if (!canTrack(c)) fail("Only video clips that have finished importing can be tracked");
      const T = typeof input.time === "number" ? input.time : (s.playhead >= c.start && s.playhead < c.start + c.duration ? s.playhead : c.start + 0.05);
      try { const r = await trackPoint(c.id, num(input.x, "x", -0.2, 1.2)!, num(input.y, "y", -0.2, 1.2)!, T); return json({ ok: true, lost_fraction: r.lostFraction }); }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "add_camera": {
      const mv = String(input.move || "push3d"); if (!findCameraMove(mv)) fail(`Unknown move "${mv}"`);
      const c = addCameraClip(mv, typeof input.start === "number" ? Math.max(0, input.start) : undefined, num(input.duration, "duration", 0.1, 600), input.make_3d !== false);
      if (!c) fail("Couldn't add the camera");
      const p = st().project; const under = p.clips.filter((x) => x.threeD && x.start < clipEnd(c!) && clipEnd(x) > c!.start).map((x) => x.id);
      return json({ camera_clip_id: c!.id, track_id: c!.trackId, start: r2(c!.start), duration: r2(c!.duration), three_d_clips: under });
    }
    case "add_mask": case "edit_mask": {
      const list = name === "add_mask" ? clipsById(input.clip_ids) : [st().project.clips.find((x) => x.id === input.clip_id) || fail(`No clip "${input.clip_id}"`)];
      if (list.some((c) => c.kind === "audio" || c.kind === "camera")) fail("Audio and camera clips can't have masks");
      const idx = name === "edit_mask" ? Math.round(Number(input.index)) - 1 : -1;
      if (name === "edit_mask" && !(idx >= 0 && idx < clipMasks(list[0]).length)) fail(`That clip has ${clipMasks(list[0]).length} masks; index is 1-based`);
      const shapes = MASK_SHAPES.map((o) => o.id);
      if (input.shape && !shapes.includes(input.shape)) fail(`Unknown shape "${input.shape}"`);
      if (input.keys) for (const [k, ks] of Object.entries(input.keys)) { if (!["x", "y", "w", "h", "rotation", "feather", "expand", "opacity"].includes(k)) fail(`Can't animate "${k}"`); for (const q of ks as any[]) if (q.ease && !EASES.some((e) => e.id === q.ease)) fail(`Unknown ease "${q.ease}"`); }
      st().commit((p) => {
        for (const c0 of list) {
          const c = p.clips.find((x) => x.id === c0.id)!;
          if (!c.masks) { c.masks = c.mask ? [c.mask] : []; delete c.mask; }
          const k = idx >= 0 ? c.masks[idx] : defaultMask(input.shape || "ellipse");
          if (input.shape && idx >= 0 && input.shape !== k.shape) { const d = defaultMask(input.shape); k.shape = input.shape; if (input.shape === "path" && !k.points) { k.points = d.points; k.w = 1; k.h = 1; } if (input.shape === "text" && !k.text) k.text = "TEXT"; }
          for (const f of ["x", "y", "w", "h", "rotation", "feather", "expand", "opacity", "corner"] as const) if (typeof input[f] === "number") (k as any)[f] = input[f];
          if (typeof input.invert === "boolean") k.invert = input.invert; if (typeof input.enabled === "boolean") k.enabled = input.enabled;
          if (input.mode) k.mode = input.mode; if (typeof input.smooth === "boolean") k.smooth = input.smooth;
          if (Array.isArray(input.points) && input.points.length >= 3) k.points = input.points.map((q: any) => [Number(q[0]) || 0, Number(q[1]) || 0]);
          if (input.text !== undefined) k.text = String(input.text); if (input.font) k.font = String(input.font);
          if (typeof input.stick === "boolean") k.stick = input.stick;
          if (input.follow_track === true) { if (!c.track) fail("Track a point on this clip first (track_motion)"); const pos = trackScreenPos(p, c, Math.max(c.start, Math.min(c.start + c.duration - 1e-3, st().playhead)), timelineBeats(p)); k.follow = { ref: pos ? [pos[0], pos[1]] : [0.5, 0.5] }; }
          if (input.follow_track === false) delete k.follow;
          if (input.reveal) k.reveal = input.reveal; if (typeof input.reveal_time === "number") k.revealDur = input.reveal_time;
          if (input.hide) k.hide = input.hide; if (typeof input.hide_time === "number") k.hideDur = input.hide_time;
          if (input.keys) { k.keys ??= {}; for (const [prop, ks] of Object.entries(input.keys) as [MaskProp, any[]][]) { if (!ks.length) delete k.keys[prop]; else k.keys[prop] = ks.map((q) => ({ t: Math.max(0, Number(q.t) || 0), v: Number(q.v) || 0, ...(q.ease && q.ease !== "smooth" ? { e: String(q.ease) } : {}) })).sort((a, b) => a.t - b.t); } }
          if (idx < 0) c.masks.push(k);
        }
      });
      return json({ clips: list.map((c) => ({ id: c.id, masks: clipMasks(st().project.clips.find((x) => x.id === c.id)!).length })) });
    }
    case "remove_masks": {
      const list = clipsById(input.clip_ids);
      st().commit((p) => { for (const c0 of list) { const c = p.clips.find((x) => x.id === c0.id)!; if (!c.masks) { c.masks = c.mask ? [c.mask] : []; delete c.mask; }
        if (input.index) c.masks.splice(Math.round(Number(input.index)) - 1, 1); else c.masks = []; if (!c.masks.length) delete c.masks; } });
      return json({ ok: true });
    }
    case "set_track_matte": {
      const list = clipsById(input.clip_ids); const tid = input.matte_track_id;
      if (tid && !st().project.tracks.some((t) => t.id === tid && t.kind !== "audio")) fail(`No video or text track "${tid}"`);
      if (tid && list.some((c) => c.trackId === tid)) fail("A clip can't use its own track as its matte; put the stencil on another track");
      st().commit((p) => { for (const c0 of list) { const c = p.clips.find((x) => x.id === c0.id)!; if (!tid) delete c.matte; else c.matte = { trackId: tid, mode: input.mode || c.matte?.mode || "alpha" }; } });
      return json({ ok: true, note: tid ? "That track now only works as a stencil and doesn't draw itself." : "Matte removed." });
    }
    case "remember": {
      const note = String(input.note || "").trim(); if (!note) fail("Give the note text");
      const notes = [...((await window.cw.aiConfig()).notes || [])];
      if (notes.some((n) => n.toLowerCase() === note.toLowerCase())) return { text: "Already remembered." };
      const cfg = await window.cw.aiSetNotes([...notes, note]); aiRun.notesChanged = cfg;
      return json({ saved: note, notes: cfg.notes?.length });
    }
    case "forget": {
      const notes = [...((await window.cw.aiConfig()).notes || [])]; const i = Math.round(Number(input.number)) - 1;
      if (!(i >= 0 && i < notes.length)) fail(`There are ${notes.length} notes; give a number from 1 to ${notes.length}`);
      const [gone] = notes.splice(i, 1); aiRun.notesChanged = await window.cw.aiSetNotes(notes);
      return json({ forgot: gone });
    }
    case "undo_my_changes": {
      if (!aiRun.stack.length) fail("You haven't made any edits in this request to undo");
      const n = Math.max(1, Math.min(Math.round(Number(input.steps) || 1), aiRun.stack.length));
      const snap = aiRun.stack.splice(aiRun.stack.length - n)[0];
      restoreProject(snap); st().set({ selection: st().selection.filter((id) => snap.clips.some((c) => c.id === id)) });
      return json({ undone: n, your_edits_left: aiRun.stack.length });
    }
    case "set_keyframes": {
      const c = st().project.clips.find((x) => x.id === input.clip_id) || fail(`No clip "${input.clip_id}"`);
      const fx = /^effect:(\d+):([\w]+)$/.exec(String(input.property));
      if (fx) {
        const k = +fx[1] - 1, param = fx[2], e = c!.effects[k] || fail(`The clip has no effect #${fx[1]} (it has ${c!.effects.length})`);
        if (typeof e.params[param] !== "number") fail(`"${e.type}" has no setting "${param}"; it has: ${Object.keys(e.params).join(", ")}`);
        const raw = Array.isArray(input.keys) ? input.keys : fail("keys must be a list");
        const list = raw.map((q: any) => {
          const t = num(q.t, "t", 0, c!.duration + 1e-3), v = num(q.v, "v");
          if (t === undefined || v === undefined) fail("Each key needs t and v");
          if (q.ease && !EASES.some((x) => x.id === q.ease)) fail(`Unknown ease "${q.ease}"`);
          return { t: t!, v: v!, ...(q.ease && q.ease !== "smooth" ? { e: String(q.ease) } : {}) };
        }).sort((a: any, b: any) => a.t - b.t);
        st().commit((p) => {
          const x = p.clips.find((y) => y.id === c!.id)!.effects[k];
          if (list.length) { x.keys = { ...x.keys, [param]: list }; }
          else if (x.keys) { delete x.keys[param]; if (!Object.keys(x.keys).length) delete x.keys; }
        });
        return json({ clip_id: c!.id, effect: e.type, setting: param, keys: list.length });
      }
      const prop = String(input.property) as keyof Clip["transform"];
      if (!["x", "y", "scale", "rotation", "opacity", "rotX", "rotY", "z"].includes(prop)) fail(`Unknown property "${prop}"`);
      const keys = Array.isArray(input.keys) ? input.keys : fail("keys must be a list");
      const list = keys.map((k: any) => {
        const t = num(k.t, "t", 0, c!.duration + 1e-3)!, v = num(k.v, "v")!;
        if (t === undefined || v === undefined) fail("Each key needs t and v");
        if (k.ease && !EASES.some((e) => e.id === k.ease)) fail(`Unknown ease "${k.ease}"`);
        return { t, v, ...(k.ease && k.ease !== "smooth" ? { e: String(k.ease) } : {}) };
      }).sort((a: any, b: any) => a.t - b.t);
      st().commit((p) => {
        const x = p.clips.find((y) => y.id === c!.id)!;
        if (list.length) x.keyframes[prop] = list; else delete x.keyframes[prop];
        if ((prop === "rotX" || prop === "rotY" || prop === "z") && x.kind !== "camera") x.threeD = true;
      });
      return json({ clip_id: c!.id, property: prop, keys: list.length });
    }
    case "add_adjustment_layer": {
      const pre = String(input.preset || "blank"); if (!findAdjustPreset(pre)) fail(`Unknown preset "${pre}"`);
      const c = addAdjustClip(pre, typeof input.start === "number" ? Math.max(0, input.start) : undefined, undefined, num(input.duration, "duration", 0.1, 600)); if (!c) fail("Couldn't add the adjustment layer");
      if ([input.strength, input.fade_in, input.fade_out].some((v) => typeof v === "number")) st().commit((p) => {
        const x = p.clips.find((y) => y.id === c!.id)!;
        if (typeof input.strength === "number") x.transform.opacity = num(input.strength, "strength", 0, 1)!;
        if (typeof input.fade_in === "number") x.fadeIn = num(input.fade_in, "fade_in", 0, x.duration / 2)!;
        if (typeof input.fade_out === "number") x.fadeOut = num(input.fade_out, "fade_out", 0, x.duration / 2)!;
      });
      return json({ adjustment_clip_id: c!.id, track_id: c!.trackId, start: r2(c!.start), duration: r2(c!.duration) });
    }
    case "add_overlay": case "edit_overlay": {
      let id: string;
      if (name === "add_overlay") {
        if (!findOverlay(String(input.overlay_id))) fail(`Unknown overlay "${input.overlay_id}". Use list_presets overlays`);
        const c = addOverlayClip(String(input.overlay_id), typeof input.start === "number" ? Math.max(0, input.start) : undefined); if (!c) fail("Couldn't add the overlay");
        id = c!.id;
      } else { const [c] = clipsById([input.clip_id]); if (c.kind !== "overlay") fail("That clip isn't an overlay"); id = c.id; }
      const hexOk = (v: any, k: string) => { if (!/^#[0-9a-f]{6}$/i.test(String(v))) fail(`${k} must be '#rrggbb'`); return String(v); };
      st().commit((p) => {
        const c = p.clips.find((x) => x.id === id)!; const o = c.overlay!;
        if (typeof input.duration === "number") c.duration = num(input.duration, "duration", 0.1, 600)!;
        if (input.type) { if (!(input.type in OVERLAY_TYPES)) fail(`Unknown overlay type. Use: ${Object.keys(OVERLAY_TYPES).join(", ")}`); o.type = input.type; }
        if (input.color != null) o.color = hexOk(input.color, "color");
        if (input.color2 != null) o.color2 = hexOk(input.color2, "color2");
        for (const [k, lo, hi] of [["intensity", 0, 2], ["scale", 0.2, 3], ["speed", 0, 4], ["x", -0.2, 1.2], ["y", -0.2, 1.2], ["angle", -7, 7], ["seed", 0, 1000]] as const)
          if (typeof input[k] === "number") (o as any)[k] = num(input[k], k, lo, hi);
        if (input.blend) c.blend = input.blend;
      });
      return json({ overlay_clip_id: id });
    }
    case "follow_track": {
      if (input.add_text) { const id = addFollowingText(String(input.target_clip_id || ""), String(input.add_text)); return json({ text_clip_id: id }); }
      const [c] = clipsById([input.clip_id]);
      followTrack(c.id, input.target_clip_id || null); return json({ ok: true });
    }
    case "upscale_clip": {
      const [c] = clipsById([input.clip_id]);
      if (input.off) { if (!c.sharp) fail("That clip isn't upscaled"); removeUpscale(c.id); return json({ ok: true, now: "original video" }); }
      if (c.sharp) return json({ ok: true, note: "Already upscaled" });
      const plan = upscalePlan(c) || fail("Pick a video clip that has finished importing");
      if (!plan.worth) fail(`That clip is already ${Math.round(plan.short)}p: sharp enough`);
      try { await upscaleClip(c.id); } catch (e: any) { fail(String(e?.message || e)); }
      return json({ ok: true, from: `${Math.round(plan.short)}p`, to: `${Math.round(Math.min(plan.outW, plan.outH))}p`, note: `took ${fmtWait(plan.seconds)}` });
    }
    case "group_clips": {
      const cs = clipsById(input.clip_ids);
      if (!canGroup(cs.map((c) => c.id))) fail("Those can't be grouped (pick two or more video, image, text or shape layers that aren't already in a group)");
      const gid = groupClips(cs.map((c) => c.id), typeof input.name === "string" && input.name.trim() ? input.name.trim() : "Group") || fail("Couldn't group those");
      return json({ group_id: gid, members: cs.length });
    }
    case "ungroup": {
      const [g] = clipsById([input.group_id]);
      if (g.kind !== "group") fail(`${g.id} isn't a group`);
      ungroup(g.id); return json({ ok: true });
    }
    case "stabilize_clip": {
      const [c] = clipsById([input.clip_id]);
      if (input.off) { if (!c.stable) fail("That clip isn't stabilised"); removeStabilize(c.id); return json({ ok: true, now: "original video" }); }
      const strength = input.strength === "locked" ? "tripod" : (["light", "medium", "strong"].includes(input.strength) ? input.strength : "medium");
      if (c.stable?.strength === strength) return json({ ok: true, note: "Already stabilised like that" });
      if (!canStabilize(c) && !c.stable) fail("Pick a video clip that has finished importing");
      try { await stabilizeClip(c.id, strength); } catch (e: any) { fail(String(e?.message || e)); }
      return json({ ok: true, strength: input.strength || "medium" });
    }
    case "find_shot": {
      const q = String(input.description || "").trim() || fail("Describe the shot to find");
      const n = Math.max(1, Math.min(24, Math.round(Number(input.max_results) || 8)));
      let hits: ShotHit[];
      try { hits = await searchShots(q, n); } catch (e: any) { fail(String(e?.message || e)); }
      const errs = Object.values(useShots.getState().errors);
      if (!hits!.length) fail(errs.length ? "Couldn't look through the videos: " + errs[0] : "No videos to search (import some videos first)");
      const mediaName = (id: string) => st().project.media.find((m) => m.id === id)?.name || id;
      if (Array.isArray(input.add) && input.add.length) {
        const pick = input.add.map((k: any) => hits![Math.round(Number(k)) - 1] || fail(`There's no result #${k}`));
        const ids = addMoments(pick, num(input.at, "at", 0));
        return json({ added_clip_ids: ids, shots: pick.length });
      }
      return { text: JSON.stringify({ results: hits!.map((h, k) => ({ n: k + 1, file: mediaName(h.mediaId).slice(0, 50), from: +h.start.toFixed(2), to: +h.end.toFixed(2), match: +h.score.toFixed(3) })),
        note: "Best first. The image shows each result's frame with its number; check they match. Match scores above ~0.28 are usually right; below ~0.22 are weak. Use add: [numbers] to put them on the timeline." }), image: await shotsSheet(hits!) };
    }
    case "find_character": {
      await scanAll(true);
      const errs = Object.values(useCharacters.getState().errors);
      const people = currentPeople().filter((p, _i, all) => p.faces.length >= 2 || all.length <= 12);
      if (!people.length) fail(errs.length ? "Couldn't scan the videos: " + errs[0] : "No faces found in the project's videos (import some videos with people in them)");
      const pname = (k: number) => `#${k + 1}`;
      const mediaName = (id: string) => st().project.media.find((m) => m.id === id)?.name || id;
      if (input.action === "add") {
        const k = Math.round(Number(input.person)) - 1; const p = people[k] || fail(`There's no person #${input.person}; use action 'list' first`);
        let mo = momentsOf(p, stepOf).sort((a, b) => a.mediaId.localeCompare(b.mediaId) || a.start - b.start);
        if (input.min_length) mo = mo.filter((m) => m.end - m.start >= Number(input.min_length));
        if (input.max_shots) mo = [...mo].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, Math.max(1, Math.round(input.max_shots))).sort((a, b) => a.mediaId.localeCompare(b.mediaId) || a.start - b.start);
        if (!mo.length) fail("No shots of that person are long enough");
        const ids = addMoments(mo, num(input.at, "at", 0));
        return json({ added_clip_ids: ids, shots: mo.length, seconds: +mo.reduce((s, m) => s + m.end - m.start, 0).toFixed(2) });
      }
      let inClip: string | undefined;
      if (input.clip_id) {
        const [c] = clipsById([input.clip_id]);
        const a = srcTime(c, 0), b = srcTime(c, c.duration);
        const p = personIn(people, c.sharp?.mediaId || c.smooth?.mediaId || c.mediaId!, Math.min(a, b), Math.max(a, b));
        inClip = p ? pname(people.indexOf(p)) : "nobody recognisable";
      }
      const list = people.slice(0, 24).map((p, k) => {
        const mo = momentsOf(p, stepOf);
        return { person: pname(k), shots: mo.length, seconds_on_screen: +mo.reduce((s, m) => s + m.end - m.start, 0).toFixed(1),
          first_shots: mo.slice(0, 4).map((m) => ({ file: mediaName(m.mediaId).slice(0, 50), from: +m.start.toFixed(2), to: +m.end.toFixed(2) })) };
      });
      return { text: JSON.stringify({ people: list, ...(inClip ? { most_in_that_clip: inClip } : {}), ...(people.length > 24 ? { more_people: people.length - 24 } : {}), note: "The image shows each person's face with their number. Faces are found by an AI model on this computer; it can't name actors or characters, so tell the user what you see." }), image: facesSheet(people) };
    }
    case "cutout_subject": {
      const [c] = clipsById([input.clip_id]);
      if (!canCutout(c)) fail("That clip can't be cut out (it must be a video clip that has finished importing and isn't already a cutout)");
      try { const r = await cutoutSubject(c.id, input.mode === "remove" ? "remove" : "behind"); return json({ cutout_clip_id: r.cutoutClipId, ...(r.textClipId ? { added_text_clip_id: r.textClipId } : {}) }); }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "separate_voice": {
      const [c] = clipsById([input.clip_id]);
      if (!canSeparate(c)) fail("That clip has no sound to separate (it must be a video or audio clip whose file has sound and has finished importing)");
      try { const r = await separateVoice(c.id, input.mode || "split"); return json({ ...r, original_clip_muted: c.id }); }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "auto_captions": {
      try {
        const r = await autoCaptions({ clipId: input.clip_id, source: input.source, maxWords: input.max_words, anim: input.anim, stylePreset: input.style_preset, uppercase: input.uppercase, locale: input.language });
        return json({ clip_ids: r.clipIds, track_id: r.trackId, words: r.words, heard: r.text.slice(0, 1500) });
      } catch (e: any) { fail(String(e?.message || e).replace(/^Error invoking remote method [^:]+:\s*(Error:\s*)?/, "")); }
    }
    case "set_speed_curve": {
      const cs = clipsById(input.clip_ids);
      for (const c of cs) {
        if (c.kind !== "video") fail(`${c.id} isn't a video clip`);
        if (c.freeze !== undefined) fail(`${c.id} is a freeze frame`);
        if (input.preset === "none") { st().commit((p) => { const x = p.clips.find((y) => y.id === c.id)!; x.ramp = "none"; delete x.curve; }); continue; }
        let pts: [number, number][] | undefined = input.preset ? CURVE_PRESETS.find((p) => p.id === input.preset)?.pts : undefined;
        if (!pts && Array.isArray(input.points)) pts = input.points.map((q: any) => [Number(q?.[0]), Number(q?.[1])] as [number, number]).filter(([u, v]: [number, number]) => Number.isFinite(u) && Number.isFinite(v) && v > 0);
        if (!pts || pts.length < 2) fail("Give a preset or at least 2 points [u, speed]");
        setCurve(c.id, pts!);
      }
      return json({ ok: true, clips: st().project.clips.filter((c) => cs.some((x) => x.id === c.id)).map((c) => describeClip(c, st().project)) });
    }
    case "set_audio_fx": {
      const cs = clipsById(input.clip_ids);
      for (const c of cs) {
        if (c.kind !== "audio" && c.kind !== "video") fail(`${c.id} has no sound`);
        if (input.preset) applyAudioPreset(c.id, input.preset);
        const has = (k: string) => typeof input[k] === "number" || typeof input[k] === "boolean";
        if (!["reverb", "room_size", "bass", "treble", "muffle", "muffle_until", "echo", "echo_time", "pan_8d", "phone"].some(has)) continue;
        const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
        st().commit((p) => {
          const x = p.clips.find((y) => y.id === c.id)!; const f = { ...(x.audioFx || {}) }; delete f.preset;
          if (has("reverb")) f.reverb = input.reverb > 0 ? { size: 0.6, ...f.reverb, mix: clamp(input.reverb, 0, 1) } : undefined;
          if (has("room_size") && f.reverb) f.reverb = { ...f.reverb, size: clamp(input.room_size, 0, 1) };
          if (has("bass")) f.bass = clamp(input.bass, -12, 15) || undefined;
          if (has("treble")) f.treble = clamp(input.treble, -12, 12) || undefined;
          if (has("muffle")) f.muffle = clamp(input.muffle, 0, 1) || undefined;
          if (has("muffle_until")) f.muffleUntil = input.muffle_until < 0 ? undefined : clamp(input.muffle_until, 0, x.duration);
          if (has("echo")) f.echo = input.echo > 0 ? { time: 0.32, feedback: 0.45, ...f.echo, mix: clamp(input.echo, 0, 1) } : undefined;
          if (has("echo_time") && f.echo) f.echo = { ...f.echo, time: clamp(input.echo_time, 0.05, 1.2) };
          if (has("pan_8d")) f.pan8d = clamp(input.pan_8d, 0, 1) || undefined;
          if (has("phone")) f.phone = input.phone || undefined;
          for (const k of Object.keys(f) as (keyof typeof f)[]) if (f[k] === undefined) delete f[k];
          x.audioFx = f;
        });
      }
      const p2 = st().project;
      return json({ ok: true, clips: cs.map((c) => { const x = p2.clips.find((y) => y.id === c.id)!; return { id: x.id, speed: x.speed, duration: r2(x.duration), sound_fx: x.audioFx || null }; }) });
    }
    case "match_color": {
      const list = clipsById(input.clip_ids).map((c) => c.id);
      try { const r = await matchColors(list, String(input.reference || "average"), typeof input.strength === "number" ? input.strength : 0.85); return json({ ok: true, ...r, note: "Each matched clip now has its own RGB curves + saturation; check with look_at_frames." }); }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "lyric_cuts": {
      try {
        const r = await lyricCuts({ mode: input.mode === "words" ? "words" : "lines", songClipId: input.song_clip_id, clipIds: input.clip_ids, apply: input.apply === "markers" ? "markers" : "cut",
          minShot: typeof input.min_shot === "number" ? input.min_shot : undefined, snap: typeof input.snap === "number" ? input.snap : undefined, fitSpeed: input.fit_speed });
        return json({ ok: true, ...r });
      } catch (e: any) { fail(String(e?.message || e)); }
    }
    case "freeze_frame": {
      const [c] = clipsById([input.clip_id]);
      try { const id = freezeFrame(c.id, typeof input.at === "number" ? input.at : st().playhead, typeof input.hold === "number" ? input.hold : 1); const f = st().project.clips.find((x) => x.id === id)!; return json({ ok: true, freeze_clip_id: id, start: r2(f.start), end: r2(clipEnd(f)) }); }
      catch (e: any) { fail(String(e?.message || e)); }
    }
    case "reverse_clip": {
      const [c] = clipsById([input.clip_id]);
      if (input.reverse === false) { if (!c.reversed) fail("That clip isn't reversed"); if (c.smooth) fail("Turn smooth slow-mo off first (smooth_slowmo mode 'off')"); unreverse(c.id); return json({ ok: true, reversed: false }); }
      if (c.reversed) return json({ ok: true, reversed: true, note: "already reversed" });
      try { await reverseClip(c.id); return json({ ok: true, reversed: true }); }
      catch (e: any) { fail(String(e?.message || e).replace(/^Error invoking remote method [^:]+:\s*(Error:\s*)?/, "")); }
    }
    case "smooth_slowmo": {
      const [c] = clipsById([input.clip_id]);
      if (c.kind !== "video") fail("Only video clips can be smoothed");
      if (input.mode === "off") { if (!c.smooth) fail("That clip isn't smoothed"); removeSmoothing(c.id); return json({ ok: true }); }
      try { const id = await smoothSlowMo(c.id, input.mode || "flow"); const x = st().project.clips.find((y) => y.id === c.id); return json({ ok: true, media_id: id, fps: x?.smooth?.fps }); }
      catch (e: any) { fail(String(e?.message || e).replace(/^Error invoking remote method [^:]+:\s*(Error:\s*)?/, "")); }
    }
    case "close_gaps": { closeGaps(input.track_ids); return json({ ok: true }); }
    case "add_track": { st().commit((p) => { const k = input.kind; const n = p.tracks.filter((t) => t.kind === k).length + 1; const t = makeTrack(k, k === "video" ? `Video ${n}` : k === "audio" ? `Audio ${n}` : `Text ${n}`); if (k === "audio") p.tracks.push(t); else p.tracks.unshift(t); }); return json({ tracks: st().project.tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind })) }); }
    case "edit_track": {
      const t = s.project.tracks.find((x) => x.id === input.track_id) || fail("No such track");
      s.updateTrack(t.id, { ...(input.name ? { name: input.name } : {}), ...(typeof input.muted === "boolean" ? { muted: input.muted } : {}), ...(typeof input.hidden === "boolean" ? { hidden: input.hidden } : {}), ...(typeof input.locked === "boolean" ? { locked: input.locked } : {}) });
      return json({ ok: true });
    }
    case "set_project": {
      const F: Record<string, [number, number]> = { "9:16": [1080, 1920], "16:9": [1920, 1080], "1:1": [1080, 1080], "4:5": [1080, 1350] };
      st().commit((p) => {
        if (input.name) p.name = String(input.name);
        if (input.format) { const f = F[input.format] || fail("Unknown format"); p.width = f[0]; p.height = f[1]; }
        if (input.fps) p.fps = input.fps; if (input.background) p.background = String(input.background);
        if (input.motion_blur !== undefined) p.mblur = Math.max(0, Math.min(3, Number(input.motion_blur) || 0));
        if (input.light_3d !== undefined) p.light3d = Math.max(0, Math.min(1, Number(input.light_3d) || 0));
        if (input.auto_ducking !== undefined || input.ducking_db !== undefined) {
          p.duck = { on: false, amount: 12, ...p.duck };
          if (input.auto_ducking !== undefined) p.duck.on = !!input.auto_ducking;
          if (input.ducking_db !== undefined) p.duck.amount = Math.max(3, Math.min(30, Number(input.ducking_db) || 12));
        }
      });
      return json({ ok: true });
    }
    case "select_and_seek": {
      if (input.clip_ids?.length) s.select(clipsById(input.clip_ids).map((c) => c.id));
      const t = num(input.time, "time", 0); if (t !== undefined) player.seek(t);
      return json({ ok: true });
    }
    default: return fail(`Unknown tool ${name}`);
  }
}

/** A short line for the chat log describing what a tool call did. */
export function toolLabel(name: string, input: any): string {
  const n = (k: string) => (Array.isArray(input?.[k]) ? input[k].length : 0);
  switch (name) {
    case "get_project": return "Read the project";
    case "list_presets": return `Looked at ${String(input?.category || "presets").replace(/_/g, " ")}`;
    case "look_at_frame": return `Looked at the frame at ${r2(+input?.time || 0)}s`;
    case "look_at_frames": return Array.isArray(input?.times) && input.times.length ? `Looked at ${input.times.length} frames` : "Looked at a stretch of the edit";
    case "timeline_overview": return "Checked the timeline";
    case "review_edit": return "Reviewed the edit";
    case "search_videos": return `Searched YouTube for “${String(input?.query || "").slice(0, 40)}”`;
    case "analyze_audio": return "Listened to the audio";
    case "scan_media": return "Scanned a video for its shots";
    case "build_sequence": return `Laid out ${Array.isArray(input?.shots) ? input.shots.length : ""} shots on the beat`;
    case "add_word_text": return "Added word-by-word text";
    case "add_media": return "Added media to the timeline";
    case "add_text": return `Added text “${String(input?.text || "").slice(0, 30)}”`;
    case "add_shape": return `Added a ${input?.type} shape`;
    case "edit_clips": return `Edited ${n("clip_ids")} clip${n("clip_ids") === 1 ? "" : "s"}`;
    case "edit_text": return "Edited text";
    case "split_clips": return `Split at ${r2(+input?.time || 0)}s`;
    case "delete_clips": return `Deleted ${n("clip_ids")} clip${n("clip_ids") === 1 ? "" : "s"}`;
    case "duplicate_clips": return "Duplicated clips";
    case "set_transition": return input?.transition_id === "none" ? "Removed transitions" : `Set transition ${input?.transition_id}`;
    case "add_effect": return `Added ${input?.effect_id || input?.combo_id}`;
    case "remove_effects": return "Removed effects";
    case "apply_animation": return `Animated with ${input?.animation_id}`;
    case "set_look": return `Look: ${input?.look_id}`;
    case "adjust_color": return "Adjusted color";
    case "copy_effects": return "Copied effects between clips";
    case "beat_sync": return "Beat-synced the cuts";
    case "transitions_on_cuts": return `Added ${input?.transition_id} on every cut`;
    case "smart_transitions": return input?.only_selection ? "Added smart transitions to the selected cuts" : "Added smart transitions on the cuts";
    case "add_transition_sounds": return "Added transition sounds";
    case "cut_on_beats": return "Cut a clip on the beats";
    case "set_beat_source": return "Changed the beat source";
    case "detach_audio": return "Detached audio";
    case "import_from_link": return input.mode === "audio" ? "Downloaded the audio" : "Downloaded the video";
    case "remove_media": return "Removed a media item";
    case "recreate_edit": return "Recreated the reference edit with your footage";
    case "track_motion": return "Tracked motion";
    case "add_adjustment_layer": return "Added an adjustment layer";
    case "add_camera": return "Added a 3D camera";
    case "set_keyframes": return "Set keyframes";
    case "add_mask": return `Added a ${input?.shape || ""} mask`;
    case "edit_mask": return "Edited a mask";
    case "remove_masks": return "Removed masks";
    case "set_track_matte": return input?.matte_track_id ? "Set a track matte" : "Removed a track matte";
    case "remember": return `Remembered: ${String(input?.note || "").slice(0, 60)}`;
    case "forget": return "Forgot a note";
    case "undo_my_changes": return "Undid its last change";
    case "add_overlay": return "Added an overlay";
    case "edit_overlay": return "Changed the overlay";
    case "follow_track": return input.add_text ? "Added text that follows" : input.target_clip_id ? "Made it follow the tracked spot" : "Stopped following";
    case "upscale_clip": return input?.off ? "Went back to the original video" : "Made a clip sharper";
    case "group_clips": return "Grouped layers";
    case "ungroup": return "Ungrouped";
    case "stabilize_clip": return input?.off ? "Went back to the original video" : "Steadied a clip";
    case "find_shot": return input?.add?.length ? "Added shots" : `Looked for “${String(input?.description || "").slice(0, 40)}”`;
    case "find_character": return input?.action === "add" ? "Added a character's shots" : "Looked for the people in your videos";
    case "cutout_subject": return input.mode === "remove" ? "Removed the background" : "Put text behind the subject";
    case "separate_voice": return input.mode === "voice" ? "Kept only the voice" : input.mode === "music" ? "Removed the voice" : "Separated voice and music";
    case "auto_captions": return "Added captions";
    case "set_speed_curve": return input?.preset === "none" ? "Took the speed curve off" : "Changed the speed curve";
    case "set_audio_fx": return input?.preset === "clean" ? "Took the sound effects off" : "Changed the sound";
    case "match_color": return input?.reference === "average" ? "Evened out the colours" : "Matched the colours";
    case "lyric_cuts": return input?.apply === "markers" ? "Marked the lyrics" : "Cut on the lyrics";
    case "freeze_frame": return "Added a freeze frame";
    case "reverse_clip": return input?.reverse === false ? "Made the clip play forwards" : "Reversed the clip";
    case "smooth_slowmo": return input?.mode === "off" ? "Turned smooth slow-mo off" : "Made the slow motion smooth";
    case "close_gaps": return "Closed gaps";
    case "add_track": return `Added a ${input?.kind} track`;
    case "edit_track": return "Edited a track";
    case "set_project": return "Changed project settings";
    case "select_and_seek": return "Showed you where";
    default: return name;
  }
}

/** Per-request bookkeeping shared with the assistant loop: how many of its edits can be undone, and new notes. */
export const aiRun: { stack: Project[]; notesChanged: CwAiConfig | null } = { stack: [], notesChanged: null };
/** Put the project's content back to a saved state (as one undoable step). */
export function restoreProject(snap: Project) {
  st().commit((p) => {
    p.duck = structuredClone(snap.duck); p.name = snap.name; p.width = snap.width; p.height = snap.height; p.fps = snap.fps; p.background = snap.background;
    p.tracks = structuredClone(snap.tracks); p.clips = structuredClone(snap.clips); p.look = structuredClone(snap.look); p.adjust = structuredClone(snap.adjust);
    p.beatSourceClipId = snap.beatSourceClipId; p.markers = [...snap.markers]; p.light3d = snap.light3d;
  });
}
export const READ_ONLY_TOOLS = new Set(["remember", "forget", "undo_my_changes", "get_project", "list_presets", "look_at_frame", "look_at_frames", "timeline_overview", "review_edit", "search_videos", "scan_media", "analyze_audio", "select_and_seek"]);
