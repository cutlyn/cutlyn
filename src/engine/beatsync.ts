import type { Clip, Project, SfxKind } from "../types";
import { useStore, clipEnd, uid } from "../state/store";
import { timelineBeats } from "./time";
import { allTransitions, usePacks } from "../state/packs";
import { T_SHADER, type TransitionPreset } from "../presets/transitions";

export type SyncPattern = "every1" | "every2" | "every4" | "dynamic";
export const PATTERNS: { id: SyncPattern; name: string; hint: string }[] = [
  { id: "dynamic", name: "Smart", hint: "Longer shots in calm parts, rapid cuts after the drop" },
  { id: "every1", name: "Every beat", hint: "Hyper fast — one shot per beat" },
  { id: "every2", name: "Every 2 beats", hint: "Punchy and readable" },
  { id: "every4", name: "Every bar", hint: "One shot per bar (4 beats)" },
];

function beatAt(beats: number[], i: number) {
  if (i < beats.length) return beats[Math.max(0, i)];
  const per = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0.5;
  return beats[beats.length - 1] + (i - beats.length + 1) * per;
}

/** Which visual clips to sync: the selection, or else the busiest video track. */
export function syncTargets(p: Project, selection: string[]): Clip[] {
  const sel = p.clips.filter((c) => selection.includes(c.id) && (c.kind === "video" || c.kind === "image"));
  if (sel.length) return sel;
  const counts = p.tracks.filter((t) => t.kind === "video").map((t) => ({ t, n: p.clips.filter((c) => c.trackId === t.id).length }));
  counts.sort((a, b) => b.n - a.n);
  return counts[0] ? p.clips.filter((c) => c.trackId === counts[0].t.id) : [];
}

/** Re-time clips so every cut lands on a beat. One undo step. Returns number of clips synced. */
export function autoSync(pattern: SyncPattern, opts: { fitSpeed?: boolean } = {}): number {
  const st = useStore.getState(); const p = st.project; const B = timelineBeats(p);
  if (B.beats.length < 4) { st.notify("Add a music clip first — Cutlyn finds the beats automatically.", "error"); return 0; }
  const targets = syncTargets(p, st.selection);
  if (!targets.length) { st.notify("Add some video clips to sync.", "error"); return 0; }
  const src = p.clips.find((c) => c.id === p.beatSourceClipId);
  const m = src && p.media.find((x) => x.id === src.mediaId);
  const drops = (m?.beats?.drops || []).map((d) => src!.start + (d - src!.in) / src!.speed);
  const byTrack = new Map<string, Clip[]>();
  for (const c of targets) byTrack.set(c.trackId, [...(byTrack.get(c.trackId) || []), c]);
  let n = 0;
  st.commit((P) => {
    for (const [trackId, list] of byTrack) {
      const ids = new Set(list.map((c) => c.id));
      const clips = P.clips.filter((c) => ids.has(c.id)).sort((a, b) => a.start - b.start);
      const oldEnd = Math.max(...clips.map(clipEnd));
      let idx = B.beats.findIndex((b) => b >= clips[0].start + 0.15); if (idx < 0) idx = 0;
      const first = clips[0].start; let k = 0;
      for (const c of clips) {
        const t = k++ === 0 ? first : beatAt(B.beats, idx); // first shot keeps its start so there's no black gap
        let step = pattern === "every1" ? 1 : pattern === "every2" ? 2 : pattern === "every4" ? 4 : 2;
        if (pattern === "dynamic") {
          const nextDrop = drops.find((d) => d > t - 0.05); const lastDrop = [...drops].reverse().find((d) => d <= t + 0.05);
          if (!drops.length) step = B.strong.has(idx) ? 2 : 2;
          else if (lastDrop !== undefined && t - lastDrop < 16 * ((B.beats[1] - B.beats[0]) || 0.5)) step = 1; // right after the drop: rapid
          else if (nextDrop !== undefined) {
            const beatsToDrop = B.beats.filter((b) => b >= t && b < nextDrop).length;
            step = beatsToDrop > 8 ? 4 : beatsToDrop > 4 ? 2 : 1; // build-up accelerates into the drop
            if (step > beatsToDrop && beatsToDrop > 0) step = beatsToDrop;
          } else step = 2;
        }
        const end = beatAt(B.beats, k === 1 ? idx + step - 1 : idx + step);
        c.start = t; c.duration = Math.max(0.05, end - t);
        if (c.kind === "video") {
          const med = P.media.find((x) => x.id === c.mediaId);
          if (med && med.duration > 0) {
            const avail = med.duration - c.in;
            if (avail < c.duration * c.speed) {
              if (opts.fitSpeed !== false && avail / c.duration >= 0.35) c.speed = +(avail / c.duration).toFixed(3);
              else c.in = Math.max(0, med.duration - c.duration * c.speed);
            }
          }
        }
        idx += k === 1 ? step - 1 : step; n++;
      }
      // keep later, non-synced clips on the track from overlapping
      const newEnd = Math.max(...clips.map(clipEnd)); const delta = newEnd - oldEnd;
      if (Math.abs(delta) > 1e-3) for (const c of P.clips) if (c.trackId === trackId && !ids.has(c.id) && c.start >= oldEnd - 1e-3) c.start += delta;
    }
  });
  st.notify(`Synced ${n} clip${n === 1 ? "" : "s"} to the beat`, "ok");
  return n;
}

