// Shape layers and masks, drawn with Canvas 2D and handed to the GPU as a texture.
import type { Clip, MaskData, ShapeData, ShapeKind, MaskShape, MaskProp } from "../types";
import { keyEase } from "./motion";

type Pt = [number, number];
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const backOut = (x: number) => { x = clamp01(x); const c1 = 1.7, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };

export const SHAPES: { id: ShapeKind; name: string }[] = [
  { id: "rect", name: "Rectangle" }, { id: "ellipse", name: "Circle" }, { id: "triangle", name: "Triangle" }, { id: "diamond", name: "Diamond" },
  { id: "star", name: "Star" }, { id: "heart", name: "Heart" }, { id: "hexagon", name: "Hexagon" }, { id: "ring", name: "Ring" },
  { id: "line", name: "Line" }, { id: "arrow", name: "Arrow" },
];
export const MASK_SHAPES: { id: MaskShape; name: string }[] = [
  { id: "rect", name: "Rectangle" }, { id: "ellipse", name: "Circle" }, { id: "diamond", name: "Diamond" }, { id: "star", name: "Star" },
  { id: "heart", name: "Heart" }, { id: "hexagon", name: "Hexagon" }, { id: "triangle", name: "Triangle" }, { id: "text", name: "Text (video in letters)" },
  { id: "path", name: "Pen (draw your own)" }, { id: "split", name: "Split (one side of a line)" },
];
export const MASK_REVEALS = [
  { id: "none", name: "None" }, { id: "grow", name: "Grow" }, { id: "pop", name: "Pop" }, { id: "spin", name: "Spin in" },
  { id: "wipeLeft", name: "Wipe ←" }, { id: "wipeRight", name: "Wipe →" }, { id: "wipeUp", name: "Wipe ↑" }, { id: "wipeDown", name: "Wipe ↓" },
  { id: "feather", name: "Soft fade" },
];

export const defaultShape = (type: ShapeKind = "rect"): ShapeData => ({
  type, x: 0.5, y: 0.5, w: type === "line" || type === "arrow" ? 0.7 : 0.45, h: type === "line" ? 0.02 : type === "arrow" ? 0.18 : type === "rect" ? 0.3 : 0.45, rotation: 0,
  fill: type !== "ring", color: "#ffffff", stroke: type === "ring" || type === "line" ? 6 : 0, strokeColor: "#ffffff", corner: type === "rect" ? 0.08 : 0,
  points: 5, inner: 0.45, glow: 0, glowColor: "#ffffff", drawOn: 0, drawOff: 0,
});
export const defaultMask = (shape: MaskShape = "ellipse"): MaskData => ({
  enabled: true, shape, x: 0.5, y: 0.5, w: shape === "text" ? 0.9 : 0.6, h: shape === "text" ? 0.35 : 0.6, rotation: 0, corner: 0.1, feather: 0.03, invert: false,
  text: shape === "text" ? "WOW" : undefined, font: "Impact", weight: 900,
  reveal: "none", revealDur: 0.5, hide: "none", hideDur: 0.4,
  ...(shape === "path" ? { w: 1, h: 1, smooth: true, points: [[-0.25, -0.15], [0.25, -0.15], [0.25, 0.15], [-0.25, 0.15]] as [number, number][] } : {}),
  ...(shape === "split" ? { feather: 0.01 } : {}),
  stick: true,
});

