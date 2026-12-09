// Speed curves (draw how fast a clip plays over its length), freeze frames and reverse.
import { useEffect, useRef } from "react";
import { create } from "zustand";
import { Snowflake, Rewind, X, Undo2 } from "lucide-react";
import { useStore, uid, clipEnd } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { curveAt, curveSpeed, CURVE_PRESETS, profilePoints, srcTime, srcSpan, rateAt } from "../engine/time";
import type { Clip } from "../types";

const st = () => useStore.getState();
type Pt = [number, number];

// ---------- curve maths for the editor (log scale: 0.1× at the bottom, 10× at the top) ----------
const yOf = (v: number) => 50 - 25 * Math.log10(Math.max(0.1, Math.min(10, v))) * 2; // 0..100
const vOf = (y: number) => Math.pow(10, (50 - y) / 50);

export function setCurve(clipId: string, pts: Pt[], live = false) {
  const clean = pts.map(([u, v]) => [+Math.max(0, Math.min(1, u)).toFixed(4), +Math.max(0.05, Math.min(20, v)).toFixed(3)] as Pt).sort((a, b) => a[0] - b[0]);
  (live ? st().live : st().commit)((p) => { const c = p.clips.find((x) => x.id === clipId); if (c) { c.ramp = "custom"; c.curve = clean; } });
}

/** A draggable speed graph. Drag points up (faster) or down (slower); click empty space to add one; double-click a point to remove it. */
export function CurveEditor({ c }: { c: Clip }) {
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const playhead = useStore((s) => s.playhead);
  const pts: Pt[] = c.curve?.length ? c.curve : [[0, 1], [1, 1]];
  const path = Array.from({ length: 101 }, (_, i) => { const u = i / 100; return `${i ? "L" : "M"}${(u * 200).toFixed(1)},${yOf(curveAt(pts, u)).toFixed(1)}`; }).join("");
  const at = (e: { clientX: number; clientY: number }): Pt => { const r = svg.current!.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), vOf(Math.max(0, Math.min(100, ((e.clientY - r.top) / r.height) * 100)))]; };
  const near = (x: number, v: number) => pts.findIndex((p) => Math.abs(p[0] - x) < 0.04 && Math.abs(yOf(p[1]) - yOf(v)) < 9);

  const onDown = (e: React.PointerEvent) => {
    const [x, v] = at(e);
    let i = near(x, v);
    if (e.altKey || e.detail === 2) { if (i > 0 && i < pts.length - 1) setCurve(c.id, pts.filter((_, j) => j !== i)); return; }
    st().beginGesture();
    if (i < 0) { const next = [...pts.map((p) => [...p] as Pt), [x, v] as Pt].sort((a, b) => a[0] - b[0]); i = next.findIndex((p) => p[0] === x); setCurve(c.id, next, true); }
    drag.current = i; (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const i = drag.current; if (i === null) return;
    let [x, v] = at(e);
    if (e.shiftKey) v = 1; // snap to normal speed
    const cur = useStore.getState().project.clips.find((y) => y.id === c.id); const p0: Pt[] = cur?.curve?.length ? cur.curve : pts;
    const next = p0.map((p) => [...p] as Pt);
    const lo = i > 0 ? next[i - 1][0] + 0.01 : 0, hi = i < next.length - 1 ? next[i + 1][0] - 0.01 : 1;
    next[i] = [i === 0 ? 0 : i === next.length - 1 ? 1 : Math.max(lo, Math.min(hi, x)), v];
    setCurve(c.id, next, true);
  };
  const onUp = () => { if (drag.current !== null) { drag.current = null; st().endGesture(); } };

  const u = (playhead - c.start) / c.duration;
  let lo = Infinity, hi = 0;
  for (let i = 0; i <= 64; i++) { const r = rateAt(c, (i / 64) * c.duration); lo = Math.min(lo, r); hi = Math.max(hi, r); }
  return (
    <>
      <svg ref={svg} className="curve-box speed-box" viewBox="0 0 200 100" preserveAspectRatio="none" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {[25, 75].map((y) => <line key={y} x1={0} y1={y} x2={200} y2={y} />)}
        <line x1={0} y1={50} x2={200} y2={50} className="diag" />
        {[50, 100, 150].map((x) => <line key={x} x1={x} y1={0} x2={x} y2={100} />)}
        {u >= 0 && u <= 1 && <line x1={u * 200} y1={0} x2={u * 200} y2={100} className="ph" />}
        <path d={path} className="curve" stroke="#ffb547" vectorEffect="non-scaling-stroke" />
        {pts.map(([x, v], i) => <circle key={i} cx={x * 200} cy={yOf(v)} r={4.2} fill="#ffb547" />)}
      </svg>
      <div className="flex speed-scale"><span>slow</span><span className="grow" /><span>fastest {curveSpeedLabel(hi)} · slowest {curveSpeedLabel(lo)}</span><span className="grow" /><span>fast</span></div>
      <p className="hint">Drag points up for faster, down for slower. Click to add a point, double-click to remove one, hold Shift for normal speed. The clip keeps its length, so cuts stay on the beat.</p>
    </>
  );
}
const curveSpeedLabel = (r: number) => (r < 0.07 ? "frozen" : `${r < 1 ? r.toFixed(2) : r.toFixed(1)}×`);

