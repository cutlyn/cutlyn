// Character finder: finds faces in a video and gives each one a "fingerprint" so the same person can be found again.
require("./hide.cjs");
// YuNet (MIT) finds faces and five landmarks; the face is straightened using the landmarks; SFace (Apache-2.0) turns it
// into 128 numbers. Two faces of the same person point the same way (cosine similarity above ~0.36).
// Runs in an Electron utility process (see faces.cjs); can also be required from plain Node for testing.
const { spawn } = require("child_process");

const DET = 640;           // YuNet's input size (fixed)
const FRAME = 960;         // long side of the frames read from the video (faces are cut from these)
const THUMB = 48;          // size of the face pictures shown in the finder

// where the five landmarks of a straightened 112 × 112 face go (the layout SFace was trained on)
const REF = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

/** Bilinear sample of an RGB image at (x, y). */
function sample(img, w, h, x, y, out, o) {
  x = Math.max(0, Math.min(w - 1.001, x)); y = Math.max(0, Math.min(h - 1.001, y));
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const i00 = (y0 * w + x0) * 3, i10 = i00 + 3, i01 = i00 + w * 3, i11 = i01 + 3;
  for (let c = 0; c < 3; c++) out[o + c] = (img[i00 + c] * (1 - fx) + img[i10 + c] * fx) * (1 - fy) + (img[i01 + c] * (1 - fx) + img[i11 + c] * fx) * fy;
}

/** Similarity transform (scale + rotation + shift) taking the five REF points to the face's landmarks. */
function similarity(src) {
  // least squares for [a -b tx; b a ty] mapping REF → src
  let sx = 0, sy = 0, dx = 0, dy = 0; const n = REF.length;
  for (let i = 0; i < n; i++) { sx += REF[i][0]; sy += REF[i][1]; dx += src[i][0]; dy += src[i][1]; }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let num1 = 0, num2 = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const ax = REF[i][0] - sx, ay = REF[i][1] - sy, bx = src[i][0] - dx, by = src[i][1] - dy;
    num1 += ax * bx + ay * by; num2 += ax * by - ay * bx; den += ax * ax + ay * ay;
  }
  const a = num1 / den, b = num2 / den;
  return { a, b, tx: dx - (a * sx - b * sy), ty: dy - (b * sx + a * sy) };
}

/** The straightened 112 × 112 face (RGB floats 0..255). */
function align(img, w, h, kps) {
  const { a, b, tx, ty } = similarity(kps);
  const out = new Float32Array(112 * 112 * 3);
  for (let y = 0; y < 112; y++) for (let x = 0; x < 112; x++) sample(img, w, h, a * x - b * y + tx, b * x + a * y + ty, out, (y * 112 + x) * 3);
  return out;
}

function nms(list, iou = 0.3) {
  list.sort((p, q) => q.score - p.score);
  const keep = [];
  for (const d of list) {
    let ok = true;
    for (const k of keep) {
      const x1 = Math.max(d.x, k.x), y1 = Math.max(d.y, k.y), x2 = Math.min(d.x + d.w, k.x + k.w), y2 = Math.min(d.y + d.h, k.y + k.h);
      const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
      if (inter / (d.w * d.h + k.w * k.h - inter) > iou) { ok = false; break; }
    }
    if (ok) keep.push(d);
  }
  return keep;
}

/** Read YuNet's outputs: one candidate per grid cell at strides 8, 16 and 32. */
function decode(out, minScore) {
  const found = [];
  for (const s of [8, 16, 32]) {
    const cls = out[`cls_${s}`].data, obj = out[`obj_${s}`].data, box = out[`bbox_${s}`].data, kps = out[`kps_${s}`].data;
    const cols = DET / s;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score < minScore) continue;
      const col = i % cols, row = (i / cols) | 0;
      const cx = (col + box[i * 4]) * s, cy = (row + box[i * 4 + 1]) * s, w = Math.exp(box[i * 4 + 2]) * s, h = Math.exp(box[i * 4 + 3]) * s;
      const pts = []; for (let k = 0; k < 5; k++) pts.push([(col + kps[i * 10 + 2 * k]) * s, (row + kps[i * 10 + 2 * k + 1]) * s]);
      found.push({ x: cx - w / 2, y: cy - h / 2, w, h, score, pts });
    }
  }
  return nms(found);
}

/**
 * Scan `file` from `start` for `duration` seconds, one frame every `step` seconds.
 * Returns { faces: [{ t, box:[x,y,w,h] (0..1 of the frame), score, emb:number[128], thumb (base64 RGB 48×48) }], width, height }.
 */
