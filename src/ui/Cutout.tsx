// Subject cutout: an AI model on this Mac cuts the people out of a clip (see electron/matter.cjs).
// "behind": text goes behind the person (the cutout plays on a track in front of the text).
// "remove": the clip's background becomes transparent (whatever is on the tracks below shows through).
import { useEffect } from "react";
import { create } from "zustand";
import { UserRound, X, Loader2 } from "lucide-react";
import { useStore, uid, makeTrack } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import { addTextClip } from "./actions";
import type { Clip, Project } from "../types";

export type CutoutMode = "behind" | "remove";
interface Job { id: string; label: string; p: number; phase: string }
export const useCutout = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
const patchJob = (id: string, patch: Partial<Job>) => useCutout.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) }));
const st = () => useStore.getState();

/** Can this clip be cut out? (a ready video clip that isn't already a cutout) */
export function canCutout(c?: Clip) {
  if (!c || c.kind !== "video") return false;
  const m = st().project.media.find((x) => x.id === c.mediaId);
  return !!m && m.status === "ready" && !m.cutoutOf && m.width > 0;
}
/** Is there already a cutout of this clip in front of the text? */
const cutoutTrackOf = (p: Project, c: Clip) => p.clips.find((x) => x.cutoutFrom === c.id && p.tracks.find((t) => t.id === x.trackId)?.front);

let queue: Promise<unknown> = Promise.resolve();
const cancelled = new Set<string>();
export function cancelCutout(jobId: string) { cancelled.add(jobId); window.cw.cutoutCancel(jobId).catch(() => {}); }

/**
 * Cut the subject out of a clip. "behind" puts a cut-out copy on a track in front of the text, so text sits
 * behind the person; "remove" swaps the clip's own picture for the cut-out one (transparent background).
 */