export const isPresetCurve = (c: Clip) => c.ramp === "custom" && CURVE_PRESETS.some((p) => JSON.stringify(c.curve) === JSON.stringify(p.pts));
/** The ready-made curve cards (rendered inside a grid). */
export function CurvePresets({ c }: { c: Clip }) {
  return (
    <>
      {CURVE_PRESETS.map((p) => {
        const on = c.ramp === "custom" && JSON.stringify(c.curve) === JSON.stringify(p.pts);
        const line = Array.from({ length: 40 }, (_, i) => { const u = i / 39; return `${(u * 100).toFixed(1)},${(2 + yOf(curveAt(p.pts, u)) * 0.24).toFixed(1)}`; }).join(" ");
        return (
          <div key={p.id} className={"ramp-card" + (on ? " on" : "")} title={p.hint} onClick={() => setCurve(c.id, p.pts)}>
            <svg viewBox="0 0 100 28" preserveAspectRatio="none"><polyline points={line} fill="none" stroke="#ffb547" strokeWidth="2.2" vectorEffect="non-scaling-stroke" /></svg>
            <div className="n">{p.name}</div>
          </div>
        );
      })}
    </>
  );
}
/** Turn the clip's current ramp into an editable curve. */
export function toCustom(c: Clip) {
  setCurve(c.id, c.ramp === "none" ? [[0, 1], [0.5, 1], [1, 1]] : c.ramp === "custom" ? (c.curve || [[0, 1], [1, 1]]) : simplify(profilePoints(c, 0, 1, 33)));
}
/** Drop points the curve would pass through anyway (keeps the editor tidy). */
function simplify(pts: Pt[]): Pt[] {
  const out: Pt[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], b = pts[i + 1], m = pts[i];
    const k = (m[0] - a[0]) / (b[0] - a[0]); const guess = Math.exp(Math.log(a[1]) * (1 - k) + Math.log(b[1]) * k);
    if (Math.abs(Math.log(guess / m[1])) > 0.08) out.push(m);
  }
  out.push(pts[pts.length - 1]);
  return out;
}

// ---------- freeze frame ----------
/**
 * Hold one frame for `hold` seconds at timeline time `t` (default: the playhead): the clip is cut there,
 * a still of that moment is put in, and everything after it on the same track moves later.
 */
export function freezeFrame(clipId: string, t = st().playhead, hold = 1): string {
  const c0 = st().project.clips.find((x) => x.id === clipId);
  if (!c0 || (c0.kind !== "video" && c0.kind !== "image")) throw new Error("Pick a video clip to freeze");
  if (c0.freeze !== undefined) throw new Error("That clip is already a freeze frame (stretch it to hold longer)");
  hold = Math.max(0.1, Math.min(10, hold));
  const end = clipEnd(c0);
  t = Math.max(c0.start, Math.min(end, t));
  const atEnd = t >= end - 1 / 60, atStart = t <= c0.start + 1 / 60;
  if (atEnd) t = end;
  if (atStart) t = c0.start;
  const src = srcTime(c0, Math.min(c0.duration - 1 / 120, t - c0.start));
  if (!atEnd && !atStart) st().splitAt(t, [clipId]);
  const id = uid("c_");
  st().commit((p) => {
    for (const x of p.clips) if (x.trackId === c0.trackId && x.start >= t - 1e-6) x.start += hold;
    const base = p.clips.find((x) => x.id === clipId)!;
    const f: Clip = { ...structuredClone(base), id, start: t, duration: hold, in: src, speed: 1, ramp: "none", freeze: src, transitionIn: null, fadeIn: 0, fadeOut: 0, keyframes: {}, label: "Freeze frame" };
    delete f.curve;
    p.clips.push(f);
  });
  useStore.setState({ selection: [id] });
  return id;
}

// ---------- reverse ----------
interface Job { id: string; clipId: string; p: number }
export const useReverse = create<{ jobs: Job[] }>(() => ({ jobs: [] }));

