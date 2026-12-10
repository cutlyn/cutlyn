import type { Clip, ExportSettings, Project } from "../types";
import { clipEnd, projectDuration, useStore, trackOff } from "../state/store";
import { Compositor } from "./compositor";
import { srcTime } from "./time";
import { duckCurve, roleOf, dipsIn, scheduleDuck } from "./ducking";
import { images, mediaUrl, playable, audioBuffers, loadAudio, liteAudio, pcmBuffer } from "./media";
import { isLowMem } from "./lowmem";
import { hasAudioFx, renderClipFx, wavBytes } from "./audiofx";
import { ensureProjectFonts } from "./fonts";
import { preloadLuts } from "./color";
import { preloadReact } from "./react";
import { extraLooks } from "../state/packs";

export interface ExportProgress { frame: number; frames: number; fps: number; eta: number; stage: "render" | "audio" | "done"; }

let cancelFlag = false;
export const cancelExport = () => { cancelFlag = true; };

function seek(v: HTMLVideoElement, t: number) {
  return new Promise<void>((res) => {
    if (Math.abs(v.currentTime - t) < 1e-4 && !v.seeking) return res();
    const done = () => { clearTimeout(to); v.removeEventListener("seeked", done); res(); };
    const to = setTimeout(done, 4000);
    v.addEventListener("seeked", done); v.currentTime = t;
  });
}
function loadVideo(src: string) {
  return new Promise<HTMLVideoElement>((res, rej) => {
    const v = document.createElement("video"); v.muted = true; v.preload = "auto"; v.crossOrigin = "anonymous";
    v.onloadeddata = () => res(v); v.onerror = () => rej(new Error("Couldn't load " + src)); v.src = src;
  });
}

export function exportRange(p: Project, settings: ExportSettings): [number, number] {
  if (settings.range === "selection") {
    const sel = new Set(useStore.getState().selection); const cs = p.clips.filter((c) => sel.has(c.id));
    if (cs.length) return [Math.min(...cs.map((c) => c.start)), Math.max(...cs.map(clipEnd))];
  }
  return [0, projectDuration(p)];
}

export async function audioPlan(p: Project, r0: number, r1: number) {
  const plan: any[] = [];
  const duck = duckCurve(p);
  for (const c of p.clips) {
    if (c.kind !== "audio" && c.kind !== "video") continue;
    const tr = p.tracks.find((t) => t.id === c.trackId); const m = p.media.find((x) => x.id === c.mediaId);
    if (!tr || trackOff(p, tr) || c.muted || c.volume <= 0 || !m || !m.hasAudio) continue;
    if ((c.ramp !== "none" || c.freeze !== undefined) && c.kind === "video") continue; // ramped video audio is muted (it would warble)
    const v0 = Math.max(c.start, r0), v1 = Math.min(clipEnd(c), r1); if (v1 - v0 < 0.01) continue;
    const ducked = !!duck && roleOf(p, c) === "music" && dipsIn(duck, v0, v1);
    // music dipping under voices: the dips are drawn on its volume here (from timeline time v0, which is context time 0)
    const dk = ducked ? (gain: AudioParam) => scheduleDuck(gain, duck!, v0, v1, (T) => T - v0) : undefined;
    if (hasAudioFx(c) || ducked) { // rendered here with the same effects as the preview, then mixed like any other sound
      let out: AudioBuffer;
      if (liteAudio.has(m.id) || (!audioBuffers.has(m.id) && (isLowMem() || (m.duration || 0) > 20 * 60))) {
        // the preview has the lighter sound: decode just this clip's part at full quality for the export
        const s0 = Math.max(0, c.in + (v0 - c.start) * c.speed - 0.05), len = (v1 - v0) * c.speed + 0.1;
        const part = await pcmBuffer(playable(m), 48000, 2, s0, len);
        out = await renderClipFx({ ...c, in: c.in - s0 }, part, v0 - c.start, v1 - c.start, true, dk);
      } else {
        const buf = audioBuffers.get(m.id) || await loadAudio(m);
        out = await renderClipFx(c, buf, v0 - c.start, v1 - c.start, true, dk);
      }
      const file = await window.cw.exportFxAudio(wavBytes(out));
      plan.push({ file, srcStart: 0, srcEnd: out.duration, speed: 1, volume: 1, fadeIn: 0, fadeOut: 0, start: v0 - r0, duration: out.duration });
      continue;
    }
    const srcStart = c.in + (v0 - c.start) * c.speed;
    plan.push({
      file: m.path, srcStart, srcEnd: srcStart + (v1 - v0) * c.speed, speed: c.speed, volume: c.volume,
      fadeIn: v0 === c.start ? c.fadeIn : 0, fadeOut: v1 === clipEnd(c) ? c.fadeOut : 0, start: v0 - r0, duration: v1 - v0,
    });
  }
  return plan;
}

