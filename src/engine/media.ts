import { baseName } from "../platform";
import { isLowMem } from "./lowmem";
import type { Media, MediaKind, Clip, Project } from "../types";
import { useStore, uid, baseClip, clipEnd } from "../state/store";
import { detectBeats, computePeaks } from "./beats";

export interface LibEntry {
  id: string; file: string; name: string; width: number; height: number; fps: number; duration: number; clips: number; media: number;
  updatedAt: number; createdAt: number; thumb: string | null; thumbV: number;
}

export interface LinkQuality { verdict: "good" | "ok" | "poor"; resolution: string; p: number; fps: number; codec: string; mbps: number; bits_per_pixel: number; issues: string[] }
export interface SourceQuality { p: number; fps?: number; mbps?: number; vertical?: boolean; hdrOnly?: boolean; verified?: boolean; likes?: number; uploaded?: string; description?: string }
declare global {
  interface AlightFile { name: string; from: string; text: string; error?: string }
  /** A font saved in userData/fonts (see electron/fonts.cjs). weight is "400" or a range like "100 900". */
  interface CwFontEntry { family: string; weight: string; style: "normal" | "italic"; file: string; source: "file" | "google"; unicodeRange?: string; added: number }
  interface CwAiConfig { hasKey: boolean; keyHint: string | null; model: string; models: { id: string; name: string; hint: string }[]; notes?: string[] }
  interface CwFontImport { added: CwFontEntry[]; failed: { file: string; error: string }[] }
  interface Window {
    cw: {
      importMedia(): Promise<string[]>; probe(f: string): Promise<any>; proxy(a: any): Promise<string>; pcm(a: { file: string; rate?: number; channels?: number; start?: number; duration?: number }): Promise<string>;
      system: { totalMem: number; arch: string }; thumbs(a: any): Promise<any>;
      exists(f: string): Promise<boolean>; pathForFile(f: File): string;
      saveProject(a: any): Promise<string | null>; openProject(): Promise<{ filePath: string; json: string } | null>;
      libList(): Promise<LibEntry[]>; libSave(a: { id: string; json: string; thumb?: string | null }): Promise<string>; libLoad(id: string): Promise<string>;
      libTrash(id: string): Promise<boolean>; libDuplicate(a: { id: string; newId: string }): Promise<boolean>; libRename(a: { id: string; name: string }): Promise<boolean>;
      libReveal(id: string): Promise<void>; closeNow(): Promise<void>;
      importPack(): Promise<string[]>; exportPack(a: any): Promise<string | null>;
      importAlight(): Promise<AlightFile[]>; readAlightPaths(paths: string[]): Promise<AlightFile[]>; exportAlight(a: { xml: string; name: string }): Promise<string | null>;
      chooseExportFile(a: any): Promise<string | null>; exportBegin(o: any): Promise<boolean>; exportFrame(b: ArrayBuffer | Uint8Array): Promise<boolean>; exportFxAudio(b: Uint8Array): Promise<string>; logError?(msg: string): void;
      exportEnd(): Promise<string>; exportCancel(): Promise<boolean>; reveal(f: string): Promise<void>; openUrl(u: string): Promise<void>; checkUpdate(): Promise<{ version: string; url: string; current: string } | null>;
      saveStill(a: { name: string; png: Uint8Array }): Promise<string | null>;
      libSnapshot(a: { id: string; json: string; label?: string }): Promise<string | null>;
      libVersions(id: string): Promise<{ file: string; time: number; label: string; name: string; clips: number; duration: number }[]>;
      libLoadVersion(a: { id: string; file: string }): Promise<string>;
      aiConfig(): Promise<CwAiConfig>; aiSetKey(key: string): Promise<CwAiConfig>; aiClearKey(): Promise<CwAiConfig>; aiSetModel(model: string): Promise<CwAiConfig>; aiSetNotes(notes: string[]): Promise<CwAiConfig>;
      aiSend(a: { id: string; system: any; tools: any[]; messages: any[] }): Promise<{ aborted?: boolean; content: any[]; stop_reason: string; stop_details: any; model: string; usage: any }>;
      aiAbort(id: string): Promise<boolean>;
      onAiDelta(fn: (d: { id: string; kind: "text" | "thinking" | "tool"; text: string }) => void): () => void;
      separate(args: { jobId: string; file: string; start?: number; duration?: number }): Promise<{ voice: string; music: string; cached?: boolean }>;
      sfxGet(kind: import("../types").SfxKind): Promise<{ path: string; peak: number }>;
      separateCancel(jobId: string): Promise<boolean>;
      captions(a: { jobId: string; file: string; start: number; duration: number; locale?: string }): Promise<{ words: { w: string; t: number; d: number; c?: number }[]; onDevice?: boolean }>;
      platform: string; showMenu(at?: { x: number; y: number }): void;
      captionsStatus(locale?: string): Promise<{ auth: string; onDevice: boolean; supported: boolean }>;
      captionsCancel(jobId: string): Promise<boolean>;
      onCaptionsProgress(fn: (d: { jobId: string; p: number; phase?: string }) => void): () => void;
      slowmo(a: { jobId: string; file: string; start: number; duration: number; fps: number; mode: "flow" | "blend" }): Promise<{ file: string; cached?: boolean }>;
      slowmoCancel(jobId: string): Promise<boolean>;
      stabilize(a: { jobId: string; file: string; start: number; duration: number; strength: "light" | "medium" | "strong" | "tripod" }): Promise<{ file: string; cached?: boolean }>;
      stabilizeCancel(jobId: string): Promise<boolean>;
      shotScan(a: { jobId: string; file: string; start: number; duration: number; step: number }): Promise<ShotScan>;
      shotText(texts: string[]): Promise<number[][]>;
      shotCancel(jobId: string): Promise<boolean>;
      onShotProgress(fn: (d: { jobId: string; p: number }) => void): () => void;
      onStabilizeProgress(fn: (d: { jobId: string; p: number }) => void): () => void;
      reverse(a: { jobId: string; file: string; start: number; duration: number; hasAudio?: boolean }): Promise<{ file: string; cached?: boolean }>;
      reverseCancel(jobId: string): Promise<boolean>;
      onReverseProgress(fn: (d: { jobId: string; p: number }) => void): () => void;
      onSlowmoProgress(fn: (d: { jobId: string; p: number }) => void): () => void;
      cutout(args: { jobId: string; file: string; start: number; duration: number; fps: number; width: number; height: number }): Promise<{ file: string; start: number; cached?: boolean }>;
      cutoutCancel(jobId: string): Promise<boolean>;
      upscale(args: { jobId: string; file: string; start: number; duration: number; fps: number; width: number; height: number; target?: number }): Promise<{ file: string; start: number; cached?: boolean; device?: string; inW: number; inH: number; outW: number; outH: number }>;
      upscaleCancel(jobId: string): Promise<boolean>;
      onUpscaleProgress(fn: (d: { jobId: string; p: number; phase: string; eta?: number }) => void): () => void;
      faceScan(args: { jobId: string; file: string; start?: number; duration: number; step: number; width: number; height: number }): Promise<FaceScan>;
      faceCancel(jobId: string): Promise<boolean>;
      onFaceProgress(fn: (d: { jobId: string; p: number; n: number }) => void): () => void;
      linkInfo(a: { url: string; jobId?: string }): Promise<{ title: string; duration: number; thumbnail: string; uploader: string; site: string; heights: number[]; isLive: boolean }>;
      linkDownload(a: { url: string; jobId: string; mode: "both" | "audio" | "video"; maxHeight: number; section?: { start: number; end: number }; check?: boolean }): Promise<{ file: string; quality?: LinkQuality; crop?: string }>;
      linkSearch(a: { query: string; count?: number; jobId?: string; details?: boolean }): Promise<{ id: string; title: string; url: string; duration: number; channel: string; views: number; thumbnail: string; quality?: SourceQuality | null }[]>;
      linkThumbs(urls: string[]): Promise<(string | null)[]>;
      linkCancel(jobId: string): Promise<boolean>;
      track(a: { jobId: string; file: string; start: number; duration: number; fps: number; width: number; height: number; at: number; px: number; py: number; bw?: number; bh?: number; forwardOnly?: boolean }): Promise<{ fps: number; pts: [number, number, number, number][] }>;
      trackCancel(jobId: string): Promise<boolean>;
      lutList(): Promise<{ id: string; name: string }[]>;
      lutRead(id: string): Promise<{ text: string; name: string }>;
      lutImport(files?: string[]): Promise<{ id: string; name: string }[]>;
      lutRemove(id: string): Promise<boolean>;
      onTrackProgress(fn: (d: { jobId: string; p: number; phase: string }) => void): () => void;
      linkFolder(): Promise<string>;
      onLinkProgress(fn: (d: { jobId: string; p: number; phase: string; speed?: number; total?: number }) => void): () => void;
      onCutoutProgress(fn: (d: { jobId: string; p: number; phase: string }) => void): () => void;
      onSeparateProgress(fn: (d: { jobId: string; p: number; phase: string }) => void): () => void;
      fontsList(): Promise<CwFontEntry[]>; fontRead(file: string): Promise<Uint8Array>; fontsImport(): Promise<CwFontImport>; fontsImportPaths(paths: string[]): Promise<CwFontImport>;
      fontsGoogle(a: { name: string; weights?: number[] }): Promise<{ family: string; fonts: CwFontEntry[] }>; fontsRemove(family: string): Promise<number>;
      onMenu(fn: (cmd: string) => void): () => void; onProxyProgress(fn: (d: { id: string; p: number }) => void): () => void;
    };
  }
}

