// Voice separation: splits a sound into the voice and everything else (music, effects) with the
require("./hide.cjs");
// MDX-Net "Kim Vocal 2" model from Ultimate Vocal Remover, run locally through ONNX Runtime.
// Runs inside an Electron utility process (see separate.cjs) so the editor stays responsive,
// and can also be required from plain Node for testing.
const { spawn } = require("child_process");
const fs = require("fs");

const SR = 44100, N_FFT = 7680, HOP = 1024, DIM_F = 3072, DIM_T = 256;
const CHUNK = HOP * (DIM_T - 1);   // samples per model window (≈5.9 s)
const TRIM = N_FFT / 2;            // edge samples thrown away on each side of a window
const GEN = CHUNK - 2 * TRIM;      // new samples produced per window
const COMPENSATE = 1.009;          // the model's output level correction (from UVR's model data)

// ------------------------------------------------------------------ mixed-radix FFT (n = 2^a·3^b·5^c)
function makeFFT(n) {
  const fac = []; let m = n;
  for (const r of [4, 2, 3, 5]) while (m % r === 0) { fac.push(r); m /= r; }
  if (m !== 1) throw new Error("FFT size must only have factors 2, 3 and 5");
  const rem = fac.map((_, i) => fac.slice(i + 1).reduce((a, b) => a * b, 1));
  const twR = new Float64Array(n), twI = new Float64Array(n);
  for (let k = 0; k < n; k++) { twR[k] = Math.cos(-2 * Math.PI * k / n); twI[k] = Math.sin(-2 * Math.PI * k / n); }
  const sR = new Float64Array(8), sI = new Float64Array(8);
  function work(oR, oI, oOff, iR, iI, iOff, fstride, stage) {
    const p = fac[stage], len = rem[stage];
    if (len === 1) for (let j = 0; j < p; j++) { oR[oOff + j] = iR[iOff + j * fstride]; oI[oOff + j] = iI[iOff + j * fstride]; }
    else for (let q = 0; q < p; q++) work(oR, oI, oOff + q * len, iR, iI, iOff + q * fstride, fstride * p, stage + 1);
    for (let u = 0; u < len; u++) {
      for (let q = 0, k = u; q < p; q++, k += len) { sR[q] = oR[oOff + k]; sI[q] = oI[oOff + k]; }
      for (let q1 = 0, k = u; q1 < p; q1++, k += len) {
        let accR = sR[0], accI = sI[0], tw = 0; const step = fstride * k;
        for (let q = 1; q < p; q++) {
          tw += step; if (tw >= n) tw -= n;
          accR += sR[q] * twR[tw] - sI[q] * twI[tw];
          accI += sR[q] * twI[tw] + sI[q] * twR[tw];
        }
        oR[oOff + k] = accR; oI[oOff + k] = accI;
      }
    }
  }
  /** Forward DFT of (inR, inI) into (outR, outI); the arrays must not overlap. */
  return (inR, inI, outR, outI) => work(outR, outI, 0, inR, inI, 0, 1, 0);
}

const fft = makeFFT(N_FFT);
const WIN = new Float64Array(N_FFT).map((_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N_FFT)); // periodic Hann
const zR = new Float64Array(N_FFT), zI = new Float64Array(N_FFT), fR = new Float64Array(N_FFT), fI = new Float64Array(N_FFT);

/** Spectrogram of one window (both channels at once, packed as L + iR) in the model's layout [4, DIM_F, DIM_T]. */
function stft(L, R, off, out) {
  for (let t = 0; t < DIM_T; t++) {
    for (let i = 0; i < N_FFT; i++) {
      let idx = t * HOP + i - TRIM; // centered frames with reflect padding at the window's edges
      if (idx < 0) idx = -idx; else if (idx >= CHUNK) idx = 2 * (CHUNK - 1) - idx;
      zR[i] = L[off + idx] * WIN[i]; zI[i] = R[off + idx] * WIN[i];
    }
    fft(zR, zI, fR, fI);
    for (let k = 0; k < DIM_F; k++) {
      const nk = k === 0 ? 0 : N_FFT - k;
      const o = k * DIM_T + t, plane = DIM_F * DIM_T;
      out[o] = (fR[k] + fR[nk]) / 2;               // left, real
      out[plane + o] = (fI[k] - fI[nk]) / 2;       // left, imaginary
      out[2 * plane + o] = (fI[k] + fI[nk]) / 2;   // right, real
      out[3 * plane + o] = (fR[nk] - fR[k]) / 2;   // right, imaginary
    }
  }
}

const olaL = new Float64Array(N_FFT + HOP * (DIM_T - 1)), olaR = new Float64Array(olaL.length), env = new Float64Array(olaL.length);
for (let t = 0; t < DIM_T; t++) for (let i = 0; i < N_FFT; i++) env[t * HOP + i] += WIN[i] * WIN[i];

/** Inverse of stft(): overlap-adds one window and writes its middle GEN samples to (vL, vR) at `at`. */
function istft(spec, vL, vR, at, limit) {
  olaL.fill(0); olaR.fill(0);
  const plane = DIM_F * DIM_T;
  for (let t = 0; t < DIM_T; t++) {
    zR.fill(0); zI.fill(0);
    for (let k = 0; k < DIM_F; k++) {
      const o = k * DIM_T + t;
      const lr = spec[o], li = k ? spec[plane + o] : 0, rr = spec[2 * plane + o], ri = k ? spec[3 * plane + o] : 0;
      // Z = L + iR, conjugated for an inverse transform through the forward FFT
      zR[k] = lr - ri; zI[k] = -(li + rr);
      if (k) { const nk = N_FFT - k; zR[nk] = lr + ri; zI[nk] = -(rr - li); }
    }
    fft(zR, zI, fR, fI);
    const base = t * HOP;
    for (let i = 0; i < N_FFT; i++) { olaL[base + i] += (fR[i] / N_FFT) * WIN[i]; olaR[base + i] -= (fI[i] / N_FFT) * WIN[i]; }
  }
  for (let j = 0; j < GEN; j++) {
    const dst = at + j; if (dst >= limit) break;
    const src = j + 2 * TRIM; // skip the centering pad and the trimmed edge
    vL[dst] = olaL[src] / env[src]; vR[dst] = olaR[src] / env[src];
  }
}