export async function runExport(settings: ExportSettings, out: string, onProgress: (p: ExportProgress) => void): Promise<string | null> {
  cancelFlag = false;
  const p: Project = structuredClone(useStore.getState().project);
  const [r0, r1] = exportRange(p, settings);
  const fps = settings.fps; const frames = Math.max(1, Math.round((r1 - r0) * fps));
  const W = settings.width - (settings.width % 2), H = settings.height - (settings.height % 2);

  await ensureProjectFonts(p); await preloadLuts(p, extraLooks()); await preloadReact(p); // custom fonts must be ready before the first frame is drawn
  const canvas = document.createElement("canvas");
  const comp = new Compositor(canvas); comp.resize(W, H);
  const videos = new Map<string, HTMLVideoElement>();
  const getVideo = async (c: Clip) => {
    let v = videos.get(c.id); if (v) return v;
    const m = p.media.find((x) => x.id === c.mediaId); if (!m || m.status !== "ready") return null;
    v = await loadVideo(mediaUrl(playable(m))); videos.set(c.id, v); return v;
  };
  const ready = new Map<string, HTMLVideoElement>();
  const src = (c: Clip): TexImageSource | null => (c.kind === "image" ? images.get(c.mediaId!) || null : ready.get(c.id) || null);

  // frames go to the encoder as I420 packed on the GPU (2.7× less data than RGBA, no flip or colour conversion in ffmpeg)
  const yuv = comp.canYUV();
  const ok = await window.cw.exportBegin({
    out, width: W, height: H, fps, codec: settings.codec, crf: settings.crf, speedPreset: settings.speedPreset, container: settings.container,
    pixfmt: yuv ? "yuv420p" : "rgba",
    audio: await audioPlan(p, r0, r1), duration: r1 - r0,
  });
  if (!ok) throw new Error("Couldn't start the encoder");

  const buf = new Uint8Array(yuv ? (W * H * 3) / 2 : W * H * 4); const t0 = performance.now();
  // Three things overlap: frame i+1's videos are seeking while frame i is drawn and read back on the GPU,
  // and frame i-1 is still on its way to the encoder.
  let sending: Promise<unknown> | null = null;
  /** Seek every video visible at frame i; resolves with the clip → video map to draw from. */
  const prepare = async (i: number) => {
    const T = r0 + i / fps; const map = new Map<string, HTMLVideoElement>();
    const vis = Compositor.visibleClips(p, T).filter((c) => c.kind === "video");
    await Promise.all(vis.map(async (c) => {
      const v = await getVideo(c); if (!v) return;
      const m = p.media.find((x) => x.id === c.mediaId)!;
      const want = Math.max(0, Math.min((m.duration || v.duration) - 0.5 / fps, srcTime(c, T - c.start)));
      await seek(v, want + 0.0005); map.set(c.id, v);
    }));
    // drop decoders we no longer need
    for (const [id, v] of videos) if (!vis.some((c) => c.id === id)) { const c = p.clips.find((x) => x.id === id); if (c && clipEnd(c) + 1 < T) { v.removeAttribute("src"); v.load(); videos.delete(id); } }
    return map;
  };
  try {
    let next: Promise<Map<string, HTMLVideoElement>> | null = prepare(0);
    for (let i = 0; i < frames; i++) {
      if (cancelFlag) { await next?.catch(() => {}); await sending?.catch(() => {}); await window.cw.exportCancel(); return null; }
      const T = r0 + i / fps;
      const map = await next!;
      ready.clear(); for (const [k, v] of map) ready.set(k, v);
      comp.render(p, T, src, false); // the video frames are copied into textures here, so the videos can move on
      if (yuv) {
        const sync = comp.beginYUV();
        next = i + 1 < frames ? prepare(i + 1) : null; // the next frame's seeks run while this one is read back
        if (sending) await sending;
        await comp.endYUV(sync, buf);
      } else {
        comp.readPixels(buf);
        next = i + 1 < frames ? prepare(i + 1) : null;
        if (sending) await sending;
      }
      sending = window.cw.exportFrame(buf); // the bytes are copied when sent, so buf can be reused right away
      if (i % 3 === 0 || i === frames - 1) {
        const el = (performance.now() - t0) / 1000; const rate = (i + 1) / el;
        onProgress({ frame: i + 1, frames, fps: rate, eta: (frames - i - 1) / rate, stage: "render" });
      }
    }
    if (sending) await sending;
    onProgress({ frame: frames, frames, fps: 0, eta: 0, stage: "audio" });
    const path = await window.cw.exportEnd();
    onProgress({ frame: frames, frames, fps: 0, eta: 0, stage: "done" });
    return path;
  } catch (e) {
    await sending?.catch(() => {});
    await window.cw.exportCancel().catch(() => {});
    throw e;
  } finally {
    for (const v of videos.values()) { v.removeAttribute("src"); v.load(); }
    comp.dispose();
  }
}

