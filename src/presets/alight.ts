// Alight Motion <-> Cutlyn.
//
// Alight Motion shares presets as XML ("scene" files, sometimes inside a .zip package):
//   <scene title width height fps totalTime …>
//     <shape|image|video|text|embedScene startTime endTime (ms) …>
//       <transform><location value="x,y,z"/><scale><kf t v e/>…</scale><rotation/><opacity/></transform>
//       <effect id="com.alightcreative.effects.<name>"><property name type value|<kf…/>/></effect>
//     </…>
//   </scene>
// A <kf> time is a fraction of its layer's length; `e` is the easing of the segment that starts at that key.
//
// Transitions: two picture layers meeting at a cut become motionOut / motionIn (the clips' own movement), and the
// effects around the cut — on the two clips, on a group wrapping them, on adjustment-style layers (shapes with no
// picture of their own that only carry effects) and on solid-colour flash layers — become the `post` stack:
// whole-frame effects keyed in seconds relative to the cut.
//
// Nothing in a preset file is ever executed: it is read as data only.
import type { Adjust, MotionAnchor, MotionKey, MotionTracks, MotionChannel, Clip, Project, PostChannel, PostStack, SfxKind } from "../types";
import type { MotionPreset, TextSequence } from "../state/packs";
import type { TransitionPreset } from "./transitions";
import type { LookPreset } from "./looks";
import type { EffectCombo } from "./effects";
import { TEXT_PRESETS, FONTS, type TextPreset } from "./text";
import type { TextStyle, TextAnim } from "../types";
import { sampleKeys, sortTracks, CHANNELS } from "../engine/motion";

// ------------------------------------------------------------------ reading the XML
interface RawKey { t: number; v: number[]; e?: string }
interface RawTrack { type: string; keys: RawKey[]; value: number[] | null; raw: string | null }
interface AmEffect { id: string; name: string; props: Map<string, RawTrack> }
interface AmLayer {
  tag: string; label: string; kind: "visual" | "text" | "audio" | "group";
  start: number; end: number; // seconds, absolute
  loc: RawTrack | null; scale: RawTrack | null; rot: RawTrack | null; opacity: RawTrack | null;
  effects: AmEffect[]; children: AmLayer[]; el: Element;
  /** no picture of its own, only effects that act on what's under it (an adjustment layer) */
  adjust: boolean;
  /** filled with a photo/video placeholder (the user's clip), as opposed to a colour or a shape */
  media: boolean;
}
export interface AmScene { title: string; w: number; h: number; fps: number; duration: number; layers: AmLayer[] }

const LIMITS = { bytes: 32 * 1024 * 1024, layers: 4000, keys: 20000, depth: 24 };
const KIND: Record<string, AmLayer["kind"]> = {
  shape: "visual", image: "visual", video: "visual", drawing: "visual", color: "visual", text: "text", audio: "audio", embedScene: "group", group: "group",
  adjustment: "visual", adjustmentLayer: "visual", effectLayer: "visual", effects: "visual",
};
const num = (s: string | null | undefined, d = 0) => { const n = parseFloat(s ?? ""); return Number.isFinite(n) ? n : d; };
const list = (s: string | null | undefined) => (s == null || s === "" ? [] : String(s).split(/[,\s;]+/).filter(Boolean).map((x) => num(x)));
const kids = (n: Element, tag?: string) => Array.from(n.children).filter((c) => !tag || c.tagName === tag);
const first = (n: Element, tag: string) => kids(n, tag)[0] || null;

function readTrack(el: Element | null, type = "float"): RawTrack | null {
  if (!el) return null;
  const keys: RawKey[] = [];
  for (const k of kids(el, "kf")) { if (keys.length >= LIMITS.keys) break; keys.push({ t: num(k.getAttribute("t")), v: list(k.getAttribute("v") ?? k.getAttribute("value")), e: k.getAttribute("e") || undefined }); }
  keys.sort((a, b) => a.t - b.t);
  const raw = el.getAttribute("value") ?? el.getAttribute("v");
  return { type: el.getAttribute("type") || type, keys, value: raw != null ? list(raw) : null, raw };
}

function readEffects(n: Element): AmEffect[] {
  return kids(n, "effect").map((ef) => {
    const id = ef.getAttribute("id") || ef.getAttribute("type") || "effect";
    const props = new Map<string, RawTrack>();
    for (const p of kids(ef, "property")) { const nm = p.getAttribute("name"); const tr = readTrack(p); if (nm && tr) props.set(nm, tr); }
    return { id, name: id.replace(/^com\.alightcreative\.(effects\.)?/, ""), props };
  });
}

/**
 * Alight Motion has no dedicated adjustment-layer tag in the files we've seen: people make one from a shape with no
 * picture of its own (fill "none", or a fully transparent fill) that carries effects, so the effects act on the
 * layers under it. Some exports/apps also write an explicit tag, fill type or blending mode for it.
 */
function isAdjustmentLayer(L: AmLayer, fillType: string): boolean {
  const n = L.el;
  if (/adjust|effect/i.test(n.tagName)) return true;
  if (L.kind !== "visual" || L.media || !L.effects.length) return false;
  if (/adjust|effect|none|transparent|empty/.test(fillType)) return true;
  if (/adjust/i.test(n.getAttribute("blending") || "") || /^(1|true)$/i.test(n.getAttribute("adjustment") || n.getAttribute("adjustmentLayer") || "")) return true;
  const fc = kids(n, "fillColor")[0]; const raw = fc ? fc.getAttribute("value") ?? fc.getAttribute("v") : n.getAttribute("fillColor");
  const c = argb(raw); if (c && c.a < 0.02) return true;
  return /\badjust(ment)?\b|\beffects? layer\b/i.test(L.label);
}

function readLayer(n: Element, offset: number, depth: number, count: { n: number }): AmLayer | null {
  const kind = KIND[n.tagName]; if (!kind || depth > LIMITS.depth || ++count.n > LIMITS.layers) return null;
  const start = offset + num(n.getAttribute("startTime")) / 1000;
  const end = Math.max(start, offset + num(n.getAttribute("endTime"), num(n.getAttribute("startTime")) + 1000) / 1000);
  const tr = first(n, "transform");
  const L: AmLayer = {
    tag: n.tagName, label: n.getAttribute("label") || n.getAttribute("name") || n.tagName, kind, start, end,
    loc: readTrack(tr && first(tr, "location"), "vec3"), scale: readTrack(tr && first(tr, "scale"), "vec2"),
    rot: readTrack(tr && first(tr, "rotation")), opacity: readTrack(tr && first(tr, "opacity")),
    effects: readEffects(n), children: [], el: n, adjust: false, media: false,
  };
  const ft = (n.getAttribute("fillType") || "").toLowerCase();
  L.media = kind === "group" || n.tagName === "image" || n.tagName === "video" || ft === "media" || !!n.getAttribute("fillImage") || !!n.getAttribute("src");
  L.adjust = isAdjustmentLayer(L, ft);
  if (kind === "group") {
    const inner = first(n, "scene") || n;
    for (const c of Array.from(inner.children)) { const l = readLayer(c, start, depth + 1, count); if (l) L.children.push(l); }
  }
  return L;
}

/** Parse Alight Motion XML text. Throws a friendly Error if it isn't one. */
export function parseAlightXml(text: string): AmScene {
  if (!text || !text.trim()) throw new Error("The file is empty.");
  if (text.length > LIMITS.bytes) throw new Error("That file is too large to be a preset.");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("That XML uses features presets never need, so it wasn't opened.");
  const doc = new DOMParser().parseFromString(text.replace(/^﻿/, ""), "application/xml");
  if (doc.querySelector("parsererror")) throw new Error("That file isn't readable XML.");
  let root: Element | null = doc.documentElement;
  if (root && root.tagName !== "scene") root = doc.getElementsByTagName("scene")[0] || null;
  if (!root) throw new Error("That XML isn't an Alight Motion preset (no <scene>).");
  const count = { n: 0 }; const layers: AmLayer[] = [];
  for (const c of Array.from(root.children)) { const l = readLayer(c, 0, 0, count); if (l) layers.push(l); }
  if (!layers.length) throw new Error("No layers found in that Alight Motion file.");
  return {
    title: root.getAttribute("title") || "", w: num(root.getAttribute("width"), 1080) || 1080, h: num(root.getAttribute("height"), 1920) || 1920,
    fps: num(root.getAttribute("fps"), 30) || 30, duration: num(root.getAttribute("totalTime")) / 1000 || Math.max(...layers.map((l) => l.end)), layers,
  };
}

// ------------------------------------------------------------------ converting
type Keys = MotionKey[];
/** Scalar keys (seconds from layer start) from a raw track, component i. */
function scalarKeys(tr: RawTrack | null, layerDur: number, i = 0, map: (v: number) => number = (v) => v): Keys | null {
  if (!tr) return null;
  if (tr.keys.length) return tr.keys.map((k) => ({ t: k.t * layerDur, v: map(k.v[i] ?? k.v[0] ?? 0), ...(k.e && k.e !== "linear" ? { e: k.e } : {}) }));
  if (tr.value && tr.value.length) return [{ t: 0, v: map(tr.value[i] ?? tr.value[0]) }];
  return null;
}
const animated = (k: Keys | null): k is Keys => !!k && k.length > 1 && k.some((x) => Math.abs(x.v - k[0].v) > 1e-6);
const staticVal = (tr: RawTrack | undefined): number | null => (tr ? (tr.keys.length ? tr.keys.reduce((a, k) => a + (k.v[0] ?? 0), 0) / tr.keys.length : tr.value?.[0] ?? null) : null);

interface Converted {
  tracks: MotionTracks; // absolute curves, seconds from layer start (x/y/scale/rotation/opacity not yet made relative)
  effects: { type: string; params: Record<string, number> }[]; adjust: Partial<Adjust>;
  wiggle: MotionTracks | null; unsupported: string[]; simplified: string[];
}

const pickProp = (ef: AmEffect, names: RegExp): RawTrack | undefined => {
  for (const [k, v] of ef.props) if (names.test(k) && (v.keys.length || v.value?.length)) return v;
  for (const [, v] of ef.props) if (/float|int|number/i.test(v.type) && (v.keys.length || v.value?.length) && !/bool/i.test(v.type)) return v;
  return undefined;
};
const colorOf = (ef: AmEffect): [number, number, number] | null => {
  for (const [, v] of ef.props) {
    const raw = v.raw || ""; const m = /^#([0-9a-f]{6,8})$/i.exec(raw.trim());
    if (m) { const h = m[1].length === 8 ? m[1].slice(2) : m[1]; const n = parseInt(h, 16); return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; }
    if (/color/i.test(v.type) && v.value && v.value.length >= 3) return [v.value[0], v.value[1], v.value[2]].map((x) => (x > 1 ? x / 255 : x)) as any;
  }
  return null;
};
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
/** A colour property whose name matches, as an 0xRRGGBB number (how clip-effect colours are stored). */
const namedColor = (ef: AmEffect, name: RegExp): number | null => {
  for (const [k, v] of ef.props) {
    if (!name.test(k)) continue; const m = /^#([0-9a-f]{6,8})$/i.exec((v.raw || "").trim());
    if (m) return parseInt(m[1].length === 8 ? m[1].slice(2) : m[1], 16);
    if (v.value && v.value.length >= 3) { const [r, g, b] = v.value.map((x) => clamp(x > 1 ? x / 255 : x, 0, 1)); return (Math.round(r * 255) << 16) | (Math.round(g * 255) << 8) | Math.round(b * 255); }
  }
  return null;
};
const pct = (v: number) => (Math.abs(v) > 2 ? v / 100 : v);
/** A setting where 1 (or 0 on a ±100 scale) means "unchanged". */
const rel = (v: number) => (Math.abs(v) > 2 ? v / 100 : v - 1);