export const mediaUrl = (path: string) => "media://local/" + encodeURIComponent(path);

const VIDEO = ["mp4", "mov", "m4v", "webm", "mkv", "avi"], AUDIO = ["mp3", "wav", "m4a", "aac", "ogg", "flac"], IMAGE = ["png", "jpg", "jpeg", "webp", "gif"];
const kindOf = (p: string): MediaKind | null => {
  const e = p.split(".").pop()!.toLowerCase();
  return VIDEO.includes(e) ? "video" : AUDIO.includes(e) ? "audio" : IMAGE.includes(e) ? "image" : null;
};

// runtime (non-serialized) caches
export const audioBuffers = new Map<string, AudioBuffer>();
export const peaks = new Map<string, Float32Array>();
export const images = new Map<string, HTMLImageElement>();
let actx: AudioContext | null = null;
export const audioCtx = () => (actx ||= new AudioContext({ latencyHint: "interactive" }));
const listeners = new Set<() => void>();
export const onRuntimeChange = (fn: () => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const bump = () => listeners.forEach((f) => f());
/** Ask the preview to redraw (something it draws from finished loading). */
export const notifyRuntime = bump;

export const playable = (m: Media) => m.proxy || m.path;

/** Faces found in part of a video: when, where (0..1 of the frame) and a fingerprint to tell people apart. */
export interface FaceHit { t: number; box: [number, number, number, number]; score: number; emb: number[]; thumb: string }
/** Shot search: CLIP numbers for frames of a video (one every `step` s) and a small picture of each. */
export interface ShotScan { frames: { t: number; emb: number[] }[]; thumbs: string[]; thumb: [number, number]; step: number }
export interface FaceScan { faces: FaceHit[]; width: number; height: number; step: number; thumb: number }

export async function importPaths(paths: string[], opts: { addToTimeline?: boolean; at?: number; trackId?: string } = {}) {
  const st = useStore.getState();
  const created: Media[] = [];
  for (const path of paths) {
    const kind = kindOf(path);
    if (!kind) { st.notify(`Can't import ${baseName(path)} — unsupported file type`, "error"); continue; }
    const m: Media = { id: uid("m_"), name: baseName(path), path, kind, duration: kind === "image" ? 3 : 0, width: 0, height: 0, fps: 30, hasAudio: kind === "audio", status: "probing", progress: 0 };
    useStore.setState((s) => ({ project: { ...s.project, media: [...s.project.media, m] } }));
    created.push(m);
  }
  const results = await Promise.all(created.map((m) => prepare(m)));
  if (opts.addToTimeline) {
    const ready = results.filter(Boolean) as Media[];
    if (ready.length) addMediaToTimeline(ready, opts.at, opts.trackId);
  }
  return results;
}

async function prepare(m: Media): Promise<Media | null> {
  const st = useStore.getState();
  try {
    if (m.kind === "image") {
      const img = await loadImage(mediaUrl(m.path));
      images.set(m.id, img);
      st.updateMedia(m.id, { width: img.naturalWidth, height: img.naturalHeight, duration: 3, status: "ready", progress: 1 });
      return useStore.getState().project.media.find((x) => x.id === m.id)!;
    }
    const info = await window.cw.probe(m.path);
    st.updateMedia(m.id, { duration: info.duration, width: info.width, height: info.height, fps: info.fps, hasAudio: info.hasAudio, kind: info.hasVideo ? m.kind : "audio", status: m.kind === "video" ? "proxying" : "ready" });
    if (m.kind === "video" && info.hasVideo) {
      // cutouts keep their transparency: play the file itself (an H.264 editing copy would lose it)
      const proxy = /\.cutout\.webm$|\.smooth\.mp4$/i.test(m.path) ? m.path : await window.cw.proxy({ id: m.id, file: m.path, info, small: isLowMem() });
      const thumbs = await window.cw.thumbs({ file: proxy, duration: info.duration, aspect: info.width / Math.max(1, info.height) });
      useStore.getState().updateMedia(m.id, { proxy, thumbs, status: "ready", progress: 1 });
    }
    const cur = useStore.getState().project.media.find((x) => x.id === m.id)!;
    // waveform + beats load in the background (in low-memory mode only once a clip of it is on the timeline)
    if (cur.hasAudio && (!isLowMem() || useStore.getState().project.clips.some((c) => c.mediaId === cur.id))) loadAudio(cur).catch(() => {});
    return cur;
  } catch (e: any) {
    const msg = cleanIpcError(e);
    useStore.getState().updateMedia(m.id, { status: "error", error: msg });
    useStore.getState().notify(/disk space/i.test(msg) ? `Couldn't import ${m.name}: ${msg}` : `Couldn't import ${m.name}`, "error");
    return null;
  }
}

/** Electron wraps main-process errors as "Error invoking remote method 'x': Error: …"; keep just the message. */
export const cleanIpcError = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*/, "").replace(/^Error:\s*/, "");