async function scan({ file, start = 0, duration, step = 0.5, width, height, detModel, recModel, ffmpeg, ort, minScore = 0.75, minSize = 0.04, onProgress = () => {} }) {
  const opts = { executionProviders: ["cpu"], graphOptimizationLevel: "all", enableCpuMemArena: false, enableMemPattern: false, logSeverityLevel: 3 };
  const det = await ort.InferenceSession.create(detModel, opts), rec = await ort.InferenceSession.create(recModel, opts);
  const k = Math.min(1, FRAME / Math.max(width, height));
  const fw = Math.max(2, Math.round((width * k) / 2) * 2), fh = Math.max(2, Math.round((height * k) / 2) * 2);
  const ds = DET / Math.max(fw, fh); // frame → detector input
  const nFrames = Math.max(1, Math.floor(duration / step));
  const range = [...(start > 0 ? ["-ss", start.toFixed(3)] : []), "-t", duration.toFixed(3)];
  const dec = spawn(ffmpeg, ["-v", "error", ...range, "-i", file, "-an", "-vf", `fps=1/${step},scale=${fw}:${fh}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  let decErr = ""; dec.stderr.on("data", (d) => (decErr = (decErr + d).slice(-2000)));

  const detIn = new Float32Array(3 * DET * DET), recIn = new Float32Array(3 * 112 * 112), P = DET * DET, Q = 112 * 112;
  const faces = []; let idx = 0;
  const doFrame = async (img) => {
    const t = start + idx * step; idx++;
    // detector input: the frame shrunk to fit 640 × 640, BGR 0..255, the rest left black
    detIn.fill(0);
    const dw = Math.round(fw * ds), dh = Math.round(fh * ds), px = new Float32Array(3);
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
      sample(img, fw, fh, (x + 0.5) / ds - 0.5, (y + 0.5) / ds - 0.5, px, 0);
      const o = y * DET + x; detIn[o] = px[2]; detIn[P + o] = px[1]; detIn[2 * P + o] = px[0];
    }
    const found = decode(await det.run({ input: new ort.Tensor("float32", detIn, [1, 3, DET, DET]) }), minScore);
    for (const f of found) {
      if (f.w / ds < minSize * Math.min(fw, fh)) continue; // too small to recognise
      const kps = f.pts.map(([x, y]) => [x / ds, y / ds]);
      const al = align(img, fw, fh, kps);
      for (let i = 0; i < Q; i++) { recIn[i] = al[i * 3]; recIn[Q + i] = al[i * 3 + 1]; recIn[2 * Q + i] = al[i * 3 + 2]; } // RGB, 0..255
      const e = (await rec.run({ data: new ort.Tensor("float32", recIn, [1, 3, 112, 112]) })).fc1.data;
      let n = 0; for (let i = 0; i < e.length; i++) n += e[i] * e[i]; n = Math.sqrt(n) || 1;
      // a small picture of the face (the straightened one, shrunk)
      const th = Buffer.alloc(THUMB * THUMB * 3), r = 112 / THUMB;
      for (let y = 0; y < THUMB; y++) for (let x = 0; x < THUMB; x++) for (let c = 0; c < 3; c++) {
        let s = 0, m = 0;
        for (let yy = Math.floor(y * r); yy < Math.floor((y + 1) * r); yy++) for (let xx = Math.floor(x * r); xx < Math.floor((x + 1) * r); xx++) { s += al[(yy * 112 + xx) * 3 + c]; m++; }
        th[(y * THUMB + x) * 3 + c] = Math.max(0, Math.min(255, Math.round(s / m)));
      }
      faces.push({ t: +t.toFixed(3), box: [f.x / ds / fw, f.y / ds / fh, f.w / ds / fw, f.h / ds / fh].map((v) => +v.toFixed(4)), score: +f.score.toFixed(3),
        emb: Array.from(e, (v) => +(v / n).toFixed(4)), thumb: th.toString("base64") });
    }
    onProgress(Math.min(0.99, idx / nFrames), faces.length);
  };

  const frameBytes = fw * fh * 3; let pending = Buffer.alloc(0);
  await new Promise((resolve, reject) => {
    let busy = Promise.resolve(), failed = null;
    dec.stdout.on("data", (d) => {
      pending = pending.length ? Buffer.concat([pending, d]) : d;
      while (pending.length >= frameBytes) {
        const fr = Buffer.from(pending.subarray(0, frameBytes)); pending = pending.subarray(frameBytes);
        dec.stdout.pause();
        busy = busy.then(() => (failed ? null : doFrame(fr))).catch((e) => { failed = e; dec.kill(); }).finally(() => dec.stdout.resume());
      }
    });
    dec.on("error", reject);
    dec.on("close", (code) => busy.then(() => {
      if (failed) return reject(failed);
      if (!idx) return reject(new Error("Couldn't read the video" + (decErr ? ": " + decErr.trim().split("\n").pop() : code ? ` (ffmpeg ${code})` : "")));
      resolve();
    }));
  });
  try { await det.release?.(); await rec.release?.(); } catch {}
  onProgress(1, faces.length);
  return { faces, width, height, step, thumb: THUMB };
}

module.exports = { scan };

if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const ort = require(data.ortPath);
      const r = await scan({ ...data, ort, onProgress: (p, n) => process.parentPort.postMessage({ type: "progress", p, n }) });
      process.parentPort.postMessage({ type: "done", result: r });
    } catch (e) { process.parentPort.postMessage({ type: "error", message: String(e?.message || e) }); }
    if (/onnxruntime-node-x64/.test(String(data.ortPath))) setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
    else setTimeout(() => process.exit(0), 50);
  });
}
