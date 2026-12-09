// Transition sound effects (whooshes, impacts, risers…), synthesized in plain JS the first time they're needed and
// kept in <userData>/sfx/<kind>.wav (44.1 kHz, stereo, 16-bit). `peak` is the moment in the file that belongs on the cut.
const path = require("path");
const fs = require("fs");

const SR = 44100;
const VERSION = "3"; // bump when the sounds change so old files get rebuilt
const KINDS = ["whoosh", "whooshLong", "impact", "hit", "riser", "glitch", "swish"];

// ---------------------------------------------------------------- building blocks
function rng(seed) { // mulberry32: the same sounds on every machine
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
function noise(n, seed) { const r = rng(seed); const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = r() * 2 - 1; return o; }
/** Pinkish noise (Paul Kellet's economy filter): fuller, less hissy than white. */
function pink(n, seed) {
  const w = noise(n, seed); const o = new Float32Array(n); let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) { const x = w[i]; b0 = 0.99765 * b0 + x * 0.099046; b1 = 0.963 * b1 + x * 0.2965164; b2 = 0.57 * b2 + x * 1.0526913; o[i] = (b0 + b1 + b2 + x * 0.1848) * 0.2; }
  return o;
}
/** Zero-delay-feedback state variable filter with a cutoff (Hz) and Q that may change every sample. */
function svf(x, fc, q, mode) {
  const o = new Float32Array(x.length); let ic1 = 0, ic2 = 0;
  for (let i = 0; i < x.length; i++) {
    const f = Math.min(SR * 0.45, Math.max(10, typeof fc === "function" ? fc(i / SR) : fc));
    const Q = typeof q === "function" ? q(i / SR) : q;
    const g = Math.tan((Math.PI * f) / SR), k = 1 / Q;
    const a1 = 1 / (1 + g * (g + k)), a2 = g * a1, a3 = g * a2;
    const v3 = x[i] - ic2, v1 = a1 * ic1 + a2 * v3, v2 = ic2 + a2 * ic1 + a3 * v3;
    ic1 = 2 * v1 - ic1; ic2 = 2 * v2 - ic2;
    o[i] = mode === "lp" ? v2 : mode === "bp" ? v1 * k : mode === "hp" ? x[i] - k * v1 - v2 : v1;
  }
  return o;
}
const smooth = (x) => { x = Math.max(0, Math.min(1, x)); return x * x * (3 - 2 * x); };
/** Exponential glide from a to b as u goes 0 → 1. */
const glide = (a, b, u) => a * Math.pow(b / a, Math.max(0, Math.min(1, u)));
/** Swell into `peak` (ease-in, shape `rise`), then decay with time constant `tau`, reaching 0 at `len`. */
function swell(t, peak, len, rise = 2.2, tau = 0.08) {
  if (t <= 0 || t >= len) return 0;
  if (t < peak) return Math.pow(t / peak, rise);
  const tail = Math.exp(-(t - peak) / tau); const end = smooth((len - t) / Math.max(0.02, (len - peak) * 0.5));
  return tail * end;
}
/** Equal-power pan; p from -1 (left) to 1 (right). */
const panL = (p) => Math.cos(((p + 1) * Math.PI) / 4), panR = (p) => Math.sin(((p + 1) * Math.PI) / 4);

/** A small Schroeder reverb (4 combs + 2 allpasses per side, different lengths left and right). */
function reverb(x, decay = 0.8, damp = 0.3, extra = 1.2) {
  const n = x.length + Math.round(extra * SR);
  const side = (lens) => {
    const out = new Float32Array(n);
    for (const L of lens.combs) {
      const buf = new Float32Array(L); let idx = 0, lp = 0; const fb = Math.pow(10, (-3 * L) / (decay * SR)); // RT60 = decay
      for (let i = 0; i < n; i++) { const y = buf[idx]; lp = y * (1 - damp) + lp * damp; buf[idx] = (i < x.length ? x[i] : 0) + lp * fb; idx = (idx + 1) % L; out[i] += y / lens.combs.length; }
    }
    for (const L of lens.aps) {
      const buf = new Float32Array(L); let idx = 0;
      for (let i = 0; i < n; i++) { const b = buf[idx]; const v = out[i] + b * 0.5; buf[idx] = v; out[i] = b - v * 0.5; idx = (idx + 1) % L; }
    }
    return out;
  };
  return [side({ combs: [1557, 1617, 1491, 1422], aps: [225, 556] }), side({ combs: [1580, 1640, 1514, 1445], aps: [248, 579] })];
}

