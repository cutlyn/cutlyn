// Subject cutout: cuts the people out of a video with the "Robust Video Matting" model (MobileNetV3, ONNX),
require("./hide.cjs");
// run locally through ONNX Runtime. Produces a VP9 WebM with an alpha channel (transparent background).
// Runs inside an Electron utility process (see cutout.cjs); can also be required from plain Node for testing.
//
//   source ──ffmpeg──▶ small RGB frames ──RVM (recurrent: stable from frame to frame)──▶ matte frames
//   matte ──ffmpeg (lossless-ish H.264)──▶ matte.mp4
//   source + matte ──ffmpeg alphamerge──▶ cutout.webm (VP9, yuva420p)
const { spawn } = require("child_process");
const fs = require("fs");

const even = (n) => Math.max(2, Math.round(n / 2) * 2);

function run(ffmpeg, args, onStderr) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args); let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); onStderr?.(String(d)); });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error((err.trim().split("\n").pop() || `ffmpeg exited ${code}`)))));
  });
}

/**
 * Cut the subject out of `file` between `start` and `start + duration` (seconds of the source).
 * `fps` is the frame rate to sample at; `outW × outH` the size of the result.
 * onProgress(fraction, phase) is called as it goes.
 */
async function cutout({ file, start = 0, duration, fps, outW, outH, out, modelPath, ffmpeg, ort, onProgress = () => {} }) {
  onProgress(0, "reading");
  // the model works on a small copy (short side ~512); its matte is scaled back up for the final file
  const k = Math.min(1, 512 / Math.min(outW, outH));
  const mw = even(outW * k), mh = even(outH * k);
  const ratio = Math.min(1, 288 / Math.min(mw, mh)); // RVM's internal low-res pass
  const nFrames = Math.max(1, Math.round(duration * fps));
  const range = [...(start > 0 ? ["-ss", start.toFixed(4)] : []), "-t", duration.toFixed(4)];

  // ONNX Runtime's memory arena crashes inside Electron (its allocator clashes with Electron's), so it's turned off
  const session = await ort.InferenceSession.create(modelPath, { executionProviders: ["cpu"], graphOptimizationLevel: "all", enableCpuMemArena: false, enableMemPattern: false });
  const zero = () => new ort.Tensor("float32", new Float32Array(1), [1, 1, 1, 1]);
  let rec = [zero(), zero(), zero(), zero()];
  const dr = new ort.Tensor("float32", new Float32Array([ratio]), [1]);

  const matteFile = out + ".matte.mp4";
  const enc = spawn(ffmpeg, ["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray", "-s", `${mw}x${mh}`, "-r", String(fps), "-i", "pipe:0",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "10", "-pix_fmt", "yuv420p", matteFile]);
  let encErr = ""; enc.stderr.on("data", (d) => (encErr = (encErr + d).slice(-2000)));
  const encDone = new Promise((res, rej) => { enc.on("error", rej); enc.on("close", (c) => (c === 0 ? res() : rej(new Error("Couldn't save the cutout: " + (encErr.trim().split("\n").pop() || c))))); });
  enc.stdin.on("error", () => {});

  const dec = spawn(ffmpeg, ["-v", "error", ...range, "-i", file, "-an", "-vf", `fps=${fps},scale=${mw}:${mh}:flags=bilinear,format=rgb24`, "-f", "rawvideo", "pipe:1"]);
  let decErr = ""; dec.stderr.on("data", (d) => (decErr = (decErr + d).slice(-2000)));
  const frameBytes = mw * mh * 3, plane = mw * mh;
  const input = new Float32Array(3 * plane), gray = Buffer.alloc(plane);
  let pending = Buffer.alloc(0), done = 0;

  const processFrame = async (buf) => {
    for (let i = 0, j = 0; i < plane; i++, j += 3) { input[i] = buf[j] / 255; input[plane + i] = buf[j + 1] / 255; input[2 * plane + i] = buf[j + 2] / 255; }
    const r = await session.run({ src: new ort.Tensor("float32", input, [1, 3, mh, mw]), r1i: rec[0], r2i: rec[1], r3i: rec[2], r4i: rec[3], downsample_ratio: dr });
    rec = [r.r1o, r.r2o, r.r3o, r.r4o];
    const pha = r.pha.data;
    for (let i = 0; i < plane; i++) { const v = pha[i]; gray[i] = v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255); }
    if (!enc.stdin.write(gray)) await new Promise((res) => enc.stdin.once("drain", res));
    done++; onProgress(Math.min(0.85, (done / nFrames) * 0.85), "cutting");
  };

  // read frames one at a time (pause the decoder while the model works)
  await new Promise((resolve, reject) => {
    let busy = Promise.resolve(); let failed = null;
    dec.stdout.on("data", (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length < frameBytes) return;
      dec.stdout.pause();
      busy = busy.then(async () => {
        while (pending.length >= frameBytes && !failed) {
          const f = pending.subarray(0, frameBytes); pending = pending.subarray(frameBytes);
          await processFrame(Buffer.from(f));
        }
      }).catch((e) => { failed = e; dec.kill(); }).finally(() => { if (!failed) dec.stdout.resume(); });
    });
    dec.on("error", reject);
    dec.on("close", (code) => busy.then(() => {
      if (failed) return reject(failed);
      if (code !== 0 && !done) return reject(new Error("Couldn't read the video: " + (decErr.trim().split("\n").pop() || `ffmpeg exited ${code}`)));
      resolve();
    }));
  });
  enc.stdin.end(); await encDone;
  try { await session.release?.(); } catch {}
  if (!done) throw new Error("No frames were found in that part of the video");

  // merge the matte into the full-size picture as its alpha channel
  onProgress(0.86, "saving");
  const part = out + ".part.webm";
  await run(ffmpeg, ["-v", "error", "-y", ...range, "-i", file, "-i", matteFile, "-filter_complex",
    `[0:v]fps=${fps},scale=${outW}:${outH}:flags=bicubic,format=rgba[c];[1:v]scale=${outW}:${outH}:flags=bicubic,format=gray[m];[c][m]alphamerge,format=yuva420p[v]`,
    "-map", "[v]", "-an", "-r", String(fps), "-c:v", "libvpx-vp9", "-pix_fmt", "yuva420p", "-b:v", "0", "-crf", "28", "-deadline", "realtime", "-cpu-used", "8",
    "-row-mt", "1", "-auto-alt-ref", "0", "-g", "8", "-progress", "pipe:2", "-nostats", part],
    (s) => { const m = /out_time_us=(\d+)/.exec(s); if (m) onProgress(0.86 + 0.13 * Math.min(1, +m[1] / 1e6 / duration), "saving"); });
  try { fs.unlinkSync(matteFile); } catch {}
  fs.renameSync(part, out);
  onProgress(1, "done");
  return { out, frames: done, size: [outW, outH], model: [mw, mh] };
}

module.exports = { cutout };

if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const ort = require(data.ortPath);
      const r = await cutout({ ...data, ort, onProgress: (p, phase) => process.parentPort.postMessage({ type: "progress", p, phase }) });
      process.parentPort.postMessage({ type: "done", ...r });
    } catch (e) {
      process.parentPort.postMessage({ type: "error", message: String(e?.message || e) });
    }
    // ONNX Runtime 1.23 (Intel Macs) crashes while shutting down ("mutex lock failed"), after the work is done:
    // end that helper at once instead of a normal exit, so macOS doesn't report a crash
    if (/onnxruntime-node-x64/.test(String(data.ortPath))) setTimeout(() => process.kill(process.pid, "SIGKILL"), 50);
    else setTimeout(() => process.exit(0), 50);
  });
}