export function cutoutSubject(clipId: string, mode: CutoutMode = "behind"): Promise<{ cutoutClipId: string; textClipId?: string }> {
  const c = st().project.clips.find((x) => x.id === clipId);
  const m = c && st().project.media.find((x) => x.id === c.mediaId);
  if (!c || !m || !canCutout(c)) { st().notify("Pick a video clip to cut out"); return Promise.reject(new Error("That clip can't be cut out (pick a video clip that has finished loading)")); }
  const jobId = uid("cut_");
  const label = c.label || m.name;
  useCutout.setState((s) => ({ jobs: [...s.jobs, { id: jobId, label, p: 0, phase: "waiting" }] }));
  const run = async () => {
    if (cancelled.has(jobId)) throw new Error("cancelled");
    // only the part of the file the clip plays (plus a little room to trim)
    const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
    const start = Math.max(0, a - 0.5), end = Math.min(m.duration || b + 0.5, b + 0.5);
    patchJob(jobId, { phase: "reading" });
    const r = await window.cw.cutout({ jobId, file: m.path, start, duration: end - start, fps: Math.min(60, m.fps || st().project.fps || 30), width: m.width, height: m.height });
    patchJob(jobId, { p: 1, phase: "adding" });
    const [media] = await importPaths([r.file]);
    if (!media) throw new Error("The cutout couldn't be added");
    st().updateMedia(media.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (cutout)`, cutoutOf: m.id });
    const cur = st().project.clips.find((x) => x.id === clipId);
    if (!cur) throw new Error("The clip was deleted while it was being cut out");

    let cutoutClipId = "", textClipId: string | undefined;
    st().commit((p) => {
      const src = p.clips.find((x) => x.id === clipId)!;
      if (mode === "remove") {
        src.mediaId = media.id; src.in = src.in - r.start; src.cutoutFrom = src.cutoutFrom || src.id; cutoutClipId = src.id; return;
      }
      // one front track per stack of cutouts that don't overlap in time
      const overlaps = (tid: string) => p.clips.some((x) => x.trackId === tid && x.start < src.start + src.duration - 1e-3 && x.start + x.duration > src.start + 1e-3);
      let t = p.tracks.find((x) => x.kind === "video" && x.front && !overlaps(x.id));
      if (!t) { const n = p.tracks.filter((x) => x.front).length; t = { ...makeTrack("video", n ? `Cutout ${n + 1}` : "Cutout"), front: true }; p.tracks.unshift(t); }
      const n: Clip = { ...structuredClone(src), id: uid("c_"), trackId: t.id, mediaId: media.id, in: src.in - r.start, muted: true, volume: 0, label: `${label} (cutout)`, cutoutFrom: src.id };
      // the copy has no neighbour to transition from; its own fades/animations keep it lined up with the original
      p.clips.push(n); cutoutClipId = n.id;
    });
    if (mode === "behind") {
      // no text over this clip yet? add one so the effect is visible straight away
      const p = st().project; const cc = p.clips.find((x) => x.id === clipId)!;
      const hasText = p.clips.some((x) => x.kind === "text" && x.start < cc.start + cc.duration && x.start + x.duration > cc.start);
      if (!hasText) {
        const before = new Set(p.clips.map((x) => x.id));
        addTextClip("impact", cc.start, undefined);
        const added = st().project.clips.find((x) => !before.has(x.id) && x.kind === "text");
        if (added) {
          textClipId = added.id;
          st().commit((pp) => { const tc = pp.clips.find((x) => x.id === added.id)!; tc.duration = cc.duration; if (tc.text) { tc.text.content = "BEHIND"; tc.text.style = { ...tc.text.style, size: Math.max(tc.text.style.size, 340), stroke: 0, y: 0.2 }; } });
        }
      }
    }
    st().select([cutoutClipId]);
    st().notify(mode === "behind"
      ? `Cut out ${label}. Text on the timeline now sits behind them${textClipId ? " (we added “BEHIND” so you can see it: double-click to change it)" : ""}.`
      : `Removed the background from ${label}. Anything on the tracks below now shows through.`, "ok");
    return { cutoutClipId, textClipId };
  };
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  return job.catch((e) => {
    const msg = cleanIpcError(e);
    if (msg === "cancelled") st().notify("Cutout cancelled");
    else st().notify("Couldn't cut out the subject: " + msg, "error");
    throw new Error(msg);
  }).finally(() => { cancelled.delete(jobId); useCutout.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) })); });
}

/** Menu / shortcut: cut out the selected video clip(s). */
export function cutoutSelection(mode: CutoutMode = "behind") {
  const s = st(); const cs = s.project.clips.filter((x) => s.selection.includes(x.id) && canCutout(x));
  if (!cs.length) { s.notify("Select a video clip with a person in it first"); return; }
  for (const c of cs) {
    if (mode === "behind" && cutoutTrackOf(s.project, c)) { s.notify("That clip already has a cutout in front of the text"); continue; }
    cutoutSubject(c.id, mode).catch(() => {});
  }
}

const PHASE: Record<string, string> = { waiting: "Waiting…", reading: "Reading the video…", cutting: "Finding the person…", saving: "Saving…", adding: "Adding to your edit…", done: "Finishing…" };

export function CutoutStatus() {
  const jobs = useCutout((s) => s.jobs);
  useEffect(() => window.cw.onCutoutProgress(({ jobId, p, phase }) => patchJob(jobId, { p, phase })), []);
  if (!jobs.length) return null;
  return (
    <div className="sep-status">
      {jobs.map((j) => (
        <div key={j.id} className="sep-job">
          <div className="flex">
            {j.phase === "waiting" ? <Loader2 size={14} className="spin" /> : <UserRound size={14} color="var(--accent2)" />}
            <b className="grow ellipsis">{j.label}</b>
            <button className="icon-btn sm" title="Cancel" onClick={() => cancelCutout(j.id)}><X size={13} /></button>
          </div>
          <div className="sep-bar"><div style={{ width: `${Math.round(j.p * 100)}%` }} /></div>
          <div className="hint">{PHASE[j.phase] || "Working…"} {j.phase === "cutting" ? `${Math.round(j.p * 100)}%` : ""}</div>
        </div>
      ))}
    </div>
  );
}
