// Stabiliser: swap a shaky clip for a steadied copy of the part it uses (see electron/stabilize.cjs). Works on whatever
// the clip plays now (an upscaled or smooth slow-mo copy included); "Off" goes back to exactly that.
import { useEffect, useState } from "react";
import { create } from "zustand";
import { Undo2, X, Waves } from "lucide-react";
import { useStore, uid } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import { Section, Seg } from "./controls";
import type { Clip } from "../types";

export type Strength = "light" | "medium" | "strong" | "tripod";
export const STRENGTHS: { v: Strength; l: string; hint: string }[] = [
  { v: "light", l: "Light", hint: "Takes out small jitters, keeps the camera's own moves" },
  { v: "medium", l: "Medium", hint: "Smooth handheld look (best for most shots)" },
  { v: "strong", l: "Strong", hint: "Very smooth, like a gimbal" },
  { v: "tripod", l: "Locked", hint: "Holds the camera still, like a tripod" },
];
interface Job { id: string; clipId: string; p: number }
export const useStabilize = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
const st = () => useStore.getState();

export const canStabilize = (c?: Clip) => {
  if (!c || c.kind !== "video" || c.freeze !== undefined) return false;
  const m = st().project.media.find((x) => x.id === c.mediaId);
  return !!m && m.status === "ready" && m.kind === "video" && !/\.cutout\.webm$/.test(m.path);
};

/** Steady a clip. Resolves when the clip plays the steadied copy. */
export async function stabilizeClip(clipId: string, strength: Strength = "medium"): Promise<void> {
  let c0 = st().project.clips.find((x) => x.id === clipId);
  if (!canStabilize(c0)) throw new Error("Pick a video clip that has finished importing");
  if (useStabilize.getState().jobs.some((j) => j.clipId === clipId)) throw new Error("That clip is already being steadied");
  if (c0!.stable) { removeStabilize(clipId); c0 = st().project.clips.find((x) => x.id === clipId)!; } // redo from what it played before
  const c = c0!; const m = st().project.media.find((x) => x.id === c.mediaId)!;
  const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
  // a second either side, so a trim later still has steadied footage (and the smoothing has room at the ends)
  const start = Math.max(0, a - 1), end = Math.min(m.duration || b + 1, b + 1);
  const jobId = uid("stb_");
  useStabilize.setState((s) => ({ jobs: [...s.jobs, { id: jobId, clipId, p: 0 }] }));
  try {
    const r = await window.cw.stabilize({ jobId, file: m.path, start, duration: end - start, strength });
    const [nm] = await importPaths([r.file]);
    if (!nm) throw new Error("The steadied copy couldn't be added");
    st().updateMedia(nm.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (steady)`, steadyOf: m.id });
    if (!st().project.clips.some((x) => x.id === clipId)) throw new Error("The clip was deleted while it was being steadied");
    st().commit((p) => {
      const x = p.clips.find((y) => y.id === clipId)!;
      x.stable = { mediaId: x.mediaId!, in: x.in, at: x.in - start, strength };
      x.mediaId = nm.id; x.in = x.in - start;
    });
    st().notify("The clip is steady now.", "ok");
  } finally {
    useStabilize.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}

/** Back to what the clip played before it was steadied (keeping any trim made since). */
export function removeStabilize(clipId: string) {
  st().commit((p) => {
    const x = p.clips.find((y) => y.id === clipId); if (!x?.stable) return;
    const s = x.stable; x.in = s.in + (x.in - s.at); x.mediaId = s.mediaId; delete x.stable;
  });
}

export function StabilizeSection({ c }: { c: Clip }) {
  const job = useStabilize((s) => s.jobs.find((j) => j.clipId === c.id));
  const [strength, setStrength] = useState<Strength>(c.stable?.strength || "medium");
  useEffect(() => window.cw.onStabilizeProgress?.(({ jobId, p }) => useStabilize.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, p } : j)) }))), []);
  if (!canStabilize(c) && !c.stable) return null;
  const run = (k: Strength) => stabilizeClip(c.id, k).catch((e) => { const msg = cleanIpcError(e); st().notify(msg === "cancelled" ? "Stabilising cancelled" : msg, msg === "cancelled" ? undefined : "error"); });
  const hint = STRENGTHS.find((s) => s.v === strength)?.hint;
  return (
    <Section title="Stabilise" icon={<Waves size={14} />} defaultOpen={!!c.stable || !!job}>
      {job ? (
        <div>
          <div className="sep-bar"><div style={{ width: `${Math.round(job.p * 100)}%` }} /></div>
          <div className="flex"><span className="hint grow">{job.p < 0.4 ? "Measuring the shake" : "Steadying"}… {Math.round(job.p * 100)}%</span>
            <button className="icon-btn sm" title="Cancel" onClick={() => window.cw.stabilizeCancel(job.id)}><X size={13} /></button></div>
        </div>
      ) : <>
        <div className="row"><label>Strength</label><Seg value={strength} onChange={(v) => setStrength(v as Strength)} options={STRENGTHS.map((s) => ({ v: s.v, l: s.l }))} /></div>
        {c.stable ? (
          <div className="flex" style={{ gap: 6 }}>
            <span className="hint grow">On: {STRENGTHS.find((s) => s.v === c.stable!.strength)?.l.toLowerCase()}</span>
            {strength !== c.stable.strength && <button className="btn sm" onClick={() => run(strength)}>Redo</button>}
            <button className="btn sm" onClick={() => removeStabilize(c.id)}><Undo2 size={13} />Off</button>
          </div>
        ) : <button className="btn sm" style={{ width: "100%" }} onClick={() => run(strength)}><Waves size={13} />Steady this clip</button>}
        <p className="hint">{hint}. Zooms in a little to hide the moving edges.</p>
      </>}
    </Section>
  );
}
