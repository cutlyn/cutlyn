import { useStore, projectDuration, clipEnd, trackOff } from "../state/store";
import { extraVideos } from "./lowmem";
import type { Clip, Project } from "../types";
import { Compositor } from "./compositor";
import { srcTime, rateAt } from "./time";
import { audioBuffers, audioCtx, images, mediaUrl, playable, onRuntimeChange } from "./media";
import { buildFx, hasAudioFx, fadeGain } from "./audiofx";
import { duckCurve, roleOf, dipsIn, scheduleDuck } from "./ducking";
import { logError } from "../ui/ErrorBoundary";

/** Preview engine: keeps one <video> per visible clip in sync with the timeline, renders through the GPU compositor,
 *  and plays audio through Web Audio (which is also the master clock). */
class Player {
  comp: Compositor | null = null;
  videos = new Map<string, HTMLVideoElement>();
  /** when each clip's video was last needed (to let go of the ones not used for longest) */
  private lastUsed = new Map<string, number>();
  private pending = new Map<string, number>();
  private raf = 0; private renderQueued = false;
  private clock = { ctx0: 0, t0: 0 };
  private sources: AudioScheduledSourceNode[] = [];
  private lastProject: Project | null = null;
  private unsub: (() => void)[] = [];
  onFrame: ((ms: number) => void) | null = null;

  attach(canvas: HTMLCanvasElement) {
    this.comp = new Compositor(canvas);
    this.resize();
    this.unsub.push(useStore.subscribe((s, prev) => {
      if (s.previewScale !== prev.previewScale || s.project.width !== prev.project.width || s.project.height !== prev.project.height) this.resize();
      if (s.project !== prev.project) {
        this.gc(s.project);
        if (s.playing && this.lastProject && s.project.clips !== this.lastProject.clips) this.rescheduleAudio();
        this.lastProject = s.project; this.requestRender();
      }
      if (!s.playing && s.playhead !== prev.playhead) this.requestRender();
    }));
    this.unsub.push(onRuntimeChange(() => this.requestRender()));
    this.requestRender();
  }
  detach() { this.pause(); this.unsub.forEach((f) => f()); this.unsub = []; this.comp?.dispose(); this.comp = null; }

  /** Height of the preview on screen (CSS pixels): the preview never draws more pixels than can be seen. */
  private displayH = 0;
  /** Drops below 1 while playing if frames come too slowly (heavy effects), so playback stays smooth; sharp again on pause. */
  dyn = 1;
  private slow = 0; private fast = 0; private lastTick = 0; private recent: boolean[] = [];
  /** lowest automatic quality reached during the last playback (for tests and the UI) */
  dynMin = 1;
  setDisplaySize(h: number) { if (Math.abs(h - this.displayH) > 1) { this.displayH = h; this.resize(); } }
  resize() {
    const { project: p, previewScale } = useStore.getState();
    const shown = this.displayH > 0 ? Math.min(1, (this.displayH * (window.devicePixelRatio || 1)) / p.height) : Math.min(1, 1920 / Math.max(p.width, p.height));
    const k = previewScale * shown * this.dyn;
    this.comp?.resize(Math.max(2, Math.round(p.width * k)), Math.max(2, Math.round(p.height * k))); this.requestRender();
  }
  /** Watch how fast frames arrive while playing and lower/raise the preview resolution to keep it smooth. */
  private pace(now: number) {
    const dt = this.lastTick ? now - this.lastTick : 16.7; this.lastTick = now;
    if (dt > 200) return; // a hiccup (window hidden, seek): not a trend
    // over the last second: 10% slow frames → step down; 4 s without a slow frame → step back up
    const isSlow = dt > 22;
    this.recent.push(isSlow); if (this.recent.length > 60) this.recent.shift();
    this.fast = isSlow ? 0 : this.fast + 1;
    const slowN = this.recent.reduce((n, x) => n + (x ? 1 : 0), 0);
    if (this.recent.length >= 30 && slowN >= 6 && this.dyn > 0.5) { this.dyn = Math.max(0.5, this.dyn * 0.75); this.recent = []; this.fast = 0; this.dynMin = Math.min(this.dynMin, this.dyn); this.resize(); }
    else if (this.fast >= 240 && this.dyn < 1) { this.dyn = Math.min(1, this.dyn / 0.75); this.fast = 0; this.recent = []; this.resize(); }
  }

