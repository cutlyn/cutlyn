// Audio effects on a clip (slowed + reverb, bass boost, muffled, echo, 8D…).
// One Web Audio graph is used both for playback and for export (rendered offline), so the export sounds exactly like the preview.
import type { AudioFx, Clip } from "../types";

export const FX_TAIL = 4; // seconds of reverb/echo tail kept after a clip ends

export function hasAudioFx(c: Clip) {
  const f = c.audioFx; if (!f) return false;
  return !!(f.reverb || f.bass || f.treble || f.muffle || f.echo || f.pan8d || f.phone);
}

/** A rich, smooth room sound made of decaying noise (deterministic, so preview and export match). size 0..1 = room → hall → cathedral. */
const IRS = new Map<string, AudioBuffer>();
function impulse(ctx: BaseAudioContext, size: number): AudioBuffer {
  const key = `${ctx.sampleRate}|${size.toFixed(2)}`;
  const hit = IRS.get(key); if (hit && ctx instanceof AudioContext) return hit;
  const sec = 0.6 + size * 5.4, n = Math.floor(sec * ctx.sampleRate), pre = Math.floor((0.008 + size * 0.03) * ctx.sampleRate);
  const buf = ctx.createBuffer(2, n, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch); let seed = 12345 + ch * 777; let lp = 0;
    for (let i = pre; i < n; i++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const noise = seed / 0x3fffffff - 1;
      const u = (i - pre) / (n - pre);
      const damp = 0.25 + 0.6 * u; // highs die faster than lows: warmer tail
      lp += (noise - lp) * (1 - damp);
      d[i] = lp * Math.pow(1 - u, 2.2 + (1 - size) * 2) * (i - pre < 400 ? (i - pre) / 400 : 1);
    }
  }
  let peak = 0; for (let ch = 0; ch < 2; ch++) for (const v of buf.getChannelData(ch)) peak += v * v;
  const norm = 1 / Math.sqrt(peak / 2) * 2.2; for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] *= norm; }
  if (ctx instanceof AudioContext) IRS.set(key, buf);
  return buf;
}

/**
 * Wire `input` through the clip's effects into `out`. `clipStart` is the context time the clip's local 0 is at
 * (for timed things: the 8D pan and "muffled until"). Returns the nodes made, so they can be disconnected.
 */
