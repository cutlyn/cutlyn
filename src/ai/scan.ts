// Shot detection for the assistant: steps through a video file (not the timeline), finds the cuts, and returns each
// shot's source time range, motion and brightness, plus a contact sheet of the shots. Used to pick good moments from
// footage (scene packs, trailers) and to study a reference edit's pacing and look.
import { useStore } from "../state/store";
import { mediaUrl, playable } from "../engine/media";

const r2 = (n: number) => Math.round(n * 100) / 100;
const GW = 32, GH = 18; // analysis grid

export function seek(v: HTMLVideoElement, t: number) {
  return new Promise<void>((res) => {
    if (Math.abs(v.currentTime - t) < 1e-4 && !v.seeking) return res();
    const done = () => { clearTimeout(to); v.removeEventListener("seeked", done); res(); };
    const to = setTimeout(done, 4000);
    v.addEventListener("seeked", done); v.currentTime = t;
  });
}
export function loadVideo(src: string) {
  return new Promise<HTMLVideoElement>((res, rej) => {
    const v = document.createElement("video"); v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous";
    v.onloadeddata = () => res(v); v.onerror = () => rej(new Error("Couldn't load the video")); v.src = src;
  });
}

interface Sample { t: number; luma: Float32Array; hist: Float32Array; mean: number; white: number; sat: number; rgb: [number, number, number]; std: number }
/** Colour stats of one shot, for grade matching (not sent to the assistant). */
export interface ShotDetail { n: number; start: number; end: number; length: number; brightness: number; motion: number; sat: number; std: number; rgb: [number, number, number]; black: boolean; flash: boolean }

function sampleOf(g: CanvasRenderingContext2D, t: number): Sample {
  const d = g.getImageData(0, 0, GW, GH).data; const n = GW * GH;
  const luma = new Float32Array(n); const hist = new Float32Array(48); let L = 0, Wt = 0, S = 0, r = 0, gg = 0, b = 0;
  for (let i = 0; i < n; i++) {
    const R = d[i * 4] / 255, G = d[i * 4 + 1] / 255, B = d[i * 4 + 2] / 255; const l = 0.2126 * R + 0.7152 * G + 0.0722 * B;
    luma[i] = l; L += l; if (l > 0.85) Wt++; const mx = Math.max(R, G, B), mn = Math.min(R, G, B); S += mx > 0 ? (mx - mn) / mx : 0; r += R; gg += G; b += B;
    hist[Math.min(15, Math.floor(R * 16))]++; hist[16 + Math.min(15, Math.floor(G * 16))]++; hist[32 + Math.min(15, Math.floor(B * 16))]++;
  }
  for (let i = 0; i < 48; i++) hist[i] /= n;
  const mean = L / n; let v = 0; for (let i = 0; i < n; i++) v += (luma[i] - mean) ** 2;
  return { t, luma, hist, mean, white: Wt / n, sat: S / n, rgb: [r / n, gg / n, b / n], std: Math.sqrt(v / n) };
}
/** 0..1: how different two samples look (pixel change and colour-histogram change). */
function diff(a: Sample, b: Sample) {
  let px = 0; for (let i = 0; i < a.luma.length; i++) px += Math.abs(a.luma[i] - b.luma[i]); px /= a.luma.length;
  let h = 0; for (let i = 0; i < 48; i++) h += Math.abs(a.hist[i] - b.hist[i]); h /= 6; // 0..1
  return { px, h, d: px * 0.6 + h * 0.4 };
}