  private video(c: Clip): HTMLVideoElement | null {
    const p = useStore.getState().project; const m = p.media.find((x) => x.id === c.mediaId);
    if (!m || m.kind !== "video" || m.status !== "ready") return null;
    const src = mediaUrl(playable(m));
    let v = this.videos.get(c.id);
    if (v && v.dataset.src === src) return v;
    if (v) v.removeAttribute("src");
    v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.crossOrigin = "anonymous"; v.dataset.src = src; v.src = src;
    v.addEventListener("seeked", () => {
      const want = this.pending.get(c.id);
      if (want !== undefined) { this.pending.delete(c.id); if (Math.abs(v!.currentTime - want) > 0.01) { v!.currentTime = want; return; } }
      this.requestRender();
    });
    v.addEventListener("loadeddata", () => this.requestRender());
    this.videos.set(c.id, v);
    return v;
  }

  private seekTo(id: string, v: HTMLVideoElement, t: number) {
    if (v.seeking) { this.pending.set(id, t); return; }
    v.currentTime = t;
  }

  private gc(p: Project) {
    const ids = new Set(p.clips.map((c) => c.id));
    for (const [id, v] of this.videos) if (!ids.has(id)) { v.pause(); v.removeAttribute("src"); v.load(); this.videos.delete(id); this.lastUsed.delete(id); }
    this.comp?.forget(ids);
  }

  /** Bring the needed video elements to time t. */
  private sync(t: number, playing: boolean) {
    const p = useStore.getState().project; const fps = p.fps || 30;
    const vis = Compositor.visibleClips(p, t).filter((c) => c.kind === "video");
    const visIds = new Set(vis.map((c) => c.id));
    for (const c of vis) {
      const v = this.video(c); if (!v || v.readyState < 1) continue;
      const m = p.media.find((x) => x.id === c.mediaId)!;
      const local = t - c.start; const want = Math.max(0, Math.min((m.duration || v.duration || 1) - 0.02, srcTime(c, local)));
      if (playing) {
        const rate = rateAt(c, Math.max(0, Math.min(c.duration, local)));
        if (rate < 0.07 || local < 0 || local > c.duration) { if (!v.paused) v.pause(); if (Math.abs(v.currentTime - want) > 0.04) this.seekTo(c.id, v, want); }
        else {
          v.playbackRate = Math.min(16, rate);
          if (v.paused) v.play().catch(() => {});
          if (Math.abs(v.currentTime - want) > 0.2 + rate * 0.05) this.seekTo(c.id, v, want);
        }
      } else {
        if (!v.paused) v.pause();
        if (Math.abs(v.currentTime - want) > 0.5 / fps) this.seekTo(c.id, v, want);
      }
    }
    for (const [id, v] of this.videos) if (!visIds.has(id) && !v.paused) v.pause();
    const now = performance.now(); for (const id of visIds) this.lastUsed.set(id, now);
    if (playing) {
      // pre-roll clips that start within the next second so the cut is instant
      for (const c of p.clips) {
        if (c.kind !== "video" || visIds.has(c.id)) continue;
        const lead = c.start - (c.transitionIn?.duration || 0) / 2 - t;
        if (lead > 0 && lead < 1.0) { const v = this.video(c); if (v && v.readyState >= 1) { const want = srcTime(c, -(c.transitionIn?.duration || 0) / 2); if (Math.abs(v.currentTime - want) > 0.1 && !v.seeking) v.currentTime = Math.max(0, want); } }
      }
    }
    this.trim(p, t, visIds);
  }