// ---------------------------------------------------------------- the sounds
/** Air rushing past: band-passed noise sweeping up into the peak and back down (doppler), panning across. */
function whooshCore({ len, peak, f0, f1, f2, q = 1.6, rise = 2.4, tau, seed, width = 0.8, bright = 0 }) {
  const n = Math.round(len * SR);
  const src = pink(n, seed), air = noise(n, seed + 7);
  const fc = (t) => (t < peak ? glide(f0, f1, smooth(t / peak) ** 1.4) : glide(f1, f2, smooth((t - peak) / (len - peak))));
  const band = svf(src, fc, (t) => q * (0.8 + 0.6 * swell(t, peak, len, 1, tau * 2)), "bp");
  const body = svf(svf(src, (t) => fc(t) * 0.5, 0.9, "bp"), 90, 0.7, "hp"); // some low-mid weight, no rumble
  const hiss = svf(air, (t) => fc(t) * 2.2, 2.5, "bp");
  // a second, slightly different band for the other ear gives width without phasing
  const band2 = svf(pink(n, seed + 3), (t) => fc(t) * 1.07, q, "bp");
  const L = new Float32Array(n), R = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / SR; const env = swell(t, peak, len, rise, tau);
    const pan = width * Math.tanh((t - peak) / (len * 0.18)); // left → right as it passes
    const a = band[i] * 1.0 + body[i] * 0.55 + hiss[i] * (0.18 + bright), b = band2[i] * 1.0 + body[i] * 0.55 + hiss[i] * (0.18 + bright);
    L[i] = env * (a * 0.8 + b * 0.2) * panL(pan) * 1.41; R[i] = env * (b * 0.8 + a * 0.2) * panR(pan) * 1.41;
  }
  return { L: svf(L, f0 * 0.4, 0.7, "hp"), R: svf(R, f0 * 0.4, 0.7, "hp"), peak, measure: true };
}

