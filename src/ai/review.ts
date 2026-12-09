// What the assistant uses to judge an edit: a timeline overview (cuts vs beats, pacing, text placement, gaps, grade)
// and contact sheets of rendered frames with simple pixel checks (black frames, grade outliers, low-contrast text).
import { useStore, clipEnd, projectDuration } from "../state/store";
import { timelineBeats } from "../engine/time";
import { renderStill } from "../engine/exporter";
import { layoutText } from "../engine/text";
import type { Clip, Project } from "../types";

const r2 = (n: number) => Math.round(n * 100) / 100;
const st = () => useStore.getState();
const WORD_ANIMS = new Set(["wordBuild", "wordPop", "glitch", "typewriter"]);

// ------------------------------------------------------------------ geometry helpers
let measureCtx: CanvasRenderingContext2D | null = null;
/** Where a text clip's block sits, as fractions of the frame (x0,y0,x1,y1). Ignores animation and keyframes. */
export function textBounds(c: Clip, p: Project) {
  if (!c.text) return null;
  measureCtx ||= document.createElement("canvas").getContext("2d");
  const W = p.width, H = p.height; const s = c.text.style;
  const L = layoutText(measureCtx!, c.text.content, s, W);
  const w = Math.max(0, ...L.lines.map((l) => l.w)); const h = L.lines.length * L.lineH;
  const cx = s.x * W + c.transform.x * W, cy = s.y * H + c.transform.y * H; const k = c.transform.scale || 1;
  const x0 = s.align === "left" ? cx - W * 0.43 : s.align === "right" ? cx + W * 0.43 - w * k : cx - (w * k) / 2;
  return { x0: x0 / W, x1: (x0 + w * k) / W, y0: (cy - (h * k) / 2) / H, y1: (cy + (h * k) / 2) / H, lines: L.lines.length };
}

/** The part of the frame that stays clear of phone UI (TikTok/Reels captions and buttons on 9:16). */
function safeArea(p: Project) {
  return p.height > p.width ? { x0: 0.05, x1: 0.95, y0: 0.07, y1: 0.82, note: "9:16: keep text above the bottom 18% (captions) and away from the right edge (buttons)" }
    : { x0: 0.04, x1: 0.96, y0: 0.05, y1: 0.95, note: "keep text 4-5% in from the edges" };
}

const visualTracks = (p: Project) => p.tracks.filter((t) => t.kind === "video" && !t.hidden);
const footage = (p: Project) => { const ids = new Set(visualTracks(p).map((t) => t.id)); return p.clips.filter((c) => ids.has(c.trackId) && (c.kind === "video" || c.kind === "image")); };
const textsAt = (p: Project, t: number) => { const hidden = new Set(p.tracks.filter((x) => x.hidden).map((x) => x.id)); return p.clips.filter((c) => c.kind === "text" && !hidden.has(c.trackId) && t >= c.start && t < clipEnd(c)); };

function lumOf(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim()); if (!m) return null;
  const n = parseInt(m[1], 16); return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