/** Outline of a shape centred on 0,0 with half-size hw × hh. Curves are sampled so every shape is a polyline. */
export function shapePoints(type: ShapeKind | MaskShape, hw: number, hh: number, corner = 0, points = 5, inner = 0.45): { pts: Pt[]; closed: boolean } {
  const pts: Pt[] = [];
  const poly = (n: number, rot = -Math.PI / 2) => { for (let i = 0; i < n; i++) { const a = rot + (i / n) * Math.PI * 2; pts.push([Math.cos(a) * hw, Math.sin(a) * hh]); } };
  switch (type) {
    case "ellipse": case "ring": for (let i = 0; i < 128; i++) { const a = (i / 128) * Math.PI * 2 - Math.PI / 2; pts.push([Math.cos(a) * hw, Math.sin(a) * hh]); } break;
    case "triangle": pts.push([0, -hh], [hw, hh], [-hw, hh]); break;
    case "diamond": pts.push([0, -hh], [hw, 0], [0, hh], [-hw, 0]); break;
    case "hexagon": poly(6, 0); break;
    case "star": { const n = Math.max(3, Math.round(points)); for (let i = 0; i < n * 2; i++) { const a = -Math.PI / 2 + (i / (n * 2)) * Math.PI * 2; const r = i % 2 ? inner : 1; pts.push([Math.cos(a) * hw * r, Math.sin(a) * hh * r]); } break; }
    case "heart": for (let i = 0; i < 128; i++) { const t = (i / 128) * Math.PI * 2; const x = 16 * Math.sin(t) ** 3, y = 13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t); pts.push([(x / 17) * hw, (-(y + 2.5) / 15.5) * hh]); } break;
    case "line": return { pts: [[-hw, 0], [hw, 0]], closed: false };
    case "arrow": { const sw = hh * 0.35, head = Math.min(hw * 0.5, hh * 1.4); pts.push([-hw, -sw], [hw - head, -sw], [hw - head, -hh], [hw, 0], [hw - head, hh], [hw - head, sw], [-hw, sw]); break; }
    default: { // rounded rectangle
      const r = Math.min(hw, hh) * clamp01(corner) * 2;
      if (r < 0.5) { pts.push([-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]); break; }
      const arc = (cx: number, cy: number, a0: number) => { for (let i = 0; i <= 10; i++) { const a = a0 + (i / 10) * (Math.PI / 2); pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
      arc(hw - r, -hh + r, -Math.PI / 2); arc(hw - r, hh - r, 0); arc(-hw + r, hh - r, Math.PI / 2); arc(-hw + r, -hh + r, Math.PI);
    }
  }
  return { pts, closed: true };
}

function tracePath(ctx: CanvasRenderingContext2D, pts: Pt[], closed: boolean, upTo = 1) {
  ctx.beginPath(); if (!pts.length) return;
  const segs: number[] = []; let total = 0; const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; const d = Math.hypot(b[0] - a[0], b[1] - a[1]); segs.push(d); total += d; }
  let left = total * clamp01(upTo);
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    if (left >= segs[i]) { ctx.lineTo(b[0], b[1]); left -= segs[i]; continue; }
    const k = segs[i] ? left / segs[i] : 0; ctx.lineTo(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k); return;
  }
  if (closed && upTo >= 1) ctx.closePath();
}

/** Draw a shape layer at clip-local time `local` into a full-frame canvas. */
export function drawShape(ctx: CanvasRenderingContext2D, c: Clip, local: number, W: number, H: number) {
  const s = c.shape!; const m = Math.min(W, H);
  const hw = (s.w * m) / 2, hh = (s.h * m) / 2; const { pts, closed } = shapePoints(s.type, hw, hh, s.corner, s.points, s.inner);
  const on = s.drawOn > 0 ? easeOut(local / s.drawOn) : 1;
  const off = s.drawOff > 0 ? easeOut((c.duration - local) / s.drawOff) : 1;
  const trace = Math.min(on, off);
  const lw = (s.stroke * m) / 400; const ring = s.type === "ring" || s.type === "line";
  ctx.save();
  // drawn at the frame centre: the compositor moves it to s.x/s.y so scale and rotation keyframes pivot on the shape
  ctx.translate(W / 2, H / 2); if (s.rotation) ctx.rotate((s.rotation * Math.PI) / 180);
  ctx.lineJoin = "round"; ctx.lineCap = "round";
  const paint = (): string | CanvasGradient => {
    if (!s.gradient) return s.color;
    const th = ((s.gradAngle ?? 0) * Math.PI) / 180; const L = Math.abs(hw * Math.cos(th)) + Math.abs(hh * Math.sin(th)) || 1;
    const g = ctx.createLinearGradient(-L * Math.cos(th), -L * Math.sin(th), L * Math.cos(th), L * Math.sin(th));
    g.addColorStop(0, s.color); g.addColorStop(1, s.gradColor || s.color); return g;
  };
  const fillA = s.drawOn > 0 && local < s.drawOn ? smooth((on - 0.55) / 0.45) : s.drawOff > 0 && c.duration - local < s.drawOff ? smooth((off - 0.55) / 0.45) : 1;
  const doFill = s.fill && !ring && fillA > 0.002;
  const doStroke = (lw > 0 || ring) && trace > 0.002;
  const layer = (glowPass: boolean) => {
    if (doFill) { tracePath(ctx, pts, closed); ctx.globalAlpha = fillA; ctx.fillStyle = glowPass ? s.glowColor : paint(); ctx.fill(); }
    if (doStroke) { tracePath(ctx, pts, closed, trace); ctx.globalAlpha = 1; ctx.lineWidth = Math.max(1, lw || 4); ctx.strokeStyle = glowPass ? s.glowColor : ring && !s.stroke ? paint() : s.fill && !ring ? s.strokeColor : (s.gradient ? paint() : s.strokeColor); ctx.stroke(); }
  };
  if (s.glow > 0) { ctx.save(); ctx.shadowColor = s.glowColor; ctx.shadowBlur = m * 0.05 * s.glow; layer(true); ctx.shadowBlur = m * 0.015 * s.glow; layer(true); ctx.restore(); }
  layer(false);
  ctx.restore();
}