const SOUNDS = {
  whoosh: () => whooshCore({ len: 0.6, peak: 0.35, f0: 280, f1: 2400, f2: 650, tau: 0.07, seed: 11 }),
  whooshLong: () => whooshCore({ len: 1.1, peak: 0.7, f0: 150, f1: 1900, f2: 380, q: 1.3, rise: 2.8, tau: 0.13, seed: 23, width: 0.9 }),
  swish: () => whooshCore({ len: 0.3, peak: 0.15, f0: 1400, f1: 6200, f2: 2800, q: 1.8, rise: 1.8, tau: 0.035, seed: 37, width: 0.6, bright: 0.25 }),

  /** Cinematic boom: sub sine dropping 90 → 40 Hz, a noisy crack on top, and a dark room tail. */
  impact: () => {
    const pre = 0.004, len = 1.25, n = Math.round(len * SR), peak = pre;
    const sub = new Float32Array(n), dry = new Float32Array(n); let ph = 0;
    const crack = svf(noise(n, 51), (t) => glide(5000, 900, (t - pre) / 0.06), 0.8, "lp");
    for (let i = 0; i < n; i++) {
      const t = i / SR, u = t - pre; if (u < 0) continue;
      const f = 40 + 50 * Math.exp(-u / 0.12); ph += (2 * Math.PI * f) / SR;
      const att = Math.min(1, u / 0.003);
      sub[i] = Math.sin(ph) * att * Math.exp(-u / 0.42);
      const thud = Math.sin(ph * 2.6) * Math.exp(-u / 0.06);
      dry[i] = crack[i] * Math.exp(-u / 0.025) * 0.9 * att + thud * 0.45 * att;
    }
    const [wl, wr] = reverb(dry.subarray(0, Math.round(0.3 * SR)), 1.1, 0.45, len - 0.3);
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = sub[i] + dry[i] * 0.8 + (wl[i] || 0) * 0.55; R[i] = sub[i] + dry[i] * 0.8 + (wr[i] || 0) * 0.55; }
    return { L, R, peak };
  },

  /** Tight punch: short kick-like pitch drop, click and a short room. */
  hit: () => {
    const pre = 0.003, len = 0.5, n = Math.round(len * SR), peak = pre;
    const click = svf(noise(n, 61), 6500, 0.7, "lp"); const dry = new Float32Array(n); let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / SR - pre; if (u < 0) continue;
      const f = 55 + 120 * Math.exp(-u / 0.03); ph += (2 * Math.PI * f) / SR;
      const att = Math.min(1, u / 0.0015);
      dry[i] = att * (Math.sin(ph) * Math.exp(-u / 0.11) + click[i] * Math.exp(-u / 0.008) * 0.8 + Math.sin(ph * 3.1) * Math.exp(-u / 0.03) * 0.3);
    }
    const [wl, wr] = reverb(dry.subarray(0, Math.round(0.15 * SR)), 0.35, 0.35, len - 0.15);
    const L = new Float32Array(n), R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = dry[i] + (i < wl.length ? wl[i] : 0) * 0.3; R[i] = dry[i] + (i < wr.length ? wr[i] : 0) * 0.3; }
    return { L, R, peak };
  },

  /** Build-up into the cut: rising filtered noise plus a detuned saw rising in pitch, with an accelerating pulse. */
  riser: () => {
    const len = 1.5, n = Math.round(len * SR), peak = len - 0.03; // it stops dead on the cut
    const nz = svf(pink(n, 71), (t) => glide(250, 7000, t / len), 2.2, "bp");
    const nz2 = svf(pink(n, 72), (t) => glide(270, 7400, t / len), 2.2, "bp");
    const L = new Float32Array(n), R = new Float32Array(n); const ph = [0, 0, 0];
    const det = [1, 1.006, 0.994];
    for (let i = 0; i < n; i++) {
      const t = i / SR, u = t / len; const f = glide(110, 880, u ** 1.3);
      let saw = [0, 0, 0];
      for (let k = 0; k < 3; k++) { ph[k] = (ph[k] + (f * det[k]) / SR) % 1; saw[k] = 2 * ph[k] - 1; }
      const pulseRate = glide(4, 28, u); const pulse = 0.75 + 0.25 * Math.sin(2 * Math.PI * pulseRate * t);
      const env = Math.pow(u, 2.2) * pulse;
      L[i] = env * (nz[i] * 1.2 + (saw[0] + saw[1]) * 0.09);
      R[i] = env * (nz2[i] * 1.2 + (saw[0] + saw[2]) * 0.09);
    }
    // the saws are bright: soften them a little
    const l2 = svf(L, (t) => glide(1500, 12000, t / len), 0.7, "lp"), r2 = svf(R, (t) => glide(1500, 12000, t / len), 0.7, "lp");
    return { L: l2, R: r2, peak };
  },

  /** Digital stutter: gated, bit-crushed bursts of tones and noise, loudest right on the cut. */
  glitch: () => {
    const len = 0.55, n = Math.round(len * SR), peak = 0.01;
    const r = rng(81); const L = new Float32Array(n), R = new Float32Array(n);
    let t0 = 0.004; let first = true;
    while (t0 < len - 0.03) {
      const dur = first ? 0.07 : 0.015 + r() * 0.05; const gap = 0.008 + r() * 0.035;
      const amp = first ? 1 : 0.35 + 0.55 * r() * (1 - t0 / len);
      const f = 120 * Math.pow(2, r() * 5); const hold = 2 + Math.floor(r() * 14); const bits = 3 + Math.floor(r() * 4);
      const sideL = r() < 0.75, sideR = r() < 0.75 || !sideL; const mixN = r();
      const i0 = Math.round(t0 * SR), i1 = Math.min(n, Math.round((t0 + dur) * SR));
      let held = 0, ph = 0; const nr = rng(Math.floor(r() * 1e9)); const q = Math.pow(2, bits - 1);
      for (let i = i0; i < i1; i++) {
        ph = (ph + f / SR) % 1;
        if ((i - i0) % hold === 0) { const sq = ph < 0.5 ? 1 : -1; held = Math.round((sq * (1 - mixN) + (nr() * 2 - 1) * mixN) * q) / q; }
        const k = i - i0, m = i1 - i0; const g = Math.min(1, k / 40, (m - k) / 40); // tiny ramps so bursts don't click
        const v = held * amp * g * 0.8;
        if (sideL) L[i] += v; if (sideR) R[i] += v * (sideL ? 0.85 : 1);
      }
      t0 += dur + gap; first = false;
    }
    return { L, R, peak };
  },
};

