import { fontFamilies } from "../platform";
import type { Clip, TextStyle } from "../types";

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { x = clamp01(x); return x * x * (3 - 2 * x); };
const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
const backOut = (x: number) => { x = clamp01(x); const c1 = 1.9, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };
const easeIn = (x: number) => Math.pow(clamp01(x), 2.2);
const bounceOut = (u: number) => { u = clamp01(u); const n = 7.5625, d = 2.75; if (u < 1 / d) return n * u * u; if (u < 2 / d) return n * (u -= 1.5 / d) * u + 0.75; if (u < 2.5 / d) return n * (u -= 2.25 / d) * u + 0.9375; return n * (u -= 2.625 / d) * u + 0.984375; };
const hash = (a: number, b = 0) => { const s = Math.sin(a * 91.7 + b * 47.3) * 43758.5453; return s - Math.floor(s); };

interface Word { text: string; idx: number; x: number; w: number; line: number; char0: number; }

export function fontString(s: TextStyle, px: number) {
  return `${s.italic ? "italic " : ""}${s.weight} ${px}px ${fontFamilies(s.font)}, "Helvetica Neue", Arial, sans-serif`;
}

/** Stable layout: words keep their final positions no matter which animation frame we're on. */
export function layoutText(ctx: CanvasRenderingContext2D, content: string, s: TextStyle, W: number) {
  const px = (s.size * W) / 1080;
  ctx.font = fontString(s, px);
  (ctx as any).letterSpacing = `${s.letterSpacing * px}px`;
  const txt = s.uppercase ? content.toUpperCase() : content;
  const maxW = W * 0.86; const space = ctx.measureText(" ").width + s.letterSpacing * px;
  const words: Word[] = []; const lines: { w: number; words: Word[] }[] = [];
  let line: Word[] = [], lw = 0, idx = 0, chars = 0;
  const flush = () => { lines.push({ w: lw, words: line }); line = []; lw = 0; };
  for (const para of txt.split("\n")) {
    for (const t of para.split(/\s+/).filter(Boolean)) {
      const w = ctx.measureText(t).width;
      if (line.length && lw + space + w > maxW) flush();
      const word: Word = { text: t, idx: idx++, x: line.length ? lw + space : 0, w, line: lines.length, char0: chars };
      chars += t.length; line.push(word); words.push(word); lw = word.x + w;
    }
    flush();
  }
  return { px, words, lines, chars, lineH: px * s.lineHeight };
}

/** Per-word reveal times (local seconds). Uses explicit word timings when present. */
function wordStarts(n: number, clipDur: number, anim: { wordTimes?: number[]; inDur: number }): number[] {
  if (anim.wordTimes && anim.wordTimes.length >= n) return anim.wordTimes.slice(0, n);
  const span = Math.min(clipDur * 0.55, Math.max(0.12 * n, anim.inDur * 1.5));
  const step = n > 1 ? Math.min(0.45, span / (n - 1)) : 0;
  return Array.from({ length: n }, (_, i) => i * step);
}

/** True for the in/out animations that move each letter on its own. */
export const isLetterAnim = (id?: string) => !!id && (id.startsWith("letter") || id === "scramble" || id === "scrambleOut");
const SCRAMBLE = "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#$%&@*+=?";

/** Order rank of letter i (0..n-1) for the stagger. */
function letterRank(i: number, n: number, order?: string) {
  switch (order) {
    case "rtl": return n - 1 - i;
    case "center": { const m = (n - 1) / 2; return Math.abs(i - m) * 2; }
    case "edges": { const m = (n - 1) / 2; return (m - Math.abs(i - m)) * 2; }
    case "random": { // a stable shuffle: rank by hash
      const h = hash(i, n); let r = 0; for (let j = 0; j < n; j++) if (hash(j, n) < h) r++; return r;
    }
    default: return i;
  }
}

interface Pose { alpha: number; dx: number; dy: number; sc: number; scY: number; rot: number; blur: number; glyph?: string; color?: string; shine: number; }

