// AI upscaling: swap a blurry, low-resolution clip for a sharper copy made by an AI model on this computer
// (see electron/upscaler.cjs). Only the part of the file the clip plays is upscaled; "Off" goes back to the original.
import { removeStabilize } from "./Stabilize";
import { useEffect } from "react";
import { create } from "zustand";
import { Sparkles, X, Undo2, ScanSearch } from "lucide-react";
import { useStore, uid } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import { Section } from "./controls";
import type { Clip } from "../types";

interface Job { id: string; clipId: string; p: number; eta?: number; device?: string }
export const useUpscale = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
const st = () => useStore.getState();

/** Microseconds the model needs per input pixel (measured on an M-series Mac's graphics chip; the processor is ~2× slower). */
const US_PER_PX = 6;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The part of the media file the clip plays, with a little room to trim. */
function range(c: Clip, dur: number) {
  const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
  const start = Math.max(0, a - 0.25), end = Math.min(dur || b + 0.25, b + 0.25);
  return { start, duration: Math.max(0.05, end - start) };
}

/** What the upscale of this clip would be: sizes in and out, frames, and a rough time in seconds. */
export function upscalePlan(c: Clip) {
  if (c.kind !== "video") return null;
  const m = st().project.media.find((x) => x.id === c.mediaId);
  if (!m || m.status !== "ready" || !m.width || m.cutoutOf) return null;
  const short = Math.min(m.width, m.height);
  const k = Math.min(1, 540 / short), inW = even(m.width * k), inH = even(m.height * k);
  const target = 1080, kk = Math.min(4, target / Math.min(inW, inH));
  const { duration } = range(c, m.duration);
  const fps = Math.min(60, m.fps || 30), frames = Math.max(1, Math.round(duration * fps));
  return { m, short, inW, inH, outW: even(inW * kk), outH: even(inH * kk), frames, seconds: (frames * inW * inH * US_PER_PX) / 1e6, worth: short < 1000 };
}

export const fmtWait = (s: number) => (s < 50 ? "under a minute" : s < 90 ? "about a minute" : `about ${Math.round(s / 60)} minutes`);
const pLabel = (short: number) => `${Math.round(short)}p`;

/** Make the clip sharper. Resolves with the new media id. */
export async function upscaleClip(clipId: string): Promise<string> {
  const c0 = st().project.clips.find((x) => x.id === clipId);
  if (!c0 || c0.kind !== "video") throw new Error("Pick a video clip");
  if (useUpscale.getState().jobs.some((j) => j.clipId === clipId)) throw new Error("That clip is already being made sharper");
  const plan = upscalePlan(c0);
  if (!plan) throw new Error("The clip's video hasn't finished importing");
  if (!plan.worth) throw new Error(`This clip is already ${pLabel(plan.short)}: it's sharp enough`);
  const { m } = plan;
  const { start, duration } = range(c0, m.duration);
  const jobId = uid("up_");
  useUpscale.setState((s) => ({ jobs: [...s.jobs, { id: jobId, clipId, p: 0 }] }));
  try {
    const r = await window.cw.upscale({ jobId, file: m.path, start, duration, fps: Math.min(60, m.fps || 30), width: m.width, height: m.height, target: 1080 });
    const [nm] = await importPaths([r.file]);
    if (!nm) throw new Error("The sharper version couldn't be added");
    st().updateMedia(nm.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (sharp ${pLabel(Math.min(r.outW, r.outH))})`, sharpOf: m.id });
    if (!st().project.clips.some((x) => x.id === clipId)) throw new Error("The clip was deleted while it was being made sharper");
    st().commit((p) => {
      const x = p.clips.find((y) => y.id === clipId)!;
      // it can't have changed media meanwhile without the user meaning it; keep their latest trim
      x.sharp = { mediaId: x.mediaId!, in: x.in, at: x.in - r.start, from: [m.width, m.height], to: [r.outW, r.outH] };
      x.mediaId = nm.id; x.in = x.in - r.start;
    });
    st().notify(`Sharper: ${pLabel(plan.short)} → ${pLabel(Math.min(r.outW, r.outH))}. “Off” in the clip panel goes back to the original.`, "ok");
    return nm.id;
  } finally {
    useUpscale.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}

/** Go back to the clip's original (blurrier) video. */
export function removeUpscale(clipId: string) {
  if (st().project.clips.find((y) => y.id === clipId)?.stable) removeStabilize(clipId);
  st().commit((p) => {
    const x = p.clips.find((y) => y.id === clipId); if (!x?.sharp) return;
    const sh = x.sharp;
    x.in = sh.in + (x.in - sh.at); x.mediaId = sh.mediaId; delete x.sharp;
  });
}

export function UpscaleSection({ c }: { c: Clip }) {
  const job = useUpscale((s) => s.jobs.find((j) => j.clipId === c.id));
  const busy = useUpscale((s) => s.jobs.length > 0);
  useStore((s) => s.project.media); // re-render when the media finishes loading
  useEffect(() => window.cw.onUpscaleProgress(({ jobId, p, phase, eta }) =>
    useUpscale.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, p, eta, device: phase } : j)) }))), []);
  const plan = upscalePlan(c);
  const run = () => upscaleClip(c.id).catch((e) => {
    const msg = cleanIpcError(e); if (msg === "cancelled") st().notify("Upscaling cancelled"); else st().notify(msg, /sharp enough/.test(msg) ? undefined : "error");
  });
  if (!c.sharp && !job && !plan?.worth) return null;
  return (
    <Section title="AI upscale" icon={<ScanSearch size={14} />} defaultOpen={!!job || !!c.sharp || !!plan?.worth}>
      {job ? (
        <div>
          <div className="sep-bar"><div style={{ width: `${Math.round(job.p * 100)}%` }} /></div>
          <div className="flex"><span className="hint grow">{job.p < 0.01 ? "Starting the AI model…" : `Sharpening… ${Math.round(job.p * 100)}%${job.eta ? `, ${fmtWait(job.eta)} left` : ""}`}</span>
            <button className="icon-btn sm" title="Cancel" onClick={() => window.cw.upscaleCancel(job.id)}><X size={13} /></button></div>
        </div>
      ) : c.sharp ? (
        <div className="flex" style={{ gap: 6 }}>
          <span className="hint grow">On: {pLabel(Math.min(...c.sharp.from))} → {pLabel(Math.min(...c.sharp.to))}</span>
          <button className="btn sm" onClick={() => removeUpscale(c.id)}><Undo2 size={13} />Off</button>
        </div>
      ) : plan ? (
        <>
          <button className="btn sm primary" disabled={busy} onClick={run}><Sparkles size={13} />Make sharper ({pLabel(plan.short)} → {pLabel(Math.min(plan.outW, plan.outH))})</button>
          <p className="hint">An AI model on your computer redraws this clip at a higher resolution: crisper edges and faces, less blur and blockiness. Takes {fmtWait(plan.seconds)}{plan.seconds > 60 ? " (shorter clips are quicker)" : ""}.</p>
        </>
      ) : null}
    </Section>
  );
}
