// Smooth slow-mo: swap a slowed-down clip for a version with made-up in-between frames (see electron/slowmo.cjs).
import { removeStabilize } from "./Stabilize";
import { useEffect } from "react";
import { create } from "zustand";
import { Sparkles, X, Undo2 } from "lucide-react";
import { useStore, uid } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { srcTime, rateAt } from "../engine/time";
import type { Clip } from "../types";

interface Job { id: string; clipId: string; p: number; mode: "flow" | "blend" }
export const useSlowmo = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
const st = () => useStore.getState();

/** The slowest the clip plays anywhere (ramps included), as a fraction of real time. */
export function slowestRate(c: Clip) {
  if (c.ramp === "none") return c.speed;
  let r = Infinity;
  for (let i = 0; i <= 64; i++) { const v = rateAt(c, (i / 64) * c.duration); if (v > 0.05) r = Math.min(r, v); }
  return Number.isFinite(r) ? r : c.speed;
}
/** Frame rate the in-between version needs so every exported frame is a real (or made-up) frame. */
export function smoothTargetFps(c: Clip) {
  const fps = Math.max(30, st().project.fps);
  return Math.min(240, Math.ceil(fps / Math.max(0.1, slowestRate(c))));
}
/** Is the clip slow enough (for its source frame rate) that smoothing would help? */
export function needsSmoothing(c: Clip) {
  if (c.kind !== "video") return false;
  const m = st().project.media.find((x) => x.id === (c.smooth?.mediaId || c.mediaId));
  return !!m && smoothTargetFps(c) > (m.fps || 30) * 1.1;
}

/**
 * Make the clip's slow motion smooth. mode "flow" estimates the movement and draws new frames (best, slower);
 * "blend" cross-fades neighbouring frames (fast, a little ghosty). Resolves with the new media id.
 */
export async function smoothSlowMo(clipId: string, mode: "flow" | "blend" = "flow"): Promise<string> {
  const c0 = st().project.clips.find((x) => x.id === clipId);
  if (!c0 || c0.kind !== "video") throw new Error("Pick a video clip");
  if (useSlowmo.getState().jobs.some((j) => j.clipId === clipId)) throw new Error("That clip is already being smoothed");
  const origId = c0.smooth?.mediaId || c0.mediaId!, origIn = c0.smooth ? c0.smooth.in + (c0.in - c0.smooth.at) : c0.in;
  const m = st().project.media.find((x) => x.id === origId);
  if (!m || m.status !== "ready") throw new Error("The clip's video hasn't finished importing");
  const fps = smoothTargetFps(c0);
  if (fps <= (m.fps || 30) * 1.1) throw new Error(`This clip is already smooth: its video has ${Math.round(m.fps)} frames a second, enough for ${c0.speed.toFixed(2)}× speed`);
  const base = { ...c0, in: origIn };
  const a = Math.min(srcTime(base, 0), srcTime(base, c0.duration)), b = Math.max(srcTime(base, 0), srcTime(base, c0.duration));
  const start = Math.max(0, a - 0.5), end = Math.min(m.duration || b + 0.5, b + 0.5);
  const jobId = uid("smo_");
  useSlowmo.setState((s) => ({ jobs: [...s.jobs, { id: jobId, clipId, p: 0, mode }] }));
  try {
    const r = await window.cw.slowmo({ jobId, file: m.path, start, duration: end - start, fps, mode });
    const [nm] = await importPaths([r.file]);
    if (!nm) throw new Error("The smooth version couldn't be added");
    st().updateMedia(nm.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (smooth ${fps}fps)`, smoothOf: m.id });
    if (!st().project.clips.some((x) => x.id === clipId)) throw new Error("The clip was deleted while it was being smoothed");
    st().commit((p) => {
      const x = p.clips.find((y) => y.id === clipId)!;
      const cur = x.smooth ? x.smooth.in + (x.in - x.smooth.at) : x.in; // the user may have trimmed meanwhile
      x.mediaId = nm.id; x.in = cur - start;
      x.smooth = { mediaId: origId, in: cur, at: x.in, mode, fps };
    });
    st().notify(`Smooth slow motion is on (${fps} frames a second${mode === "blend" ? ", blended" : ""}).`, "ok");
    return nm.id;
  } finally {
    useSlowmo.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}

/** Go back to the clip's original frames. */
export function removeSmoothing(clipId: string) {
  if (st().project.clips.find((y) => y.id === clipId)?.stable) removeStabilize(clipId);
  st().commit((p) => {
    const x = p.clips.find((y) => y.id === clipId); if (!x?.smooth) return;
    const sm = x.smooth;
    x.in = sm.in + (x.in - sm.at); x.mediaId = sm.mediaId; delete x.smooth;
  });
}

export function SmoothSlowMo({ c }: { c: Clip }) {
  const job = useSlowmo((s) => s.jobs.find((j) => j.clipId === c.id));
  useEffect(() => window.cw.onSlowmoProgress(({ jobId, p }) => useSlowmo.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, p } : j)) }))), []);
  const run = (mode: "flow" | "blend") => smoothSlowMo(c.id, mode).catch((e) => {
    const msg = cleanIpcError(e); if (msg === "cancelled") st().notify("Smooth slow motion cancelled"); else st().notify(msg, /already smooth/.test(msg) ? undefined : "error");
  });
  const slow = c.speed < 0.99 || c.ramp !== "none";
  if (!slow && !c.smooth) return null;
  return (
    <>
      <div className="h" style={{ marginTop: 14 }}>Smooth slow-mo</div>
      {job ? (
        <div>
          <div className="sep-bar"><div style={{ width: `${Math.round(job.p * 100)}%` }} /></div>
          <div className="flex"><span className="hint grow">{job.mode === "flow" ? "Drawing in-between frames" : "Blending frames"}… {Math.round(job.p * 100)}%</span>
            <button className="icon-btn sm" title="Cancel" onClick={() => window.cw.slowmoCancel(job.id)}><X size={13} /></button></div>
        </div>
      ) : c.smooth ? (
        <div className="flex" style={{ gap: 6 }}>
          <span className="hint grow">On: {c.smooth.fps} fps, {c.smooth.mode === "flow" ? "optical flow" : "frame blend"}</span>
          {needsSmoothing(c) && <button className="btn sm" title="Make it again for the new speed" onClick={() => run(c.smooth!.mode)}>Redo</button>}
          <button className="btn sm" onClick={() => removeSmoothing(c.id)}><Undo2 size={13} />Off</button>
        </div>
      ) : needsSmoothing(c) ? (
        <>
          <div className="flex" style={{ gap: 6 }}>
            <button className="btn sm grow" title="Works out how things move and draws new frames in between. Best result; takes a while." onClick={() => run("flow")}><Sparkles size={13} />Optical flow</button>
            <button className="btn sm grow" title="Fades between neighbouring frames. Fast, a little ghosty on quick motion." onClick={() => run("blend")}>Frame blend</button>
          </div>
          <p className="hint">Makes in-between frames so slowed-down footage doesn't stutter.</p>
        </>
      ) : <p className="hint">This clip's video has enough frames for this speed already.</p>}
    </>
  );
}
