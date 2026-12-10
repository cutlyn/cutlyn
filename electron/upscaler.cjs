// AI upscaling: makes a low-resolution video sharper with Real-ESRGAN (general x4v3, BSD-3; converted to ONNX by
require("./hide.cjs");
// scripts/convert-upscaler.cjs). Runs in an Electron utility process (see upscale.cjs); can also be required from Node.
//
//   source ──ffmpeg──▶ RGB frames ──model, in tiles (4× bigger)──▶ ffmpeg (resized to the target, H.264, original sound)
//
// Tiles keep memory low (each layer of the network is 64 pictures the size of its input) and have one fixed size, so
// the graphics chip (WebGPU) can run them; it falls back to the processor.
const { spawn } = require("child_process");

const MAX_TILE = 640, PAD = 10, SCALE = 4;
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Upscale `file` from `start` for `duration` seconds into `out` (.mp4), `outW × outH`, `fps` frames a second.
 * The model runs on the source at `inW × inH` (short side at most 540).
 */
async function upscale({ file, start = 0, duration, fps, inW, inH, outW, outH, out, modelPath, ffmpeg, ort, onProgress = () => {} }) {
  const nFrames = Math.max(1, Math.round(duration * fps));
  const range = [...(start > 0 ? ["-ss", start.toFixed(4)] : []), "-t", duration.toFixed(4)];
  onProgress(0, "loading");
  // as few tiles as possible, all one size, covering the frame with little waste
  const nx = Math.ceil(inW / MAX_TILE), ny = Math.ceil(inH / MAX_TILE);
  const TW = Math.ceil(inW / nx), TH = Math.ceil(inH / ny), SW = TW + 2 * PAD, SH = TH + 2 * PAD;
  let session = null, device = "cpu";
  for (const ep of [["webgpu"], ["cpu"]]) {
    try {
      session = await ort.InferenceSession.create(modelPath, { executionProviders: ep, graphOptimizationLevel: "all", enableCpuMemArena: false, enableMemPattern: false, freeDimensionOverrides: { h: SH, w: SW }, logSeverityLevel: 3 });
      // one tiny run proves the device really works
      await session.run({ input: new ort.Tensor("float32", new Float32Array(3 * SW * SH), [1, 3, SH, SW]) });
      device = ep[0]; break;
    } catch { session = null; }
  }
  if (!session) throw new Error("The upscaling model couldn't start");

  // writer: big frames in, resized to the target and encoded, with the source's sound for the same range
  const OW = inW * SCALE, OH = inH * SCALE;
  const enc = spawn(ffmpeg, ["-y", "-v", "error",
    "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", `${OW}x${OH}`, "-r", String(fps), "-i", "-",
    ...range, "-i", file,
    "-map", "0:v:0", "-map", "1:a:0?", "-vf", `scale=${outW}:${outH}:flags=lanczos,format=yuv420p`,
    "-c:v", "libx264", "-preset", "medium", "-crf", "16", "-c:a", "aac", "-b:a", "192k", "-shortest", "-movflags", "+faststart", out]);
  let encErr = ""; enc.stderr.on("data", (d) => (encErr = (encErr + d).slice(-2000)));
  const encDone = new Promise((res, rej) => { enc.on("error", rej); enc.on("close", (c) => (c === 0 ? res() : rej(new Error("Couldn't save the sharper video: " + (encErr.trim().split("\n").pop() || `ffmpeg ${c}`))))); });
  let encBroken = null; enc.stdin.on("error", (e) => { encBroken = e; });
  const write = (buf) => new Promise((res, rej) => { if (encBroken) return rej(encBroken); if (!enc.stdin.write(buf)) enc.stdin.once("drain", res); else res(); });

  // reader: source frames at the model's input size
  const dec = spawn(ffmpeg, ["-v", "error", ...range, "-i", file, "-an", "-vf", `fps=${fps},scale=${inW}:${inH}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
  let decErr = ""; dec.stderr.on("data", (d) => (decErr = (decErr + d).slice(-2000)));
  const frameBytes = inW * inH * 3;
  let pending = Buffer.alloc(0), done = 0; const t0 = Date.now();
  const tileIn = new Float32Array(3 * SW * SH), P = SW * SH, outFrame = Buffer.alloc(OW * OH * 3);

  const doFrame = async (rgb) => {
    for (let ty = 0; ty < inH; ty += TH) for (let tx = 0; tx < inW; tx += TW) {
      // the tile plus a margin (mirrored at the picture's edges), so seams don't show
      for (let y = 0; y < SH; y++) {
        let sy = ty - PAD + y; sy = sy < 0 ? -sy : sy >= inH ? 2 * inH - sy - 2 : sy; sy = Math.max(0, Math.min(inH - 1, sy));
        for (let x = 0; x < SW; x++) {
          let sx = tx - PAD + x; sx = sx < 0 ? -sx : sx >= inW ? 2 * inW - sx - 2 : sx; sx = Math.max(0, Math.min(inW - 1, sx));
          const i = (sy * inW + sx) * 3, o = y * SW + x;
          tileIn[o] = rgb[i] / 255; tileIn[P + o] = rgb[i + 1] / 255; tileIn[2 * P + o] = rgb[i + 2] / 255;
        }
      }
      const r = (await session.run({ input: new ort.Tensor("float32", tileIn, [1, 3, SH, SW]) })).output.data;
      const SO = SW * SCALE, plane = SO * SH * SCALE;
      const w = Math.min(TW, inW - tx) * SCALE, h = Math.min(TH, inH - ty) * SCALE;
      for (let y = 0; y < h; y++) {
        const src = (PAD * SCALE + y) * SO + PAD * SCALE, dst = ((ty * SCALE + y) * OW + tx * SCALE) * 3;
        for (let x = 0; x < w; x++) {
          const k = src + x, d = dst + x * 3;
          outFrame[d] = Math.max(0, Math.min(255, r[k] * 255 + 0.5)); outFrame[d + 1] = Math.max(0, Math.min(255, r[plane + k] * 255 + 0.5)); outFrame[d + 2] = Math.max(0, Math.min(255, r[2 * plane + k] * 255 + 0.5));
        }
      }
    }
    await write(outFrame);
    done++;
    const per = (Date.now() - t0) / done;
    onProgress(Math.min(0.99, done / nFrames), device, Math.round((per * Math.max(0, nFrames - done)) / 1000));
  };

  // frames are processed one at a time (reading pauses while the model works)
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
      if (!done) return reject(new Error("Couldn't read the video" + (decErr ? ": " + decErr.trim().split("\n").pop() : code ? ` (ffmpeg ${code})` : "")));
      resolve();
    }));
  });
  enc.stdin.end();
  await encDone;
  try { await session.release?.(); } catch {}
  onProgress(1, device, 0);
  return { out, device, frames: done };
}

/** The model's input size and the result's size for a source of w × h: short side at most 540 in (speed), `target` out. */
function sizes(w, h, target = 1080) {
  const k = Math.min(1, 540 / Math.min(w, h));
  const inW = even(w * k), inH = even(h * k);
  const kk = Math.min(SCALE, target / Math.min(inW, inH));
  return { inW, inH, outW: even(inW * kk), outH: even(inH * kk) };
}

module.exports = { upscale, sizes };

if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const ort = require(data.ortPath);
      const r = await upscale({ ...data, ort, onProgress: (p, phase, eta) => process.parentPort.postMessage({ type: "progress", p, phase, eta }) });
      process.parentPort.postMessage({ type: "done", ...r });
    } catch (e) { process.parentPort.postMessage({ type: "error", message: String(e?.message || e) }); }
    if (/onnxruntime-node-x64/.test(String(data.ortPath))) setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
    else setTimeout(() => process.exit(0), 50);
  });
}