export function buildFx(ctx: BaseAudioContext, input: AudioNode, out: AudioNode, fx: AudioFx, clipStart: number, from: number, until: number): AudioNode[] {
  const nodes: AudioNode[] = [];
  const mk = <T extends AudioNode>(n: T) => { nodes.push(n); return n; };
  let node: AudioNode = input;
  const chain = (n: AudioNode) => { node.connect(n); node = n; };
  if (fx.phone) {
    const hp = mk(ctx.createBiquadFilter()); hp.type = "highpass"; hp.frequency.value = 420; hp.Q.value = 0.9; chain(hp);
    const lp = mk(ctx.createBiquadFilter()); lp.type = "lowpass"; lp.frequency.value = 3200; lp.Q.value = 0.9; chain(lp);
    const mid = mk(ctx.createBiquadFilter()); mid.type = "peaking"; mid.frequency.value = 1500; mid.gain.value = 5; chain(mid);
    const up = mk(ctx.createGain()); up.gain.value = 2.2; chain(up); // a phone speaker is thin, not quiet
  }
  if (fx.bass) {
    const b = mk(ctx.createBiquadFilter()); b.type = "lowshelf"; b.frequency.value = 110; b.gain.value = fx.bass; chain(b);
    if (fx.bass > 4) { const sub = mk(ctx.createBiquadFilter()); sub.type = "peaking"; sub.frequency.value = 55; sub.Q.value = 1.1; sub.gain.value = fx.bass * 0.35; chain(sub); }
  }
  if (fx.treble) { const t = mk(ctx.createBiquadFilter()); t.type = "highshelf"; t.frequency.value = 5500; t.gain.value = fx.treble; chain(t); }
  if (fx.muffle) {
    const lp = mk(ctx.createBiquadFilter()); lp.type = "lowpass"; lp.Q.value = 0.8;
    const f = 18000 * Math.pow(250 / 18000, Math.min(1, fx.muffle)); // 0 → open, 1 → through a wall
    const lift = fx.muffleUntil;
    if (lift !== undefined && lift > 0) {
      const tLift = clipStart + lift;
      lp.frequency.setValueAtTime(lift > from ? f : 20000, 0);
      if (lift > from) { lp.frequency.setValueAtTime(f, Math.max(0, tLift - 0.18)); lp.frequency.exponentialRampToValueAtTime(20000, Math.max(0.001, tLift)); }
    } else lp.frequency.value = f;
    chain(lp);
  }
  // dry/wet stage for reverb and echo
  const sum = mk(ctx.createGain());
  const dry = mk(ctx.createGain()); dry.gain.value = 1 - 0.45 * Math.max(fx.reverb?.mix ?? 0, fx.echo?.mix ?? 0); node.connect(dry); dry.connect(sum);
  if (fx.reverb && fx.reverb.mix > 0) {
    const cv = mk(ctx.createConvolver()); cv.normalize = false; cv.buffer = impulse(ctx, fx.reverb.size ?? 0.6);
    const pre = mk(ctx.createBiquadFilter()); pre.type = "highpass"; pre.frequency.value = 180; // keeps the bass clean
    const wet = mk(ctx.createGain()); wet.gain.value = fx.reverb.mix * 0.55;
    node.connect(pre); pre.connect(cv); cv.connect(wet); wet.connect(sum);
  }
  if (fx.echo && fx.echo.mix > 0) {
    const d = mk(ctx.createDelay(2)); d.delayTime.value = Math.max(0.05, Math.min(1.5, fx.echo.time ?? 0.3));
    const fb = mk(ctx.createGain()); fb.gain.value = Math.min(0.8, fx.echo.feedback ?? 0.4);
    const tone = mk(ctx.createBiquadFilter()); tone.type = "lowpass"; tone.frequency.value = 4500;
    const wet = mk(ctx.createGain()); wet.gain.value = fx.echo.mix;
    node.connect(d); d.connect(tone); tone.connect(fb); fb.connect(d); tone.connect(wet); wet.connect(sum);
  }
  node = sum;
  if (fx.pan8d) {
    const p = mk(ctx.createStereoPanner());
    const rate = 0.12 + fx.pan8d * 0.25; // turns per second
    const t0 = Math.max(0, clipStart + from), len = Math.max(0.05, until - from), steps = Math.max(2, Math.ceil(len * 40));
    const curve = new Float32Array(steps);
    for (let i = 0; i < steps; i++) curve[i] = Math.sin(2 * Math.PI * rate * (from + (i / (steps - 1)) * len)) * Math.min(1, 0.6 + fx.pan8d * 0.4);
    p.pan.setValueCurveAtTime(curve, t0, len);
    node.connect(p); node = p;
  }
  // soft clipper so boosted bass or stacked echoes never clip harshly (leaves everything below −3 dB untouched)
  const lim = mk(ctx.createWaveShaper()); lim.curve = SOFT; lim.oversample = "2x";
  node.connect(lim); lim.connect(out);
  return nodes;
}

const SOFT = (() => {
  // a WaveShaper maps input −1..1 onto the whole curve (louder input is held at the ends)
  const n = 8193, c = new Float32Array(n), k = 0.7;
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1, a = Math.abs(x); c[i] = Math.sign(x) * (a <= k ? a : k + (1 - k) * Math.tanh((a - k) / (1 - k))); }
  return c;
})();