/** Gradient across the whole text block, in block coordinates. */
function blockGradient(ctx: CanvasRenderingContext2D, s: TextStyle, x0: number, y0: number, x1: number, y1: number) {
  const th = ((s.gradAngle ?? 0) * Math.PI) / 180; const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const L = Math.abs(((x1 - x0) / 2) * Math.cos(th)) + Math.abs(((y1 - y0) / 2) * Math.sin(th)) || 1;
  return (ox: number, oy: number) => {
    const g = ctx.createLinearGradient(cx - L * Math.cos(th) - ox, cy - L * Math.sin(th) - oy, cx + L * Math.cos(th) - ox, cy + L * Math.sin(th) - oy);
    g.addColorStop(0, s.color); if (s.gradMid) g.addColorStop(0.5, s.gradMid); g.addColorStop(1, s.gradColor || s.color); return g;
  };
}

/** "main" draws the text itself; "glow" draws only the shapes that glow (in the glow colour), which the compositor
 *  blurs on the GPU at several sizes and adds back, for a smooth AE-style glow instead of a faint canvas shadow. */
export type TextPass = "main" | "glow";
/** Font size in output pixels, for sizing the glow. */
export const textPx = (s: TextStyle, W: number) => (s.size * W) / 1080;

export function drawText(ctx: CanvasRenderingContext2D, c: Clip, local: number, W: number, H: number, pass: TextPass = "main") {
  const td = c.text!; const s = td.style; const a = td.anim;
  const L = layoutText(ctx, td.content, s, W);
  if (!L.words.length) return;
  const { px, lines, lineH } = L;
  const blockH = lines.length * lineH; const cx = s.x * W; const top = s.y * H - blockH / 2;
  const lineX = (w: number) => (s.align === "left" ? cx - W * 0.43 : s.align === "right" ? cx + W * 0.43 - w : cx - w / 2);

  const letterIn = isLetterAnim(a.in), letterOut = isLetterAnim(a.out);
  const loop = a.loop && a.loop !== "none" ? a.loop : null; const amt = a.loopAmt ?? 1, spd = a.loopSpeed ?? 1;

  // whole-block in/out envelopes
  const tin = a.inDur > 0 ? local / a.inDur : 1; const tout = a.outDur > 0 ? (c.duration - local) / a.outDur : 1;
  let gA = 1, gBlur = 0, gScale = 1, gDy = 0;
  switch (a.in) {
    case "fade": gA *= smooth(tin); break;
    case "blurIn": gA *= smooth(tin); gBlur += (1 - easeOut(tin)) * px * 0.35; gScale *= 1 + (1 - easeOut(tin)) * 0.06; break;
    case "pop": gA *= smooth(tin * 2); gScale *= 0.55 + 0.45 * backOut(tin); break;
    case "slideUp": gA *= smooth(tin); gDy += (1 - easeOut(tin)) * H * 0.05; break;
    case "zoomOut": gA *= smooth(tin); gScale *= 1 + (1 - easeOut(tin)) * 0.6; gBlur += (1 - easeOut(tin)) * px * 0.2; break;
    case "flicker": if (tin < 1) gA *= hash(Math.floor(local * 24), 1) > 0.45 + 0.4 * (1 - tin) ? 1 : 0.12; break;
  }
  if (local > c.duration - a.outDur) switch (a.out) {
    case "fade": gA *= smooth(tout); break;
    case "blurOut": gA *= smooth(tout); gBlur += (1 - smooth(tout)) * px * 0.35; break;
    case "slideDown": gA *= smooth(tout); gDy += (1 - smooth(tout)) * H * 0.05; break;
    case "pop": gA *= smooth(tout); gScale *= 0.7 + 0.3 * smooth(tout); break;
  }
  if (loop === "float") gDy += Math.sin(local * Math.PI * 2 * 0.35 * spd) * px * 0.12 * amt;
  if (gA <= 0.002) return;

  const perWord = a.in === "wordBuild" || a.in === "wordPop" || a.in === "glitch";
  const starts = perWord ? wordStarts(L.words.length, c.duration, a) : [];
  const wordDur = a.in === "wordPop" ? Math.max(0.08, a.inDur) : Math.max(0.12, a.inDur);
  const typeChars = a.in === "typewriter" ? Math.floor(clamp01(tin) * L.chars + 0.0001) : Infinity;
  const perLetter = letterIn || letterOut || (!!loop && loop !== "float");

  // per-letter timing: each letter animates for `ld` seconds, starts staggered so the last one finishes at inDur
  const n = L.chars;
  const ldIn = Math.max(0.08, Math.min(0.7, a.inDur * (n > 1 ? 0.5 : 1))); const stIn = n > 1 ? Math.max(0, a.inDur - ldIn) / (n - 1) : 0;
  const ldOut = Math.max(0.08, Math.min(0.7, a.outDur * (n > 1 ? 0.5 : 1))); const stOut = n > 1 ? Math.max(0, a.outDur - ldOut) / (n - 1) : 0;
  const outStart = c.duration - a.outDur;

  const pose = (gi: number, ch: string): Pose | null => {
    const P: Pose = { alpha: 1, dx: 0, dy: 0, sc: 1, scY: 1, rot: 0, blur: 0, shine: 0 };
    const rank = letterRank(gi, n, a.order);
    if (letterIn) {
      const u = (local - rank * stIn) / ldIn; if (u <= 0) return null;
      const e = easeOut(u), k = 1 - e;
      switch (a.in) {
        case "letterPop": P.alpha = smooth(u * 3); P.sc = Math.max(0, backOut(u)); break;
        case "letterDrop": P.alpha = smooth(u * 4); P.dy = -(1 - bounceOut(u)) * px * 1.1; break;
        case "letterRise": P.alpha = smooth(u * 1.5); P.dy = k * px * 0.7; P.blur = k * px * 0.18; break;
        case "letterFade": P.alpha = smooth(u); P.blur = (1 - smooth(u)) * px * 0.25; break;
        case "letterFlip": P.alpha = smooth(u * 2); P.scY = Math.cos((1 - backOut(u)) * Math.PI * 0.5); P.dy = k * px * 0.15; break;
        case "letterSpin": P.alpha = smooth(u * 2); P.rot = -k * 180; P.sc = 0.3 + 0.7 * e; break;
        case "letterSlide": P.alpha = smooth(u * 2); P.dx = k * px * 2.2; P.blur = k * px * 0.3; P.sc = 1; break;
        case "letterZoom": P.alpha = smooth(u * 1.6); P.sc = 1 + k * 2.6; P.blur = k * px * 0.2; break;
        case "letterRandom": P.alpha = u < 1 ? (hash(Math.floor(local * 30), gi) > 0.5 ? 1 : 0.15) : 1; break;
        case "scramble": if (u < 1 && ch.trim()) P.glyph = SCRAMBLE[Math.floor(hash(Math.floor(local * 22), gi) * SCRAMBLE.length)]; P.alpha = Math.min(1, 0.5 + u); break;
      }
    }
    if (letterOut && local > outStart) {
      const v = (local - outStart - rank * stOut) / ldOut;
      if (v >= 1) return null;
      if (v > 0) {
        const e = easeIn(v);
        switch (a.out) {
          case "letterFadeOut": P.alpha *= 1 - smooth(v); P.blur += smooth(v) * px * 0.25; break;
          case "letterFall": P.alpha *= 1 - smooth(v * 0.9); P.dy += e * px * 1.6; P.rot += e * (hash(gi, 3) - 0.5) * 70; break;
          case "letterRiseOut": P.alpha *= 1 - smooth(v); P.dy -= e * px * 0.7; P.blur += e * px * 0.15; break;
          case "letterPopOut": P.sc *= 1 - smooth(v); P.alpha *= 1 - smooth(v * 0.8); break;
          case "letterScatter": { const ang = hash(gi, 7) * Math.PI * 2; P.dx += Math.cos(ang) * e * px * 2.4; P.dy += Math.sin(ang) * e * px * 2.4; P.rot += (hash(gi, 9) - 0.5) * 240 * e; P.alpha *= 1 - smooth(v); P.blur += e * px * 0.12; break; }
          case "scrambleOut": if (ch.trim()) P.glyph = SCRAMBLE[Math.floor(hash(Math.floor(local * 22), gi) * SCRAMBLE.length)]; P.alpha *= 1 - smooth(v); break;
        }
      }
    }
    if (loop) {
      const ph = local * Math.PI * 2 * spd;
      switch (loop) {
        case "wave": P.dy -= Math.sin(ph * 0.9 - gi * 0.45) * px * 0.12 * amt; break;
        case "bounce": P.dy -= Math.abs(Math.sin(ph * 0.8 - gi * 0.35)) * px * 0.2 * amt; break;
        case "jitter": { const f = Math.floor(local * 12 * spd); P.dx += (hash(f, gi) - 0.5) * px * 0.07 * amt; P.dy += (hash(f, gi + 31) - 0.5) * px * 0.07 * amt; P.rot += (hash(f, gi + 57) - 0.5) * 6 * amt; break; }
        case "pulse": P.sc *= 1 + 0.09 * amt * Math.sin(ph * 1.2 - gi * 0.3); break;
        case "swing": P.rot += Math.sin(ph * 0.8 - gi * 0.5) * 9 * amt; break;
        case "rainbow": P.color = `hsl(${(gi * 24 + local * 140 * spd) % 360}, 95%, 62%)`; break;
        case "shine": { const pos = (((local * 0.7 * spd) % 1.8) - 0.4) * n; P.shine = Math.exp(-((gi - pos) ** 2) / 3) * Math.min(1, amt); break; }
      }
    }
    return P;
  };

  ctx.save();
  ctx.translate(cx, s.y * H + gDy); ctx.scale(gScale, gScale); ctx.translate(-cx, -s.y * H);
  ctx.textBaseline = "middle"; ctx.textAlign = "left";
  ctx.font = fontString(s, px); (ctx as any).letterSpacing = `${s.letterSpacing * px}px`;

  // the whole block's extent, for gradients that run across every word
  let bx0 = Infinity, bx1 = -Infinity;
  for (const ln of lines) if (ln.words.length) { bx0 = Math.min(bx0, lineX(ln.w)); bx1 = Math.max(bx1, lineX(ln.w) + ln.w); }
  const grad = s.gradient ? blockGradient(ctx, s, bx0, top + (lineH - px) / 2, bx1, top + blockH - (lineH - px) / 2) : null;

  // boxes behind lines
  if (s.box && pass === "main") {
    ctx.globalAlpha = gA * s.boxOpacity * (letterIn ? smooth(local / Math.max(0.05, ldIn)) : 1); ctx.fillStyle = s.boxColor;
    lines.forEach((ln, i) => {
      if (!ln.words.length) return;
      const visible = perWord ? ln.words.some((w) => local >= starts[w.idx]) : true; if (!visible) return;
      const padX = px * 0.32, padY = px * 0.14; const x = lineX(ln.w) - padX, y = top + i * lineH + (lineH - px) / 2 - padY;
      roundRect(ctx, x, y, ln.w + padX * 2, px + padY * 2, px * 0.12); ctx.fill();
    });
  }

  for (const w of L.words) {
    const ln = lines[w.line]; const x = lineX(ln.w) + w.x; const y = top + w.line * lineH + lineH / 2;
    let alpha = gA, blur = gBlur, sc = 1, dy = 0, dx = 0, rgb = 0;
    if (perWord) {
      const u = (local - starts[w.idx]) / wordDur; if (u <= 0) continue;
      if (a.in === "wordBuild") { alpha *= smooth(u); blur += (1 - easeOut(u)) * px * 0.28; dy += (1 - easeOut(u)) * px * 0.18; }
      else if (a.in === "wordPop") { alpha *= smooth(u * 3); sc = 0.4 + 0.6 * backOut(u); }
      else if (a.in === "glitch") { const g = 1 - clamp01(u); alpha *= u < 1 ? (hash(Math.floor(local * 30), w.idx) > 0.3 ? 1 : 0.2) : 1; dx += (hash(Math.floor(local * 30), w.idx + 9) - 0.5) * px * 0.6 * g; rgb = g * px * 0.08; }
    }
    let text = w.text;
    if (typeChars !== Infinity) { const k = typeChars - w.char0; if (k <= 0) continue; if (k < text.length) text = text.slice(0, k); }
    if (alpha <= 0.002) continue;
    const accent = s.accentWords?.includes(w.idx);
    const fill = accent ? s.accentColor : s.color, glowC = accent ? s.accentColor : s.glowColor;

    if (!perLetter) {
      ctx.save();
      ctx.translate(x + w.w / 2 + dx, y + dy); ctx.scale(sc, sc); ctx.translate(-w.w / 2, 0);
      ctx.filter = blur > 0.3 ? `blur(${blur.toFixed(1)}px)` : "none";
      drawWord(ctx, text, s, px, alpha, fill, glowC, rgb, !accent && grad ? grad(x + dx, y + dy) : null, pass);
      ctx.restore();
      continue;
    }
    // letter by letter: each glyph posed around its own centre
    let pre = 0;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i]; const next = ctx.measureText(text.slice(0, i + 1)).width; const cw = next - pre; const lx = pre; pre = next;
      const P = pose(w.char0 + i, ch); if (!P) continue;
      const al = alpha * P.alpha; if (al <= 0.002 || P.sc <= 0.001) continue;
      const ox = x + dx + lx + cw / 2 + P.dx, oy = y + dy + P.dy;
      ctx.save();
      ctx.translate(ox, oy); if (P.rot) ctx.rotate((P.rot * Math.PI) / 180); ctx.scale(sc * P.sc, sc * P.sc * P.scY); ctx.translate(-cw / 2, 0);
      const bl = blur + P.blur; ctx.filter = bl > 0.3 ? `blur(${bl.toFixed(1)}px)` : "none";
      const lf = P.color ?? fill;
      drawWord(ctx, P.glyph ?? ch, s, px, al, lf, P.color ?? glowC, rgb, !accent && !P.color && grad ? grad(ox - cw / 2, oy) : null, pass);
      if (P.shine > 0.02 && pass === "main") { ctx.save(); ctx.globalCompositeOperation = "lighter"; ctx.globalAlpha = al * P.shine * 0.85; ctx.fillStyle = "#ffffff"; ctx.shadowColor = "#ffffff"; ctx.shadowBlur = px * 0.25; ctx.fillText(P.glyph ?? ch, 0, 0); ctx.restore(); }
      ctx.restore();
    }
  }
  ctx.restore();
}

