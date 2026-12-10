// Motion tracking: follows one point (a chest, a face, a car) through a video, so text and stickers can move with it.
require("./hide.cjs");
// Runs in an Electron utility process (see tracking.cjs); can also be required from plain Node for testing.
//
//   source ──ffmpeg──▶ small grey frames (long side 480) ──▶ template matching, coarse-to-fine, forwards and
//   backwards from the frame the user clicked ──▶ [time, x, y, confidence] samples (x, y = fraction of the picture)
//
// Matching: normalised cross-correlation of a square patch around the point. The search starts where the point
// was heading (constant velocity), first on a half-size copy of the frame (wide search, cheap), then refined at
// full size to a fraction of a pixel. The patch slowly adapts so turning/lighting changes don't lose the point,
// and is pulled back toward the original look when that still matches, so it doesn't drift.
const { spawn } = require("child_process");

const AW = 480;          // analysis long side
const R0 = 14;           // default patch half-size at analysis size (29×29); a box the user draws sets its own
const SEARCH = 40;       // search radius at analysis size (px per frame, on top of the predicted motion)

function half(src, w, h) {
  const w2 = w >> 1, h2 = h >> 1, out = new Float32Array(w2 * h2);
  for (let y = 0; y < h2; y++) for (let x = 0; x < w2; x++) {
    const i = (y * 2) * w + x * 2;
    out[y * w2 + x] = (src[i] + src[i + 1] + src[i + w] + src[i + w + 1]) * 0.25;
  }
  return out;
}

/** Bilinear patch (2r+1)² around (cx, cy), zero-mean, unit-norm; null if too flat to match. */
function patch(img, w, h, cx, cy, r) {
  const n = 2 * r + 1, out = new Float32Array(n * n); let s = 0, ss = 0;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    let x = cx - r + i, y = cy - r + j;
    x = Math.max(0, Math.min(w - 1.001, x)); y = Math.max(0, Math.min(h - 1.001, y));
    const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, k = y0 * w + x0;
    const v = (img[k] * (1 - fx) + img[k + 1] * fx) * (1 - fy) + (img[k + w] * (1 - fx) + img[k + w + 1] * fx) * fy;
    out[j * n + i] = v; s += v; ss += v * v;
  }
  const m = s / out.length, varr = ss / out.length - m * m;
  if (varr < 4) return null;
  const inv = 1 / Math.sqrt(varr * out.length);
  for (let i = 0; i < out.length; i++) out[i] = (out[i] - m) * inv;
  return out;
}

/** NCC of template `t` (normalised) with the image window centred on integer (cx, cy). */
function ncc(img, w, h, t, r, cx, cy) {
  const n = 2 * r + 1; let s = 0, ss = 0, st = 0;
  if (cx - r < 0 || cy - r < 0 || cx + r >= w || cy + r >= h) return -1;
  for (let j = 0; j < n; j++) {
    const row = (cy - r + j) * w + cx - r, tr = j * n;
    for (let i = 0; i < n; i++) { const v = img[row + i]; s += v; ss += v * v; st += v * t[tr + i]; }
  }
  const N = n * n, m = s / N, varr = ss - N * m * m;
  if (varr < 1e-6) return -1;
  return st / Math.sqrt(varr); // template is zero-mean, so Σ(v-m)t = Σvt
}

function bestIn(img, w, h, t, r, cx, cy, rad) {
  let best = -2, bx = cx, by = cy;
  const x0 = Math.round(cx), y0 = Math.round(cy);
  for (let dy = -rad; dy <= rad; dy++) for (let dx = -rad; dx <= rad; dx++) {
    const v = ncc(img, w, h, t, r, x0 + dx, y0 + dy);
    if (v > best) { best = v; bx = x0 + dx; by = y0 + dy; }
  }
  return { x: bx, y: by, score: best };
}