// effect name -> how it maps. Names vary between app versions, so match loosely.
type Rule = { re: RegExp; label: string; prop: RegExp; to: (ctx: RuleCtx) => void };
interface RuleCtx { ef: AmEffect; tr: RawTrack | undefined; out: Converted; dur: number; H: number; W: number; keyed: (ch: MotionChannel, map: (v: number) => number) => boolean; st: () => number | null }
const RULES: Rule[] = [
  { re: /four_?colou?r|4_?colou?r|quad_?gradient/i, label: "Four colour gradient", prop: /mix|amount|opacity|alpha|value/i,
    to: (c) => { const s = c.st(); const p: Record<string, number> = { amount: clamp(s == null ? 0.5 : Math.abs(pct(s)), 0, 1) };
      ["c1", "c2", "c3", "c4"].forEach((k, i) => { const v = namedColor(c.ef, new RegExp(`colou?r_?${i + 1}$|^c${i + 1}$`, "i")); if (v != null) p[k] = v; });
      c.out.effects.push({ type: "gradient4", params: p }); } },
  { re: /gradient_?overlay|gradient_?fill|^gradient\d*$|gradientmap/i, label: "Gradient overlay", prop: /alpha|opacity|amount|mix/i,
    to: (c) => { const s = c.st(); const p: Record<string, number> = { amount: clamp(s == null ? 0.75 : Math.abs(pct(s)), 0, 1) };
      const c1 = namedColor(c.ef, /colou?r_?1$|start/i), c2 = namedColor(c.ef, /colou?r_?2$|end/i); if (c1 != null) p.c1 = c1; if (c2 != null) p.c2 = c2;
      const ang = staticVal(c.ef.props.get("angle")); if (ang != null) p.angle = ((ang % 360) + 360) % 360;
      const sc2 = staticVal(c.ef.props.get("scale")); if (sc2 != null) p.scale = clamp(Math.abs(sc2), 0.1, 3);
      if ((staticVal(c.ef.props.get("gradType")) ?? 0) >= 1) p.radial = 1;
      c.out.effects.push({ type: "gradientOverlay", params: p }); } },
  { re: /ridge/i, label: "Ridges", prop: /intensity|amount|strength|value/i,
    to: (c) => { const s = c.st(); const p: Record<string, number> = { amount: clamp(s == null ? 1 : Math.abs(pct(s)), 0, 1) };
      const c1 = namedColor(c.ef, /colou?r_?1$/i), c2 = namedColor(c.ef, /colou?r_?2$/i); if (c1 != null) p.c1 = c1; if (c2 != null) p.c2 = c2;
      const sc2 = staticVal(c.ef.props.get("scale")); if (sc2 != null) p.scale = clamp(Math.abs(sc2), 0.1, 4);
      const seed = staticVal(c.ef.props.get("seed")); if (seed != null) p.seed = clamp(Math.abs(seed), 0, 100);
      // AM animates "evolution": keep its average speed
      const ev = scalarKeys(c.ef.props.get("evolution") || null, c.dur, 0);
      p.speed = ev && ev.length > 1 && ev[ev.length - 1].t > ev[0].t ? clamp(Math.abs(ev[ev.length - 1].v - ev[0].v) / (ev[ev.length - 1].t - ev[0].t), 0, 10) : 0;
      c.out.effects.push({ type: "ridges", params: p }); } },
  { re: /kaleido/i, label: "Kaleidoscope", prop: /segment|count|sides|slices|mirrors|^n$/i,
    to: (c) => { const s = c.tr ? c.st() : null; const ang = staticVal([...c.ef.props.entries()].find(([k]) => /angle|rotat/i.test(k))?.[1]);
      c.out.effects.push({ type: "kaleido", params: { segments: clamp(Math.round(Math.abs(s ?? 6)), 2, 16), angle: ang ?? 0 } }); } },
  { re: /wave_?warp|ripple|undulat|wobble/i, label: "Wave warp", prop: /amp|height|strength|amount|mag|value/i,
    to: (c) => { const s = c.st() ?? 10; const fq = [...c.ef.props.entries()].find(([k]) => /freq|wavelength|wave_?length|width|count/i.test(k));
      let freq = 6; const fv = fq ? staticVal(fq[1]) : null;
      if (fv != null && fv !== 0) freq = /length|width/i.test(fq![0]) ? (Math.abs(fv) > 2 ? c.H / Math.abs(fv) : 1 / Math.abs(fv)) : Math.abs(fv);
      const sp = staticVal([...c.ef.props.entries()].find(([k]) => /speed|rate/i.test(k))?.[1]);
      c.out.effects.push({ type: "waveWarp", params: { amount: clamp(Math.abs(s) > 2 ? Math.abs(s) / c.W : Math.abs(s) * 0.05, 0, 0.1), freq: clamp(freq, 0.5, 30), speed: clamp(sp ?? 1.5, 0, 6) } }); } },
  { re: /^(motionblur|motionblur\d|dblur|dbur|directionalblur|zoomblur\d*|radialblur|spinblur)/i, label: "Motion blur", prop: /mag|strength|amount|size|blur/i,
    to: (c) => { c.keyed("blur", (v) => clamp(pct(v) * 0.35, 0, 1)); c.out.tracks.mblur = [{ t: 0, v: 1.6 }]; } },
  { re: /blur|bokeh|defocus/i, label: "Blur", prop: /strength|amount|radius|size|blur|value/i,
    to: (c) => { const m = (v: number) => clamp(Math.abs(v) > 2 ? v / (0.035 * c.H) : v, 0, 1.5); if (!c.keyed("blur", m)) { const s = c.st(); if (s) c.out.effects.push({ type: "blur", params: { amount: clamp(m(s), 0, 1) } }); } } },
  { re: /chromatic|aberration|rgbsplit|rgb|colorsplit|split|prism/i, label: "RGB split", prop: /amount|strength|offset|distance|size|value/i,
    to: (c) => { const m = (v: number) => clamp(Math.abs(v) > 2 ? v / 40 : v, 0, 2); if (!c.keyed("rgb", m)) { const s = c.st(); if (s) c.out.effects.push({ type: "rgbSplit", params: { amount: clamp(m(s), 0, 1) } }); } } },
  { re: /glow|bloom|shine|neon|lightrays|lightleak/i, label: "Glow", prop: /strength|amount|intensity|glow|radius|value/i,
    to: (c) => { const m = (v: number) => clamp(pct(v), 0, 2); if (!c.keyed("bloom", m)) { const s = c.st(); c.out.effects.push({ type: "glow", params: { amount: clamp(s == null ? 0.6 : m(s), 0, 1.5) } }); } } },
  { re: /exposure|brightness|lift|gain/i, label: "Exposure", prop: /exposure|brightness|amount|value|m1|level/i,
    to: (c) => { const m = (v: number) => clamp(Math.abs(v) > 5 ? v / 100 : v * 0.5, -2, 2); if (!c.keyed("exposure", m)) { const s = c.st(); if (s) c.out.adjust.exposure = m(s); } } },
  { re: /shake|wiggle|jitter|vibrat|oscillat|swing|randomdisplace|earthquake|camerashake/i, label: "Shake", prop: /mag|strength|amount|intensity|amp|distance|size/i,
    to: (c) => {
      const s = c.st() ?? 20; const amp = clamp(Math.abs(s) > 2 ? Math.abs(s) / c.W : Math.abs(s) * 0.05, 0.002, 0.12);
      const fq = staticVal([...c.ef.props.entries()].find(([k]) => /freq|speed|rate/i.test(k))?.[1]) ?? 12;
      c.out.wiggle = wiggle(amp, clamp(fq, 1, 30));
    } },
  { re: /contrast/i, label: "Contrast", prop: /contrast|amount|value/i, to: (c) => { const s = c.st(); if (s != null) c.out.adjust.contrast = clamp(rel(s), -1, 1); } },
  { re: /satur|vibran|satvib/i, label: "Saturation", prop: /sat|vib|amount|value/i, to: (c) => { const s = c.st(); if (s != null) c.out.adjust.saturation = clamp(rel(s), -1, 1); } },
  { re: /vignette/i, label: "Vignette", prop: /amount|strength|radius|value/i, to: (c) => { const s = c.st(); c.out.adjust.vignette = clamp(s == null ? 0.4 : Math.abs(pct(s)), 0, 1); } },
  { re: /grain|noise|film/i, label: "Grain", prop: /amount|strength|intensity|value/i, to: (c) => { const s = c.st(); c.out.adjust.grain = clamp(s == null ? 0.25 : Math.abs(pct(s)), 0, 1); } },
  { re: /sharpen|clarity/i, label: "Sharpen", prop: /amount|strength|value/i, to: (c) => { const s = c.st(); c.out.adjust.sharpen = clamp(s == null ? 0.3 : Math.abs(pct(s)), 0, 1); } },
  { re: /mono|blackwhite|blackandwhite|grayscale|greyscale|desaturate|^bw$/i, label: "Black & white", prop: /amount|value/i, to: (c) => { c.out.adjust.mono = 1; } },
  { re: /tint|colorize|duotone|colorfill|fillcolor|colou?roverlay/i, label: "Tint", prop: /amount|strength|value/i,
    to: (c) => { const col = colorOf(c.ef); c.out.adjust.mono = 0.6; if (col) c.out.adjust.monoTint = col.map((x) => clamp(0.35 + x * 0.75, 0, 1.2)) as any; } },
  { re: /temperature|warm|cool/i, label: "Temperature", prop: /temp|amount|value/i, to: (c) => { const s = c.st(); if (s != null) c.out.adjust.temperature = clamp(pct(s), -1, 1); } },
  { re: /fade|haze|matte/i, label: "Fade", prop: /amount|value/i, to: (c) => { const s = c.st(); c.out.adjust.fade = clamp(s == null ? 0.15 : Math.abs(pct(s)), 0, 0.6); } },
  { re: /glitch|digital|datamosh|corrupt/i, label: "Glitch", prop: /amount|strength|intensity|value/i, to: (c) => { const s = c.st(); c.out.effects.push({ type: "glitch", params: { amount: clamp(s == null ? 0.5 : Math.abs(pct(s)), 0.05, 1) } }); } },
  { re: /vhs|scanline|crt|retro|tape/i, label: "VHS", prop: /amount|strength|value/i, to: (c) => { c.out.effects.push({ type: "vhs", params: {} }); } },
  { re: /mirror|kaleido|tile/i, label: "Mirror", prop: /mode|value/i, to: (c) => { if (c.ef.name.toLowerCase().startsWith("tile") && !/true|1/.test(c.ef.props.get("mirror")?.raw || "")) { c.out.unsupported.push("Tile"); return; } c.out.effects.push({ type: "mirror", params: { mode: 1 } }); } },
  { re: /letterbox|cinemabar|bars/i, label: "Letterbox", prop: /size|amount|value/i, to: (c) => { c.out.effects.push({ type: "letterbox", params: { amount: 0.12 } }); } },
  { re: /flicker|strobe|blink/i, label: "Flicker", prop: /amount|strength|value/i, to: (c) => { c.out.effects.push({ type: "flicker", params: {} }); } },
];

/** A seamless pseudo-random shake curve (2 s loop). */
function wiggle(amp: number, freq: number): MotionTracks {
  const n = Math.max(4, Math.round(2 * freq)); const x: Keys = [], y: Keys = [], r: Keys = [];
  const h = (i: number, s: number) => { const v = Math.sin(i * 127.1 + s * 311.7) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };
  for (let i = 0; i <= n; i++) {
    const j = i % n; const t = (i / n) * 2;
    x.push({ t, v: h(j, 1) * amp, e: "ease" }); y.push({ t, v: h(j, 2) * amp, e: "ease" }); r.push({ t, v: h(j, 3) * amp * 40, e: "ease" });
  }
  return { x, y, rotation: r, scale: [{ t: 0, v: 1 + amp * 2.2 }], mblur: [{ t: 0, v: 1.2 }] };
}