  /**
   * Keep only a few video players loaded: each one holds decoded frames (and a texture on the graphics card, which on
   * many Macs is the same memory). The ones on screen and about to start stay; of the rest, the least recently used go.
   */
  private trim(p: Project, t: number, visIds: Set<string>) {
    const keep = extraVideos();
    if (this.videos.size <= visIds.size + keep) return;
    const soon = (id: string) => { const c = p.clips.find((x) => x.id === id); return !!c && c.start - t > -0.05 && c.start - t < 2; };
    const spare = Array.from(this.videos.keys()).filter((id) => !visIds.has(id) && !soon(id))
      .sort((a, b) => (this.lastUsed.get(a) || 0) - (this.lastUsed.get(b) || 0));
    const drop = spare.slice(0, Math.max(0, this.videos.size - visIds.size - keep));
    if (!drop.length) return;
    for (const id of drop) {
      const v = this.videos.get(id)!; v.pause(); v.removeAttribute("src"); v.load();
      this.videos.delete(id); this.pending.delete(id); this.lastUsed.delete(id);
    }
    const gone = new Set(drop);
    this.comp?.forget(new Set(p.clips.map((c) => c.id).filter((id) => !gone.has(id))));
  }

  source = (c: Clip): TexImageSource | null => {
    if (c.kind === "image") return images.get(c.mediaId!) || null;
    const v = this.videos.get(c.id);
    return v && v.readyState >= 2 ? v : null;
  };