/** Make the clip play backwards (a reversed copy of its footage is made on this Mac). */
export async function reverseClip(clipId: string): Promise<void> {
  const c0 = st().project.clips.find((x) => x.id === clipId);
  if (!c0 || c0.kind !== "video") throw new Error("Pick a video clip to reverse");
  if (c0.reversed) return unreverse(clipId);
  if (c0.freeze !== undefined) throw new Error("A freeze frame looks the same backwards");
  if (c0.smooth) throw new Error("Turn smooth slow-mo off first, reverse the clip, then smooth it again");
  if (useReverse.getState().jobs.some((j) => j.clipId === clipId)) throw new Error("That clip is already being reversed");
  const m = st().project.media.find((x) => x.id === c0.mediaId);
  if (!m || m.status !== "ready") throw new Error("The clip's video hasn't finished importing");
  const s0 = Math.min(srcTime(c0, 0), srcTime(c0, c0.duration)), s1 = Math.max(srcTime(c0, 0), srcTime(c0, c0.duration));
  const start = Math.max(0, s0 - 0.5), end = Math.min(m.duration || s1 + 0.5, s1 + 0.5);
  const jobId = uid("rev_");
  useReverse.setState((s) => ({ jobs: [...s.jobs, { id: jobId, clipId, p: 0 }] }));
  try {
    const r = await window.cw.reverse({ jobId, file: m.path, start, duration: end - start, hasAudio: m.hasAudio });
    const [nm] = await importPaths([r.file]);
    if (!nm) throw new Error("The reversed copy couldn't be added");
    st().updateMedia(nm.id, { name: `${m.name.replace(/\.[^.]+$/, "")} (reversed)`, reverseOf: m.id });
    if (!st().project.clips.some((x) => x.id === clipId)) throw new Error("The clip was deleted while it was being reversed");
    st().commit((p) => {
      const x = p.clips.find((y) => y.id === clipId)!;
      const b = x.in + srcSpan(x); // the user may have trimmed meanwhile
      x.reversed = { mediaId: x.mediaId!, end };
      x.mediaId = nm.id; x.in = Math.max(0, end - b);
      if (x.ramp === "custom" && x.curve) x.curve = x.curve.map(([u, v]) => [+(1 - u).toFixed(4), v] as Pt).reverse(); // keep the slow part on the same moment
    });
    st().notify("The clip now plays backwards.", "ok");
  } finally {
    useReverse.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}
export function unreverse(clipId: string) {
  st().commit((p) => {
    const x = p.clips.find((y) => y.id === clipId); if (!x?.reversed) return;
    if (x.smooth) { st().notify("Turn smooth slow-mo off first, then play it forwards", "error"); return; }
    const { mediaId, end } = x.reversed;
    x.in = Math.max(0, end - (x.in + srcSpan(x))); x.mediaId = mediaId; delete x.reversed;
    if (x.ramp === "custom" && x.curve) x.curve = x.curve.map(([u, v]) => [+(1 - u).toFixed(4), v] as Pt).reverse();
  });
}

/** Freeze / Reverse buttons for the Speed section. */
export function SpeedTools({ c }: { c: Clip }) {
  const job = useReverse((s) => s.jobs.find((j) => j.clipId === c.id));
  useEffect(() => window.cw.onReverseProgress(({ jobId, p }) => useReverse.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === jobId ? { ...j, p } : j)) }))), []);
  const fail = (e: unknown) => { const msg = cleanIpcError(e); if (msg === "cancelled") st().notify("Reverse cancelled"); else st().notify(msg, "error"); };
  if (c.kind !== "video" && c.kind !== "image") return null;
  return (
    <>
      <div className="h" style={{ marginTop: 14 }}>Freeze &amp; reverse</div>
      {job ? (
        <div>
          <div className="sep-bar"><div style={{ width: `${Math.round(job.p * 100)}%` }} /></div>
          <div className="flex"><span className="hint grow">Reversing… {Math.round(job.p * 100)}%</span>
            <button className="icon-btn sm" title="Cancel" onClick={() => window.cw.reverseCancel(job.id)}><X size={13} /></button></div>
        </div>
      ) : c.freeze !== undefined ? (
        <p className="hint">This is a freeze frame. Stretch its end on the timeline to hold it longer.</p>
      ) : (
        <div className="flex" style={{ gap: 6 }}>
          <button className="btn sm grow" title="Hold the frame under the playhead for 1 second (later clips move along)" onClick={() => { try { freezeFrame(c.id); } catch (e) { fail(e); } }}><Snowflake size={13} />Freeze frame</button>
          {c.kind === "video" && (c.reversed
            ? <button className="btn sm grow" onClick={() => unreverse(c.id)}><Undo2 size={13} />Play forwards</button>
            : <button className="btn sm grow" title="Play this clip backwards (picture and sound)" onClick={() => reverseClip(c.id).catch(fail)}><Rewind size={13} />Reverse</button>)}
        </div>
      )}
    </>
  );
}
export { curveSpeed };