/** `skip`: effects handled elsewhere (a transition's whole-frame post stack), left out of the clip's own curves. */
function convertLayer(L: AmLayer, sc: AmScene, skip?: (ef: AmEffect) => boolean): Converted {
  const dur = Math.max(1e-3, L.end - L.start);
  const out: Converted = { tracks: {}, effects: [], adjust: {}, wiggle: null, unsupported: [], simplified: [] };
  const px = scalarKeys(L.loc, dur, 0), py = scalarKeys(L.loc, dur, 1);
  if (animated(px)) out.tracks.x = px; if (animated(py)) out.tracks.y = py;
  const big = (L.scale?.keys.some((k) => Math.abs(k.v[0]) > 10) || (L.scale?.value?.[0] ?? 0) > 10);
  const sk = scalarKeys(L.scale, dur, 0, (v) => (big ? v / 100 : v)); if (animated(sk)) out.tracks.scale = sk;
  const rk = scalarKeys(L.rot, dur); if (animated(rk)) out.tracks.rotation = rk;
  const opPct = (L.opacity?.keys.some((k) => (k.v[0] ?? 0) > 1.01) || (L.opacity?.value?.[0] ?? 0) > 1.01);
  const ok = scalarKeys(L.opacity, dur, 0, (v) => clamp(opPct ? v / 100 : v, 0, 1)); if (animated(ok)) out.tracks.opacity = ok;

  for (const ef of L.effects) {
    if (skip?.(ef)) continue;
    const rule = RULES.find((r) => r.re.test(ef.name));
    if (!rule) { out.unsupported.push(prettyName(ef.name)); continue; }
    const tr = pickProp(ef, rule.prop);
    const ctx: RuleCtx = {
      ef, tr, out, dur, H: sc.h, W: sc.w,
      keyed: (ch, map) => { const k = scalarKeys(tr || null, dur, 0, map); if (!animated(k)) return false; const prev = out.tracks[ch]; out.tracks[ch] = prev ? mergeAdd(prev, k) : k; return true; },
      st: () => { const v = staticVal(tr); return v == null || !Number.isFinite(v) ? null : v; },
    };
    rule.to(ctx);
    if (tr?.keys.length && !["Blur", "RGB split", "Glow", "Exposure", "Motion blur", "Ridges"].includes(rule.label)) out.simplified.push(rule.label);
  }
  return out;
}
const prettyName = (n: string) => n.replace(/([a-z])([A-Z0-9])/g, "$1 $2").replace(/^\w/, (c) => c.toUpperCase());
function mergeAdd(a: Keys, b: Keys): Keys { const ts = [...new Set([...a, ...b].map((k) => k.t))].sort((x, y) => x - y); return ts.map((t) => ({ t, v: sampleKeys(a, t) + sampleKeys(b, t) })); }

/** The layer's keyframes as a reusable animation: works out whether it's an entry, exit or whole-clip animation. */
function buildMotion(c: Converted, l: AmLayer, sc: AmScene): { anchor: MotionAnchor; duration: number; tracks: MotionTracks } | null {
  const r = keyRange(c.tracks); if (!r) return null; const dur = Math.max(1e-3, l.end - l.start);
  if (r[1] <= dur * 0.6 || (r[1] - r[0] < 0.25 && r[0] < dur * 0.5)) return { anchor: "in", duration: r[1], tracks: sortTracks(relativize(c.tracks, r[1], sc)) };
  if (r[0] >= dur * 0.4) return { anchor: "out", duration: Math.max(0.05, dur - r[0]), tracks: sortTracks(shift(relativize(c.tracks, r[0], sc), -r[0])) };
  return { anchor: "fit", duration: dur, tracks: sortTracks(relativize(c.tracks, r[1], sc)) };
}

/** Make transform curves relative to a rest moment so the animation works on any clip. */
function relativize(tr: MotionTracks, restT: number, sc: AmScene): MotionTracks {
  const out: MotionTracks = {};
  for (const ch of CHANNELS) {
    const k = tr[ch]; if (!k?.length) continue;
    const r = sampleKeys(k, restT);
    const f = ch === "x" ? (v: number) => (v - r) / sc.w : ch === "y" ? (v: number) => (v - r) / sc.h : ch === "rotation" ? (v: number) => v - r
      : ch === "tracking" ? (v: number) => v - r : ch === "scale" ? (v: number) => v / (Math.abs(r) > 1e-4 ? r : 1) : ch === "opacity" ? (v: number) => clamp(v / (r > 0.01 ? r : 1), 0, 1.5) : (v: number) => v;
    out[ch] = k.map((x) => ({ ...x, v: f(x.v) }));
  }
  return out;
}
const shift = (tr: MotionTracks, dt: number): MotionTracks => { const o: MotionTracks = {}; for (const ch of CHANNELS) { const k = tr[ch]; if (k) o[ch] = k.length === 1 ? [{ ...k[0], t: 0 }] : k.map((x) => ({ ...x, t: x.t + dt })); } return o; };
const TRANSFORM: MotionChannel[] = ["x", "y", "scale", "rotation", "opacity", "blur", "rgb", "bloom", "exposure", "tracking"];
function keyRange(tr: MotionTracks): [number, number] | null {
  let a = Infinity, b = -Infinity;
  for (const ch of TRANSFORM) { const k = tr[ch]; if (k && k.length > 1) { a = Math.min(a, k[0].t); b = Math.max(b, k[k.length - 1].t); } }
  return a === Infinity ? null : [a, b];
}

// ------------------------------------------------------------------ whole-frame effects around a cut (a transition's post stack)
type PostTracks = Partial<Record<PostChannel, MotionKey[]>>;
const POST_REST: Record<PostChannel, number> = {
  zoom: 1, x: 0, y: 0, rotation: 0, zoomBlur: 0, dirBlur: 0, dirAngle: 0, spinBlur: 0, twirl: 0, twirlRadius: 0.5, bulge: 0, bulgeRadius: 0.6,
  wave: 0, waveFreq: 6, lens: 0, rgb: 0, rgbAngle: 0, exposure: 0, flash: 0, shake: 0, glitch: 0, vignette: 0,
  contrast: 0, saturation: 0, glow: 0, tint: 0, kaleido: 0, kaleidoAngle: 0,
};
/** settings rather than amounts: they don't add up and don't fall back to rest when the effect ends */
const POST_PARAM = new Set<PostChannel>(["dirAngle", "twirlRadius", "bulgeRadius", "waveFreq", "rgbAngle", "kaleidoAngle"]);
const POST_WIN = 2.5; // seconds either side of the cut a transition can reach
const EPS = 1e-3; // effects switch on/off with their layer: a 1 ms ramp

interface PostSrc { L: AmLayer; cut: number; /** static settings count: the layer only lives around the cut */ around: boolean }
interface PostAcc {
  parts: Map<PostChannel, Keys[]>; center?: [number, number]; flashColor?: [number, number, number]; tintColor?: [number, number, number]; mirror?: boolean;
  used: Set<string>; dropped: Set<string>; mblur: { L: AmLayer; shutter: number }[];
  /** AM effects that made it into the post stack */
  carried: Set<AmEffect>;
}
const newAcc = (): PostAcc => ({ parts: new Map(), used: new Set(), dropped: new Set(), mblur: [], carried: new Set() });
const addPart = (acc: PostAcc, ch: PostChannel, k: Keys) => { if (k.length) acc.parts.set(ch, [...(acc.parts.get(ch) || []), k]); };

/** Hold a curve's value only while its layer exists (start / end inside the window go back to rest). */
function bounded(keys: Keys, a: number, b: number, rest: number): Keys {
  const k = keys.map((x) => ({ ...x })); const f = k[0], l = k[k.length - 1];
  if (Math.abs(f.v - rest) > 1e-6 && a > -POST_WIN) { if (f.t > a + 1e-4) k.unshift({ t: a, v: f.v }); k.unshift({ t: a - EPS, v: rest }); }
  if (Math.abs(l.v - rest) > 1e-6 && b < POST_WIN) { if (l.t < b - 1e-4) k.push({ t: b, v: l.v }); k.push({ t: b + EPS, v: rest }); }
  return k;
}

type PostStatus = "keyed" | "static" | "dropped" | "rest";
/** Add a layer-local curve (seconds from the layer's start) to a post channel, timed from the cut. */
function postKeys(acc: PostAcc, src: PostSrc, ch: PostChannel, k: Keys | null, label: string): PostStatus {
  if (!k?.length) return "rest";
  const { L, cut } = src; const rest = POST_REST[ch]; const a = L.start - cut, b = L.end - cut; const v = k[0].v;
  if (animated(k)) {
    const keys = k.map((x) => ({ ...x, t: x.t + a }));
    addPart(acc, ch, POST_PARAM.has(ch) ? keys : bounded(keys, a, b, rest)); return "keyed";
  }
  if (POST_PARAM.has(ch)) { addPart(acc, ch, [{ t: 0, v }]); return "static"; }
  if (Math.abs(v - rest) < 1e-6) return "rest";
  if (!src.around) { acc.dropped.add(label); return "dropped"; }
  const a2 = Math.max(a, -POST_WIN), b2 = Math.min(b, POST_WIN); if (b2 - a2 < 1e-3) return "rest";
  addPart(acc, ch, bounded([{ t: a2, v }, { t: b2, v }], a, b, rest)); return "static";
}

// Property names that are settings, never the effect's main amount.
const NOT_AMOUNT = /angle|direction|center|centre|origin|point|position|radius|freq|wavelength|phase|seed|speed|evolution|count|samples|quality|iter|octave|blend|mode|type|alpha$/i;
interface PCtx {
  ef: AmEffect; src: PostSrc; acc: PostAcc; label: string; W: number; H: number;
  /** key a channel from the first property whose name matches (`main`: fall back to the effect's first plain number) */
  emit: (ch: PostChannel, names: RegExp, map: (v: number, prop: string) => number, main?: boolean) => PostStatus;
  stat: (names: RegExp) => { v: number; name: string } | null;
  center: () => void;
}
function propOf(ef: AmEffect, names: RegExp, main = false): [string, RawTrack] | null {
  const has = (v: RawTrack) => v.keys.length > 0 || (v.value?.length ?? 0) > 0;
  for (const [k, v] of ef.props) if (names.test(k) && has(v) && !/bool|colou?r/i.test(v.type)) return [k, v];
  if (main) for (const [k, v] of ef.props) if (has(v) && !/bool|colou?r|int|vec/i.test(v.type) && !NOT_AMOUNT.test(k)) return [k, v];
  return null;
}
const pxOr = (v: number, size: number) => (Math.abs(v) > 2 ? v / size : v); // AM writes pixels or a fraction, depending on the effect version
const pctOr = (v: number) => (Math.abs(v) > 2 ? v / 100 : v);
const deg = (v: number, prop: string, perUnit: number) => (/angle|deg|rot|twist/i.test(prop) || Math.abs(v) > 2 ? v : v * perUnit);

/**
 * AM effect -> post channels. Names vary between app versions (zoomblur, zoomblur2, zoomblur3…), so match loosely.
 * Units: AM stores pixels (of the project frame) on older effects and fractions on newer ones; values over 2 are read
 * as pixels/percent, smaller ones as fractions. Angles are degrees, clockwise (y down) like ours.
 */