/** Split a clip at every Nth beat inside it. */
export function cutAtBeats(clipId: string, every = 1) {
  const st = useStore.getState(); const B = timelineBeats(st.project);
  const c0 = st.project.clips.find((c) => c.id === clipId); if (!c0) return;
  const cuts = B.beats.filter((b, i) => i % every === 0 && b > c0.start + 0.05 && b < clipEnd(c0) - 0.05);
  if (!cuts.length) { st.notify("No beats inside this clip", "error"); return; }
  const newIds: string[] = [clipId];
  st.commit((P) => {
    let cur = P.clips.find((c) => c.id === clipId)!;
    for (const t of cuts) {
      const local = t - cur.start;
      const right: Clip = { ...structuredClone(cur), id: uid("c_"), start: t, duration: cur.duration - local, in: cur.in + local * cur.speed, transitionIn: null };
      cur.duration = local; P.clips.push(right); newIds.push(right.id); cur = right;
    }
  });
  st.select(newIds); st.notify(`Cut into ${newIds.length} shots on the beat`, "ok");
}

/** Put a transition on every cut (between touching clips) of the visual tracks. `id` may be "random:<Category>". */
export function transitionsOnCuts(id: string, onlySelection = false) {
  const st = useStore.getState(); const all = allTransitions(usePacks.getState().packs);
  const pool = id.startsWith("random:") ? all.filter((t) => t.category === id.slice(7) && t.duration > 0) : all.filter((t) => t.id === id);
  if (!pool.length) return;
  let n = 0; const sel = new Set(st.selection);
  st.commit((P) => {
    for (const c of P.clips) {
      if (c.kind === "audio") continue;
      if (onlySelection && sel.size && !sel.has(c.id)) continue;
      const prev = P.clips.find((x) => x.trackId === c.trackId && x !== c && Math.abs(clipEnd(x) - c.start) < 0.02);
      if (!prev) continue;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      const maxD = Math.min(pick.duration, c.duration * 0.9, prev.duration * 0.9);
      c.transitionIn = { type: pick.id, duration: pick.id === "cut" ? 0 : +maxD.toFixed(3), params: {} }; n++;
    }
  });
  st.notify(n ? `Added transitions to ${n} cut${n === 1 ? "" : "s"}` : "No cuts found — clips need to touch end-to-start", n ? "ok" : "error");
}

// ------------------------------------------------------------------ smart transitions
type Feel = Pick<TransitionPreset, "id" | "category" | "shader"> & Partial<Pick<TransitionPreset, "energy" | "sfx" | "params">>;

/** How big a transition feels (1 subtle … 3 big): the preset's own `energy`, else guessed from its category and id. */
export function transitionEnergy(t: Feel): 1 | 2 | 3 {
  if (t.energy) return t.energy;
  const id = t.id.toLowerCase();
  if (/impact|flash|shake|slam|doom|burst|punch|drop|hit|zoomin|zoomblur|rush|fisheye/.test(id)) return 3;
  if (t.category === "Smooth") return 1;
  if (t.category === "Hype" || t.category === "3D") return /cube|spin/.test(id) ? 3 : 2;
  if (/leak|burn|luma|dream|soft|silk|liquid|fade|dissolve|iris/.test(id)) return 1;
  return 2;
}