/** Mask reveal/hide pose at clip-local time: scale, rotation, wipe fraction (1 = fully shown) and feather boost. */
function maskPose(k: MaskData, local: number, dur: number) {
  let sc = 1, rot = 0, wipe = 1, wipeDir = "", soft = 0;
  const apply = (kind: string, u: number) => {
    switch (kind) {
      case "grow": sc *= easeOut(u); break;
      case "pop": sc *= Math.max(0, backOut(u)); break;
      case "spin": sc *= easeOut(u); rot += (1 - easeOut(u)) * -180; break;
      case "wipeLeft": case "wipeRight": case "wipeUp": case "wipeDown": wipe = Math.min(wipe, easeOut(u)); wipeDir = kind; break;
      case "feather": soft += (1 - smooth(u)) * 0.5; sc *= 0.6 + 0.4 * easeOut(u); break;
    }
  };
  if (k.reveal !== "none" && k.revealDur > 0 && local < k.revealDur) apply(k.reveal, local / k.revealDur);
  if (k.hide !== "none" && k.hideDur > 0 && dur - local < k.hideDur) apply(k.hide, (dur - local) / k.hideDur);
  return { sc, rot, wipe, wipeDir, soft };
}

/** A clip's masks, top to bottom (older projects kept a single `mask`). */
export const clipMasks = (c: Clip): MaskData[] => c.masks ?? (c.mask ? [c.mask] : []);
export const hasMasks = (c: Clip) => clipMasks(c).some((k) => k.enabled);

/** A mask's value of a keyframeable setting at clip-local time. */
export function maskVal(k: MaskData, prop: MaskProp, local: number): number {
  const ks = k.keys?.[prop];
  if (ks?.length) { // like clip keyframes: smooth by default, or the ease (id or spec) on the key a move starts from
    if (local <= ks[0].t) return ks[0].v;
    for (let i = 0; i < ks.length - 1; i++) { const a = ks[i], b = ks[i + 1]; if (local <= b.t) { const u = Math.max(0, Math.min(1, (local - a.t) / Math.max(1e-6, b.t - a.t))); return a.v + (b.v - a.v) * keyEase(a.e)(u); } }
    return ks[ks.length - 1].v;
  }
  const v = (k as any)[prop]; return typeof v === "number" ? v : prop === "opacity" ? 1 : 0;
}

/** A smooth closed curve (Catmull-Rom) through the points. */
function smoothClosed(pts: Pt[], steps = 12): Pt[] {
  const n = pts.length; if (n < 3) return pts; const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n], p3 = pts[(i + 2) % n];
    for (let j = 0; j < steps; j++) {
      const t = j / steps, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}

/** Outline of a pen / shape mask in px around its centre (rotation not applied). */
export function maskOutline(k: MaskData, w: number, h: number, W: number, H: number): Pt[] {
  const m = Math.min(W, H);
  if (k.shape === "path") {
    const pts: Pt[] = (k.points || []).map(([x, y]) => [x * W * w, y * H * h]);
    return k.smooth ? smoothClosed(pts) : pts;
  }
  return shapePoints(k.shape, (w * m) / 2, (h * m) / 2, k.corner, 5, 0.45).pts;
}

export interface MaskCtx {
  /** the clip's own 2D move (px), scale and rotation, for masks that stick to the clip */
  pose?: { tx: number; ty: number; scale: number; rot: number };
  /** px offset of the clip's tracked point since each mask was set to follow it (null = no track) */
  track?: [number, number] | null;
}

let tmp: HTMLCanvasElement | null = null; let tctx: CanvasRenderingContext2D | null = null;

/** Paint all of a clip's masks (white = visible) into a full-frame canvas. */
export function drawMasks(ctx: CanvasRenderingContext2D, c: Clip, local: number, W: number, H: number, o: MaskCtx = {}) {
  const list = clipMasks(c).filter((k) => k.enabled);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1; ctx.filter = "none";
  if (!list.length) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); return; }
  if (list.length === 1 && (list[0].mode ?? "add") === "add" && maskVal(list[0], "opacity", local) >= 1) { paintMask(ctx, list[0], c, local, W, H, o); return; }
  if (!tmp) { tmp = document.createElement("canvas"); tctx = tmp.getContext("2d")!; }
  if (tmp.width !== W || tmp.height !== H) { tmp.width = W; tmp.height = H; }
  // a first mask that subtracts cuts a hole out of the whole picture
  if ((list[0].mode ?? "add") === "subtract") { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); }
  for (const k of list) {
    paintMask(tctx!, k, c, local, W, H, o);
    const mode = k.mode ?? "add";
    ctx.globalAlpha = clamp01(maskVal(k, "opacity", local));
    ctx.globalCompositeOperation = mode === "subtract" ? "destination-out" : mode === "intersect" && k !== list[0] ? "destination-in" : "source-over";
    ctx.drawImage(tmp, 0, 0);
  }
  ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
}