/** Render one frame of the project at full resolution and return it as PNG bytes (and a small data URL preview). */
export async function renderStill(t: number, maxShort?: number): Promise<{ png: Uint8Array; width: number; height: number; dataUrl: (maxH: number) => string }> {
  const p: Project = structuredClone(useStore.getState().project);
  let W = p.width, H = p.height;
  if (maxShort && Math.min(W, H) > maxShort) { const k = maxShort / Math.min(W, H); W = Math.round(W * k / 2) * 2; H = Math.round(H * k / 2) * 2; }
  await ensureProjectFonts(p); await preloadLuts(p, extraLooks()); await preloadReact(p);
  const canvas = document.createElement("canvas");
  const comp = new Compositor(canvas); comp.resize(W, H);
  const ready = new Map<string, HTMLVideoElement>(); const vids: HTMLVideoElement[] = [];
  try {
    const vis = Compositor.visibleClips(p, t).filter((c) => c.kind === "video");
    await Promise.all(vis.map(async (c) => {
      const m = p.media.find((x) => x.id === c.mediaId); if (!m || m.status !== "ready") return;
      const v = await loadVideo(mediaUrl(playable(m))); vids.push(v);
      const want = Math.max(0, Math.min((m.duration || v.duration) - 0.02, srcTime(c, t - c.start)));
      await seek(v, want + 0.0005); ready.set(c.id, v);
    }));
    comp.render(p, t, (c: Clip) => (c.kind === "image" ? images.get(c.mediaId!) || null : ready.get(c.id) || null), false);
    const px = comp.readPixels();
    // WebGL rows come bottom-up; flip into a 2D canvas
    const out = document.createElement("canvas"); out.width = W; out.height = H;
    const g = out.getContext("2d")!; const img = g.createImageData(W, H); const row = W * 4;
    for (let y = 0; y < H; y++) img.data.set(px.subarray((H - 1 - y) * row, (H - y) * row), y * row);
    g.putImageData(img, 0, 0);
    const blob: Blob = await new Promise((res, rej) => out.toBlob((b) => (b ? res(b) : rej(new Error("Couldn't encode the frame"))), "image/png"));
    const png = new Uint8Array(await blob.arrayBuffer());
    const dataUrl = (maxH: number) => {
      const h = Math.min(maxH, H), w = Math.max(1, Math.round((h * W) / H));
      const s = document.createElement("canvas"); s.width = w; s.height = h; s.getContext("2d")!.drawImage(out, 0, 0, w, h);
      return s.toDataURL("image/jpeg", 0.82);
    };
    return { png, width: W, height: H, dataUrl };
  } finally {
    for (const v of vids) { v.removeAttribute("src"); v.load(); }
    comp.dispose();
  }
}

/** Save the frame under the playhead as a PNG, asking where to put it. */
export async function exportStill(t = useStore.getState().playhead): Promise<string | null> {
  const st = useStore.getState();
  if (!st.project.clips.some((c) => c.kind !== "audio")) { st.notify("Nothing to capture yet. Put a clip on the timeline first."); return null; }
  try {
    const { png } = await renderStill(t);
    const secs = t.toFixed(2).replace(".", "_");
    const path = await window.cw.saveStill({ name: `${st.project.name || "Cutlyn"} frame ${secs}s`, png });
    if (path) st.notify("Saved the frame as " + path.split(/[\\/]/).pop(), "ok");
    return path;
  } catch (e: any) {
    st.notify("Couldn't save the frame: " + String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, ""), "error");
    return null;
  }
}
