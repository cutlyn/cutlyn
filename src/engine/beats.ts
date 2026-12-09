import type { BeatInfo } from "../types";

// Radix-2 in-place FFT (real input), returns magnitudes of first n/2 bins.
export function fftMag(re: Float32Array, im: Float32Array, out: Float32Array) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1; for (; j & bit; bit >>= 1) j ^= bit; j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        const ncr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = ncr;
      }
    }
  }
  for (let k = 0; k < out.length; k++) out[k] = Math.hypot(re[k], im[k]);
}

/**
 * Beat tracking: spectral-flux onsets -> tempo by autocorrelation (prefers 100–190 BPM, typical for edits)
 * -> phase by comb alignment -> least-squares refinement against detected kicks. Also finds downbeats & drops.
 */
export function detectBeats(buf: AudioBuffer): BeatInfo {
  const sr0 = buf.sampleRate; const dec = Math.max(1, Math.round(sr0 / 22050)); const sr = sr0 / dec;
  const len = Math.floor(buf.length / dec); const x = new Float32Array(len);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < len; i++) x[i] += d[i * dec] / buf.numberOfChannels; }

  const n = 1024, hop = 256, fps = sr / hop, frames = Math.max(1, Math.floor((len - n) / hop));
  const win = new Float32Array(n); for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const re = new Float32Array(n), im = new Float32Array(n), mag = new Float32Array(n / 2), prev = new Float32Array(n / 2);
  const flux = new Float32Array(frames), low = new Float32Array(frames), rms = new Float32Array(frames);
  const lowBins = Math.max(2, Math.round((180 / sr) * n));
  for (let f = 0; f < frames; f++) {
    let e = 0;
    for (let i = 0; i < n; i++) { const v = x[f * hop + i]; re[i] = v * win[i]; im[i] = 0; e += v * v; }
    rms[f] = Math.sqrt(e / n);
    fftMag(re, im, mag);
    let s = 0, l = 0;
    for (let k = 0; k < n / 2; k++) { const m = Math.log1p(10 * mag[k]); const d = m - prev[k]; if (d > 0) { s += d; if (k < lowBins) l += d; } prev[k] = m; }
    flux[f] = s; low[f] = l;
  }
  // local-mean removal
  const env = new Float32Array(frames); const W = 16;
  for (let f = 0; f < frames; f++) { let m = 0, c = 0; for (let k = Math.max(0, f - W); k < Math.min(frames, f + W); k++) { m += flux[k]; c++; } env[f] = Math.max(0, flux[f] - m / c); }

  // tempo by autocorrelation
  const lagMin = Math.floor((60 / 200) * fps), lagMax = Math.ceil((60 / 60) * fps);
  const ac = new Float32Array(lagMax + 1);
  for (let L = lagMin; L <= lagMax; L++) { let s = 0; for (let f = 0; f + L < frames; f++) s += env[f] * env[f + L]; ac[L] = s; }
  let bestL = lagMin; for (let L = lagMin; L <= lagMax; L++) if (ac[L] > ac[bestL]) bestL = L;
  let bpm = (60 * fps) / bestL;
  // prefer double-time when the half lag is also strong (hype edits cut on the fast pulse)
  const half = Math.round(bestL / 2);
  if (bpm < 100 && half >= lagMin && ac[half] > 0.35 * ac[bestL]) { bestL = half; bpm = (60 * fps) / half; }
  // parabolic refinement of lag
  const y0 = ac[bestL - 1] || 0, y1 = ac[bestL], y2 = ac[bestL + 1] || 0; const denom = y0 - 2 * y1 + y2;
  const lagF = bestL + (denom ? (0.5 * (y0 - y2)) / denom : 0);
  let period = lagF / fps;

  // phase: comb alignment on low-band (kick) onsets
  let bestOff = 0, bestScore = -1;
  const steps = Math.max(1, Math.round(lagF));
  for (let o = 0; o < steps; o++) { let s = 0; for (let f = o; f < frames; f += lagF) s += low[Math.round(f)] + 0.5 * env[Math.round(f)]; if (s > bestScore) { bestScore = s; bestOff = o; } }
  let T0 = bestOff / fps;

  // least-squares refinement against kick peaks
  const thr = percentile(low, 0.97); const peaks: number[] = [];
  for (let f = 1; f < frames - 1; f++) if (low[f] > thr && low[f] >= low[f - 1] && low[f] >= low[f + 1]) peaks.push((f + 0.5) / fps);
  for (let it = 0; it < 3; it++) {
    const ks: number[] = [], ts: number[] = [];
    for (const p of peaks) { const k = Math.round((p - T0) / period); if (Math.abs(p - (T0 + k * period)) < 0.07) { ks.push(k); ts.push(p); } }
    if (ks.length < 8) break;
    const mk = mean(ks), mt = mean(ts); let num = 0, den = 0;
    for (let i = 0; i < ks.length; i++) { num += (ks[i] - mk) * (ts[i] - mt); den += (ks[i] - mk) ** 2; }
    if (den > 0) { period = num / den; T0 = mt - period * mk; }
  }
  while (T0 - period >= 0) T0 -= period;
  while (T0 < 0) T0 += period;
  const dur = buf.duration; const beats: number[] = [];
  for (let t = T0; t < dur; t += period) beats.push(+t.toFixed(4));

  // downbeats: phase (0..3) with the most low-end energy
  const beatEnergy = beats.map((b) => { const f = Math.round(b * fps); let s = 0; for (let k = f - 2; k <= f + 2; k++) s += low[k] || 0; return s; });
  let ph = 0, phBest = -1; for (let q = 0; q < 4; q++) { let s = 0; for (let i = q; i < beats.length; i += 4) s += beatEnergy[i]; if (s > phBest) { phBest = s; ph = q; } }
  const strong = beats.filter((_, i) => i % 4 === ph);

  // drops: loudness jumps between consecutive 8-beat windows
  const beatRms = beats.map((b) => { const f0 = Math.round(b * fps), f1 = Math.round((b + period) * fps); let s = 0, c = 0; for (let f = f0; f < Math.min(frames, f1); f++) { s += rms[f]; c++; } return c ? s / c : 0; });
  const loud = percentile(Float32Array.from(beatRms), 0.6); const drops: number[] = [];
  for (let i = 8; i < beats.length - 8; i++) {
    const a = mean(beatRms.slice(i - 8, i)), b = mean(beatRms.slice(i, i + 8));
    if (b > loud && b > a * 1.9 && (!drops.length || beats[i] - drops[drops.length - 1] > period * 16)) drops.push(beats[i]);
  }
  const confidence = Math.min(1, peaks.length ? bestScore / (beats.length || 1) / (percentile(low, 0.9) + 1e-6) / 3 : 0);
  return { bpm: +(60 / period).toFixed(2), offset: T0, beats, strong, drops, confidence };
}

function percentile(a: Float32Array, q: number) { const s = Float32Array.from(a).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))] || 0; }
function mean(a: number[]) { return a.reduce((x, y) => x + y, 0) / (a.length || 1); }

/** Min/max peaks for waveform drawing: `res` buckets per second. */
export function computePeaks(buf: AudioBuffer, res = 120): Float32Array {
  const per = Math.max(1, Math.floor(buf.sampleRate / res)); const nb = Math.ceil(buf.length / per);
  const out = new Float32Array(nb * 2); const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  for (let b = 0; b < nb; b++) {
    let mn = 0, mx = 0; const s = b * per, e = Math.min(buf.length, s + per);
    for (let i = s; i < e; i += 4) { let v = 0; for (const c of chs) v += c[i]; v /= chs.length; if (v < mn) mn = v; if (v > mx) mx = v; }
    out[b * 2] = mn; out[b * 2 + 1] = mx;
  }
  return out;
}