  requestRender() {
    if (this.renderQueued || useStore.getState().playing) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false; if (!this.comp) return;
      const { project, playhead } = useStore.getState();
      this.sync(playhead, false);
      const t0 = performance.now();
      this.draw(project, playhead);
      this.onFrame?.(performance.now() - t0);
    });
  }

  /** Draw one frame; if something in the project can't be drawn, say so once and keep the editor running. */
  private drawFailed = "";
  private draw(p: Project, t: number) {
    try { this.comp!.render(p, t, this.source); if (this.drawFailed) this.drawFailed = ""; }
    catch (e: any) {
      const msg = String(e?.message || e);
      if (msg !== this.drawFailed) {
        this.drawFailed = msg; logError("preview", e);
        useStore.getState().notify("The preview can't draw this frame (" + msg.slice(0, 80) + "). Undo the last change if it just happened.", "error");
      }
    }
  }

  /** Small JPEG of the current preview frame (for project thumbnails). Null if nothing visual is on screen. */
  snapshot(maxH = 360): string | null {
    if (!this.comp) return null;
    const { project, playhead } = useStore.getState();
    let t = playhead;
    const visualAt = (x: number) => Compositor.visibleClips(project, x).some((c) => c.kind === "text" || c.kind === "shape" || c.kind === "overlay" || c.kind === "adjust" || this.source(c));
    if (!visualAt(t)) { const first = project.clips.filter((c) => c.kind !== "audio").sort((a, b) => a.start - b.start)[0]; if (!first) return null; t = first.start + Math.min(0.5, first.duration / 2); if (!visualAt(t)) return null; }
    try { this.comp.render(project, t, this.source); } catch (e) { logError("snapshot", e); return null; }
    const src = this.comp.canvas; const h = Math.min(maxH, src.height); const w = Math.max(1, Math.round((h * src.width) / src.height));
    const c = document.createElement("canvas"); c.width = w; c.height = h; c.getContext("2d")!.drawImage(src, 0, 0, w, h);
    if (t !== playhead) this.requestRender();
    return c.toDataURL("image/jpeg", 0.82);
  }

  // ---------------------------------------------------------- transport
  async play() {
    const st = useStore.getState(); if (st.playing) return;
    const end = projectDuration(st.project); if (end <= 0) return;
    let t = st.playhead; if (t >= end - 0.05) t = 0;
    const ctx = audioCtx(); await ctx.resume();
    this.clock = { ctx0: ctx.currentTime + 0.06, t0: t };
    useStore.setState({ playing: true, playhead: t });
    this.lastProject = st.project;
    this.sync(t, true);
    this.scheduleAudio(t);
    this.lastTick = 0; this.slow = 0; this.fast = 0; this.recent = []; this.dynMin = 1;
    const loop = (ts: number) => {
      const s = useStore.getState(); if (!s.playing || !this.comp) return;
      this.pace(ts);
      const now = Math.max(this.clock.t0, this.clock.t0 + ctx.currentTime - this.clock.ctx0);
      const endNow = projectDuration(s.project);
      if (now >= endNow) { this.pause(); useStore.setState({ playhead: endNow }); return; }
      this.sync(now, true);
      const t0 = performance.now();
      this.draw(s.project, now);
      this.onFrame?.(performance.now() - t0);
      useStore.setState({ playhead: now });
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  pause() {
    cancelAnimationFrame(this.raf);
    this.stopAudio();
    for (const v of this.videos.values()) if (!v.paused) v.pause();
    if (useStore.getState().playing) useStore.setState({ playing: false });
    if (this.dyn !== 1) { this.dyn = 1; this.resize(); }
    this.requestRender();
  }
  toggle() { useStore.getState().playing ? this.pause() : this.play(); }
  seek(t: number) {
    const st = useStore.getState(); t = Math.max(0, t);
    if (st.playing) { this.clock = { ctx0: audioCtx().currentTime, t0: t }; useStore.setState({ playhead: t }); this.rescheduleAudio(); }
    else useStore.setState({ playhead: t });
  }

  // ---------------------------------------------------------- audio
  private fxNodes: AudioNode[] = [];
  private stopAudio() { for (const s of this.sources) { try { s.stop(); } catch {} s.disconnect(); } this.sources = []; for (const n of this.fxNodes) n.disconnect(); this.fxNodes = []; }
  private rescheduleAudio() {
    if (!useStore.getState().playing) return;
    const ctx = audioCtx(); const now = Math.max(this.clock.t0, this.clock.t0 + ctx.currentTime - this.clock.ctx0);
    this.stopAudio(); this.clock = { ctx0: ctx.currentTime + 0.03, t0: now }; this.scheduleAudio(now);
  }
  private scheduleAudio(t: number) {
    const ctx = audioCtx(); const p = useStore.getState().project; const base = this.clock.ctx0;
    const duck = duckCurve(p);
    for (const c of p.clips) {
      if (c.kind !== "audio" && c.kind !== "video") continue;
      const tr = p.tracks.find((x) => x.id === c.trackId); if (!tr || trackOff(p, tr) || c.muted || c.volume <= 0) continue;
      if ((c.ramp !== "none" || c.freeze !== undefined) && c.kind === "video") continue;
      const buf = audioBuffers.get(c.mediaId!); if (!buf) continue;
      if (clipEnd(c) <= t) continue;
      const startAt = Math.max(t, c.start); const local = startAt - c.start;
      const offset = c.in + local * c.speed; if (offset >= buf.duration) continue;
      const when = base + (startAt - t); const dur = (c.duration - local) * c.speed;
      const src = ctx.createBufferSource(); src.buffer = buf; src.playbackRate.value = c.speed;
      const g = ctx.createGain(); src.connect(g);
      const clipStartCtx = base + (c.start - t);
      // music under voices goes through one more gain that dips while they talk
      let out: AudioNode = ctx.destination;
      if (duck && roleOf(p, c) === "music" && dipsIn(duck, startAt, clipEnd(c))) {
        const dg = ctx.createGain(); dg.connect(ctx.destination); this.fxNodes.push(dg); out = dg;
        scheduleDuck(dg.gain, duck, startAt, clipEnd(c), (T) => base + (T - t));
      }
      if (hasAudioFx(c)) { this.fxNodes.push(g, ...buildFx(ctx, g, out, c.audioFx!, clipStartCtx, local, c.duration)); }
      else g.connect(out);
      // volume and fades, scheduled on the audio clock
      fadeGain(g.gain, c, local, c.duration, clipStartCtx, when);
      src.start(when, offset, Math.max(0.01, dur));
      this.sources.push(src);
    }
  }
}

export const player = new Player();