/** One mask (white = visible) into its own cleared canvas. */
function paintMask(ctx: CanvasRenderingContext2D, k: MaskData, c: Clip, local: number, W: number, H: number, o: MaskCtx) {
  const m = Math.min(W, H);
  ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, W, H); ctx.globalCompositeOperation = "source-over"; ctx.globalAlpha = 1;
  const P = maskPose(k, local, c.duration);
  const feather = (maskVal(k, "feather", local) + P.soft) * m * 0.12;
  const expand = maskVal(k, "expand", local) * m;
  const x = maskVal(k, "x", local), y = maskVal(k, "y", local), w = maskVal(k, "w", local), h = maskVal(k, "h", local), rot = maskVal(k, "rotation", local);
  // with only one mask, a single opacity is applied here
  const solo = clipMasks(c).filter((q) => q.enabled).length === 1 && (k.mode ?? "add") === "add";
  ctx.save();
  if (k.invert) { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); ctx.globalCompositeOperation = "destination-out"; }
  ctx.filter = feather > 0.4 ? `blur(${feather.toFixed(1)}px)` : "none";
  if (P.wipe < 1) { // the wipe is a moving clip edge across the frame
    ctx.beginPath();
    if (P.wipeDir === "wipeRight") ctx.rect(0, 0, W * P.wipe, H);
    else if (P.wipeDir === "wipeLeft") ctx.rect(W * (1 - P.wipe), 0, W * P.wipe, H);
    else if (P.wipeDir === "wipeDown") ctx.rect(0, 0, W, H * P.wipe);
    else ctx.rect(0, H * (1 - P.wipe), W, H * P.wipe);
    ctx.clip();
  }
  // where the mask sits: on the clip (moves with it) and/or on its tracked point
  if (k.stick && o.pose) { const q = o.pose; ctx.translate(W / 2 + q.tx, H / 2 + q.ty); ctx.rotate((q.rot * Math.PI) / 180); ctx.scale(q.scale, q.scale); ctx.translate(-W / 2, -H / 2); }
  if (k.follow && o.track) ctx.translate(o.track[0] - k.follow.ref[0] * W, o.track[1] - k.follow.ref[1] * H);
  ctx.translate(x * W, y * H); ctx.rotate(((rot + P.rot) * Math.PI) / 180); ctx.scale(P.sc, P.sc);
  ctx.fillStyle = "#fff"; ctx.strokeStyle = "#fff"; ctx.lineJoin = "round";
  if (solo) ctx.globalAlpha = clamp01(maskVal(k, "opacity", local));
  if (P.sc > 0.001) {
    const edge = (fill: () => void, stroke: () => void) => {
      fill();
      if (Math.abs(expand) > 0.3) {
        ctx.lineWidth = Math.abs(expand) * 2;
        if (expand < 0) { const g = ctx.globalCompositeOperation; ctx.globalCompositeOperation = k.invert ? "source-over" : "destination-out"; stroke(); ctx.globalCompositeOperation = g; }
        else stroke();
      }
    };
    if (k.shape === "text") {
      const txt = (k.text || "TEXT").toUpperCase(); const lines = txt.split("\n");
      let px = 100; ctx.font = `${k.weight ?? 900} ${px}px "${k.font || "Impact"}", Impact, "Arial Black", sans-serif`;
      const wMax = Math.max(...lines.map((l) => ctx.measureText(l).width)) || 1;
      px = Math.min((w * m) / wMax * 100, (h * m) / (lines.length * 0.9));
      ctx.font = `${k.weight ?? 900} ${px}px "${k.font || "Impact"}", Impact, "Arial Black", sans-serif`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const at = (i: number) => (i - (lines.length - 1) / 2) * px * 0.9;
      edge(() => lines.forEach((l, i) => ctx.fillText(l, 0, at(i))), () => lines.forEach((l, i) => ctx.strokeText(l, 0, at(i))));
    } else if (k.shape === "split") {
      // everything on one side of a line through (x, y): turn it with rotation
      const big = Math.hypot(W, H) * 3;
      edge(() => ctx.fillRect(0, -big, big, big * 2), () => { ctx.beginPath(); ctx.moveTo(0, -big); ctx.lineTo(0, big); ctx.stroke(); });
    } else {
      const pts = maskOutline(k, w, h, W, H);
      if (pts.length >= 3) edge(() => { tracePath(ctx, pts, true); ctx.fill(); }, () => { tracePath(ctx, pts, true); ctx.stroke(); });
    }
  }
  ctx.restore();
}