// ------------------------------------------------------------------ timeline overview
export function timelineOverview() {
  const p = st().project; const dur = projectDuration(p); const { beats, strong } = timelineBeats(p);
  const src = p.clips.find((c) => c.id === p.beatSourceClipId); const sm = src && p.media.find((m) => m.id === src.mediaId);
  const drops = (sm?.beats?.drops || []).map((d) => src!.start + (d - src!.in) / src!.speed).filter((d) => d >= src!.start && d <= clipEnd(src!));
  const period = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0;
  const nearest = (t: number) => { let bd = Infinity, bi = -1; for (let i = 0; i < beats.length; i++) { const d = t - beats[i]; if (Math.abs(d) < Math.abs(bd)) { bd = d; bi = i; } } return { off: bd, i: bi }; };
  /** cuts halfway between beats (eighth notes) are fine in fast sections */
  const onHalf = (t: number) => { for (let i = 0; i + 1 < beats.length; i++) if (Math.abs(t - (beats[i] + beats[i + 1]) / 2) <= 0.04) return true; return false; };
  const issues: string[] = [];

  // shots and cuts on the visible video tracks (subject cutouts follow their source, so they're left out)
  const shots = footage(p).filter((c) => !c.cutoutFrom).sort((a, b) => a.start - b.start);
  const cuts: any[] = [];
  for (const tr of visualTracks(p)) {
    const cs = shots.filter((c) => c.trackId === tr.id);
    for (let i = 1; i < cs.length; i++) if (Math.abs(cs[i].start - clipEnd(cs[i - 1])) < 0.04) {
      const c = cs[i]; const nb = beats.length ? nearest(c.start) : null;
      cuts.push({ time: r2(c.start), into_clip: c.id, track: tr.name, transition: c.transitionIn?.type && c.transitionIn.type !== "cut" ? `${c.transitionIn.type} ${r2(c.transitionIn.duration)}s` : "hard cut",
        ...(nb ? { beat_offset_ms: Math.round(nb.off * 1000), ...(Math.abs(nb.off) > 0.04 && onHalf(c.start) ? { half_beat: true } : {}), ...(strong.has(nb.i) ? { strong_beat: true } : {}), ...(drops.some((d) => Math.abs(d - c.start) < 0.08) ? { on_drop: true } : {}) } : {}) });
    }
  }
  cuts.sort((a, b) => a.time - b.time);
  if (beats.length) {
    const off = cuts.filter((c) => Math.abs(c.beat_offset_ms) > 60 && !c.half_beat);
    if (off.length) issues.push(`${off.length} of ${cuts.length} cuts are more than 60 ms off the nearest beat (at ${off.slice(0, 8).map((c) => `${c.time}s (${c.beat_offset_ms > 0 ? "+" : ""}${c.beat_offset_ms}ms)`).join(", ")}${off.length > 8 ? ", …" : ""}). Move them onto the beat (or exactly halfway between beats) or use beat_sync.`);
    for (const d of drops) if (!cuts.some((c) => Math.abs(c.time - d) < 0.08)) issues.push(`No cut lands on the drop at ${r2(d)}s: the drop should hit with a cut (and a big transition or flash).`);
  }
  const fps = p.fps || 30;
  const flicker = shots.filter((c) => c.duration < 2.5 / fps);
  if (flicker.length) issues.push(`${flicker.length} shot(s) last under 3 frames (${flicker.slice(0, 6).map((c) => `${r2(c.start)}s`).join(", ")}): they read as a glitch, not a cut.`);

  // pacing per section (before the first drop vs after it)
  const sections: any[] = [];
  const bounds = [0, ...drops, dur].filter((x, i, a) => i === 0 || x > a[i - 1] + 0.5);
  for (let i = 0; i < bounds.length - 1; i++) {
    const a = bounds[i], b = bounds[i + 1]; const ss = shots.filter((c) => c.start >= a - 1e-3 && c.start < b);
    const avg = ss.length ? ss.reduce((s, c) => s + c.duration, 0) / ss.length : 0;
    sections.push({ from: r2(a), to: r2(b), kind: drops.length ? (i === 0 ? "intro/build-up" : "after drop") : "whole", shots: ss.length, avg_shot_s: r2(avg), ...(period ? { avg_shot_beats: r2(avg / period) } : {}) });
    if (drops.length && i > 0) { const long = ss.filter((c) => c.duration > Math.max(2.5, period * 6)); if (long.length) issues.push(`After the drop at ${r2(a)}s there are long holds (${long.map((c) => `${r2(c.start)}s for ${r2(c.duration)}s`).slice(0, 4).join(", ")}); drops usually cut every 1-2 beats.`); }
  }
  if (drops.length && sections.length > 1 && sections[1].avg_shot_s && sections[0].avg_shot_s && sections[1].avg_shot_s >= sections[0].avg_shot_s) issues.push("Shots after the drop are not shorter than before it: the drop won't feel like a drop. Cut faster after it.");

  // transitions
  const withT = cuts.filter((c) => c.transition !== "hard cut");
  const counts = new Map<string, number>(); for (const c of withT) { const id = c.transition.split(" ")[0]; counts.set(id, (counts.get(id) || 0) + 1); }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  if (top && withT.length >= 5 && top[1] / withT.length > 0.6) issues.push(`"${top[0]}" is on ${top[1]} of ${withT.length} transitions: it gets repetitive. Mix in others (smart_transitions picks by the music).`);
  if (cuts.length >= 8 && withT.length / cuts.length > 0.85) issues.push("Almost every cut has a transition. Fast edits hit harder with mostly hard cuts and transitions saved for strong beats and drops.");
  for (const c of shots) if (c.transitionIn && c.transitionIn.type !== "cut" && c.transitionIn.duration > c.duration * 0.6) issues.push(`Transition into the clip at ${r2(c.start)}s (${r2(c.transitionIn.duration)}s) is longer than 60% of the clip (${r2(c.duration)}s).`);

  // empty stretches (the background colour shows) and the end of the edit
  const gaps: any[] = []; let cover = 0;
  const vis = footage(p).sort((a, b) => a.start - b.start);
  for (const c of vis) { if (c.start > cover + 0.03) gaps.push({ from: r2(cover), to: r2(c.start) }); cover = Math.max(cover, clipEnd(c)); }
  if (dur > cover + 0.03) gaps.push({ from: r2(cover), to: r2(dur) });
  for (const g of gaps) { const tx = p.clips.filter((c) => c.kind === "text" && c.start < g.to && clipEnd(c) > g.from); g.text_on_top = tx.map((c) => c.text!.content.slice(0, 30)); }
  const blankGaps = gaps.filter((g) => !g.text_on_top.length);
  if (blankGaps.length) issues.push(`Empty stretches with no footage and no text (shows a plain ${p.background} frame): ${blankGaps.map((g) => `${g.from}-${g.to}s`).join(", ")}.`);
  const music = p.clips.filter((c) => c.kind === "audio" && !c.muted);
  if (!music.length && p.clips.length) issues.push("There's no audio on the timeline: beat edits need a song.");
  else if (music.length && vis.length) { const mEnd = Math.max(...music.map(clipEnd)); const vEnd = Math.max(...vis.map(clipEnd)); if (vEnd > mEnd + 0.5) issues.push(`Footage runs ${r2(vEnd - mEnd)}s past the end of the audio (silent ending).`); else if (mEnd > vEnd + 0.5) issues.push(`Audio runs ${r2(mEnd - vEnd)}s past the last footage (black ending) — trim the song or end on a title card.`); }

  // text
  const safe = safeArea(p); const texts = p.clips.filter((c) => c.kind === "text").sort((a, b) => a.start - b.start);
  const textInfo = texts.map((c) => {
    const s = c.text!.style; const b = textBounds(c, p)!; const words = c.text!.content.split(/\s+/).filter(Boolean).length; const out: string[] = [];
    if (s.size < 34) out.push(`small (${s.size}px) — hard to read on a phone unless it's a deliberate tiny caption`);
    if (b.x0 < 0 || b.x1 > 1 || b.y0 < 0 || b.y1 > 1) out.push("runs off the frame");
    else if (b.x0 < safe.x0 || b.x1 > safe.x1 || b.y0 < safe.y0 || b.y1 > safe.y1) out.push("outside the safe area");
    const wps = words / Math.max(0.05, c.duration);
    if (words > 1 && wps > 5 && !WORD_ANIMS.has(c.text!.anim.in)) out.push(`${words} words in ${r2(c.duration)}s is too fast to read`);
    if (c.duration < 0.25) out.push("on screen under 0.25s");
    const contrastHelp = s.stroke > 0 || s.glow > 0.2 || s.shadow > 0.3 || s.box;
    if (!contrastHelp) out.push("no stroke/shadow/glow/box: check it stays readable on the footage");
    for (const o of texts) if (o !== c && o.start < clipEnd(c) && clipEnd(o) > c.start) { const ob = textBounds(o, p)!; if (ob.x0 < b.x1 && ob.x1 > b.x0 && ob.y0 < b.y1 && ob.y1 > b.y0) { out.push(`overlaps text "${o.text!.content.slice(0, 20)}"`); break; } }
    return { id: c.id, text: c.text!.content.slice(0, 60), start: r2(c.start), end: r2(clipEnd(c)), size: s.size, font: s.font, color: s.color, bounds: { x0: r2(b.x0), y0: r2(b.y0), x1: r2(b.x1), y1: r2(b.y1) }, lines: b.lines, anim: `${c.text!.anim.in}/${c.text!.anim.out}`, ...(out.length ? { problems: out } : {}) };
  });
  for (const t of textInfo) if (t.problems) issues.push(`Text "${t.text.slice(0, 24)}" at ${t.start}s: ${t.problems.join("; ")}.`);
  // two different texts on screen at once (beyond a short overlap) reads as clutter
  const busy: string[] = [];
  for (let i = 0; i < texts.length; i++) for (let j = i + 1; j < texts.length; j++) {
    const a = texts[i], b = texts[j]; const ov = Math.min(clipEnd(a), clipEnd(b)) - Math.max(a.start, b.start);
    if (ov > 0.25 && a.trackId !== b.trackId) busy.push(`"${a.text!.content.slice(0, 16)}" + "${b.text!.content.slice(0, 16)}" (${r2(Math.max(a.start, b.start))}-${r2(Math.min(clipEnd(a), clipEnd(b)))}s)`);
  }
  if (busy.length) issues.push(`Several texts are on screen at the same time: ${busy.slice(0, 5).join(", ")}${busy.length > 5 ? ", …" : ""}. Unless it's a deliberate layout, keep one text at a time.`);

  // grade consistency
  const looks = new Map<string, number>(); for (const c of shots) { const k = c.look ? c.look.id : "none"; looks.set(k, (looks.get(k) || 0) + 1); }
  const adjusted = shots.filter((c) => Object.keys(c.adjust || {}).length).length;
  if (looks.size > 2 || (looks.size === 2 && !looks.has("none"))) issues.push(`Shots use ${looks.size} different looks (${[...looks.entries()].map(([k, n]) => `${k}×${n}`).join(", ")}): put one look on the whole video instead so the edit feels graded as one piece.`);
  if (!p.look && !Object.keys(p.adjust || {}).length && shots.length > 3) issues.push("No whole-video grade yet: a single look plus contrast/grain/bloom ties mixed footage together.");
  const heavy = p.clips.filter((c) => c.kind !== "audio" && c.effects.length + (c.motions?.length || 0) > 3);
  if (heavy.length) issues.push(`${heavy.length} clip(s) stack more than 3 effects/animations (${heavy.slice(0, 5).map((c) => `${r2(c.start)}s`).join(", ")}): effects should punctuate beats, not sit on everything.`);
  const bad = p.media.filter((m) => m.status === "error" && p.clips.some((c) => c.mediaId === m.id));
  if (bad.length) issues.push(`Media that failed to load is on the timeline: ${bad.map((m) => m.name).join(", ")} (shows black).`);

  return {
    duration: r2(dur), format: `${p.width}x${p.height}`, fps,
    music: beats.length ? { bpm: period ? Math.round(60 / period) : null, beat_every_s: r2(period), beats: beats.length, drops: drops.map(r2) } : "no beat source",
    sections, shot_count: shots.length, cuts, gaps, text: textInfo, safe_area: safe,
    grade: { whole_video_look: p.look?.id || "none", whole_video_adjust: p.adjust, per_shot_looks: Object.fromEntries(looks), shots_with_own_color_adjust: adjusted },
    issues: issues.length ? issues : ["No automatic problems found. Still look at frames (review_edit) for faces covered, readability and colour."],
  };
}