/** Try a failed import again (e.g. after freeing disk space). */
export async function retryMedia(id: string) {
  const m = useStore.getState().project.media.find((x) => x.id === id); if (!m) return;
  useStore.getState().updateMedia(id, { status: "probing", error: undefined, progress: 0 });
  const ok = await prepare({ ...m, status: "probing" });
  if (ok) useStore.getState().notify(`${m.name} is ready`, "ok");
}

/** media whose preview sound is the lighter copy (mono, lower rate): see lowmem.ts */
export const liteAudio = new Set<string>();
const audioJobs = new Map<string, Promise<AudioBuffer>>();
/** Long files (a whole movie) always get the lighter preview sound: at full quality it can take gigabytes. */
const LONG_AUDIO = 20 * 60;

/** Raw 32-bit float sound made by ffmpeg (media:pcm) as an AudioBuffer. */
export async function pcmBuffer(file: string, rate: number, channels: number, start = 0, duration = 0) {
  const out = await window.cw.pcm({ file, rate, channels, start, duration });
  const data = new Float32Array(await (await fetch(mediaUrl(out))).arrayBuffer());
  const n = Math.max(1, Math.floor(data.length / channels));
  const buf = new AudioBuffer({ length: n, numberOfChannels: channels, sampleRate: rate });
  if (channels === 1) buf.copyToChannel(data.subarray(0, n), 0);
  else for (let ch = 0; ch < channels; ch++) { const d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = data[i * channels + ch]; buf.copyToChannel(d, ch); }
  return buf;
}

