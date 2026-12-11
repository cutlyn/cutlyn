// Repairs a project so a damaged or half-written one (old version, a crash mid-save, a bad edit) still opens and plays.
// Everything is fixed in place with safe defaults; nothing the user made is deleted unless it can't be shown at all.
import type { Clip, Project, Track } from "../types";

const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Returns the repaired project and a list of what was fixed (empty when it was fine). */
export function repairProject(p: Project): { project: Project; fixes: string[] } {
  const fixes: string[] = [];
  const fix = (s: string) => { if (!fixes.includes(s)) fixes.push(s); };
  p.width = num(p.width, 1080) > 0 ? Math.round(num(p.width, 1080)) : 1080;
  p.height = num(p.height, 1920) > 0 ? Math.round(num(p.height, 1920)) : 1920;
  p.fps = num(p.fps, 30) > 0 ? num(p.fps, 30) : 30;
  if (!Array.isArray(p.media)) { p.media = []; fix("media list"); }
  if (!Array.isArray(p.tracks)) { p.tracks = []; fix("track list"); }
  if (!Array.isArray(p.clips)) { p.clips = []; fix("clip list"); }

  // tracks: unique ids, a kind
  const seenT = new Set<string>();
  p.tracks = p.tracks.filter((t: Track) => {
    if (!t || typeof t.id !== "string" || seenT.has(t.id)) { fix("duplicate tracks"); return false; }
    seenT.add(t.id);
    if (t.kind !== "video" && t.kind !== "text" && t.kind !== "audio") { t.kind = "video"; fix("track kinds"); }
    t.muted = !!t.muted; t.hidden = !!t.hidden; t.locked = !!t.locked; t.name ||= "Track";
    return true;
  });

  const mediaIds = new Set(p.media.map((m) => m.id));
  const seenC = new Set<string>();
  p.clips = p.clips.filter((c: Clip) => {
    if (!c || typeof c.id !== "string") { fix("broken clips"); return false; }
    if (seenC.has(c.id)) { c.id = c.id + "_" + Math.random().toString(36).slice(2, 6); fix("duplicate clip ids"); }
    seenC.add(c.id);
    if (!seenT.has(c.trackId)) {
      // put it on a track of the right kind (or make one)
      const kind = c.kind === "audio" ? "audio" : c.kind === "text" ? "text" : "video";
      let t = p.tracks.find((x) => x.kind === kind);
      if (!t) { t = { id: "t_fix_" + kind, kind, name: kind === "audio" ? "Music" : kind === "text" ? "Text" : "Main", muted: false, hidden: false, locked: false }; if (kind === "audio") p.tracks.push(t); else p.tracks.unshift(t); seenT.add(t.id); }
      c.trackId = t.id; fix("clips on missing tracks");
    }
    if ((c.kind === "video" || c.kind === "audio" || c.kind === "image") && c.mediaId && !mediaIds.has(c.mediaId)) { fix("clips whose media is gone"); return false; }
    const before = JSON.stringify([c.start, c.duration, c.in, c.speed]);
    c.start = Math.max(0, num(c.start, 0));
    c.duration = Math.max(0.05, num(c.duration, 1));
    c.in = Math.max(0, num(c.in, 0));
    c.speed = Math.min(16, Math.max(0.05, num(c.speed, 1)));
    if (JSON.stringify([c.start, c.duration, c.in, c.speed]) !== before) fix("clip timing");
    c.ramp ||= "none"; if (c.ramp === "custom" && !(Array.isArray(c.curve) && c.curve.length >= 2)) { c.ramp = "none"; delete c.curve; fix("speed curves"); }
    c.volume = Math.max(0, num(c.volume, 1)); c.muted = !!c.muted;
    c.fadeIn = Math.max(0, num(c.fadeIn, 0)); c.fadeOut = Math.max(0, num(c.fadeOut, 0));
    c.fit ||= "fill"; c.focusX = num(c.focusX, 0.5); c.focusY = num(c.focusY, 0.5);
    const t = (c.transform ||= { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 });
    t.x = num(t.x, 0); t.y = num(t.y, 0); t.scale = num(t.scale, 1); t.rotation = num(t.rotation, 0); t.opacity = Math.min(1, Math.max(0, num(t.opacity, 1)));
    if (!c.keyframes || typeof c.keyframes !== "object") { c.keyframes = {}; fix("keyframes"); }
    for (const [k, ks] of Object.entries(c.keyframes)) {
      if (!Array.isArray(ks)) { delete (c.keyframes as any)[k]; fix("keyframes"); continue; }
      const ok = ks.filter((x) => x && Number.isFinite(x.t) && Number.isFinite(x.v));
      if (ok.length !== ks.length) fix("keyframes");
      if (ok.length) (c.keyframes as any)[k] = ok.sort((a, b) => a.t - b.t); else delete (c.keyframes as any)[k];
    }
    c.blend ||= "normal"; c.look ??= null; c.adjust ||= {}; c.transitionIn ??= null;
    if (!Array.isArray(c.effects)) { c.effects = []; fix("effects"); }
    c.effects = c.effects.filter((e) => e && typeof e.type === "string");
    for (const e of c.effects) {
      e.params ||= {};
      if (e.keys !== undefined) {
        if (!e.keys || typeof e.keys !== "object") { delete e.keys; fix("effect keyframes"); continue; }
        for (const [k, ks] of Object.entries(e.keys)) {
          const ok = Array.isArray(ks) ? ks.filter((f) => f && Number.isFinite(f.t) && Number.isFinite(f.v)) : [];
          if (!Array.isArray(ks) || ok.length !== ks.length) fix("effect keyframes");
          if (ok.length) e.keys[k] = ok.sort((a, b) => a.t - b.t); else delete e.keys[k];
        }
        if (!Object.keys(e.keys).length) delete e.keys;
      }
    }
    if (c.transitionIn && !(num(c.transitionIn.duration, 0) > 0)) { c.transitionIn = null; fix("transitions"); }
    if (c.masks && !Array.isArray(c.masks)) { delete c.masks; fix("masks"); }
    if (c.freeze !== undefined && !Number.isFinite(c.freeze)) { delete c.freeze; fix("freeze frames"); }
    if (c.parent && (c.parent === c.id)) { delete c.parent; fix("parenting"); }
    if (c.kind === "text" && !c.text) { fix("empty text clips"); return false; }
    return true;
  });
  // parent loops (a → b → a) would hang the compositor
  const byId = new Map(p.clips.map((c) => [c.id, c]));
  for (const c of p.clips) {
    let x: Clip | undefined = c; const seen = new Set<string>();
    while (x?.parent) { if (seen.has(x.id) || !byId.has(x.parent)) { delete c.parent; fix("parenting"); break; } seen.add(x.id); x = byId.get(x.parent); }
  }
  for (const c of p.clips) if (c.matte && !seenT.has(c.matte.trackId)) { delete c.matte; fix("track mattes"); }
  if (p.beatSourceClipId && !byId.has(p.beatSourceClipId)) { p.beatSourceClipId = null; fix("beat source"); }
  return { project: p, fixes };
}