// ------------------------------------------------------------------ rendered frames
export interface FrameStat { t: number; luma: number; black: number; white: number; sat: number; rgb: [number, number, number] }

function tileStats(d: Uint8ClampedArray): Omit<FrameStat, "t"> {
  let L = 0, B = 0, Wt = 0, S = 0, r = 0, g = 0, b = 0; const n = d.length / 4;
  for (let i = 0; i < d.length; i += 4) {
    const R = d[i] / 255, G = d[i + 1] / 255, Bl = d[i + 2] / 255; const l = 0.2126 * R + 0.7152 * G + 0.0722 * Bl;
    L += l; if (l < 0.05) B++; if (l > 0.94) Wt++; const mx = Math.max(R, G, Bl), mn = Math.min(R, G, Bl); S += mx > 0 ? (mx - mn) / mx : 0; r += R; g += G; b += Bl;
  }
  return { luma: r2(L / n), black: r2(B / n), white: r2(Wt / n), sat: r2(S / n), rgb: [r2(r / n), r2(g / n), r2(b / n)] };
}
const lumaIn = (g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number) => {
  if (w < 2 || h < 2) return null; const d = g.getImageData(x, y, w, h).data; let L = 0;
  for (let i = 0; i < d.length; i += 4) L += (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255; return L / (d.length / 4);
};

/** Render frames at the given times into one labelled contact sheet (JPEG base64) with pixel stats per frame. */
export async function contactSheet(times: number[], labels?: string[]) {
  const p = st().project;
  // fewer frames → bigger tiles, so small text and faces stay visible
  const portrait = p.height >= p.width; const k = times.length;
  const cols = portrait ? (k <= 4 ? k : k <= 8 ? 4 : 6) : (k <= 2 ? k : k <= 6 ? 3 : 4);
  const tw = Math.min(portrait ? 360 : 520, Math.floor((portrait ? 1400 : 1560) / Math.max(1, cols)) - 4); const th = Math.round((tw * p.height) / p.width); const rows = Math.ceil(times.length / cols);
  const sheet = document.createElement("canvas"); sheet.width = cols * tw + (cols - 1) * 4; sheet.height = rows * th + (rows - 1) * 4;
  const g = sheet.getContext("2d", { willReadFrequently: true })!; g.fillStyle = "#3a3a3a"; g.fillRect(0, 0, sheet.width, sheet.height);
  const stats: FrameStat[] = []; const textChecks: string[] = [];
  for (let i = 0; i < times.length; i++) {
    const t = times[i]; const x = (i % cols) * (tw + 4), y = Math.floor(i / cols) * (th + 4);
    const still = await renderStill(t, Math.min(tw, th));
    const bmp = await createImageBitmap(new Blob([still.png as BlobPart], { type: "image/png" }));
    g.drawImage(bmp, x, y, tw, th); bmp.close?.();
    stats.push({ t: r2(t), ...tileStats(g.getImageData(x, y, tw, th).data) });
    // readability of each text over what's behind it (rough: compares the text colour with the area's average)
    for (const c of textsAt(p, t)) {
      const s = c.text!.style; const b = textBounds(c, p); const tl = lumOf(s.color); if (!b || tl === null || s.box) continue;
      const bx0 = Math.max(0, b.x0), bx1 = Math.min(1, b.x1), by0 = Math.max(0, b.y0), by1 = Math.min(1, b.y1);
      const bg = lumaIn(g, Math.round(x + bx0 * tw), Math.round(y + by0 * th), Math.round((bx1 - bx0) * tw), Math.round((by1 - by0) * th));
      const help = s.stroke > 2 || s.glow > 0.4 || s.shadow > 0.5;
      if (bg !== null && Math.abs(bg - tl) < 0.22 && !help) textChecks.push(`at ${r2(t)}s "${c.text!.content.slice(0, 20)}" (${s.color}) is close in brightness to what's behind it (≈${r2(bg)} vs ${r2(tl)}): add a stroke/shadow/glow, darken the footage, or move it`);
    }
    // the time label
    const lab = labels?.[i] ? `${labels[i]} ${r2(t)}s` : `${r2(t)}s`;
    g.font = "bold 15px Helvetica, Arial"; const lw = g.measureText(lab).width + 10;
    g.fillStyle = "rgba(0,0,0,0.75)"; g.fillRect(x, y, lw, 21); g.fillStyle = "#ffe14a"; g.fillText(lab, x + 5, y + 16);
  }
  return { image: sheet.toDataURL("image/jpeg", 0.8).split(",")[1], stats, textChecks, size: `${sheet.width}x${sheet.height}` };
}

/** Frame times worth checking: the middle of each shot plus the middle of each text, spread out, at most `max`. */
export function reviewTimes(max = 15, from = 0, to = Infinity) {
  const p = st().project; const dur = projectDuration(p); to = Math.min(to, dur - 0.01);
  const pts: { t: number; label: string; pri: number }[] = [];
  for (const c of footage(p).filter((c) => !c.cutoutFrom)) {
    const d = c.transitionIn?.duration || 0; const t = Math.min(clipEnd(c) - 0.02, Math.max(c.start + c.duration / 2, c.start + d + 0.03));
    pts.push({ t, label: "shot", pri: 1 });
  }
  for (const c of p.clips.filter((c) => c.kind === "text")) pts.push({ t: Math.min(clipEnd(c) - 0.02, c.start + Math.max(c.duration * 0.6, c.text!.anim.inDur + 0.05)), label: "text", pri: 2 });
  let list = pts.filter((x) => x.t >= from && x.t <= to).sort((a, b) => a.t - b.t);
  // one frame per moment: drop a point if another within 0.12 s ranks higher (text beats shot) or came first
  list = list.filter((x, i) => !list.some((y, j) => j !== i && Math.abs(y.t - x.t) < 0.12 && (y.pri > x.pri || (y.pri === x.pri && j < i))));
  if (list.length > max) { // keep every text frame (up to half), spread the shots over the rest
    const tx = list.filter((x) => x.pri === 2).slice(0, Math.ceil(max / 2)); const sh = list.filter((x) => x.pri === 1); const room = max - tx.length;
    const pick = Array.from({ length: room }, (_, i) => sh[Math.round((i * (sh.length - 1)) / Math.max(1, room - 1))]).filter(Boolean);
    list = [...new Set([...tx, ...pick])].sort((a, b) => a.t - b.t);
  }
  if (!list.length && dur > 0) list = Array.from({ length: Math.min(max, 8) }, (_, i) => ({ t: from + ((Math.min(to, dur) - from) * (i + 0.5)) / Math.min(max, 8), label: "", pri: 0 }));
  return list;
}

/** Pixel-level findings over a set of frames: black/blown frames and grade outliers. */
export function frameFindings(stats: FrameStat[]) {
  const p = st().project; const out: string[] = [];
  for (const s of stats) {
    const hasText = textsAt(p, s.t).length > 0;
    if (s.luma < 0.025 && !hasText) out.push(`${s.t}s is black with nothing on it (missing/offline footage, a gap, or a clip that's too dark)`);
    else if (s.white > 0.6) out.push(`${s.t}s is mostly blown-out white (fine only during a flash)`);
  }
  const shotStats = stats.filter((s) => s.luma > 0.04);
  if (shotStats.length >= 4) {
    const med = (k: (s: FrameStat) => number) => { const v = shotStats.map(k).sort((a, b) => a - b); return v[Math.floor(v.length / 2)]; };
    const mr = med((s) => s.rgb[0] - s.luma), mb = med((s) => s.rgb[2] - s.luma), ml = med((s) => s.luma), ms = med((s) => s.sat);
    const odd: string[] = [];
    for (const s of shotStats) {
      const cast = Math.hypot(s.rgb[0] - s.luma - mr, s.rgb[2] - s.luma - mb);
      if (cast > 0.16 || Math.abs(s.sat - ms) > 0.3 || Math.abs(s.luma - ml) > 0.3) odd.push(`${s.t}s (${cast > 0.16 ? "different colour cast" : Math.abs(s.sat - ms) > 0.3 ? (s.sat > ms ? "much more saturated" : "much less saturated") : s.luma > ml ? "much brighter" : "much darker"})`);
    }
    // a few odd shots = fix those; many = the footage just varies, so grade the whole thing
    if (odd.length && odd.length <= Math.max(1, Math.floor(shotStats.length / 3))) out.push(`Doesn't match the rest of the grade: ${odd.join(", ")}. Give those shots a look/adjust that pulls them toward the others (or skip it if the contrast is deliberate).`);
    else if (odd.length) out.push(`Colour varies a lot between shots (${odd.length} of ${shotStats.length} frames differ: ${odd.slice(0, 5).join(", ")}). A stronger whole-video look/adjust (e.g. lower saturation + one tint) would tie them together, if a unified grade is wanted.`);
  }
  return out;
}