/** "#rgb" / "#rrggbb" → [r, g, b] (0..255); null for anything else (named colours, rgba()). */
function parseHex(c: string): number[] | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c.trim()); if (!m) return null;
  const h = m[1].length === 3 ? m[1].split("").map((x) => x + x).join("") : m[1];
  return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
}
/** The colour darkened toward black by k (0..1). */
function shade(c: string, k: number) { const v = parseHex(c); if (!v) return c; return `rgb(${v.map((x) => Math.round(x * (1 - k))).join(",")})`; }
/** The colour with an alpha. */
function withAlpha(c: string, a: number) { const v = parseHex(c); return v ? `rgba(${v.join(",")},${a})` : c; }

function drawWord(ctx: CanvasRenderingContext2D, t: string, s: TextStyle, px: number, alpha: number, color: string, glowColor: string, rgb: number, paint: CanvasGradient | null = null, pass: TextPass = "main") {
  ctx.lineJoin = "round"; ctx.miterLimit = 2;
  const w1 = s.stroke > 0 ? (s.stroke * px) / 48 : 0;
  const w2 = (s.stroke2 ?? 0) > 0 ? w1 + (2 * (s.stroke2 ?? 0) * px) / 48 : 0;
  const outer = Math.max(w1, w2);
  /** the letter's full silhouette (outlines included), in one colour */
  const silhouette = (fill: string | CanvasGradient, dx = 0, dy = 0) => {
    if (outer > 0) { ctx.lineWidth = outer; ctx.strokeStyle = fill; ctx.strokeText(t, dx, dy); }
    ctx.fillStyle = fill; ctx.fillText(t, dx, dy);
  };
  if (pass === "glow") {
    // what glows: the letters (and their outline) in the glow colour; the GPU spreads it out
    if (s.glow > 0) { ctx.globalAlpha = alpha; if (w1 > 0) { ctx.lineWidth = w1; ctx.strokeStyle = glowColor; ctx.strokeText(t, 0, 0); } ctx.fillStyle = glowColor; ctx.fillText(t, 0, 0); ctx.globalAlpha = 1; }
    return;
  }
  const ex = (s.extrude ?? 0) * px, exA = ((s.extrudeAngle ?? 45) * Math.PI) / 180;
  // drop shadow of the whole letter (outlines and 3D sides included), soft and in any colour/direction
  if (s.shadow > 0) {
    const dist = (s.shadowDist ?? 0.05) * px, ang = ((s.shadowAngle ?? 90) * Math.PI) / 180;
    ctx.save(); ctx.globalAlpha = alpha;
    ctx.shadowColor = withAlpha(s.shadowColor || "#000000", Math.min(1, 0.75 * s.shadow));
    ctx.shadowBlur = px * 0.6 * (s.shadowBlur ?? 0.3);
    // draw the shape far off-canvas and throw only its shadow back into place, so the shadow never tints the letters
    const far = 100000; ctx.shadowOffsetX = Math.cos(ang) * (dist + ex * 0.5) + far; ctx.shadowOffsetY = Math.sin(ang) * (dist + ex * 0.5);
    const T0 = ctx.getTransform(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.translate(-far, 0); ctx.transform(T0.a, T0.b, T0.c, T0.d, T0.e, T0.f);
    // shadow offsets are in device pixels, so undo the scale the far shift went through
    silhouette("#000");
    if (ex > 0) silhouette("#000", Math.cos(exA) * ex, Math.sin(exA) * ex);
    ctx.restore();
  }
  // 3D extrusion: the letter's sides, stepping back along the angle, shaded darker toward the back
  if (ex > 0.5) {
    ctx.save(); ctx.globalAlpha = alpha;
    const steps = Math.min(40, Math.max(2, Math.ceil(ex / Math.max(1, px * 0.012))));
    const side = s.extrudeColor || shade(s.strokeColor && w1 > 0 ? s.strokeColor : s.color, 0.55);
    for (let i = steps; i >= 1; i--) { const k = i / steps; silhouette(shade(side, k * 0.45), Math.cos(exA) * ex * k, Math.sin(exA) * ex * k); }
    ctx.restore();
  }
  if (rgb > 0.3) {
    ctx.save(); ctx.globalAlpha = alpha * 0.8; ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = "#ff0040"; ctx.fillText(t, -rgb, 0); ctx.fillStyle = "#00e5ff"; ctx.fillText(t, rgb, 0); ctx.restore();
  }
  ctx.globalAlpha = alpha;
  if (w2 > w1) { ctx.lineWidth = w2; ctx.strokeStyle = s.stroke2Color || "#ffffff"; ctx.strokeText(t, 0, 0); }
  if (w1 > 0) { ctx.lineWidth = w1; ctx.strokeStyle = s.strokeColor; ctx.strokeText(t, 0, 0); }
  ctx.fillStyle = paint ?? color; ctx.fillText(t, 0, 0);
  ctx.globalAlpha = 1;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