export async function scanMedia(mediaId: string, opts: { from?: number; to?: number; maxFrames?: number; fps?: number; sheet?: boolean } = {}) {
  const p = useStore.getState().project; const m = p.media.find((x) => x.id === mediaId);
  if (!m) throw new Error(`No media with id ${mediaId}`);
  if (m.kind !== "video") throw new Error("scan_media works on video files");
  if (m.status !== "ready") throw new Error(`${m.name} is not ready yet (${m.status})`);
  const v = await loadVideo(mediaUrl(playable(m)));
  try {
    const dur = m.duration || v.duration; const from = Math.max(0, opts.from ?? 0);
    // long files (scene packs, episodes): scan 2 minutes at a time so cuts are still caught
    const to = Math.min(dur - 0.02, opts.to ?? (dur - from > 150 ? from + 120 : dur));
    if (to <= from) throw new Error("to must be after from");
    const span = to - from; const fps = opts.fps ? Math.max(2, Math.min(30, opts.fps)) : Math.max(2, Math.min(12, 600 / span)); const step = 1 / fps;
    const cv = document.createElement("canvas"); cv.width = GW; cv.height = GH; const g = cv.getContext("2d", { willReadFrequently: true })!;
    const samples: Sample[] = [];
    for (let t = from; t <= to; t += step) { await seek(v, t); g.drawImage(v, 0, 0, GW, GH); samples.push(sampleOf(g, t)); }
    if (samples.length < 2) throw new Error("The range is too short to scan");

    // cuts: a big change that stands out from the motion around it
    const ds = samples.slice(1).map((s, i) => diff(samples[i], s).d);
    const sorted = [...ds].sort((a, b) => a - b); const med = sorted[Math.floor(sorted.length / 2)];
    const thr = Math.max(0.1, med * 3.2);
    const cuts: number[] = [];
    for (let i = 0; i < ds.length; i++) {
      const local = Math.max(ds[i - 1] ?? 0, ds[i + 1] ?? 0);
      if (ds[i] > thr && ds[i] > local * 1.15 && (!cuts.length || i + 1 - cuts[cuts.length - 1] >= 2)) cuts.push(i + 1);
    }
    const bounds = [0, ...cuts, samples.length];
    const shots: { n: number; start: number; end: number; length: number; brightness: number; motion: number; look: string }[] = [];
    const detail: ShotDetail[] = [];
    for (let k = 0; k < bounds.length - 1; k++) {
      const ss = samples.slice(bounds[k], bounds[k + 1]); const a = ss[0].t, b = k + 1 < bounds.length - 1 ? samples[bounds[k + 1]].t - step / 2 : to;
      const start = k === 0 ? a : a - step / 2;
      const motion = ss.length > 1 ? ss.slice(1).reduce((s, x, i) => s + diff(ss[i], x).px, 0) / (ss.length - 1) : 0;
      const mean = ss.reduce((s, x) => s + x.mean, 0) / ss.length; const white = Math.max(...ss.map((x) => x.white));
      const rgb = [0, 1, 2].map((c) => ss.reduce((s, x) => s + x.rgb[c], 0) / ss.length);
      const sat = ss.reduce((s, x) => s + x.sat, 0) / ss.length;
      const tags: string[] = [];
      if (mean < 0.04) tags.push("black"); else if (mean < 0.12) tags.push("dark");
      if (white > 0.5) tags.push("flash/white");
      tags.push(motion > 0.06 ? "fast motion" : motion > 0.025 ? "moving" : "still");
      if (sat < 0.12) tags.push("desaturated"); else if (rgb[2] + rgb[1] > rgb[0] * 2.3 && rgb[0] < rgb[2]) tags.push("cool/teal");
      else if (rgb[0] > rgb[2] * 1.4) tags.push("warm");
      const std = ss.reduce((s, x) => s + x.std, 0) / ss.length;
      detail.push({ n: k + 1, start: Math.max(from, start), end: b, length: b - Math.max(from, start), brightness: mean, motion, sat, std, rgb: rgb as [number, number, number], black: mean < 0.04, flash: white > 0.5 && mean > 0.55 });
      shots.push({ n: k + 1, start: r2(Math.max(from, start)), end: r2(b), length: r2(b - Math.max(from, start)), brightness: r2(mean), motion: r2(motion), look: tags.join(", ") });
    }

    // contact sheet: the middle of each shot (spread out if there are many)
    if (opts.sheet === false) return { summary: null, shots, detail, image: "" };
    const max = Math.max(4, Math.min(20, opts.maxFrames ?? 16));
    const pick = shots.length <= max ? shots : Array.from({ length: max }, (_, i) => shots[Math.round((i * (shots.length - 1)) / (max - 1))]);
    const portrait = (m.height || v.videoHeight) > (m.width || v.videoWidth); const vw = v.videoWidth || 16, vh = v.videoHeight || 9;
    const cols = Math.min(pick.length, portrait ? 6 : 4); const tw = portrait ? 210 : 320; const th = Math.round((tw * vh) / vw); const rows = Math.ceil(pick.length / cols);
    const sheet = document.createElement("canvas"); sheet.width = cols * tw + (cols - 1) * 4; sheet.height = rows * th + (rows - 1) * 4;
    const sg = sheet.getContext("2d")!; sg.fillStyle = "#3a3a3a"; sg.fillRect(0, 0, sheet.width, sheet.height);
    for (let i = 0; i < pick.length; i++) {
      const s = pick[i]; const x = (i % cols) * (tw + 4), y = Math.floor(i / cols) * (th + 4);
      await seek(v, Math.min(to, (s.start + s.end) / 2)); sg.drawImage(v, x, y, tw, th);
      const lab = `#${s.n} ${s.start}-${s.end}s`; sg.font = "bold 14px Helvetica, Arial"; const lw = sg.measureText(lab).width + 10;
      sg.fillStyle = "rgba(0,0,0,0.75)"; sg.fillRect(x, y, lw, 20); sg.fillStyle = "#ffe14a"; sg.fillText(lab, x + 5, y + 15);
    }
    const lens = shots.map((s) => s.length).sort((a, b) => a - b);
    const bpm = m.beats?.bpm ? Math.round(m.beats.bpm) : null;
    return {
      summary: { media: m.name, scanned: `${r2(from)}-${r2(to)}s of ${r2(dur)}s`, ...(to < dur - 1 ? { more: `Only part of the file was scanned; call again with from=${r2(to)} to see the rest` } : {}), sample_fps: r2(fps), shots: shots.length, median_shot_s: r2(lens[Math.floor(lens.length / 2)]), shortest_s: r2(lens[0]), longest_s: r2(lens[lens.length - 1]),
        ...(bpm ? { bpm, median_shot_beats: r2(lens[Math.floor(lens.length / 2)] / (60 / bpm)) } : {}),
        flashes: shots.filter((s) => s.look.includes("flash")).length, black_shots: shots.filter((s) => s.look.includes("black")).length },
      shots: shots.slice(0, 120), detail,
      image: sheet.toDataURL("image/jpeg", 0.8).split(",")[1],
    };
  } finally { v.removeAttribute("src"); v.load(); }
}
