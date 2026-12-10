// Motion tracking: click a spot in a video clip, Cutlyn follows it through the clip (electron/tracker.cjs),
// and text, stickers or other clips can then move with it (Clip.follow, applied in the compositor).
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Crosshair, X, Loader2 } from "lucide-react";
import { useStore, uid } from "../state/store";
import { cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import { frameToMedia, mediaToFrame, trackScreenPos } from "../engine/compositor";
import { player } from "../engine/player";
import { addTextClip } from "./actions";
import type { Clip } from "../types";

interface Job { id: string; clipId: string; label: string; p: number; phase: string }
/** picking: the clip waiting for the user to show what to follow; fix = re-track from the playhead on, keeping the part before */
export const useTracking = create<{ picking: string | null; fix: boolean; jobs: Job[] }>(() => ({ picking: null, fix: false, jobs: [] }));
const st = () => useStore.getState();
const patch = (id: string, p: Partial<Job>) => useTracking.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));

export function canTrack(c?: Clip) {
  if (!c || c.kind !== "video") return false;
  const m = st().project.media.find((x) => x.id === c.mediaId);
  return !!m && m.status === "ready" && m.width > 0;
}
const clipAt = (c: Clip, T: number) => T >= c.start && T < c.start + c.duration;
/** Tracked clips the given clip could follow (they overlap it in time), nearest first. */
export function trackedClipsFor(c: Clip) {
  const p = st().project;
  return p.clips.filter((x) => x.id !== c.id && x.track?.pts.length && x.start < c.start + c.duration && x.start + x.duration > c.start);
}

/** Step 1: let the user click the spot (or drag a box around the thing) to follow in the preview. */
export function startPicking(clipId: string, fix = false) {
  const s = st(); const c = s.project.clips.find((x) => x.id === clipId);
  if (!canTrack(c)) { s.notify("Pick a video clip that has finished loading"); return; }
  s.select([clipId]);
  if (fix && !c!.track) fix = false;
  if (!clipAt(c!, s.playhead)) { player.pause(); player.seek(c!.start + Math.min(c!.duration / 2, 0.3)); }
  else player.pause();
  useTracking.setState({ picking: clipId, fix });
}
export const stopPicking = () => useTracking.setState({ picking: null, fix: false });

/**
 * Track the spot at screen point (fx, fy) (fractions of the frame) of clip `clipId` as it looks at timeline time T.
 * box: the size of what to follow, [width, height] as fractions of the frame (a box the user drew); none = a normal spot.
 * fix: only re-track from T on and keep the earlier part of the existing track (for when it slipped).
 * Resolves when the track is saved on the clip.
 */
export async function trackPoint(clipId: string, fx: number, fy: number, T = st().playhead, opts: { box?: [number, number]; fix?: boolean } = {}) {
  stopPicking();
  const p = st().project; const c = p.clips.find((x) => x.id === clipId);
  const m = c && p.media.find((x) => x.id === c.mediaId);
  if (!c || !m || !canTrack(c)) throw new Error("Pick a video clip that has finished loading");
  const Tc = Math.max(c.start, Math.min(c.start + c.duration - 1e-3, T));
  const [u, v] = frameToMedia(p, c, Tc, fx, fy);
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) throw new Error("That spot is outside the clip's picture. Click on the video itself");
  const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
  const start = Math.max(0, a - 0.1), end = Math.min(m.duration || b + 0.1, b + 0.1);
  const jobId = uid("trk_");
  useTracking.setState((s) => ({ jobs: [...s.jobs, { id: jobId, clipId, label: c.label || m.name, p: 0, phase: "reading" }] }));
  try {
    const at = srcTime(c, Tc - c.start);
    // the box in picture fractions (the clip may be zoomed, moved or cropped on screen)
    let bw = 0, bh = 0;
    if (opts.box && opts.box[0] > 0.005 && opts.box[1] > 0.005) {
      const [u0, v0] = frameToMedia(p, c, Tc, fx - opts.box[0] / 2, fy - opts.box[1] / 2), [u1, v1] = frameToMedia(p, c, Tc, fx + opts.box[0] / 2, fy + opts.box[1] / 2);
      bw = Math.min(0.6, Math.abs(u1 - u0)); bh = Math.min(0.6, Math.abs(v1 - v0));
    }
    // a fix only re-tracks from here on (forwards through the footage); a reversed clip is simply re-tracked whole
    const fix = !!opts.fix && !!c.track?.pts.length && !c.reversed;
    const s0 = fix ? Math.max(start, at - 0.05) : start;
    const r = await window.cw.track({ jobId, file: m.path, start: s0, duration: end - s0,
      fps: Math.min(30, m.fps || 30), width: m.width, height: m.height, at, px: u, py: v, bw, bh, forwardOnly: fix });
    if (!st().project.clips.some((x) => x.id === clipId)) throw new Error("The clip was deleted while it was being tracked");
    st().commit((pp) => {
      const x = pp.clips.find((y) => y.id === clipId)!;
      if (fix && x.track) {
        const keep = x.track.pts.filter((q) => q[0] < at - 1e-4), add = r.pts.filter((q) => q[0] >= at - 1e-4);
        x.track = { ...x.track, pts: [...keep, ...add].sort((a1, b1) => a1[0] - b1[0]), box: bw ? [bw, bh] : x.track.box };
      } else x.track = { pts: r.pts, fps: r.fps, at, ...(bw ? { box: [bw, bh] as [number, number] } : {}) };
    });
    // how much of the clip it held on to
    const inClip = r.pts.filter((q) => q[0] >= a && q[0] <= b); const lost = inClip.filter((q) => q[3] < 0.4).length / Math.max(1, inClip.length);
    st().notify(lost > 0.25 ? `Tracked, but it lost the spot for ${Math.round(lost * 100)}% of the clip. Try a spot with more detail (an eye, a logo, an edge).` : "Tracked. Now add text that follows it, or make any clip follow it.", lost > 0.25 ? "info" : "ok");
    return { lostFraction: +lost.toFixed(2), samples: r.pts.length };
  } catch (e) {
    const msg = cleanIpcError(e);
    st().notify(msg === "cancelled" ? "Tracking cancelled" : "Couldn't track that: " + msg, msg === "cancelled" ? undefined : "error");
    throw new Error(msg);
  } finally {
    useTracking.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}

