// Shot search: OpenAI's CLIP (ViT-B/32, MIT) turns pictures and words into 512 numbers that point the same way when the
// words describe the picture. Frames of each video are turned into numbers once (cached by shots.cjs); a search turns the
// words into numbers and ranks every frame by how closely they match.
// Runs in an Electron utility process (see shots.cjs); can also be required from plain Node for testing.
require("./hide.cjs");
const { spawn } = require("child_process");
const fs = require("fs");

const SIZE = 224;
const MEAN = [0.48145466, 0.4578275, 0.40821073], STD = [0.26862954, 0.26130258, 0.27577711];
const THUMB = [96, 54]; // small pictures of each frame for the results (16:9; tall videos are letterboxed in them)

// ---------------------------------------------------------------- tokenizer (CLIP's byte-level BPE, from tokenizer.json)
function byteUnicode() {
  const bs = []; for (let i = 33; i <= 126; i++) bs.push(i); for (let i = 161; i <= 172; i++) bs.push(i); for (let i = 174; i <= 255; i++) bs.push(i);
  const cs = bs.slice(); let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n++); }
  const m = new Map(); bs.forEach((b, i) => m.set(b, String.fromCharCode(cs[i]))); return m;
}
function makeTokenizer(file) {
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  const vocab = j.model.vocab, ranks = new Map(j.model.merges.map((m, i) => [Array.isArray(m) ? m.join(" ") : m, i]));
  const b2u = byteUnicode(), cache = new Map();
  const PAT = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/gu;
  const bpe = (token) => {
    if (cache.has(token)) return cache.get(token);
    let word = [...token]; word[word.length - 1] += "</w>";
    for (;;) {
      let best = null, bi = -1;
      for (let i = 0; i < word.length - 1; i++) { const r = ranks.get(word[i] + " " + word[i + 1]); if (r !== undefined && (best === null || r < best)) { best = r; bi = i; } }
      if (bi < 0) break;
      const a = word[bi], b = word[bi + 1], out = [];
      for (let i = 0; i < word.length; i++) { if (i < word.length - 1 && word[i] === a && word[i + 1] === b) { out.push(a + b); i++; } else out.push(word[i]); }
      word = out;
    }
    cache.set(token, word); return word;
  };
  return (text) => {
    const clean = String(text).normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
    const ids = [49406];
    for (const m of clean.matchAll(PAT)) {
      const tok = [...Buffer.from(m[0], "utf8")].map((b) => b2u.get(b)).join("");
      for (const p of bpe(tok)) { const id = vocab[p]; if (id !== undefined) ids.push(id); }
      if (ids.length >= 76) break;
    }
    ids.length = Math.min(ids.length, 76); ids.push(49407);
    return ids;
  };
}

const norm = (v) => { let n = 0; for (let i = 0; i < v.length; i++) n += v[i] * v[i]; n = Math.sqrt(n) || 1; return Array.from(v, (x) => x / n); };
const OPTS = { executionProviders: ["cpu"], graphOptimizationLevel: "all", enableCpuMemArena: false, enableMemPattern: false, logSeverityLevel: 3 };

/** Words → 512 numbers (unit length). */
async function encodeText({ texts, textModel, tokenizer, ort }) {
  const tok = makeTokenizer(tokenizer), s = await ort.InferenceSession.create(textModel, OPTS), out = [];
  for (const t of texts) {
    const ids = tok(t);
    const r = await s.run({ input_ids: new ort.Tensor("int64", BigInt64Array.from(ids.map(BigInt)), [1, ids.length]) });
    out.push(norm(r.text_embeds.data).map((v) => +v.toFixed(5)));
  }
  try { await s.release?.(); } catch {}
  return out;
}

/**
 * Turn frames of `file` (from `start`, for `duration` s, one every `step` s) into numbers.
 * Returns { frames: [{ t, emb:number[512] (unit length, 4 decimals) }], thumbs: base64 RGB (THUMB per frame, in order), step }.
 */
async function scan({ file, start = 0, duration, step = 1, visionModel, ffmpeg, ort, onProgress = () => {} }) {
  const s = await ort.InferenceSession.create(visionModel, OPTS);
  const n = Math.max(1, Math.floor(duration / step));
  const range = [...(start > 0 ? ["-ss", start.toFixed(3)] : []), "-t", duration.toFixed(3)];
  // two pictures per frame from one decode: the 224 × 224 middle for CLIP, and a small letterboxed thumbnail
  const [tw, th] = THUMB;
  const dec = spawn(ffmpeg, ["-v", "error", ...range, "-i", file, "-an", "-filter_complex",
    `fps=1/${step},split[a][b];` +
    `[a]scale=${SIZE}:${SIZE}:force_original_aspect_ratio=increase:flags=bicubic,crop=${SIZE}:${SIZE}[c];` +
    `[b]scale=${tw}:${th}:force_original_aspect_ratio=decrease:flags=area,pad=${tw}:${th}:(ow-iw)/2:(oh-ih)/2,pad=${tw}:${SIZE}:0:0[d];` +
    `[c][d]hstack=inputs=2[o]`,
    "-map", "[o]", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  let decErr = ""; dec.stderr.on("data", (d) => (decErr = (decErr + d).slice(-2000)));
  const W = SIZE + tw, frameBytes = W * SIZE * 3, P = SIZE * SIZE, input = new Float32Array(3 * P);
  const frames = [], thumbs = []; let idx = 0;
  const doFrame = async (img) => {
    const t = start + idx * step; idx++;
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const i = (y * W + x) * 3, o = y * SIZE + x;
      for (let c = 0; c < 3; c++) input[c * P + o] = (img[i + c] / 255 - MEAN[c]) / STD[c];
    }
    const e = (await s.run({ pixel_values: new ort.Tensor("float32", input, [1, 3, SIZE, SIZE]) })).image_embeds.data;
    frames.push({ t: +t.toFixed(3), emb: norm(e).map((v) => +v.toFixed(4)) });
    const tb = Buffer.alloc(tw * th * 3);
    for (let y = 0; y < th; y++) img.copy(tb, y * tw * 3, (y * W + SIZE) * 3, (y * W + SIZE + tw) * 3);
    thumbs.push(tb.toString("base64"));
    onProgress(Math.min(0.99, idx / n));
  };
  let pending = Buffer.alloc(0);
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
  try { await s.release?.(); } catch {}
  onProgress(1);
  return { frames, thumbs, thumb: THUMB, step };
}

module.exports = { scan, encodeText, makeTokenizer };

if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const ort = require(data.ortPath);
      const r = data.kind === "text" ? await encodeText({ ...data, ort })
        : await scan({ ...data, ort, onProgress: (p) => process.parentPort.postMessage({ type: "progress", p }) });
      process.parentPort.postMessage({ type: "done", result: r });
    } catch (e) { process.parentPort.postMessage({ type: "error", message: String(e?.message || e) }); }
    if (/onnxruntime-node-x64/.test(String(data.ortPath))) setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
    else setTimeout(() => process.exit(0), 50);
  });
}