/** Sub-pixel peak from the scores around an integer best match (parabola fit in x and y). */
function refine(img, w, h, t, r, x, y) {
  const c = ncc(img, w, h, t, r, x, y);
  const l = ncc(img, w, h, t, r, x - 1, y), rr = ncc(img, w, h, t, r, x + 1, y);
  const u = ncc(img, w, h, t, r, x, y - 1), d = ncc(img, w, h, t, r, x, y + 1);
  const ox = l > -1 && rr > -1 ? (l - rr) / (2 * (l - 2 * c + rr) || 1) : 0;
  const oy = u > -1 && d > -1 ? (u - d) / (2 * (u - 2 * c + d) || 1) : 0;
  return { x: x + Math.max(-0.5, Math.min(0.5, ox)), y: y + Math.max(-0.5, Math.min(0.5, oy)), score: c };
}

/**
 * Track a point through frames[] (Float32 grey, w×h) starting at frames[k0] at (x, y) px. Returns [x, y, conf] per frame.
 * opts.r: patch half-size in px (the box the user drew; default R). opts.forwardOnly: only frames after k0
 * ("fix from here": the part before is kept from the earlier track).
 */
function trackFrames(frames, w, h, k0, x, y, opts = {}) {
  const R = Math.max(6, Math.min(40, Math.round(opts.r || R0)));
  const halves = frames.map((f) => half(f, w, h)); const w2 = w >> 1, h2 = h >> 1, r2 = Math.max(3, R >> 1);
  const out = new Array(frames.length);
  out[k0] = [x, y, 1];
  const ref = patch(frames[k0], w, h, x, y, R), ref2 = patch(halves[k0], w2, h2, x / 2, y / 2, r2);
  if (!ref || !ref2) throw new Error("That spot is too plain to follow. Pick something with detail (an edge, a logo, an eye)");
  for (const dir of opts.forwardOnly ? [1] : [1, -1]) {
    let px = x, py = y, vx = 0, vy = 0, lost = 0;
    let tpl = ref.slice(), tpl2 = ref2.slice();
    for (let k = k0 + dir; k >= 0 && k < frames.length; k += dir) {
      const ex = px + vx, ey = py + vy; // where it should be
      const c = bestIn(halves[k], w2, h2, tpl2, r2, ex / 2, ey / 2, SEARCH >> 1);
      let m = bestIn(frames[k], w, h, tpl, R, c.x * 2, c.y * 2, 2);
      m = refine(frames[k], w, h, tpl, R, m.x, m.y);
      // also try against the original look: if it matches better there, it's a re-find after a turn or blur
      const b = bestIn(frames[k], w, h, ref, R, m.x, m.y, 3); const mr = refine(frames[k], w, h, ref, R, b.x, b.y);
      if (mr.score > m.score + 0.05) m = mr;
      if (m.score < 0.4) {
        // lost (covered, blurred out, left the frame): coast on the last motion, fading out, and keep the old look
        lost++; vx *= 0.85; vy *= 0.85; px = Math.max(0, Math.min(w - 1, ex)); py = Math.max(0, Math.min(h - 1, ey));
        out[k] = [px, py, Math.max(0, m.score) * Math.pow(0.8, lost)];
        continue;
      }
      lost = 0;
      const nvx = m.x - px, nvy = m.y - py;
      vx = vx * 0.4 + nvx * 0.6; vy = vy * 0.4 + nvy * 0.6;
      px = m.x; py = m.y; out[k] = [px, py, m.score];
      // adapt the look a little each frame (only when the match is solid)
      if (m.score > 0.7) {
        const np = patch(frames[k], w, h, px, py, R), np2 = patch(halves[k], w2, h2, px / 2, py / 2, r2);
        const a = 0.12;
        if (np) for (let i = 0; i < tpl.length; i++) tpl[i] = tpl[i] * (1 - a) + np[i] * a;
        if (np2) for (let i = 0; i < tpl2.length; i++) tpl2[i] = tpl2[i] * (1 - a) + np2[i] * a;
        renorm(tpl); renorm(tpl2);
      }
    }
  }
  // gentle smoothing (removes sub-pixel jitter, keeps fast moves)
  const sm = Array.from(out, (p) => (p ? p.slice() : null));
  for (let i = 1; i < out.length - 1; i++) if (out[i - 1] && out[i] && out[i + 1]) for (const d of [0, 1]) sm[i][d] = out[i - 1][d] * 0.25 + out[i][d] * 0.5 + out[i + 1][d] * 0.25;
  sm[k0] = out[k0];
  return sm;
}
function renorm(t) {
  let s = 0; for (const v of t) s += v; const m = s / t.length; let ss = 0;
  for (let i = 0; i < t.length; i++) { t[i] -= m; ss += t[i] * t[i]; }
  const k = 1 / Math.sqrt(ss || 1); for (let i = 0; i < t.length; i++) t[i] *= k;
}