/** Make clip `clipId` move with `targetId`'s tracked point, keeping where it is now (at time T) as its place. */
export function followTrack(clipId: string, targetId: string | null, T = st().playhead) {
  const p = st().project;
  if (!targetId) { st().commit((pp) => { const x = pp.clips.find((y) => y.id === clipId); if (x) delete x.follow; }); return; }
  const tc = p.clips.find((x) => x.id === targetId); const c = p.clips.find((x) => x.id === clipId);
  if (!c || !tc?.track) throw new Error("That clip has no motion track yet");
  if (c.id === tc.id) throw new Error("A clip can't follow itself");
  // reference time: inside both clips if possible, so "where it is now" is what the user sees
  const lo = Math.max(c.start, tc.start), hi = Math.min(c.start + c.duration, tc.start + tc.duration);
  const Tr = T >= lo && T < hi ? T : lo < hi ? lo : tc.start;
  const pos = trackScreenPos(p, tc, Tr)!;
  st().commit((pp) => { const x = pp.clips.find((y) => y.id === clipId)!; x.follow = { clipId: targetId, ref: [pos[0], pos[1]] }; });
}

/** Add a text clip over the tracked clip, placed on the tracked spot and following it. */
export function addFollowingText(targetId: string, content = "TEXT", presetId = "villainGlow") {
  const p = st().project; const tc = p.clips.find((x) => x.id === targetId);
  if (!tc?.track) throw new Error("That clip has no motion track yet");
  const T = clipAt(tc, st().playhead) ? st().playhead : tc.start;
  const pos = trackScreenPos(p, tc, T)!;
  const before = new Set(p.clips.map((x) => x.id));
  addTextClip(presetId, tc.start);
  const added = st().project.clips.find((x) => !before.has(x.id) && x.kind === "text");
  if (!added) throw new Error("Couldn't add the text");
  st().commit((pp) => {
    const x = pp.clips.find((y) => y.id === added.id)!;
    x.duration = tc.duration;
    if (x.text) { x.text.content = content; x.text.style = { ...x.text.style, x: pos[0], y: pos[1] }; }
    x.follow = { clipId: targetId, ref: [pos[0], pos[1]] };
  });
  st().select([added.id]);
  return added.id;
}

export function clearTrack(clipId: string) {
  st().commit((pp) => {
    const x = pp.clips.find((y) => y.id === clipId); if (x) delete x.track;
    for (const y of pp.clips) if (y.follow?.clipId === clipId) delete y.follow;
  });
}

// ------------------------------------------------------------------ preview overlays