export function loadAudio(m: Media): Promise<AudioBuffer> {
  if (audioBuffers.has(m.id)) return Promise.resolve(audioBuffers.get(m.id)!);
  let job = audioJobs.get(m.id);
  if (!job) { job = loadAudioOnce(m).finally(() => audioJobs.delete(m.id)); audioJobs.set(m.id, job); }
  return job;
}
async function loadAudioOnce(m: Media) {
  let buf: AudioBuffer;
  if (isLowMem() || (m.duration || 0) > LONG_AUDIO) {
    buf = await pcmBuffer(playable(m), 22050, 1); liteAudio.add(m.id);
  } else {
    const res = await fetch(mediaUrl(playable(m)));
    buf = await audioCtx().decodeAudioData(await res.arrayBuffer()); liteAudio.delete(m.id);
  }
  audioBuffers.set(m.id, buf);
  peaks.set(m.id, computePeaks(buf));
  if (m.kind === "audio" && !m.beats) {
    const beats = detectBeats(buf);
    useStore.getState().updateMedia(m.id, { beats });
    const p = useStore.getState().project;
    // first music clip on the timeline becomes the beat source automatically
    // (never a sound made by voice separation: that's handled where it's created)
    const separated = !!p.media.find((x) => x.id === m.id)?.separated;
    if (!p.beatSourceClipId && !separated) { const c = p.clips.find((x) => x.mediaId === m.id); if (c) useStore.setState({ project: { ...p, beatSourceClipId: c.id } }); }
  }
  bump();
  return buf;
}