/**
 * Track the point (px, py) (fractions of the picture, y down) seen at source time `at`, over source
 * [start, start + duration] of `file`. Returns { fps, pts: [[t, x, y, conf], ...] } with t in source seconds.
 */
async function track({ file, start, duration, fps, width, height, at, px, py, bw = 0, bh = 0, forwardOnly = false, ffmpeg, onProgress = () => {} }) {
  const k = AW / Math.max(width, height);
  const w = Math.max(16, Math.round((width * k) / 2) * 2), h = Math.max(16, Math.round((height * k) / 2) * 2);
  const f = Math.max(5, Math.min(30, fps || 30));
  const n = Math.max(1, Math.round(duration * f));
  onProgress(0, "reading");
  const frames = await new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ["-v", "error", ...(start > 0 ? ["-ss", start.toFixed(4)] : []), "-t", duration.toFixed(4), "-i", file, "-an",
      "-vf", `fps=${f},scale=${w}:${h}:flags=area,format=gray`, "-f", "rawvideo", "pipe:1"]);
    const size = w * h, list = []; let buf = Buffer.alloc(0), err = "";
    p.stdout.on("data", (d) => {
      buf = buf.length ? Buffer.concat([buf, d]) : d;
      while (buf.length >= size) {
        const fr = new Float32Array(size); for (let i = 0; i < size; i++) fr[i] = buf[i];
        list.push(fr); buf = buf.subarray(size);
        if (list.length % 10 === 0) onProgress(Math.min(0.5, (list.length / n) * 0.5), "reading");
      }
    });
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    p.on("error", reject);
    p.on("close", (code) => (list.length ? resolve(list) : reject(new Error("Couldn't read the video" + (err ? ": " + err.trim().split("\n").pop() : code ? ` (ffmpeg ${code})` : "")))));
  });
  onProgress(0.5, "tracking");
  const k0 = Math.max(0, Math.min(frames.length - 1, Math.round((at - start) * f)));
  // a drawn box (fractions of the picture): match on its inner part (boxes are drawn a bit loose, and the background
  // around a moving thing changes); a plain click uses the default size
  const r = bw > 0 && bh > 0 ? (Math.min(bw * w, bh * h) * 0.8) / 2 : 0;
  const res = trackFrames(frames, w, h, k0, px * w, py * h, { r, forwardOnly });
  onProgress(1, "done");
  const pts = res.map((q, i) => [q, i]).filter(([q]) => q).map(([[x, y, c], i]) => [+(start + i / f).toFixed(4), +(x / w).toFixed(5), +(y / h).toFixed(5), +Math.max(0, c).toFixed(3)]);
  return { fps: f, pts };
}

module.exports = { track, trackFrames };

if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const r = await track({ ...data, onProgress: (p, phase) => process.parentPort.postMessage({ type: "progress", p, phase }) });
      process.parentPort.postMessage({ type: "done", ...r });
    } catch (e) { process.parentPort.postMessage({ type: "error", message: String(e?.message || e) }); }
    setTimeout(() => process.exit(0), 50);
  });
}
