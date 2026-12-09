// Motion tracking: click a spot in a video clip, Cutlyn follows it through the clip (electron/tracker.cjs),
// and text, stickers or other clips can then move with it (Clip.follow, applied in the compositor).
import { useEffect } from "react";
import { create } from "zustand";
import { Crosshair, X, Loader2 } from "lucide-react";
import { useStore, uid } from "../state/store";
import { cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import { frameToMedia, trackScreenPos } from "../engine/compositor";
import { player } from "../engine/player";
import { addTextClip } from "./actions";
import type { Clip } from "../types";

interface Job { id: string; clipId: string; label: string; p: number; phase: string }
export const useTracking = create<{ picking: string | null; jobs: Job[] }>(() => ({ picking: null, jobs: [] }));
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

/** Step 1: let the user click the spot to follow in the preview. */
export function startPicking(clipId: string) {
  const s = st(); const c = s.project.clips.find((x) => x.id === clipId);
  if (!canTrack(c)) { s.notify("Pick a video clip that has finished loading"); return; }
  s.select([clipId]);
  if (!clipAt(c!, s.playhead)) { player.pause(); player.seek(c!.start + Math.min(c!.duration / 2, 0.3)); }
  useTracking.setState({ picking: clipId });
}
export const stopPicking = () => useTracking.setState({ picking: null });

/**
 * Track the spot at screen point (fx, fy) (fractions of the frame) of clip `clipId` as it looks at timeline time T.
 * Resolves when the track is saved on the clip.
 */
export async function trackPoint(clipId: string, fx: number, fy: number, T = st().playhead) {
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
    const r = await window.cw.track({ jobId, file: m.path, start, duration: end - start, fps: Math.min(30, m.fps || 30), width: m.width, height: m.height, at, px: u, py: v });
    if (!st().project.clips.some((x) => x.id === clipId)) throw new Error("The clip was deleted while it was being tracked");
    st().commit((pp) => { const x = pp.clips.find((y) => y.id === clipId)!; x.track = { pts: r.pts, fps: r.fps, at }; });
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

/** Full-size layer over the preview canvas: crosshair while picking, a dot on the tracked spot otherwise. */
export function TrackOverlay({ w, h }: { w: number; h: number }) {
  const picking = useTracking((s) => s.picking);
  const T = useStore((s) => s.playhead);
  const p = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  useEffect(() => {
    if (!picking) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); stopPicking(); } };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [picking]);

  if (picking) {
    return (
      <div className="track-pick" onPointerDown={(e) => {
        e.stopPropagation(); e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        trackPoint(picking, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height).catch(() => {});
      }}>
        <div className="track-hint"><Crosshair size={14} />Click the spot to follow (a chest, a face, a logo) · Esc to cancel</div>
      </div>
    );
  }
  // show the tracked spot for the selected clip (or the clip it follows)
  const c = p.clips.find((x) => x.id === sel[0]);
  const tc = c?.track ? c : c?.follow ? p.clips.find((x) => x.id === c.follow!.clipId) : undefined;
  if (!tc?.track || !clipAt(tc, T)) return null;
  const pos = trackScreenPos(p, tc, T); if (!pos) return null;
  return <div className="track-dot" style={{ left: pos[0] * w, top: pos[1] * h, opacity: pos[2] < 0.4 ? 0.35 : 1 }} title="Tracked spot" />;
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
