// Transition sounds: a whoosh / impact / riser… on every cut that has a transition, lined up so the loudest moment of
// the sound lands on the cut. The sounds are made on this Mac the first time (see electron/sfx.cjs).
import type { Clip, Media, Project, SfxKind } from "../types";
import { useStore, uid, clipEnd, makeTrack, baseClip } from "../state/store";
import { findTransition } from "../state/packs";
import { importPaths, cleanIpcError } from "./media";
import { transitionSfx } from "./beatsync";

export const SFX_KINDS: SfxKind[] = ["whoosh", "whooshLong", "impact", "hit", "riser", "glitch", "swish"];
const SFX_NAMES: Record<SfxKind, string> = { whoosh: "Whoosh", whooshLong: "Long Whoosh", impact: "Impact", hit: "Hit", riser: "Riser", glitch: "Glitch", swish: "Swish" };
const VOLUME = 0.7;
const isSfxTrackName = (n: string) => /^SFX( \d+)?$/.test(n);

/** The sound for a transition id: the preset's own, else a guess from its id. */
export function sfxForTransition(type: string): SfxKind {
  const t = findTransition(type);
  return transitionSfx(t || { id: type, category: "Hype", shader: -1 });
}

/**
 * Put a matching sound on every cut that has a transition (all visual tracks, or only the selected clips), with
 * the sound's peak on the cut, on audio tracks named "SFX", "SFX 2"… (made when needed, never overlapping).
 * Cuts that already have a transition sound within 50 ms are skipped, so running it twice adds nothing.
 * One undo step. Resolves to the number of sounds added.
 */
export async function addTransitionSounds(onlySelection = false, opts: { quiet?: boolean } = {}): Promise<number> {
  const st = useStore.getState(); const p0 = st.project; const sel = new Set(st.selection);
  // cuts with a real transition, one per moment even if several tracks cut together
  const cuts: { t: number; kind: SfxKind }[] = [];
  for (const c of [...p0.clips].sort((a, b) => a.start - b.start)) {
    if (c.kind === "audio" || !c.transitionIn || c.transitionIn.type === "cut") continue;
    if (onlySelection && sel.size && !sel.has(c.id)) continue;
    if (!p0.clips.some((x) => x.trackId === c.trackId && x !== c && Math.abs(clipEnd(x) - c.start) < 0.02)) continue;
    if (cuts.some((x) => Math.abs(x.t - c.start) < 0.05)) continue;
    cuts.push({ t: c.start, kind: sfxForTransition(c.transitionIn.type) });
  }
  if (!cuts.length) { if (!opts.quiet) st.notify("No transitions to add sounds to — add transitions on your cuts first", "error"); return 0; }

  // the sound files (all kinds, so sounds already on the timeline are recognised whatever they are)
  let files: Record<string, { path: string; peak: number }>;
  try { files = Object.fromEntries(await Promise.all(SFX_KINDS.map(async (k) => [k, await window.cw.sfxGet(k)] as const))); }
  catch (e) { const msg = cleanIpcError(e); if (!opts.quiet) st.notify("Couldn't make the transition sounds: " + msg, "error"); throw new Error(msg); }
  const byPath = new Map(SFX_KINDS.map((k) => [files[k].path, k]));

  // reuse media already in the project, import the rest once
  const mediaFor = new Map<SfxKind, Media>();
  const findMedia = () => { for (const m of useStore.getState().project.media) { const k = byPath.get(m.path); if (k && m.status !== "error" && m.duration > 0 && !mediaFor.has(k)) mediaFor.set(k, m); } };
  findMedia();
  const missing = [...new Set(cuts.map((c) => c.kind))].filter((k) => !mediaFor.has(k));
  if (missing.length) {
    const inProject = new Set(useStore.getState().project.media.map((m) => m.path));
    const toImport = missing.map((k) => files[k].path).filter((f) => !inProject.has(f)); // still probing: don't import twice
    if (toImport.length) {
      const added = (await importPaths(toImport)).filter(Boolean).map((m) => m!.id);
      // the importer analyses beats in the background and makes the first clip using a song the beat source if
      // there is none: wait until it's done with these files so a whoosh never becomes the beat source
      const t0 = Date.now();
      while (Date.now() - t0 < 6000 && useStore.getState().project.media.some((m) => added.includes(m.id) && m.status !== "error" && !m.beats)) await new Promise((r) => setTimeout(r, 50));
    }
    findMedia();
    for (const k of missing) { const m = mediaFor.get(k); if (m) useStore.getState().updateMedia(m.id, { name: `${SFX_NAMES[k]} (transition sound)` }); }
  }

  const place = (P: Project) => {
    let n = 0;
    const sfxMedia = new Set(P.media.filter((m) => byPath.has(m.path)).map((m) => m.id));
    // where existing transition sounds hit (their peak, in timeline seconds)
    const hits: number[] = [];
    for (const c of P.clips) {
      if (c.kind !== "audio" || !c.mediaId || !sfxMedia.has(c.mediaId)) continue;
      const k = byPath.get(P.media.find((m) => m.id === c.mediaId)!.path)!;
      hits.push(c.start + (files[k].peak - c.in) / (c.speed || 1));
    }
    const sfxTracks = () => P.tracks.filter((t) => t.kind === "audio" && isSfxTrackName(t.name));
    const free = (tid: string, a: number, b: number) => !P.clips.some((x) => x.trackId === tid && x.start < b - 1e-3 && clipEnd(x) > a + 1e-3);
    for (const cut of cuts) {
      if (hits.some((h) => Math.abs(h - cut.t) < 0.05)) continue;
      const m = mediaFor.get(cut.kind); if (!m) continue;
      const peak = files[cut.kind].peak;
      let start = cut.t - peak, inPt = 0;
      if (start < 0) { inPt = -start; start = 0; } // cut too close to 0: trim the sound's lead-in
      const duration = m.duration - inPt; if (duration <= 0.02) continue;
      let track = sfxTracks().find((t) => free(t.id, start, start + duration));
      if (!track) {
        const k = sfxTracks().length;
        track = makeTrack("audio", k ? `SFX ${k + 1}` : "SFX");
        P.tracks.push(track);
      }
      const clip: Clip = baseClip({ trackId: track.id, kind: "audio", mediaId: m.id, start: +start.toFixed(4), duration: +duration.toFixed(4), in: +inPt.toFixed(4), volume: VOLUME, label: SFX_NAMES[cut.kind] });
      clip.id = uid("c_");
      P.clips.push(clip); hits.push(cut.t); n++;
    }
    return n;
  };
  // dry run first so a second run that adds nothing doesn't leave an empty undo step
  const n = place(structuredClone(useStore.getState().project));
  if (n) useStore.getState().commit(place);
  if (!opts.quiet) st.notify(n ? `Added ${n} transition sound${n === 1 ? "" : "s"}` : "Every transition already has a sound", "ok");
  return n;
}