export function loadImage(src: string) {
  return new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = rej; i.src = src; });
}

/** Re-hydrate runtime caches after opening a project. */
export async function rehydrate(p: Project) {
  for (const m of p.media) {
    const ok = await window.cw.exists(m.path);
    if (!ok) { useStore.getState().updateMedia(m.id, { status: "error", error: "File is missing" }); continue; }
    if (m.kind === "image") { images.set(m.id, await loadImage(mediaUrl(m.path))); continue; }
    if (m.proxy && !(await window.cw.exists(m.proxy))) { useStore.getState().updateMedia(m.id, { proxy: undefined, status: "probing" }); prepare(m); continue; }
    if (m.hasAudio && (!isLowMem() || p.clips.some((c) => c.mediaId === m.id))) loadAudio(m).catch(() => {});
  }
}

// low-memory mode: a file's sound is decoded when a clip of it reaches the timeline, and let go when none is left
let lastClipMedia = "";
useStore.subscribe((s) => {
  if (!isLowMem()) return;
  const ids = Array.from(new Set(s.project.clips.map((c) => c.mediaId).filter(Boolean) as string[])).sort().join(",");
  if (ids === lastClipMedia) return; lastClipMedia = ids;
  const used = new Set(ids.split(","));
  for (const m of s.project.media) if (used.has(m.id) && m.hasAudio && m.status === "ready" && !audioBuffers.has(m.id)) loadAudio(m).catch(() => {});
  for (const id of Array.from(audioBuffers.keys())) if (!used.has(id)) { audioBuffers.delete(id); peaks.delete(id); liteAudio.delete(id); }
});

export function clipFromMedia(m: Media, start: number, trackId: string): Clip {
  const kind = m.kind === "audio" ? "audio" : m.kind === "image" ? "image" : "video";
  return baseClip({ trackId, kind, mediaId: m.id, start, duration: m.kind === "image" ? 3 : Math.max(0.1, m.duration), label: m.name });
}

export function addMediaToTimeline(list: Media[], at?: number, trackId?: string) {
  const st = useStore.getState(); const p = st.project;
  const vTrack = p.tracks.filter((t) => t.kind === "video").slice(-1)[0];
  const aTrack = p.tracks.find((t) => t.kind === "audio");
  const clips: Clip[] = [];
  const endOf = (tid: string) => p.clips.filter((c) => c.trackId === tid).reduce((mx, c) => Math.max(mx, clipEnd(c)), 0);
  let vt = at ?? endOf(trackId || vTrack.id), atT = at ?? endOf(aTrack!.id);
  for (const m of list) {
    if (m.kind === "audio") { const c = clipFromMedia(m, atT, trackId && p.tracks.find((t) => t.id === trackId)?.kind === "audio" ? trackId : aTrack!.id); clips.push(c); atT += c.duration; }
    else { const c = clipFromMedia(m, vt, trackId && p.tracks.find((t) => t.id === trackId)?.kind === "video" ? trackId : vTrack.id); clips.push(c); vt += c.duration; }
  }
  st.addClips(clips);
  const music = clips.find((c) => c.kind === "audio");
  if (music && !useStore.getState().project.beatSourceClipId) {
    const mm = useStore.getState().project.media.find((x) => x.id === music.mediaId);
    if (mm?.beats) useStore.setState((s) => ({ project: { ...s.project, beatSourceClipId: music.id } }));
  }
  st.select(clips.map((c) => c.id));
}