/** Ready-made sounds. speed: also sets the clip speed (pitch follows, like a record). */
export const AUDIO_PRESETS: { id: string; name: string; hint: string; fx: AudioFx; speed?: number }[] = [
  { id: "clean", name: "Clean", hint: "No effects", fx: {} },
  { id: "slowedReverb", name: "Slowed + Reverb", hint: "0.8× and deeper, in a big dreamy room", fx: { reverb: { mix: 0.45, size: 0.75 }, bass: 3, treble: -2 }, speed: 0.8 },
  { id: "spedUp", name: "Sped Up", hint: "1.25× and higher (nightcore)", fx: { treble: 1 }, speed: 1.25 },
  { id: "bassBoost", name: "Bass Boosted", hint: "Heavy low end", fx: { bass: 10 } },
  { id: "muffled", name: "Muffled", hint: "Like the party is next door", fx: { muffle: 0.78, bass: 3 } },
  { id: "muffledDrop", name: "Muffled → Drop", hint: "Muffled, then opens up at the drop (set when)", fx: { muffle: 0.8, bass: 2, muffleUntil: 4 } },
  { id: "underwater", name: "Underwater", hint: "Deep, dark and far away", fx: { muffle: 0.92, reverb: { mix: 0.3, size: 0.35 }, bass: 4 } },
  { id: "echo", name: "Echo", hint: "Repeats that fade away", fx: { echo: { mix: 0.45, time: 0.32, feedback: 0.45 } } },
  { id: "hall", name: "Concert Hall", hint: "Live in a big hall", fx: { reverb: { mix: 0.35, size: 0.6 } } },
  { id: "eightD", name: "8D Audio", hint: "Sound circles around your head (headphones)", fx: { pan8d: 0.5, reverb: { mix: 0.2, size: 0.5 } } },
  { id: "phone", name: "Phone Call", hint: "Thin, like a phone speaker or radio", fx: { phone: true } },
  { id: "dreamy", name: "Dreamy", hint: "Soft, washed out, far away", fx: { reverb: { mix: 0.6, size: 0.9 }, treble: -5, echo: { mix: 0.2, time: 0.45, feedback: 0.3 } } },
];

/** Render a clip's sound with its effects (for export). Returns stereo 48 kHz samples covering [from, until) of the clip, plus its tail. */
export async function renderClipFx(c: Clip, buf: AudioBuffer, from: number, until: number, keepTail: boolean,
  duck?: (gain: AudioParam) => void): Promise<AudioBuffer> {
  const sr = 48000, tail = keepTail && hasAudioFx(c) ? FX_TAIL : 0;
  const len = Math.max(1, Math.ceil((until - from + tail) * sr));
  const ctx = new OfflineAudioContext(2, len, sr);
  const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = c.speed;
  const g = ctx.createGain();
  src.connect(g);
  let out: AudioNode = ctx.destination;
  if (duck) { const dg = ctx.createGain(); dg.connect(ctx.destination); duck(dg.gain); out = dg; }
  if (hasAudioFx(c)) buildFx(ctx, g, out, c.audioFx!, -from, from, until); else g.connect(out);
  fadeGain(g.gain, c, from, until, -from, 0);
  const offset = c.in + from * c.speed;
  src.start(0, Math.max(0, offset), Math.max(0.01, (until - from) * c.speed));
  return ctx.startRendering();
}

/** Volume and fades on `gain` for the part [from, until) of clip c, with clip-local 0 at context time `clipStart`, starting at `when`. */
export function fadeGain(gain: AudioParam, c: Clip, from: number, until: number, clipStart: number, when: number) {
  const vol = c.volume, fIn = c.fadeIn, fOut = c.fadeOut;
  gain.setValueAtTime(fIn > 0 && from < fIn ? vol * (from / fIn) : vol, Math.max(0, when));
  if (fIn > 0 && from < fIn) gain.linearRampToValueAtTime(vol, clipStart + fIn);
  if (fOut > 0 && until >= c.duration - 1e-3) { const fs = clipStart + c.duration - fOut; if (fs > when) gain.setValueAtTime(vol, fs); gain.linearRampToValueAtTime(0, clipStart + c.duration); }
}

/** 16-bit stereo WAV bytes. */
export function wavBytes(b: AudioBuffer): Uint8Array {
  const n = b.length, ch = 2, out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  w(0, "RIFF"); out.setUint32(4, 36 + n * ch * 2, true); w(8, "WAVE"); w(12, "fmt "); out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, b.sampleRate, true); out.setUint32(28, b.sampleRate * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); w(36, "data"); out.setUint32(40, n * ch * 2, true);
  const L = b.getChannelData(0), R = b.numberOfChannels > 1 ? b.getChannelData(1) : L;
  let o = 44; for (let i = 0; i < n; i++) { out.setInt16(o, Math.max(-1, Math.min(1, L[i])) * 0x7fff, true); out.setInt16(o + 2, Math.max(-1, Math.min(1, R[i])) * 0x7fff, true); o += 4; }
  return new Uint8Array(out.buffer);
}