/** The sound that suits a transition: the preset's own `sfx`, else guessed from its id and category. */
export function transitionSfx(t: Feel): SfxKind {
  if (t.sfx) return t.sfx;
  const id = t.id.toLowerCase();
  if (/glitch|pixel|tear|rgb|data/.test(id)) return "glitch";
  if (/whip|slam|smear/.test(id)) return "whoosh";
  if (/impact|shake|burst|punch|drop|hit|flash/.test(id)) return transitionEnergy(t) >= 3 ? "impact" : "hit";
  if (/zoomout|pull/.test(id)) return "whoosh";
  if (/zoom|through|rush|doom|spin/.test(id)) return "whooshLong";
  if (/cube|flip|door|tilt|twirl/.test(id)) return "whoosh";
  if (/push|slide|split|stretch|wipe|swipe|bars|blinds|barn/.test(id)) return "swish";
  if (/leak|burn|luma|dip|dream/.test(id)) return "riser";
  if (t.category === "Hype" || t.category === "3D") return "whoosh";
  return "swish";
}

/** Which way a transition moves the picture ("x-1", "y1", …), or null if it has no direction. */
function dirOf(t: TransitionPreset): string | null {
  const dx = t.params?.dirX || 0, dy = t.params?.dirY || 0;
  if (dx || dy) return Math.abs(dx) >= Math.abs(dy) ? `x${Math.sign(dx)}` : `y${Math.sign(dy)}`;
  const m = /(left|right|up|down)$/i.exec(t.id); if (!m) return null;
  return ({ left: "x-1", right: "x1", up: "y-1", down: "y1" } as Record<string, string>)[m[1].toLowerCase()];
}
const flipDir = (d: string) => (d.includes("-") ? d.replace("-", "") : d[0] + "-" + d.slice(1));
/** Gimmicky reveals (hearts, stars, clocks, blinds) never get picked automatically. */
const NOVELTY = new Set<number>([T_SHADER.shapeIris, T_SHADER.clock, T_SHADER.blinds]);

export interface SmartResult { cuts: number; transitions: number; hardCuts: number; byEnergy: { 1: number; 2: number; 3: number }; dropCuts: number }

/**
 * Put a transition on every cut, chosen by how strong the music is at that moment: drops and phrase-starting /
 * post-drop downbeats get big (energy 3) transitions, other downbeats energy 2, regular beats alternate between a
 * subtle (energy 1) transition and a hard cut. Never the same transition twice in a row, directions alternate,
 * and each one is at most half as long as either clip next to it. One undo step.
 */
