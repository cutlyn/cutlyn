// Separate a clip's sound into voice and music (runs on this Mac; see electron/separator.cjs).
import { useEffect } from "react";
import { create } from "zustand";
import { AudioLines, X, Loader2 } from "lucide-react";
import { useStore, uid, clipEnd, makeTrack } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import type { Clip } from "../types";

export type SeparateMode = "split" | "voice" | "music";
interface Job { id: string; label: string; p: number; phase: string }
export const useSeparation = create<{ jobs: Job[] }>(() => ({ jobs: [] }));
const patchJob = (id: string, patch: Partial<Job>) => useSeparation.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...patch } : j)) }));
const st = () => useStore.getState();

/** Can this clip be separated? (a video or audio clip whose file has sound) */
export function canSeparate(c?: Clip) {
  if (!c || (c.kind !== "video" && c.kind !== "audio")) return false;
  const m = st().project.media.find((x) => x.id === c.mediaId);
  return !!m && m.hasAudio && m.status === "ready";
}

let queue: Promise<unknown> = Promise.resolve();
const cancelled = new Set<string>();
export function cancelSeparation(jobId: string) { cancelled.add(jobId); window.cw.separateCancel(jobId).catch(() => {}); }

/**
 * Split a clip's sound into voice and music. "split" adds both on their own audio tracks, "voice" keeps only
 * the voice, "music" keeps everything but the voice. The original clip is muted, not removed.
 */
export function separateVoice(clipId: string, mode: SeparateMode = "split"): Promise<{ voiceClipId?: string; musicClipId?: string }> {
  const c = st().project.clips.find((x) => x.id === clipId);
  const m = c && st().project.media.find((x) => x.id === c.mediaId);
  if (!c || !m || !canSeparate(c)) { st().notify("Pick a video or audio clip that has sound"); return Promise.reject(new Error("That clip has no sound to separate")); }
  const jobId = uid("sep_");
  const label = c.label || m.name;
  useSeparation.setState((s) => ({ jobs: [...s.jobs, { id: jobId, label, p: 0, phase: "waiting" }] }));
  const run = async () => {
    if (cancelled.has(jobId)) throw new Error("cancelled");
    // only the part of the file the clip plays (plus a little room to trim), unless that's most of it anyway
    const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
    let start = Math.max(0, Math.floor(a - 2)), end = Math.min(m.duration || b + 2, Math.ceil(b + 2));
    if (end - start > 0.85 * m.duration) { start = 0; end = 0; }
    patchJob(jobId, { phase: "reading" });
    const r = await window.cw.separate({ jobId, file: m.path, start, duration: end > 0 ? end - start : 0 });
    patchJob(jobId, { p: 1, phase: "adding" });
    const wanted = mode === "split" ? [r.voice, r.music] : mode === "voice" ? [r.voice] : [r.music];
    const media = await importPaths(wanted);
    if (media.some((x) => !x)) throw new Error("The separated sound couldn't be added");
    const [first, second] = media as NonNullable<(typeof media)[number]>[];
    const voiceMedia = mode === "music" ? undefined : first, musicMedia = mode === "split" ? second : mode === "music" ? first : undefined;
    if (voiceMedia) st().updateMedia(voiceMedia.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (voice)`, separated: "voice" });
    if (musicMedia) st().updateMedia(musicMedia.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (music)`, separated: "music" });

    const out: { voiceClipId?: string; musicClipId?: string } = {};
    const cur = st().project.clips.find((x) => x.id === clipId);
    if (!cur) throw new Error("The clip was deleted while its sound was being separated");
    st().commit((p) => {
      const src = p.clips.find((x) => x.id === clipId)!;
      const taken = new Set<string>();
      const free = (tid: string) => !taken.has(tid) && !p.clips.some((x) => x.trackId === tid && x.start < clipEnd(src) - 1e-3 && clipEnd(x) > src.start + 1e-3);
      const trackFor = (name: string) => {
        let t = p.tracks.find((x) => x.kind === "audio" && x.name === name && free(x.id)) || p.tracks.find((x) => x.kind === "audio" && free(x.id));
        if (!t) { const n = p.tracks.filter((x) => x.kind === "audio" && x.name.startsWith(name)).length; t = makeTrack("audio", n ? `${name} ${n + 1}` : name); p.tracks.push(t); }
        taken.add(t.id); return t;
      };
      const add = (mediaId: string, name: string, what: string) => {
        const t = trackFor(name);
        const n: Clip = {
          ...structuredClone(src), id: uid("c_"), kind: "audio", trackId: t.id, mediaId, in: src.in - start, muted: false, label: `${label} (${what})`,
          effects: [], look: null, adjust: {}, motions: undefined, keyframes: {}, transitionIn: null, mask: undefined, text: undefined, shape: undefined,
        };
        p.clips.push(n); return n.id;
      };
      if (voiceMedia) out.voiceClipId = add(voiceMedia.id, "Voice", "voice");
      if (musicMedia) out.musicClipId = add(musicMedia.id, "Music", "music");
      src.muted = true;
      // keep beat features working off the music when the original was the beat source
      if (out.musicClipId && (!p.beatSourceClipId || p.beatSourceClipId === src.id) && src.kind === "audio") p.beatSourceClipId = out.musicClipId;
    });
    st().select([out.voiceClipId, out.musicClipId].filter(Boolean) as string[]);
    st().notify(mode === "split" ? "Voice and music are now on their own tracks. The original clip is muted." : mode === "voice" ? "Kept only the voice. The original clip is muted." : "Removed the voice. The original clip is muted.", "ok");
    return out;
  };
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  return job.catch((e) => {
    const msg = cleanIpcError(e);
    if (msg === "cancelled") st().notify("Voice separation cancelled");
    else st().notify("Couldn't separate the voice: " + msg, "error");
    throw new Error(msg);
  }).finally(() => { cancelled.delete(jobId); useSeparation.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) })); });
}

/** Menu / shortcut: separate the selected clip. */
export function separateSelection(mode: SeparateMode = "split") {
  const s = st(); const c = s.project.clips.find((x) => s.selection.includes(x.id) && canSeparate(x));
  if (!c) { s.notify("Select a video or audio clip with sound first"); return; }
  separateVoice(c.id, mode).catch(() => {});
}

const PHASE: Record<string, string> = { waiting: "Waiting…", reading: "Reading the sound…", separating: "Separating voice…", saving: "Saving…", adding: "Adding to your edit…", done: "Finishing…" };

export function SeparationStatus() {
  const jobs = useSeparation((s) => s.jobs);
  useEffect(() => window.cw.onSeparateProgress(({ jobId, p, phase }) => patchJob(jobId, { p, phase })), []);
  if (!jobs.length) return null;
  return (
    <div className="sep-status">
      {jobs.map((j) => (
        <div key={j.id} className="sep-job">
          <div className="flex">
            {j.phase === "waiting" ? <Loader2 size={14} className="spin" /> : <AudioLines size={14} color="var(--accent2)" />}
            <b className="grow ellipsis">{j.label}</b>
            <button className="icon-btn sm" title="Cancel" onClick={() => cancelSeparation(j.id)}><X size={13} /></button>
          </div>
          <div className="sep-bar"><div style={{ width: `${Math.round(j.p * 100)}%` }} /></div>
          <div className="hint">{PHASE[j.phase] || "Working…"} {j.phase === "separating" ? `${Math.round(j.p * 100)}%` : ""}</div>
        </div>
      ))}
    </div>
  );
}