// ---------------------------------------------------------------- finishing + file
function finish({ L, R, peak, measure }) {
  const n = L.length;
  for (const ch of [L, R]) { // DC blocker (~10 Hz), then a gentle fade at both ends so nothing clicks
    let x1 = 0, y1 = 0; const a = 1 - (2 * Math.PI * 10) / SR;
    for (let i = 0; i < n; i++) { const y = ch[i] - x1 + a * y1; x1 = ch[i]; y1 = y; ch[i] = y; }
  }
  const fin = Math.min(Math.round(0.002 * SR), Math.round(peak * SR * 0.5)) || 1, fout = Math.round(0.03 * SR);
  for (const ch of [L, R]) {
    for (let i = 0; i < fin; i++) ch[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fin);
    for (let i = 0; i < fout; i++) ch[n - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / fout);
  }
  let mx = 0; for (const ch of [L, R]) for (let i = 0; i < n; i++) mx = Math.max(mx, Math.abs(ch[i]));
  const g = mx > 0 ? Math.pow(10, -3 / 20) / mx : 1; // -3 dBFS peak
  for (const ch of [L, R]) for (let i = 0; i < n; i++) ch[i] *= g;
  if (measure) { // swells: the loudest 20 ms is what the ear hears as "the moment", so put that on the cut
    const w = Math.round(0.02 * SR), hop = Math.round(w / 8); let best = -1;
    for (let i = 0; i + w <= n; i += hop) { let e = 0; for (let j = i; j < i + w; j++) e += L[j] * L[j] + R[j] * R[j]; if (e > best) { best = e; peak = (i + w / 2) / SR; } }
  }
  return { L, R, peak };
}
function wav({ L, R }) {
  const n = L.length, data = n * 4; const b = Buffer.alloc(44 + data);
  b.write("RIFF", 0); b.writeUInt32LE(36 + data, 4); b.write("WAVE", 8); b.write("fmt ", 12); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(2, 22); b.writeUInt32LE(SR, 24); b.writeUInt32LE(SR * 4, 28); b.writeUInt16LE(4, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(data, 40);
  const s = (v) => Math.max(-32768, Math.min(32767, Math.round(v * 32767)));
  for (let i = 0; i < n; i++) { b.writeInt16LE(s(L[i]), 44 + i * 4); b.writeInt16LE(s(R[i]), 46 + i * 4); }
  return b;
}
/** Synthesize one sound: { L, R, peak } with peak in seconds. */
function render(kind) { if (!SOUNDS[kind]) throw new Error(`Unknown sound "${kind}"`); return finish(SOUNDS[kind]()); }

function ensureSfx(dir, kind) {
  if (!KINDS.includes(kind)) throw new Error(`Unknown sound "${kind}"`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${kind}.wav`), meta = path.join(dir, "sfx.json");
  let info = {}; try { info = JSON.parse(fs.readFileSync(meta, "utf8")); } catch {}
  if (info.version !== VERSION) info = { version: VERSION, peaks: {} };
  if (!fs.existsSync(file) || info.peaks[kind] === undefined || !fs.statSync(file).size) {
    const s = render(kind);
    fs.writeFileSync(file + ".tmp", wav(s)); fs.renameSync(file + ".tmp", file);
    info.peaks[kind] = +s.peak.toFixed(4); fs.writeFileSync(meta, JSON.stringify(info));
  }
  return { path: file, peak: info.peaks[kind] };
}

function registerSfxIpc({ ipcMain, app }) {
  const dir = () => path.join(app.getPath("userData"), "sfx");
  ipcMain.handle("sfx:get", (_e, kind) => {
    try { return ensureSfx(dir(), String(kind)); }
    catch (e) { throw new Error(/ENOSPC/.test(String(e)) ? "Your Mac is out of disk space. Free some space and try again." : String(e?.message || e)); }
  });
}

module.exports = { registerSfxIpc, render, wav, ensureSfx, KINDS, SR };