/** the effect put something into the post stack */
const on = (st: PostStatus) => st === "keyed" || st === "static";
const POST_RULES: { re: RegExp; label: string; run: (c: PCtx) => boolean }[] = [
  // AM's motion blur smears along the layer's own movement: worked out from the clip motion once that's known
  { re: /^motion_?blur\d*$|^mblur$|^motionblur/i, label: "Motion blur", run: (c) => {
      const sh = c.stat(/shutter/i); const m = c.stat(/mag|strength|amount|value|blur/i);
      const shutter = sh ? (sh.v > 2 ? sh.v / 360 : sh.v) : m ? (m.v > 2 ? m.v / 50 : m.v) : 0.5;
      c.acc.mblur.push({ L: c.src.L, shutter: clamp(shutter, 0.1, 2) }); return false; } },
  { re: /zoom_?blur|radial_?blur|radialzoom|^zblur/i, label: "Zoom blur", run: (c) => {
      c.center(); return on(c.emit("zoomBlur", /mag|strength|amount|blur|size|length|intensity|value/i, (v, p) => clamp(Math.abs(/mag/i.test(p) && Math.abs(v) > 2 ? v / 160 : pctOr(v)), 0, 0.9), true)); } },
  { re: /spin_?blur|rot(ation(al)?)?_?blur|circular_?blur|angular_?blur|^spin$/i, label: "Spin blur", run: (c) => {
      c.center(); return on(c.emit("spinBlur", /angle|mag|strength|amount|intensity|value/i, (v, p) => clamp(Math.abs(deg(v, p, 60)), 0, 90), true)); } },
  { re: /^d_?bu?r$|^dblur|^dbur|directional|^dir_?blur|linear_?blur|smear/i, label: "Directional blur", run: (c) => {
      c.emit("dirAngle", /angle|direction|^dir$/i, (v) => v);
      return on(c.emit("dirBlur", /size|length|mag|strength|amount|distance|blur|intensity|value/i, (v) => clamp(Math.abs(pxOr(v, c.W)), 0, 0.5), true)); } },
  { re: /twirl|swirl|twist|vortex|whirl/i, label: "Twirl", run: (c) => {
      c.center(); c.emit("twirlRadius", /radius|size|extent/i, (v) => clamp(Math.abs(pxOr(v, c.H)), 0.05, 2));
      return on(c.emit("twirl", /angle|strength|amount|twist|intensity|value/i, (v, p) => clamp(deg(v, p, 180), -1080, 1080), true)); } },
  { re: /bulge|fish_?eye|pinch|spher|magnif|implode|explode|punch/i, label: "Bulge", run: (c) => {
      const neg = /pinch|implode/i.test(c.ef.name) ? -1 : 1; c.center();
      c.emit("bulgeRadius", /radius|size|extent/i, (v) => clamp(Math.abs(pxOr(v, c.H)), 0.05, 2));
      return on(c.emit("bulge", /strength|amount|mag|bulge|height|intensity|value/i, (v) => clamp(neg * pctOr(v), -1, 1), true)); } },
  { re: /lens|optic|barrel|pincushion|^distort|distortion$/i, label: "Lens distortion", run: (c) => {
      const neg = /pincushion/i.test(c.ef.name) ? -1 : 1;
      return on(c.emit("lens", /fov|field|amount|strength|distortion|curvature|^k1$|intensity|value/i, (v, p) => clamp(neg * (/fov|field/i.test(p) ? v / 90 : pctOr(v)), -1, 1), true)); } },
  { re: /wave|ripple|displac|turbulen|liquify|undulat|wobble|warp/i, label: "Wave warp", run: (c) => {
      c.emit("waveFreq", /freq|wavelength|wave_?length|width|count|density/i, (v, p) => clamp(/length|width/i.test(p) ? (Math.abs(v) > 2 ? c.H / Math.abs(v) : 1 / Math.max(0.02, Math.abs(v))) : Math.abs(v), 0.5, 60));
      return on(c.emit("wave", /amp|height|strength|amount|mag|intensity|distortion|value/i, (v) => clamp(Math.abs(pxOr(v, c.W)), 0, 0.25), true)); } },
  { re: /chromatic|aberration|rgb|channel_?(offset|shift|split)|colou?r_?(split|shift)|prism|split/i, label: "RGB split", run: (c) => {
      c.emit("rgbAngle", /angle|direction/i, (v) => v);
      return on(c.emit("rgb", /amount|strength|offset|distance|size|shift|intensity|value/i, (v) => clamp(Math.abs(v) > 2 ? (Math.abs(v) * 1080) / c.W : Math.abs(v) * 40, 0, 150), true)); } },
  { re: /shake|wiggle|jitter|vibrat|earthquake|tremor|randomdisplace|oscillat|swing/i, label: "Shake", run: (c) =>
      on(c.emit("shake", /mag|strength|amount|intensity|amp|distance|size|value/i, (v) => clamp(Math.abs(v) > 2 ? Math.abs(v) / c.W : Math.abs(v) * 0.05, 0, 0.2), true)) },
  // same reading as the clip exposure channel / look above: percent over 5, otherwise AM's exposure value at half strength
  { re: /^exposure|^bright/i, label: "Exposure", run: (c) =>
      on(c.emit("exposure", /exposure|brightness|amount|level|value/i, (v) => clamp(Math.abs(v) > 5 ? v / 100 : v * 0.5, -2, 2), true)) },
  { re: /^fill|colou?r_?fill|fill_?colou?r|solid|colou?r_?overlay|flash|white_?out/i, label: "Flash", run: (c) => {
      const col = colorOf(c.ef); if (col && !c.acc.flashColor) c.acc.flashColor = col;
      const st = c.emit("flash", /opacity|alpha|amount|strength|mix|intensity|value/i, (v) => clamp(Math.abs(pctOr(v)), 0, 1), true);
      if (st !== "rest" || propOf(c.ef, /./, true)) return on(st);
      return on(postKeys(c.acc, c.src, "flash", [{ t: 0, v: 1 }], c.label)); } }, // a plain fill: fully on while it lives
  { re: /glitch|datamosh|corrupt|digital|pixel_?sort|signal/i, label: "Glitch", run: (c) => {
      const st = c.emit("glitch", /amount|strength|intensity|mag|value/i, (v) => clamp(Math.abs(pctOr(v)), 0, 1), true);
      if (st !== "rest" || propOf(c.ef, /./, true)) return on(st);
      return on(postKeys(c.acc, c.src, "glitch", [{ t: 0, v: 0.6 }], c.label)); } },
  { re: /glow|bloom|shine|neon|light_?leak/i, label: "Glow", run: (c) =>
      on(c.emit("glow", /^strength$|amount|intensity|glow|value/i, (v) => clamp(Math.abs(pctOr(v)), 0, 2), true)) },
  { re: /contrast/i, label: "Contrast", run: (c) =>
      on(c.emit("contrast", /contrast|amount|value/i, (v) => clamp(rel(v), -1, 1), true)) },
  { re: /satur|vibran|satvib/i, label: "Saturation", run: (c) =>
      on(c.emit("saturation", /sat|vib|amount|value/i, (v) => clamp(rel(v), -1, 1), true)) },
  { re: /tint|colori[sz]e|duotone|monotone/i, label: "Tint", run: (c) => {
      const col = colorOf(c.ef); if (col && !c.acc.tintColor) c.acc.tintColor = col;
      const st = c.emit("tint", /amount|strength|mix|intensity|opacity|value/i, (v) => clamp(Math.abs(pctOr(v)), 0, 1), true);
      if (st !== "rest" || propOf(c.ef, /./, true)) return on(st);
      return on(postKeys(c.acc, c.src, "tint", [{ t: 0, v: 1 }], c.label)); } },
  { re: /kaleido/i, label: "Kaleidoscope", run: (c) => {
      c.center(); c.emit("kaleidoAngle", /angle|rotat/i, (v) => v);
      const st = c.emit("kaleido", /segment|count|sides|slices|mirrors|^n$/i, (v) => clamp(Math.round(Math.abs(v)), 2, 16));
      if (st !== "rest") return on(st);
      return on(postKeys(c.acc, c.src, "kaleido", [{ t: 0, v: 6 }], c.label)); } },
  { re: /vignette/i, label: "Vignette", run: (c) =>
      on(c.emit("vignette", /amount|strength|radius|intensity|value/i, (v) => clamp(Math.abs(pctOr(v)), 0, 1), true)) },
  { re: /^tile|motion_?tile|mirror_?edge|^mirror/i, label: "Mirror edges", run: (c) => {
      const m = c.ef.props.get("mirror"); const on = !/^tile/i.test(c.ef.name) || /true|1/.test(m?.raw || "") || (m?.keys.some((k) => k.v[0]) ?? false);
      if (on) c.acc.mirror = true; return on; } },
];
const postRuleFor = (ef: AmEffect) => POST_RULES.find((r) => r.re.test(ef.name)) || null;
const keyedProps = (ef: AmEffect) => [...ef.props.values()].some((p) => p.keys.length > 1 && p.keys.some((k) => Math.abs((k.v[0] ?? 0) - (p.keys[0].v[0] ?? 0)) > 1e-6));

/** Map one AM effect into the post stack. Returns false when it has no post equivalent. */
function postEffect(acc: PostAcc, src: PostSrc, ef: AmEffect, sc: AmScene): boolean {
  const rule = postRuleFor(ef); if (!rule) return false;
  const dur = Math.max(1e-3, src.L.end - src.L.start);
  const c: PCtx = {
    ef, src, acc, label: rule.label, W: sc.w, H: sc.h,
    emit: (ch, names, map, main) => { const p = propOf(ef, names, main); return p ? postKeys(acc, src, ch, scalarKeys(p[1], dur, 0, (v) => map(v, p[0])), rule.label) : "rest"; },
    stat: (names) => { const p = propOf(ef, names); const v = p && staticVal(p[1]); return p && v != null && Number.isFinite(v) ? { v, name: p[0] } : null; },
    center: () => {
      if (acc.center) return;
      const p = [...ef.props.entries()].find(([k]) => /center|centre|origin|point|position/i.test(k)); if (!p) return;
      const x = staticVal(p[1]); const yv = p[1].keys.length ? p[1].keys[0].v[1] : p[1].value?.[1];
      if (x == null || yv == null) return;
      const big = Math.abs(x) > 2 || Math.abs(yv) > 2;
      acc.center = [clamp(big ? x / sc.w : x, 0, 1), clamp(big ? yv / sc.h : yv, 0, 1)];
    },
  };
  if (rule.run(c)) { acc.used.add(rule.label); acc.carried.add(ef); }
  return true;
}