/** Full-size layer over the preview canvas: drag a box (or click) while picking; the tracked spot, its box and path otherwise. */
export function TrackOverlay({ w, h }: { w: number; h: number }) {
  const picking = useTracking((s) => s.picking);
  const fix = useTracking((s) => s.fix);
  const T = useStore((s) => s.playhead);
  const p = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const setD = (d: typeof dragRef.current) => { dragRef.current = d; setDrag(d); };
  useEffect(() => {
    if (!picking) { dragRef.current = null; setDrag(null); return; }
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setDrag(null); stopPicking(); } };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [picking]);

  if (picking) {
    const at = (e: React.PointerEvent) => { const r = box.current!.getBoundingClientRect(); return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height] as const; };
    return (
      <div ref={box} className="track-pick"
        onPointerDown={(e) => { e.stopPropagation(); e.preventDefault(); try { (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); } catch { /* not a real pointer */ } const [x, y] = at(e); setD({ x0: x, y0: y, x1: x, y1: y }); }}
        onPointerMove={(e) => { const d = dragRef.current; if (!d) return; const [x, y] = at(e); setD({ ...d, x1: x, y1: y }); }}
        onPointerUp={() => {
          const d = dragRef.current; if (!d) return; setD(null);
          const bw = Math.abs(d.x1 - d.x0), bh = Math.abs(d.y1 - d.y0);
          // a tiny drag is a click: a normal-sized spot
          const isBox = bw * w > 12 && bh * h > 12;
          const cx = isBox ? (d.x0 + d.x1) / 2 : d.x0, cy = isBox ? (d.y0 + d.y1) / 2 : d.y0;
          trackPoint(picking, cx, cy, st().playhead, { box: isBox ? [bw, bh] : undefined, fix }).catch(() => {});
        }}>
        {drag && <div className="track-box drawing" style={{ left: Math.min(drag.x0, drag.x1) * w, top: Math.min(drag.y0, drag.y1) * h, width: Math.abs(drag.x1 - drag.x0) * w, height: Math.abs(drag.y1 - drag.y0) * h }} />}
        <div className="track-hint"><Crosshair size={14} />{fix
          ? "Show where the spot really is now: drag a box around it or click it. It re-tracks from here on · Esc to cancel"
          : "Drag a box around what to follow (a face, a hand, a logo) or click a spot · Esc to cancel"}</div>
      </div>
    );
  }
  // the tracked spot of the selected clip (or of the clip it follows), its box, and its path around the playhead
  const c = p.clips.find((x) => x.id === sel[0]);
  const tc = c?.track ? c : c?.follow ? p.clips.find((x) => x.id === c.follow!.clipId) : undefined;
  if (!tc?.track || !clipAt(tc, T)) return null;
  const pos = trackScreenPos(p, tc, T); if (!pos) return null;
  const path: string[] = []; const lost: [number, number][] = [];
  for (let k = -30; k <= 30; k++) {
    const t = T + k / 15; if (t < tc.start || t >= tc.start + tc.duration) continue;
    const q = trackScreenPos(p, tc, t); if (!q) continue;
    path.push(`${(q[0] * w).toFixed(1)},${(q[1] * h).toFixed(1)}`); if (q[2] < 0.4) lost.push([q[0] * w, q[1] * h]);
  }
  let bx = 0, by = 0;
  if (tc.track.box) {
    // the box's size on screen: map its corners from the picture through the clip's current placement
    const Tc = Math.max(tc.start, Math.min(tc.start + tc.duration - 1e-3, T));
    const [u, v] = samplePathAt(tc, Tc);
    const a = mediaToFrame(p, tc, Tc, u - tc.track.box[0] / 2, v - tc.track.box[1] / 2), b = mediaToFrame(p, tc, Tc, u + tc.track.box[0] / 2, v + tc.track.box[1] / 2);
    bx = Math.abs(b[0] - a[0]) * w; by = Math.abs(b[1] - a[1]) * h;
  }
  return (
    <>
      <svg className="track-path" width={w} height={h}>
        <polyline points={path.join(" ")} />
        {lost.map(([x, y], i) => <circle key={i} cx={x} cy={y} r={2.5} />)}
      </svg>
      {bx > 0 && <div className="track-box" style={{ left: pos[0] * w - bx / 2, top: pos[1] * h - by / 2, width: bx, height: by, opacity: pos[2] < 0.4 ? 0.4 : 1 }} />}
      <div className="track-dot" style={{ left: pos[0] * w, top: pos[1] * h, opacity: pos[2] < 0.4 ? 0.35 : 1 }} title={pos[2] < 0.4 ? "Lost the spot here: use Fix from here" : "Tracked spot"} />
    </>
  );
}
/** The tracked spot's place in the picture (fractions) at timeline time T. */
function samplePathAt(tc: Clip, T: number): [number, number] {
  const pts = tc.track!.pts; const s = srcTime(tc, T - tc.start);
  let i = pts.findIndex((q) => q[0] >= s); if (i < 0) i = pts.length - 1; if (i === 0) return [pts[0][1], pts[0][2]];
  const a = pts[i - 1], b = pts[i]; const f = b[0] > a[0] ? Math.max(0, Math.min(1, (s - a[0]) / (b[0] - a[0]))) : 0;
  return [a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
}

const PHASE: Record<string, string> = { reading: "Reading the video…", tracking: "Following the spot…", done: "Finishing…" };
export function TrackingStatus() {
  const jobs = useTracking((s) => s.jobs);
  useEffect(() => window.cw.onTrackProgress(({ jobId, p, phase }) => patch(jobId, { p, phase })), []);
  if (!jobs.length) return null;
  return (
    <div className="sep-status">
      {jobs.map((j) => (
        <div key={j.id} className="sep-job">
          <div className="flex">
            {j.p === 0 ? <Loader2 size={14} className="spin" /> : <Crosshair size={14} color="var(--accent2)" />}
            <b className="grow ellipsis">Tracking {j.label}</b>
            <button className="icon-btn sm" title="Cancel" onClick={() => window.cw.trackCancel(j.id).catch(() => {})}><X size={13} /></button>
          </div>
          <div className="sep-bar"><div style={{ width: `${Math.round(j.p * 100)}%` }} /></div>
          <div className="hint">{PHASE[j.phase] || "Working…"}</div>
        </div>
      ))}
    </div>
  );
}
export { mediaToFrame, trackScreenPos } from "../engine/compositor";