export function smartTransitionsOnCuts(onlySelection = false, opts: { quiet?: boolean } = {}): SmartResult {
  const st = useStore.getState(); const p0 = st.project; const B = timelineBeats(p0);
  const res: SmartResult = { cuts: 0, transitions: 0, hardCuts: 0, byEnergy: { 1: 0, 2: 0, 3: 0 }, dropCuts: 0 };
  const pool = allTransitions(usePacks.getState().packs).filter((t) => t.id !== "cut" && t.duration > 0 && !NOVELTY.has(t.shader));
  if (!pool.length) return res;
  const period = B.beats.length > 1 ? (B.beats[B.beats.length - 1] - B.beats[0]) / (B.beats.length - 1) : 0.5;
  const src = p0.clips.find((c) => c.id === p0.beatSourceClipId);
  const m = src && p0.media.find((x) => x.id === src.mediaId);
  const drops = (m?.beats?.drops || []).map((d) => src!.start + (d - src!.in) / src!.speed).filter((d) => d >= src!.start - 0.05 && d <= clipEnd(src!) + 0.05);
  const strongIdx = [...B.strong].sort((a, b) => a - b);
  const tol = Math.max(0.06, Math.min(0.12, period / 4));

  /** 0 = off the beat, 1 = beat, 2 = downbeat, 3 = drop / big downbeat */
  const levelAt = (t: number): { level: 0 | 1 | 2 | 3; drop: boolean } => {
    if (drops.some((d) => Math.abs(d - t) <= tol)) return { level: 3, drop: true };
    let bi = -1, bd = Infinity;
    for (let i = 0; i < B.beats.length; i++) { const d = Math.abs(B.beats[i] - t); if (d < bd) { bd = d; bi = i; } }
    if (bi < 0 || bd > tol) return { level: 0, drop: false };
    if (!B.strong.has(bi)) return { level: 1, drop: false };
    const afterDrop = drops.some((d) => t > d && t - d <= 16 * period + tol); // the high-energy section after a drop
    const phrase = strongIdx.indexOf(bi) % 4 === 0; // first downbeat of a 4-bar phrase
    return { level: afterDrop || phrase ? 3 : 2, drop: false };
  };

  const sel = new Set(st.selection);
  st.commit((P) => {
    const cuts: { c: Clip; prev: Clip }[] = [];
    for (const c of P.clips) {
      if (c.kind !== "video" && c.kind !== "image") continue;
      if (onlySelection && sel.size && !sel.has(c.id)) continue;
      const prev = P.clips.find((x) => x.trackId === c.trackId && x !== c && x.kind !== "audio" && Math.abs(clipEnd(x) - c.start) < 0.02);
      if (prev) cuts.push({ c, prev });
    }
    cuts.sort((a, b) => a.c.start - b.c.start);
    const hist = new Map<string, { ids: string[]; shaders: number[]; dir: string | null; quiet: number }>();
    for (const { c, prev } of cuts) {
      const h = hist.get(c.trackId) || { ids: [], shaders: [], dir: null, quiet: 0 }; hist.set(c.trackId, h);
      const { level, drop } = levelAt(c.start);
      const room = Math.min(c.duration, prev.duration) * 0.5;
      res.cuts++; if (drop) res.dropCuts++;
      // regular beats (and off-beat cuts): every other one is a plain hard cut so the big moments stand out
      const hard = level <= 1 && (h.quiet++ % 2 === 1 || room < 0.1);
      if (hard || room < 0.06) {
        c.transitionIn = { type: "cut", duration: 0, params: {} }; res.hardCuts++;
        h.ids.push("cut"); continue;
      }
      if (level >= 2) h.quiet = 0;
      const want = (Math.max(1, level) as 1 | 2 | 3);
      const last = h.ids[h.ids.length - 1];
      let best: TransitionPreset | null = null, bestScore = -Infinity;
      for (const t of pool) {
        if (t.id === last) continue;
        const e = transitionEnergy(t);
        let score = -3 * Math.abs(e - want);
        if (h.shaders[h.shaders.length - 1] === t.shader && t.shader !== T_SHADER.cut) score -= 1.5;
        if (h.ids.slice(-4).includes(t.id)) score -= 2;
        const d = dirOf(t);
        if (d && h.dir) { if (d === h.dir) score -= 3; else if (d === flipDir(h.dir)) score += 1.5; }
        if (t.duration > room * 1.6) score -= 1; // would be squashed a lot
        if (t.post) score += 1.6; // Pro / imported Alight Motion transitions (whole-frame blur and warp) look much better
        score += Math.random() * 2;
        if (score > bestScore) { bestScore = score; best = t; }
      }
      if (!best) continue;
      const dur = Math.max(0.05, Math.min(best.duration, room));
      c.transitionIn = { type: best.id, duration: +dur.toFixed(3), params: {} };
      h.ids.push(best.id); h.shaders.push(best.shader);
      const d = dirOf(best); if (d) h.dir = d;
      res.transitions++; res.byEnergy[transitionEnergy(best)]++;
    }
  });
  if (!opts.quiet) st.notify(res.cuts ? `Smart transitions on ${res.cuts} cut${res.cuts === 1 ? "" : "s"} (${res.byEnergy[3]} big, ${res.hardCuts} hard cuts)` : "No cuts found — clips need to touch end-to-start", res.cuts ? "ok" : "error");
  return res;
}

/** Snap a time to nearby beats / clip edges / playhead / markers. Tolerance is in seconds. */
export function snapTime(p: Project, t: number, tol: number, exclude: Set<string>, playhead: number, beatsOn: boolean): { t: number; hit: number | null } {
  let best = t, bd = tol, hit: number | null = null;
  const consider = (x: number) => { const d = Math.abs(x - t); if (d < bd) { bd = d; best = x; hit = x; } };
  consider(0); consider(playhead);
  for (const m of p.markers) consider(m);
  for (const c of p.clips) if (!exclude.has(c.id)) { consider(c.start); consider(clipEnd(c)); }
  if (beatsOn) for (const b of timelineBeats(p).beats) consider(b);
  return { t: best, hit };
}