/** A solid-colour layer fading over the cut is a flash (or a dip, if it's dark). */
function postSolid(acc: PostAcc, src: PostSrc, sc: AmScene): boolean {
  const L = src.L; const col = colorFrom(L.el, ["fillColor", "color"]); if (!col || col.a < 0.05) return false;
  const dur = Math.max(1e-3, L.end - L.start);
  const opPct = L.opacity?.keys.some((k) => (k.v[0] ?? 0) > 1.01) || (L.opacity?.value?.[0] ?? 0) > 1.01;
  const k = scalarKeys(L.opacity, dur, 0, (v) => clamp(opPct ? v / 100 : v, 0, 1) * col.a) || [{ t: 0, v: col.a }];
  const st = postKeys(acc, src, "flash", k, "Flash");
  if (st === "keyed" || st === "static") {
    const n = parseInt(col.hex.slice(1), 16); if (!acc.flashColor) acc.flashColor = [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
    acc.used.add(acc.flashColor.every((v) => v < 0.2) ? "Dip to black" : "Flash"); return true;
  }
  return false;
}

/** Ramer–Douglas–Peucker: drop keys that sit on a straight line between their neighbours (within tol). */
function simplify(k: Keys, tol: number): Keys {
  if (k.length < 3) return k;
  const keep = new Array(k.length).fill(false); keep[0] = keep[k.length - 1] = true;
  const rec = (i: number, j: number) => {
    let m = -1, d = tol;
    for (let n = i + 1; n < j; n++) { const u = (k[n].t - k[i].t) / Math.max(1e-9, k[j].t - k[i].t); const e = Math.abs(k[n].v - (k[i].v + (k[j].v - k[i].v) * u)); if (e > d) { d = e; m = n; } }
    if (m >= 0) { keep[m] = true; rec(i, m); rec(m, j); }
  };
  rec(0, k.length - 1); return k.filter((_, i) => keep[i]);
}

type Pose = { s: number; r: number; x: number; y: number };
/**
 * Motion blur the way AM draws it: the frame smears by how far it moves while the shutter is open.
 * Zooming gives a radial smear (fraction of the distance to the centre = change of log scale), turning a spin smear
 * (degrees), sliding a directional smear (fraction of the frame width). `shutter` is the fraction of a frame (1/fps).
 */
function motionBlurPost(acc: PostAcc, get: (t: number) => Pose, a: number, b: number, shutter: number, sc: AmScene) {
  if (b - a < 1e-3) return false;
  const open = shutter / (sc.fps || 30); const h = 1 / 240; const N = Math.max(2, Math.ceil((b - a) * 60));
  const zb: Keys = [], sb: Keys = [], db: Keys = [], da: Keys = []; let ang = 0;
  for (let i = 0; i <= N; i++) {
    const t = a + ((b - a) * i) / N; const t0 = Math.max(a, t - h), t1 = Math.min(b, t + h), span = Math.max(1e-6, t1 - t0);
    const p = get(t0), q = get(t1);
    const vs = (Math.log(Math.max(1e-3, Math.abs(q.s))) - Math.log(Math.max(1e-3, Math.abs(p.s)))) / span;
    const vx = (q.x - p.x) / span, vy = ((q.y - p.y) / span) * (sc.h / sc.w);
    const len = Math.hypot(vx, vy) * open; if (len > 1e-4) ang = (Math.atan2(vy, vx) * 180) / Math.PI;
    zb.push({ t, v: clamp(Math.abs(vs) * open, 0, 0.6) }); sb.push({ t, v: clamp((Math.abs(q.r - p.r) / span) * open, 0, 45) });
    db.push({ t, v: clamp(len, 0, 0.4) }); da.push({ t, v: ang });
  }
  let any = false;
  const put = (ch: PostChannel, k: Keys, min: number, tol: number) => {
    if (Math.max(...k.map((x) => x.v)) < min) return false;
    addPart(acc, ch, bounded(simplify(k, tol), a, b, 0)); any = true; return true;
  };
  put("zoomBlur", zb, 0.01, 0.004); put("spinBlur", sb, 0.5, 0.2);
  if (put("dirBlur", db, 0.004, 0.002)) addPart(acc, "dirAngle", simplify(da, 2));
  return any;
}

/** Join the curves several layers gave one channel: back to back when they don't overlap, otherwise added up. */
function mergePost(parts: Keys[], ch: PostChannel): Keys {
  const ps = parts.filter((p) => p.length).sort((a, b) => a[0].t - b[0].t); if (ps.length < 2) return ps[0] || [];
  const rest = POST_REST[ch]; const out: Keys = [...ps[0]]; let chain = true;
  for (let i = 1; i < ps.length && chain; i++) {
    const p = ps[i]; const last = out[out.length - 1];
    if (p[0].t >= last.t - 1e-6) { if (Math.abs(p[0].t - last.t) < 1e-6) out.pop(); out.push(...p); continue; }
    // one effect switching off as the next switches on, right at the cut
    if (p[0].t >= last.t - 2.5 * EPS && Math.abs(last.v - rest) < 1e-6 && Math.abs(p[0].v - rest) < 1e-6 && p.length > 1) {
      out.pop(); const prevT = out[out.length - 1]?.t ?? -Infinity; out.push(...p.slice(1).map((k, j) => (j === 0 && k.t <= prevT ? { ...k, t: prevT + 1e-4 } : k))); continue;
    }
    chain = false;
  }
  if (chain) return out;
  if (POST_PARAM.has(ch)) return ps[0];
  const ts = new Set<number>();
  for (const p of ps) p.forEach((k, i) => { ts.add(+k.t.toFixed(5)); if (i < p.length - 1) for (let j = 1; j < 6; j++) ts.add(+(k.t + ((p[i + 1].t - k.t) * j) / 6).toFixed(5)); });
  return [...ts].sort((x, y) => x - y).map((t) => ({ t, v: ch === "zoom" ? ps.reduce((m, p) => m * sampleKeys(p, t), 1) : rest + ps.reduce((s, p) => s + sampleKeys(p, t) - rest, 0) }));
}

/** When the post stack is doing something (seconds from the cut), ignoring settings channels. */
function postActive(tr: PostTracks): [number, number] | null {
  let a = Infinity, b = -Infinity;
  for (const [ch, k] of Object.entries(tr) as [PostChannel, Keys][]) {
    if (POST_PARAM.has(ch) || !k?.length) continue; const r = POST_REST[ch];
    const off = k.map((x) => Math.abs(x.v - r) > 1e-4); const i = off.indexOf(true), j = off.lastIndexOf(true); if (i < 0) continue;
    a = Math.min(a, k[Math.max(0, i - 1)].t); b = Math.max(b, k[Math.min(k.length - 1, j + 1)].t);
  }
  return a === Infinity ? null : [a, b];
}

const peakOf = (k: Keys | undefined, rest: number) => (k?.length ? Math.max(...k.map((x) => Math.abs(x.v - rest))) : 0);
/** How big the transition feels, and the sound that suits it. */
function rateTransition(t: TransitionPreset): { energy: 1 | 2 | 3; sfx?: SfxKind } {
  const tr = t.post?.tracks || {}; const P = (ch: PostChannel) => peakOf(tr[ch], POST_REST[ch]);
  let zoom = 1, spin = 0, travel = 0;
  for (const m of [t.motionOut, t.motionIn]) {
    if (!m) continue; const s = m.tracks.scale;
    if (s?.length) for (const k of s) { const v = Math.max(1e-3, Math.abs(k.v)); zoom = Math.max(zoom, v, 1 / v); }
    spin = Math.max(spin, peakOf(m.tracks.rotation, 0)); travel = Math.max(travel, peakOf(m.tracks.x, 0), peakOf(m.tracks.y, 0));
  }
  if (tr.zoom?.length) for (const k of tr.zoom) { const v = Math.max(1e-3, Math.abs(k.v)); zoom = Math.max(zoom, v, 1 / v); }
  spin = Math.max(spin, P("rotation")); travel = Math.max(travel, P("x"), P("y"));
  const warp = Math.max(P("twirl") / 180, Math.abs(P("bulge")), P("wave") * 8, Math.abs(P("lens")));
  const big = zoom >= 1.8 || spin >= 90 || travel >= 0.8 || P("shake") >= 0.02 || P("flash") >= 0.6 || P("zoomBlur") >= 0.25 || P("spinBlur") >= 15 || P("glitch") >= 0.5 || warp >= 0.8;
  const mid = zoom >= 1.2 || spin >= 10 || travel >= 0.25 || P("shake") >= 0.005 || P("flash") >= 0.25 || P("zoomBlur") >= 0.06 || P("spinBlur") >= 4 || P("dirBlur") >= 0.04 || P("glitch") >= 0.15 || P("rgb") >= 12 || warp >= 0.25;
  const energy: 1 | 2 | 3 = big ? 3 : mid ? 2 : 1;
  let sfx: SfxKind | undefined;
  if (P("glitch") >= 0.2) sfx = "glitch";
  else if (P("shake") >= 0.015 || P("flash") >= 0.6) sfx = "impact";
  else if (zoom >= 1.4 || P("zoomBlur") >= 0.12) sfx = "whooshLong";
  else if (spin >= 45 || P("spinBlur") >= 8) sfx = "whoosh";
  else if (travel >= 0.25 || P("dirBlur") >= 0.05) sfx = t.duration <= 0.4 ? "swish" : "whoosh";
  else if (energy >= 2) sfx = "whoosh";
  else if (t.motionOut || t.motionIn || t.post) sfx = "swish";
  return { energy, sfx };
}

interface TransitionFound { t: TransitionPreset; used: Set<AmLayer>; unsupported: string[]; notes: string[]; clipLook: { adjust: Partial<Adjust>; effects: Converted["effects"] } | null }
/**
 * Two picture layers that meet at a cut, with movement or effects around it. The clips' own movement becomes
 * motionOut / motionIn; effects on the clips, on the group wrapping them (`group`), on adjustment layers over the cut
 * and solid flash layers become the whole-frame post stack.
 */
function findTransition(layers: AmLayer[], group: AmLayer | null, sc: AmScene, id: string, name: string): TransitionFound | null {
  const conv0 = new Map(layers.map((l) => [l, convertLayer(l, sc)] as const));
  const content = layers.filter((l) => l.kind !== "text" && !l.adjust);
  const media = content.filter((l) => l.media);
  const pics = (media.length >= 2 ? media : content).sort((a, b) => a.start - b.start);
  const groupFx = new Set(group?.effects ?? []);
  const groupMoves = !!group && [group.loc, group.scale, group.rot].some((r) => (r?.keys.length ?? 0) > 1);
  const keyedPost = (l: AmLayer) => l.effects.some((ef) => postRuleFor(ef) && keyedProps(ef));
  const solid = (l: AmLayer, A: AmLayer, B: AmLayer) => {
    if (l === A || l === B || l.kind !== "visual" || l.media || l.adjust || l.tag === "text") return false;
    const dur = l.end - l.start; const op = scalarKeys(l.opacity, Math.max(1e-3, dur));
    if (!(animated(op) || dur <= 1.5) || !colorFrom(l.el, ["fillColor", "color"])) return false;
    const size = list(kids(l.el, "property").find((p) => p.getAttribute("name") === "size")?.getAttribute("value"));
    const s = Math.abs(l.scale?.value?.[0] ?? l.scale?.keys[0]?.v[0] ?? 1); const sk = s > 10 ? s / 100 : s;
    return !(size.length >= 2 && size[0] * size[1] * sk * sk < 0.4 * sc.w * sc.h);
  };
  const near = (l: AmLayer, cut: number) => l.start < cut + POST_WIN && l.end > cut - POST_WIN;
  const covers = (l: AmLayer, A: AmLayer, B: AmLayer) => l.start <= A.start + 0.05 && l.end >= B.end - 0.05;
  const overCut = (A: AmLayer, B: AmLayer, cut: number) => layers.some((l) => l.start < cut + 0.5 && l.end > cut - 0.5 && (
    (l.adjust && l.effects.some((ef) => postRuleFor(ef) && (keyedProps(ef) || !covers(l, A, B)))) || solid(l, A, B)));

  let pair: [AmLayer, AmLayer] | null = null;
  for (let i = 0; i < pics.length - 1 && !pair; i++) for (let j = i + 1; j < pics.length; j++) {
    const A = pics[i], B = pics[j];
    if (B.start > A.start + 0.05 && Math.abs(A.end - B.start) < 0.35 &&
      (keyRange(conv0.get(A)!.tracks) || keyRange(conv0.get(B)!.tracks) || keyedPost(A) || keyedPost(B) || groupMoves || overCut(A, B, B.start))) { pair = [A, B]; break; }
  }
  if (!pair) return null;
  const [A, B] = pair; const cut = B.start;
  const skipFx = (ef: AmEffect) => !!postRuleFor(ef);
  const cA = convertLayer(A, sc, skipFx), cB = convertLayer(B, sc, skipFx);
  const rA = keyRange(cA.tracks), rB = keyRange(cB.tracks);
  const t: TransitionPreset = { id, name, category: "Motion", shader: 0, duration: 0.4, params: {}, hint: "Imported from Alight Motion", source: "alight" };
  let dOut = 0, dIn = 0;
  if (rA) { dOut = clamp(cut - (A.start + rA[0]), 0.04, 2.5); const rel = relativize(cA.tracks, rA[0], sc); t.motionOut = { duration: dOut, tracks: sortTracks(shift(rel, A.start - (cut - dOut))) }; }
  if (rB) { dIn = clamp(B.start + rB[1] - cut, 0.04, 2.5); const rel = relativize(cB.tracks, rB[1], sc); t.motionIn = { duration: dIn, tracks: sortTracks(shift(rel, B.start - cut)) }; }

  // ---- post: effects on the clips, the wrapping group, adjustment layers and flash solids around the cut
  const acc = newAcc(); const used = new Set<AmLayer>([A, B]); const leftOut = new Set<string>(); const unsupported: string[] = [];
  const leftOutOf = (l: AmLayer, clip: boolean) => {
    for (const ef of l.effects) {
      if (skipFx(ef) || (clip && groupFx.has(ef))) continue; const r = RULES.find((x) => x.re.test(ef.name)); if (!r) continue;
      // keyed blur / rgb / glow / exposure ride along on the clip; everything else is a still effect
      const carried = clip && ["Blur", "RGB split", "Glow", "Exposure", "Motion blur"].includes(r.label) && keyedProps(ef);
      if (!carried) leftOut.add(r.label);
    }
  };
  for (const [L, c] of [[A, cA], [B, cB]] as const) {
    for (const ef of L.effects) if (!groupFx.has(ef)) postEffect(acc, { L, cut, around: false }, ef, sc);
    unsupported.push(...c.unsupported); leftOutOf(L, true);
  }
  // a group wrapping both clips: its effects and its own movement act on the whole frame
  if (group) {
    used.add(group); const src: PostSrc = { L: group, cut, around: false };
    for (const ef of group.effects) postEffect(acc, src, ef, sc);
    if (groupMoves) {
      const gd = Math.max(1e-3, group.end - group.start);
      const bigS = group.scale?.keys.some((k) => Math.abs(k.v[0]) > 10) || (group.scale?.value?.[0] ?? 0) > 10;
      const rel = (k: Keys | null, f: (v: number, r: number) => number) => (k && animated(k) ? k.map((x) => ({ ...x, v: f(x.v, k[0].v) })) : null);
      const zk = rel(scalarKeys(group.scale, gd, 0, (v) => (bigS ? v / 100 : v)), (v, r) => v / (Math.abs(r) > 1e-4 ? r : 1));
      const xk = rel(scalarKeys(group.loc, gd, 0), (v, r) => (v - r) / sc.w), yk = rel(scalarKeys(group.loc, gd, 1), (v, r) => (v - r) / sc.h);
      const rk = rel(scalarKeys(group.rot, gd), (v, r) => v - r);
      const off = group.start - cut;
      for (const [ch, k] of [["zoom", zk], ["x", xk], ["y", yk], ["rotation", rk]] as const) if (k) addPart(acc, ch, k.map((x) => ({ ...x, t: x.t + off })));
      acc.used.add("Group movement");
    }
  }
  for (const l of layers) {
    if (used.has(l) || !near(l, cut)) continue;
    const around = !covers(l, A, B);
    if (l.adjust) {
      used.add(l);
      for (const ef of l.effects) if (!postEffect(acc, { L: l, cut, around }, ef, sc) && !RULES.some((r) => r.re.test(ef.name))) unsupported.push(prettyName(ef.name));
      leftOutOf(l, false);
    } else if (solid(l, A, B) && postSolid(acc, { L: l, cut, around: true }, sc)) used.add(l);
  }
  // motion blur, now that the movement it follows is known
  const poseOf = (m: TransitionPreset["motionOut"], dt: number) => (tm: number): Pose => {
    const k = m!.tracks; const at = tm + dt; const sm = (ch: MotionChannel, d: number) => (k[ch]?.length ? sampleKeys(k[ch]!, at) : d);
    return { s: sm("scale", 1), r: sm("rotation", 0), x: sm("x", 0), y: sm("y", 0) };
  };
  for (const mb of acc.mblur) {
    let ok = false;
    if (mb.L === A && t.motionOut) ok = motionBlurPost(acc, poseOf(t.motionOut, dOut), -dOut, 0, mb.shutter, sc);
    else if (mb.L === B && t.motionIn) ok = motionBlurPost(acc, poseOf(t.motionIn, 0), 0, dIn, mb.shutter, sc);
    else if (mb.L === group && groupMoves) {
      const g = (ch: PostChannel) => mergePost(acc.parts.get(ch) || [], ch);
      const z = g("zoom"), x = g("x"), y = g("y"), r = g("rotation"); const ks = [z, x, y, r].filter((k) => k.length);
      const a = Math.max(-POST_WIN, Math.min(...ks.map((k) => k[0].t))), b = Math.min(POST_WIN, Math.max(...ks.map((k) => k[k.length - 1].t)));
      ok = motionBlurPost(acc, (tm) => ({ s: z.length ? sampleKeys(z, tm) : 1, r: r.length ? sampleKeys(r, tm) : 0, x: x.length ? sampleKeys(x, tm) : 0, y: y.length ? sampleKeys(y, tm) : 0 }), a, b, mb.shutter, sc);
    }
    // (motion blur on a clip that doesn't move draws nothing in AM either)
    if (ok) acc.used.add("Motion blur"); else if (!(mb.L === A && !t.motionOut) && !(mb.L === B && !t.motionIn)) acc.dropped.add("Motion blur");
  }

  const tracks: PostTracks = {};
  for (const [ch, parts] of acc.parts) { const k = mergePost(parts, ch).map((x) => ({ ...x, t: +x.t.toFixed(4), v: +x.v.toFixed(4) })); if (k.length) tracks[ch] = k; }
  const act = postActive(tracks);
  if (act) {
    const post: PostStack = { tracks };
    if (acc.center && (acc.center[0] !== 0.5 || acc.center[1] !== 0.5)) post.center = acc.center;
    if (acc.flashColor && tracks.flash) post.flashColor = acc.flashColor.map((v) => +v.toFixed(3)) as [number, number, number];
    if (acc.tintColor && tracks.tint) post.tintColor = acc.tintColor.map((v) => +v.toFixed(3)) as [number, number, number];
    if (acc.mirror) post.mirror = true;
    t.post = post;
  }
  const span = Math.max(dOut, dIn, act ? Math.max(-act[0], act[1]) : 0, 0.1);
  t.duration = +(2 * Math.min(POST_WIN, span)).toFixed(3);
  Object.assign(t, rateTransition(t));

  const notes: string[] = [];
  const carried = [...acc.used];
  if (t.post && carried.length) notes.push(`Carried over as whole-frame effects around the cut: ${carried.join(", ")}.`);
  for (const d of acc.dropped) leftOut.add(d);
  // still effects belong to the clips' own styling, not the cut: keep them as a look + effect combo to put on clips
  // still settings the post stack couldn't take (animated effects already ride on the cut)
  const keptOnCut = (ef: AmEffect) => acc.carried.has(ef) || (!!postRuleFor(ef) && keyedProps(ef));
  const fA = convertLayer(A, sc, keptOnCut), fB = convertLayer(B, sc, keptOnCut);
  const adjust: Partial<Adjust> = { ...fB.adjust, ...fA.adjust };
  const effects = [...fA.effects, ...fB.effects].filter((e, i, all) => all.findIndex((x) => x.type === e.type) === i);
  for (const l of layers) if (l.adjust && used.has(l) && covers(l, A, B)) { const c = convertLayer(l, sc); Object.assign(adjust, c.adjust); for (const e of c.effects) if (!effects.some((x) => x.type === e.type)) effects.push(e); }
  const clipLook = leftOut.size && (Object.keys(adjust).length || effects.length) ? { adjust, effects } : null;
  if (leftOut.size) notes.push(clipLook
    ? `Still effects on the clips (${[...leftOut].join(", ")}) were saved as “${name} clip look” so you can put them on your clips.`
    : `Still effects on the transition's layers were left out (${[...leftOut].join(", ")}) — add them as effects if you want them.`);
  return { t, used, unsupported, notes, clipLook };
}

// ------------------------------------------------------------------ files -> pack items
export interface AlightImport {
  name: string; transitions: TransitionPreset[]; motions: MotionPreset[]; looks: LookPreset[]; combos: EffectCombo[]; texts: TextPreset[];
  sequences: TextSequence[];
  unsupported: string[]; notes: string[];
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "preset";
function hashStr(s: string) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }

const visualish = (l: AmLayer) => l.kind === "visual" || l.kind === "group" || l.kind === "text";
/** A preset that is one group wrapping the real layers: look inside it (`moving`: even when the group itself is animated). */
function flatten(layers: AmLayer[], moving = false): { layers: AmLayer[]; group: AmLayer | null } {
  const vis = layers.filter(visualish);
  if (vis.length === 1 && vis[0].kind === "group" && vis[0].children.filter(visualish).length >= (moving ? 2 : 1) && (moving || (!vis[0].loc?.keys.length && !vis[0].scale?.keys.length))) {
    const g = vis[0]; return { layers: g.children.map((c) => ({ ...c, effects: [...g.effects, ...c.effects] })), group: g };
  }
  return { layers, group: null };
}

/** Convert one Alight Motion file into Cutlyn items. `fileName` names things when the file has no title. */
export function convertAlight(text: string, fileName = "Alight preset"): AlightImport {
  const sc = parseAlightXml(text);
  const name = (sc.title || fileName.replace(/\.(xml|alight|zip|amproj|amp)$/i, "")).trim().slice(0, 60) || "Alight preset";
  const base = `alight-motion:${slug(name)}-${hashStr(text).slice(0, 5)}`;
  const res: AlightImport = { name, transitions: [], motions: [], looks: [], combos: [], texts: [], sequences: [], unsupported: [], notes: [] };
  const flat = flatten(sc.layers); const layers = flat.layers.filter(visualish);
  if (!layers.length) throw new Error("That preset has no picture or text layers to borrow from.");

  // --- text layers become text styles (with their animation riding along), and a sequence that keeps their timing
  const stacks = textStacks(allText(layers));
  if (stacks.length) {
    const MAX = 40; const fonts = new Set<string>(); const items: { textId: string; start: number; duration: number }[] = [];
    stacks.slice(0, MAX).forEach((st, i) => {
      const t = convertTextStack(st, sc, `${base}-text${i}`);
      res.texts.push(t.preset); res.unsupported.push(...t.unsupported); if (t.fontNote) fonts.add(t.fontNote);
      items.push({ textId: t.preset.id, start: +t.start.toFixed(3), duration: +t.duration.toFixed(3) });
    });
    if (stacks.length > MAX) res.notes.push(`Only the first ${MAX} of ${stacks.length} text lines were imported.`);
    if (fonts.size) res.notes.push(`Fonts not installed on this Mac were swapped: ${[...fonts].join(", ")}.`);
    if (items.length > 1) res.sequences.push({ id: `${base}-seq`, name, items });
    const stacked = stacks.filter((s2) => s2.length > 1).length; if (stacked) res.notes.push(`${stacked} line${stacked > 1 ? "s were" : " was"} built from stacked copies and merged into one style each.`);
    if (stacks.length === 1 && layers.every((l) => l.kind === "text")) {
      const m = res.texts[0].motions?.[0];
      if (m) res.motions.push({ id: `${base}-anim`, name, hint: "Text animation", anchor: m.anchor, duration: m.duration, tracks: m.tracks, also: res.texts[0].motions!.slice(1), source: "alight", tags: "alight motion text" });
    }
    return finish(res);
  }
  const conv = layers.map((l) => ({ l, c: convertLayer(l, sc) }));

  // --- transition: two picture layers that meet at a cut, with movement or effects around it
  let found = findTransition(layers, flat.group, sc, `${base}-tr`, name);
  if (!found) { // one animated group wrapping both clips: its movement becomes whole-frame movement
    const moving = flatten(sc.layers, true);
    if (moving.group && moving.group !== flat.group) found = findTransition(moving.layers.filter(visualish), moving.group, sc, `${base}-tr`, name);
  }
  if (found) {
    res.transitions.push(found.t); res.unsupported.push(...found.unsupported); res.notes.push(...found.notes);
    const cl = found.clipLook;
    if (cl && Object.keys(cl.adjust).length) res.looks.push({ id: `${base}-cliplook`, name: `${name} clip look`, tags: "alight motion filter", swatch: swatchFor(cl.adjust), adjust: cl.adjust });
    if (cl?.effects.length) res.combos.push({ id: `${base}-clipfx`, name: `${name} clip look`, hint: "The still effects from the transition's clips", effects: cl.effects });
    // layers the transition didn't use still report what they'd have needed
    for (const { c, l } of conv) if (l.kind !== "text" && !found.used.has(l)) res.unsupported.push(...c.unsupported);
    return finish(res);
  }
  for (const { c, l } of conv) if (l.kind !== "text") res.unsupported.push(...c.unsupported);

  // --- animation / filter from the most interesting layer
  const score = (x: (typeof conv)[0]) => (keyRange(x.c.tracks) ? 100 : 0) + x.c.effects.length * 3 + Object.keys(x.c.adjust).length * 2 + (x.c.wiggle ? 5 : 0) + (x.l.kind === "visual" ? 1 : 0);
  const cands = conv.filter((x) => x.l.kind !== "text");
  if (!cands.length) return finish(res);
  const main = [...cands].sort((a, b) => score(b) - score(a))[0];
  const others = cands.filter((x) => x !== main && (keyRange(x.c.tracks) || x.c.effects.length));
  if (others.length) res.notes.push(`Used the “${main.l.label}” layer; ${others.length} other animated layer${others.length > 1 ? "s were" : " was"} skipped.`);
  const { c, l } = main; const dur = Math.max(1e-3, l.end - l.start); const r = keyRange(c.tracks);
  if (c.simplified.length) res.notes.push(`Animated ${[...new Set(c.simplified)].join(", ")} became a fixed setting.`);
  const hasAdjust = Object.keys(c.adjust).length > 0;

  if (r) {
    const { anchor, duration: D, tracks } = buildMotion(c, l, sc)!;
    res.motions.push({
      id: `${base}-anim`, name, hint: anchor === "in" ? "Entry animation" : anchor === "out" ? "Exit animation" : "Animates across the whole clip",
      anchor, duration: +D.toFixed(4), tracks: sortTracks(tracks), effects: c.effects.length ? c.effects : undefined, adjust: hasAdjust ? c.adjust : undefined,
      also: c.wiggle ? [{ name: `${name} shake`, anchor: "loop", duration: 2, tracks: c.wiggle }] : undefined, source: "alight", tags: "alight motion",
    });
    return finish(res);
  }
  // no keyframes: it's a filter (look) and/or an effect stack
  if (c.wiggle) res.motions.push({ id: `${base}-shake`, name: `${name}`, hint: "Continuous shake", anchor: "loop", duration: 2, tracks: c.wiggle, source: "alight", tags: "alight motion shake" });
  if (hasAdjust) res.looks.push({ id: `${base}-look`, name, tags: "alight motion filter", swatch: swatchFor(c.adjust), adjust: c.adjust });
  if (c.effects.length) res.combos.push({ id: `${base}-fx`, name, hint: "Imported from Alight Motion", effects: c.effects });
  if (!res.motions.length && !res.looks.length && !res.combos.length && !res.texts.length) {
    if (res.unsupported.length) throw new Error(`None of the effects in “${name}” have a Cutlyn match yet (${[...new Set(res.unsupported)].slice(0, 4).join(", ")}).`);
    throw new Error(`“${name}” has no animation or effects to import.`);
  }
  return finish(res);
}
// ------------------------------------------------------------------ text layers
// Alight Motion text looks are usually built from stacked copies of one line (a blurred coloured copy under a
// sharp glowing one), inside groups that fade the line in and out. We merge each stack into one Cutlyn text style,
// and keep the timing so a whole lyric sequence can be dropped onto the timeline.
interface TextNode { l: AmLayer; parents: AmLayer[]; visStart: number; visEnd: number; group: string }
function allText(layers: AmLayer[], parents: AmLayer[] = [], win: [number, number] = [-Infinity, Infinity], group = "root"): TextNode[] {
  const out: TextNode[] = [];
  layers.forEach((l, i) => {
    if (l.kind === "text") { const a = Math.max(l.start, win[0]), b = Math.min(l.end, win[1]); if (b - a > 0.02) out.push({ l, parents, visStart: a, visEnd: b, group }); }
    else if (l.kind === "group") out.push(...allText(l.children, [...parents, l], [Math.max(win[0], l.start), Math.min(win[1], l.end)], `${group}/${l.el.getAttribute("id") || i}`));
  });
  return out;
}
const argb = (raw: string | null | undefined): { hex: string; a: number } | null => {
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{8})$/i.exec((raw || "").trim()); if (!m) return null;
  const h = m[1]; const a = h.length === 8 ? parseInt(h.slice(0, 2), 16) / 255 : 1; return { hex: "#" + (h.length === 8 ? h.slice(2) : h).toLowerCase(), a };
};
const cssColor = (c: { hex: string; a: number }) => { if (c.a >= 0.995) return c.hex; const n = parseInt(c.hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${+c.a.toFixed(3)})`; };
const mixHex = (a: string, b: string, t = 0.5) => { const p = (h: string) => parseInt(h.slice(1), 16); const A = p(a), B = p(b); const ch = (s: number) => Math.round(((A >> s) & 255) * (1 - t) + ((B >> s) & 255) * t); return "#" + [16, 8, 0].map((s) => ch(s).toString(16).padStart(2, "0")).join(""); };
/** Colour from a child element (<fillColor value>), an attribute, or a colour property. */
function colorFrom(el: Element, names: string[]): { hex: string; a: number } | null {
  for (const n of names) {
    const ch = kids(el, n)[0]; const v = ch ? ch.getAttribute("value") ?? ch.getAttribute("v") ?? ch.querySelector("kf")?.getAttribute("v") : el.getAttribute(n);
    const c = argb(v); if (c) return c;
  }
  return null;
}
const attrNum = (el: Element, names: string[]): number | null => {
  for (const n of names) { const v = el.getAttribute(n) ?? kids(el, n)[0]?.getAttribute("value") ?? kids(el, "property").find((p) => p.getAttribute("name") === n)?.getAttribute("value"); const f = parseFloat(v ?? ""); if (Number.isFinite(f)) return f; }
  return null;
};

// Fonts people use in Alight Motion, mapped to the closest one every Mac has.
const FONT_MAP: [RegExp, string][] = [
  [/bebas|anton|oswald|league ?gothic|teko|barlow ?condensed|fjalla|staatliches|archivo ?black|impact/i, "Impact"],
  [/roboto|inter|arimo|open ?sans|noto ?sans|source ?sans|helvetica|arial|pt ?sans|ibm ?plex ?sans|sf ?pro|lato|work ?sans/i, "Helvetica Neue"],
  [/montserrat|poppins|nunito|raleway|dm ?sans|manrope|outfit|urbanist|product|google ?sans|rubik|kanit|mulish|quicksand|lexend/i, "Avenir Next"],
  [/playfair|cinzel|cormorant|bodoni|didot|vogue|prata|abril|dm ?serif/i, "Didot"],
  [/merriweather|lora|libre ?baskerville|crimson|garamond|times|pt ?serif|noto ?serif|serif/i, "Georgia"],
  [/mono|code|courier|space ?mono|vt323|press ?start|pixel|silkscreen/i, "Menlo"],
  [/typewriter|special ?elite/i, "American Typewriter"],
  [/pacifico|lobster|dancing|great ?vibes|satisfy|sacramento|allura|script|brush|signature|marker|permanent|caveat|shadows|indie|kalam|handwrit/i, "Marker Felt"],
  [/futura|century ?gothic|avant|jost|josefin/i, "Futura"],
  [/condensed|narrow|compressed/i, "Avenir Next Condensed"],
];
let fontProbe: CanvasRenderingContext2D | null = null;
/** Is a font family installed? (Compares text width against the fallback fonts.) */
function installed(family: string) {
  if (FONTS.some((f) => f.toLowerCase() === family.toLowerCase())) return true;
  try {
    // fonts the user imported or downloaded (FontFaces in document.fonts)
    for (const face of document.fonts) if (face.status === "loaded" && face.family.replace(/^["']|["']$/g, "").toLowerCase() === family.toLowerCase()) return true;
    fontProbe ||=document.createElement("canvas").getContext("2d"); if (!fontProbe) return false;
    const w = (f: string) => { fontProbe!.font = `40px ${f}`; return fontProbe!.measureText("mmmmWWWwwil1|0Oq").width; };
    return ["monospace", "serif"].some((g) => Math.abs(w(`"${family}", ${g}`) - w(g)) > 0.5);
  } catch { return false; }
}
/** Fonts come as names, file paths, or URIs like "googlefonts?name=Roboto&weight=500" / "fonts://…/Montserrat-Bold.ttf". */
function readFont(spec: string | null): { family: string; weight: number; italic: boolean; original: string } {
  const raw = (spec || "").trim(); const qi = raw.indexOf("?");
  const q = qi >= 0 ? new URLSearchParams(raw.slice(qi + 1)) : null;
  let name = q?.get("name") || q?.get("family") || decodeURIComponent((qi >= 0 ? raw.slice(0, qi) : raw).split(/[\/\\]/).pop() || raw).replace(/\.(ttf|otf|ttc|woff2?)$/i, "");
  let weight = parseInt(q?.get("weight") || q?.get("w") || "", 10);
  const styleBits = /[-_ ](thin|extralight|ultralight|light|regular|book|medium|semibold|demibold|bold|extrabold|ultrabold|black|heavy)?[-_ ]?(italic|oblique)?$/i.exec(name);
  const W: Record<string, number> = { thin: 100, extralight: 200, ultralight: 200, light: 300, regular: 400, book: 400, medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900 };
  // keep names like "Archivo Black" whole when a family by that full name is installed
  if (styleBits && (styleBits[1] || styleBits[2]) && !installed(name.replace(/[-_+]+/g, " ").trim())) { if (!weight && styleBits[1]) weight = W[styleBits[1].toLowerCase()]; name = name.slice(0, styleBits.index); }
  const italic = /italic|oblique/i.test(raw) || q?.get("italic") === "true";
  name = name.replace(/[-_+]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").trim() || "Helvetica Neue";
  return { family: name, weight: weight || 700, italic, original: name };
}
const titleCase = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim().replace(/(^|[\s(“"-])(\p{L})/gu, (_m, a, b) => a + b.toUpperCase());
const GLOWS = /glow|neon|shine/i; const KNOWN_TEXT_FX = /glow|neon|shine|shadow|stroke|outline|border|background|box|highlight|backdrop|typewriter|typeon|typing|wordby|flicker|glitch|textspacing|texttransform|wipe|blur|exposure|satvib|saturation|contrast/i;

/** Multiply a parent's curve (its own clock) into a child's curve (child-local seconds). */
function mulCurves(child: MotionKey[] | null, parent: MotionKey[] | null, dt: number): MotionKey[] | null {
  if (!parent || parent.length < 2) return child;
  const p = parent.map((k) => ({ ...k, t: k.t + dt }));
  if (!child || !child.length) return p;
  const ts = [...new Set([...child, ...p].map((k) => +k.t.toFixed(4)))].sort((a, b) => a - b);
  const dense: number[] = []; ts.forEach((t, i) => { dense.push(t); if (i < ts.length - 1) for (let j = 1; j < 4; j++) dense.push(t + ((ts[i + 1] - t) * j) / 4); });
  return dense.map((t) => ({ t, v: sampleKeys(child, t) * sampleKeys(p, t) }));
}

/** When during the layer does a 0→1 reveal property reach its end? (seconds from the visible start) */
function revealSpan(tr: RawTrack | undefined, layerDur: number, visOffset: number): [number, number] | null {
  if (!tr || tr.keys.length < 2) return null;
  const k = tr.keys; const lo = k[0].v[0] ?? 0, hi = k[k.length - 1].v[0] ?? 0;
  if (Math.abs(hi - lo) < 0.05) return null;
  return [k[0].t * layerDur - visOffset, k[k.length - 1].t * layerDur - visOffset];
}

interface TextOut { preset: TextPreset; unsupported: string[]; fontNote?: string; start: number; duration: number }
/** Merge a stack of copies of the same line (bottom first) into one text style. */
function convertTextStack(stack: TextNode[], sc: AmScene, id: string): TextOut {
  const sharp = [...stack].reverse().find((n) => !n.l.effects.some((e) => /blur/i.test(e.name))) || stack[stack.length - 1];
  const node = sharp; const l = node.l; const el = l.el;
  const visStart = Math.min(...stack.map((n) => n.visStart)), visEnd = Math.max(...stack.map((n) => n.visEnd));
  const layerDur = Math.max(1e-3, l.end - l.start); const visOff = visStart - l.start;
  const minDim = Math.min(sc.w, sc.h);
  const content = (kids(el, "content")[0]?.textContent ?? el.getAttribute("text") ?? el.getAttribute("content") ?? el.getAttribute("value") ?? "").replace(/\r/g, "").trim() || "Your text";

  // ---- font
  const f = readFont(el.getAttribute("font") || el.getAttribute("fontName") || el.getAttribute("typeface"));
  let font = f.family; let fontNote: string | undefined;
  if (!installed(font)) { font = FONT_MAP.find(([re]) => re.test(f.original))?.[1] || "Helvetica Neue"; fontNote = `${f.original} → ${font}`; }

  // ---- motion: the sharp copy's curves, with the group fades multiplied in, timed from the visible start
  const conv = convertLayer(l, sc);
  const op = mulCurves(scalarKeys(l.opacity, layerDur, 0, (v) => clamp(v > 1.01 ? v / 100 : v, 0, 1)), null, 0);
  let opacity = op; let scaleK = scalarKeys(l.scale, layerDur);
  for (const g of node.parents) {
    const gd = Math.max(1e-3, g.end - g.start); const dt = g.start - l.start;
    opacity = mulCurves(opacity, scalarKeys(g.opacity, gd, 0, (v) => clamp(v > 1.01 ? v / 100 : v, 0, 1)), dt);
    scaleK = mulCurves(scaleK, scalarKeys(g.scale, gd), dt);
  }
  const tracks: MotionTracks = { ...conv.tracks }; delete tracks.blur;
  if (animated(opacity)) tracks.opacity = opacity!; else delete tracks.opacity;
  if (animated(scaleK)) tracks.scale = scaleK!; else delete tracks.scale;
  // letter spacing that changes over time (the "tracking out" look)
  let spacing: number | null = null;
  for (const n of stack) for (const ef of n.l.effects) if (/textspacing/i.test(ef.name)) {
    const ls = ef.props.get("letterspacing") || ef.props.get("letterSpacing"); const lh = ef.props.get("linespacing");
    const k = scalarKeys(ls || null, Math.max(1e-3, n.l.end - n.l.start));
    if (n === sharp && animated(k)) tracks.tracking = k; if (spacing == null && k?.length) spacing = k[0].v;
    if (lh) { const v = staticVal(lh); if (v) (conv as any).lineH = v; }
  }
  const shifted = shift(tracks, -visOff);
  const fake: AmLayer = { ...l, start: visStart, end: visEnd };
  const fakeConv: Converted = { ...conv, tracks: shifted };
  const mot = buildMotion(fakeConv, fake, sc);
  const r = keyRange(shifted); const restAt = mot ? (mot.anchor === "out" ? r![0] : r![1]) : 0;
  if (mot && mot.tracks.tracking) { const rest = sampleKeys(shifted.tracking!, restAt); spacing = rest; }

  // ---- size and place (resting pose, including the groups' scale and position)
  const rx = scalarKeys(l.loc, layerDur, 0), ry = scalarKeys(l.loc, layerDur, 1);
  let x = rx?.length ? sampleKeys(rx, restAt + visOff) : sc.w / 2, y = ry?.length ? sampleKeys(ry, restAt + visOff) : sc.h / 2;
  for (const g of node.parents) { const gx = scalarKeys(g.loc, 1, 0), gy = scalarKeys(g.loc, 1, 1); if (gx?.length) x += gx[0].v - sc.w / 2; if (gy?.length) y += gy[0].v - sc.h / 2; }
  const sk = scalarKeys(l.scale, layerDur, 0), sk2 = scalarKeys(l.scale, layerDur, 1);
  let restScale = sk?.length ? (Math.abs(sampleKeys(sk, restAt + visOff)) + Math.abs(sk2?.length ? sampleKeys(sk2, restAt + visOff) : sampleKeys(sk, restAt + visOff))) / 2 : 1;
  if (restScale > 10) restScale /= 100;
  for (const g of node.parents) { const gs = scalarKeys(g.scale, 1, 0); if (gs?.length && gs.length === 1) restScale *= Math.abs(gs[0].v) || 1; }
  const sz = attrNum(el, ["size", "fontSize", "textSize"]) ?? 18;
  // Alight Motion text size is relative to the frame (≈ 1/200 of its short side per unit);
  // large values (over 40) only come from files that store plain pixels, so read those as pixels
  const px = (sz > 40 ? sz : sz * (minDim / 200)) * (restScale || 1);

  // ---- colour, outline, glow, shadow
  const grad = kids(el, "gradient")[0];
  let color = colorFrom(el, ["fillColor", "color", "textColor"]) ?? { hex: "#ffffff", a: 1 };
  let gradEnd: string | null = null;
  if (grad && grad.getAttribute("enabled") !== "false") { const a = argb(grad.getAttribute("startColor")), b = argb(grad.getAttribute("endColor")); if (a && b) { color = { hex: a.hex, a: 1 }; gradEnd = b.hex; } }
  const alignRaw = (el.getAttribute("align") || el.getAttribute("alignment") || "center").toLowerCase();
  const align: TextStyle["align"] = /left|^0$|start/.test(alignRaw) ? "left" : /right|^2$|end/.test(alignRaw) ? "right" : "center";
  const style: TextStyle = {
    ...structuredClone(TEXT_PRESETS[0].style), font, weight: f.weight, italic: f.italic, uppercase: false, accentWords: [],
    size: clamp(Math.round((px * 1080) / minDim), 12, 400), color: cssColor(color), align,
    letterSpacing: clamp(spacing ?? 0.02, -0.1, 1.2), lineHeight: clamp((conv as any).lineH ? 1.15 * (conv as any).lineH : 1.15, 0.7, 3),
    glow: 0, glowColor: color.hex, stroke: 0, strokeColor: "#000000", shadow: 0, box: false, x: clamp(x / sc.w, 0, 1), y: clamp(y / sc.h, 0, 1),
  };
  if (gradEnd && gradEnd !== color.hex) { style.gradient = true; style.gradColor = gradEnd; style.gradAngle = 90; }
  let glow = 0; let glowColor: string | null = null; const unsupported: string[] = [];
  for (const n of stack) {
    const e2 = n.l.el; const isSharp = n === sharp;
    const blur = n.l.effects.find((e) => /gaussianblur|^blur|fastblur|boxblur/i.test(e.name));
    if (blur && !isSharp) { // a blurred copy under the sharp one is a glow in its colour
      const c = colorFrom(e2, ["fillColor"]); glow = Math.max(glow, 0.55 + clamp(staticVal(pickProp(blur, /strength|amount/i)) ?? 0.2, 0, 1)); if (c && c.a > 0.05) glowColor ||= c.hex;
    } else if (blur && isSharp) glow = Math.max(glow, 0.4);
    const sh = kids(e2, "shadow")[0];
    if (sh && sh.getAttribute("enabled") !== "false") {
      const size = attrNum(sh, ["size"]) ?? 0; const off = list(kids(sh, "offset")[0]?.getAttribute("value")); const c = colorFrom(sh, ["color"]);
      if (size > 0 && Math.hypot(off[0] || 0, off[1] || 0) < 2) { glow = Math.max(glow, clamp(size / 8, 0.3, 1.5)); if (c && isSharp) glowColor = c.hex; else if (c) glowColor ||= c.hex; }
      else if (size > 0 || off.some((v) => Math.abs(v) > 1)) style.shadow = Math.max(style.shadow, 0.6);
    }
    const ps = kids(e2, "path-stroke")[0] || kids(e2, "stroke")[0];
    if (ps && ps.getAttribute("enabled") !== "false") { const w = attrNum(ps, ["size", "width"]) ?? 2; const c = colorFrom(ps, ["color"]); if (w > 0) { style.stroke = Math.max(style.stroke, clamp(w * (restScale || 1) * 1.8, 1, 30)); if (c) style.strokeColor = c.hex; } }
    for (const ef of n.l.effects) {
      if (GLOWS.test(ef.name)) { const v = staticVal(pickProp(ef, /^strength$|amount|intensity/i)) ?? 0.5; glow = Math.max(glow, clamp(v * 1.1, 0, 1.5)); continue; }
      if (/dropshadow|shadow/i.test(ef.name)) { style.shadow = Math.max(style.shadow, 0.5); continue; }
      if (/stroke|outline|border/i.test(ef.name)) { const w = staticVal(pickProp(ef, /width|size|thick/i)); style.stroke = Math.max(style.stroke, clamp(w == null ? 4 : Math.abs(w) > 1 ? Math.abs(w) : Math.abs(w) * 20, 1, 30)); const c = colorOf(ef); if (c) style.strokeColor = "#" + c.map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0")).join(""); continue; }
      if (/background|box|highlight|backdrop/i.test(ef.name)) { style.box = true; continue; }
      if (!KNOWN_TEXT_FX.test(ef.name) && !RULES.some((r) => r.re.test(ef.name))) unsupported.push(prettyName(ef.name));
    }
  }
  for (const g of node.parents) for (const ef of g.effects) {
    if (GLOWS.test(ef.name)) glow = Math.max(glow, clamp((staticVal(pickProp(ef, /^strength$|amount/i)) ?? 0.3) * 0.8, 0, 1.2));
    else if (/dropshadow|shadow/i.test(ef.name)) style.shadow = Math.max(style.shadow, 0.5);
  }
  if (glow > 0.02) { style.glow = +clamp(glow, 0, 1.5).toFixed(2); style.glowColor = glowColor || (color.a > 0.05 ? color.hex : style.strokeColor); }

  // ---- letter-by-letter reveals → per-letter in/out
  const anim: TextAnim = { in: "none", out: "none", inDur: 0.35, outDur: 0.25 };
  for (const ef of l.effects) {
    if (!/texttransform|wipe|typewriter|typeon|typing/i.test(ef.name)) continue;
    const inS = revealSpan(ef.props.get("end"), layerDur, visOff), outS = revealSpan(ef.props.get("start"), layerDur, visOff);
    // texttransform reveals each letter; its own angle/scale say how the letters arrive
    const num = (k: string) => { const v = ef.props.get(k); return v ? Math.max(...(v.keys.length ? v.keys.map((q) => Math.abs(q.v[0] ?? 0)) : [Math.abs(v.value?.[0] ?? 0)])) : 0; };
    const perLetter = /texttransform/i.test(ef.name) ? (Math.abs(num("angle")) > 1 ? "letterSpin" : Math.abs(num("scale")) > 0.05 ? "letterZoom" : "letterFade") : "typewriter";
    if (inS && inS[1] > 0.05) { anim.in = /wipe/i.test(ef.name) && anim.in !== "none" ? anim.in : perLetter; anim.inDur = +clamp(inS[1], 0.15, 3).toFixed(2); }
    if (outS && outS[0] < visEnd - visStart) { anim.out = /texttransform/i.test(ef.name) ? "letterFadeOut" : "fade"; anim.outDur = +clamp(visEnd - visStart - Math.max(0, outS[0]), 0.1, 2).toFixed(2); }
    if (!inS && !outS && /typewriter|typeon|typing/i.test(ef.name)) { anim.in = "typewriter"; anim.inDur = 1; }
  }
  for (const ef of l.effects) { const ta = /flicker/i.test(ef.name) ? "flicker" : /glitch/i.test(ef.name) ? "glitch" : /wordby|perword/i.test(ef.name) ? "wordBuild" : null; if (ta) anim.in = ta as TextAnim["in"]; }

  const motions: NonNullable<TextPreset["motions"]> = [];
  const nm = titleCase(content).slice(0, 32);
  if (mot) motions.push({ name: nm, anchor: mot.anchor, duration: +mot.duration.toFixed(4), tracks: mot.tracks });
  if (conv.wiggle) motions.push({ name: `${nm} shake`, anchor: "loop", duration: 2, tracks: conv.wiggle });
  if (!motions.length && anim.in === "none") { anim.in = "fade"; anim.out = "fade"; }
  const effects = conv.effects.filter((e) => !["glow", "glitch", "flicker", "blur"].includes(e.type));
  return {
    preset: { id, name: nm, sample: content.slice(0, 120), style, anim, motions: motions.length ? motions : undefined, effects: effects.length ? effects : undefined, source: "alight" },
    unsupported, fontNote, start: visStart, duration: visEnd - visStart,
  };
}

/** Group text layers into stacks (same words, same group, overlapping in time), in time order. */
function textStacks(nodes: TextNode[]): TextNode[][] {
  const stacks: TextNode[][] = [];
  for (const n of nodes) {
    const key = (kids(n.l.el, "content")[0]?.textContent || "").trim().toLowerCase();
    const s = stacks.find((st) => st[0].group === n.group && (kids(st[0].l.el, "content")[0]?.textContent || "").trim().toLowerCase() === key && n.visStart < st[0].visEnd && st[0].visStart < n.visEnd);
    if (s) s.push(n); else stacks.push([n]);
  }
  return stacks.sort((a, b) => Math.min(...a.map((n) => n.visStart)) - Math.min(...b.map((n) => n.visStart)));
}

function finish(r: AlightImport) { r.unsupported = [...new Set(r.unsupported)]; return r; }
function swatchFor(a: Partial<Adjust>): [string, string] {
  const t = a.monoTint || [1, 1, 1]; const warm = a.temperature || 0; const e = a.exposure || 0;
  const hi = (x: number) => Math.round(clamp(x, 0, 1) * 255).toString(16).padStart(2, "0");
  const lum = clamp(0.75 + e * 0.3, 0.2, 1);
  return ["#" + hi(0.12 * t[0]) + hi(0.12 * t[1]) + hi(0.14 * t[2]), "#" + hi(lum * t[0] * (1 + warm * 0.3)) + hi(lum * t[1]) + hi(lum * t[2] * (1 - warm * 0.3))];
}

// ------------------------------------------------------------------ Cutlyn clip -> Alight Motion XML
const esc = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" } as any)[c]);
const f = (v: number) => (Math.abs(v) < 1e-6 ? "0" : +v.toFixed(4) + "");

/**
 * Bake a clip's movement (keyframes, animations, camera effects) into an Alight Motion scene with one placeholder layer,
 * so the same motion can be pasted onto a layer in Alight Motion. `sample(t)` returns the clip's look at clip-local time t.
 */
export function clipToAlightXml(c: Clip, p: Project, sample: (local: number) => { x: number; y: number; scale: number; rotation: number; opacity: number }): string {
  const W = p.width, H = p.height; const dur = Math.max(0.05, c.duration); const fps = 30; const n = Math.max(2, Math.min(900, Math.ceil(dur * fps)));
  const rows: { t: number; x: number; y: number; s: number; r: number; o: number }[] = [];
  for (let i = 0; i <= n; i++) { const t = (i / n) * dur; const v = sample(t); rows.push({ t: i / n, x: W / 2 + v.x, y: H / 2 + v.y, s: v.scale, r: v.rotation, o: v.opacity }); }
  const track = (get: (r: (typeof rows)[0]) => string, tag: string) => {
    const vals = rows.map(get); if (vals.every((v) => v === vals[0])) return `<${tag} value="${vals[0]}"/>`;
    // drop keys that sit on a straight line between neighbours
    const keep = rows.map((_, i) => i === 0 || i === rows.length - 1 || vals[i] !== vals[i - 1] || vals[i] !== vals[i + 1]);
    return `<${tag}>${rows.map((r, i) => (keep[i] ? `<kf t="${f(r.t)}" v="${vals[i]}"/>` : "")).join("")}</${tag}>`;
  };
  const ms = Math.round(dur * 1000);
  return `<?xml version="1.0" encoding="utf-8"?>
<scene title="${esc(c.label || p.name || "Cutlyn motion")}" width="${W}" height="${H}" exportWidth="${W}" exportHeight="${H}" bgcolor="#ff000000" totalTime="${ms}" fps="${p.fps || 30}">
  <shape id="1" label="${esc(c.label || "Cutlyn clip")}" startTime="0" endTime="${ms}" s=".rect">
    <transform>
      ${track((r) => `${f(r.x)},${f(r.y)},0`, "location")}
      ${track((r) => `${f(r.s)},${f(r.s)}`, "scale")}
      ${track((r) => f(r.r), "rotation")}
      ${track((r) => f(r.o), "opacity")}
    </transform>
    <fillColor value="#ffffffff"/>
    <property name="size" type="vec2" value="${W},${H}"/>
  </shape>
</scene>
`;
}