// ------------------------------------------------------------------ audio in / out through ffmpeg
function decode(ffmpeg, file, start, duration) {
  const range = [...(start > 0 ? ["-ss", String(start)] : []), ...(duration > 0 ? ["-t", String(duration)] : [])];
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ["-v", "error", ...range, "-i", file, "-vn", "-ac", "2", "-ar", String(SR), "-f", "f32le", "pipe:1"]);
    const parts = []; let err = "";
    p.stdout.on("data", (d) => parts.push(d)); p.stderr.on("data", (d) => (err += d));
    p.on("error", reject);
    p.on("close", (code) => {
      if (code !== 0) return reject(new Error("Couldn't read the sound: " + (err.trim().split("\n").pop() || `ffmpeg exited ${code}`)));
      const buf = Buffer.concat(parts);
      resolve(new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + (buf.length & ~3))));
    });
  });
}

function encode(ffmpeg, file, L, R, gain, sub) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ["-v", "error", "-y", "-f", "f32le", "-ar", String(SR), "-ac", "2", "-i", "pipe:0", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", file]);
    let err = ""; p.stderr.on("data", (d) => (err += d)); p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error("Couldn't save the separated sound: " + (err.trim().split("\n").pop() || code)))));
    p.stdin.on("error", () => {});
    const n = L.length, BLOCK = SR * 2; let i = 0;
    const pump = () => {
      while (i < n) {
        const m = Math.min(BLOCK, n - i), f = new Float32Array(m * 2);
        for (let j = 0; j < m; j++) {
          // sub = the original mix: write mix − voice (the music) instead of the voice itself
          f[2 * j] = sub ? sub[0][i + j] - L[i + j] * gain : L[i + j] * gain;
          f[2 * j + 1] = sub ? sub[1][i + j] - R[i + j] * gain : R[i + j] * gain;
        }
        i += m;
        if (!p.stdin.write(Buffer.from(f.buffer))) return p.stdin.once("drain", pump);
      }
      p.stdin.end();
    };
    pump();
  });
}

// ------------------------------------------------------------------ the whole job
/**
 * Separate `file` into a voice file and a music (everything else) file.
 * Only `duration` seconds from `start` are processed when given (0 = the whole file).
 * onProgress(fraction 0..1, phase) is called as it goes.
 */
async function separate({ file, start = 0, duration = 0, voiceOut, musicOut, modelPath, ffmpeg, ort, onProgress = () => {} }) {
  onProgress(0, "reading");
  const pcm = await decode(ffmpeg, file, start, duration);
  const n = pcm.length / 2;
  if (n < SR * 0.2) throw new Error("This sound is too short to separate");
  const pad = GEN - (n % GEN), total = TRIM + n + pad + TRIM;
  const L = new Float32Array(total), R = new Float32Array(total), mix = [new Float32Array(n), new Float32Array(n)];
  for (let i = 0; i < n; i++) { L[TRIM + i] = mix[0][i] = pcm[2 * i]; R[TRIM + i] = mix[1][i] = pcm[2 * i + 1]; }

  // ONNX Runtime's memory arena crashes inside Electron (its allocator clashes with Electron's), so it's turned off
  const session = await ort.InferenceSession.create(modelPath, { executionProviders: ["cpu"], graphOptimizationLevel: "all", enableCpuMemArena: false, enableMemPattern: false });
  const vL = new Float32Array(n), vR = new Float32Array(n);
  const starts = []; for (let i = 0; i < n + pad; i += GEN) starts.push(i);
  const bufs = [new Float32Array(4 * DIM_F * DIM_T), new Float32Array(4 * DIM_F * DIM_T)];
  stft(L, R, starts[0], bufs[0]);
  for (let c = 0; c < starts.length; c++) {
    const running = session.run({ input: new ort.Tensor("float32", bufs[c % 2], [1, 4, DIM_F, DIM_T]) });
    if (c + 1 < starts.length) stft(L, R, starts[c + 1], bufs[(c + 1) % 2]); // prepare the next window while the model works
    const out = await running;
    istft(out[session.outputNames[0]].data, vL, vR, starts[c], n);
    onProgress((c + 1) / starts.length * 0.95, "separating");
  }
  try { await session.release?.(); } catch {}

  onProgress(0.96, "saving");
  await encode(ffmpeg, voiceOut + ".part.m4a", vL, vR, COMPENSATE, null);
  await encode(ffmpeg, musicOut + ".part.m4a", vL, vR, COMPENSATE, mix);
  fs.renameSync(voiceOut + ".part.m4a", voiceOut); fs.renameSync(musicOut + ".part.m4a", musicOut);
  onProgress(1, "done");
  return { voice: voiceOut, music: musicOut, seconds: n / SR };
}

module.exports = { separate, makeFFT, stft, istft, constants: { SR, N_FFT, HOP, DIM_F, DIM_T, CHUNK, TRIM, GEN } };

// When started as an Electron utility process: one job per process, reported back over parentPort.
if (process.parentPort) {
  process.parentPort.once("message", async ({ data }) => {
    try {
      const ort = require(data.ortPath);
      const r = await separate({ ...data, ort, onProgress: (p, phase) => process.parentPort.postMessage({ type: "progress", p, phase }) });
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
