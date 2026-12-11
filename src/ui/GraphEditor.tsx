// Keyframe graph editor: every keyframed property of the selected clip drawn as a curve over the clip's time
// (like the graph view in After Effects / Alight Motion). Drag keys to change when and how much, double-click to add one,
// right-click a key for its easing or to delete it. The selected key's move can be shaped with Bézier handles.
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { X as XIcon } from "lucide-react";
import { useStore } from "../state/store";
import { keysOf, keysFor, tidyKeys, valueAt, fxId, type PropId } from "../engine/keys";
import { effectDef } from "../presets/effects";
import { EASES } from "../engine/motion";
import { player } from "../engine/player";
import { openMenu } from "./ContextMenu";
import { EaseGraph } from "./EaseGraph";
import type { Clip, Keyframe, Transform } from "../types";

type Prop = PropId;
type PropDef = { key: Prop; label: string; color: string; fmt: (v: number) => string; fx?: boolean };
const PROPS: PropDef[] = [
  { key: "x", label: "Position X", color: "#ff6b6b", fmt: (v) => v.toFixed(3) },
  { key: "y", label: "Position Y", color: "#5ee28a", fmt: (v) => v.toFixed(3) },
  { key: "scale", label: "Scale", color: "#5b9cff", fmt: (v) => `${Math.round(v * 100)}%` },
  { key: "rotation", label: "Rotation", color: "#ffcf4a", fmt: (v) => `${v.toFixed(1)}°` },
  { key: "opacity", label: "Opacity", color: "#d38bff", fmt: (v) => `${Math.round(v * 100)}%` },
  { key: "rotX", label: "Tilt (3D)", color: "#4fd6d6", fmt: (v) => `${v.toFixed(1)}°` },
  { key: "rotY", label: "Turn (3D)", color: "#ff9a4f", fmt: (v) => `${v.toFixed(1)}°` },
  { key: "z", label: "Depth (3D)", color: "#a0a8c0", fmt: (v) => v.toFixed(2) },
];
const FX_COLORS = ["#ff7eb6", "#7ee0ff", "#c3ff7e", "#ffb07e", "#b69cff", "#7effc8", "#ffe27e"];
/** Number settings of the clip's effects that can be animated (no colours, choices or on/off switches). */
function fxProps(c: Clip): PropDef[] {
  const out: PropDef[] = []; let n = 0;
  for (const e of c.effects) {
    const def = effectDef(e.type); if (!def) continue;
    const same = c.effects.filter((x) => x.type === e.type).length > 1 ? ` ${c.effects.filter((x) => x.type === e.type).indexOf(e) + 1}` : "";
    for (const p of def.params) {
      if (p.color || p.options || p.toggle || p.key === "everyBeat" || p.key === "beatEvery") continue;
      const dec = p.step >= 1 ? 0 : p.step >= 0.1 ? 1 : 2;
      out.push({ key: fxId(e, p.key), label: `${def.name}${same} · ${p.label}`, color: FX_COLORS[n++ % FX_COLORS.length], fmt: (v) => v.toFixed(dec), fx: true });
    }
  }
  return out;
}

export const useGraph = create<{ open: boolean }>(() => ({ open: false }));
export const openGraph = () => useGraph.setState({ open: true });
const S = () => useStore.getState();

const PAD_L = 54, PAD_R = 16, PAD_T = 14, PAD_B = 24;

export function GraphEditor() {
  const open = useGraph((s) => s.open);
  const sel = useStore((s) => s.selection);
  const c = useStore((s) => s.project.clips.find((x) => x.id === s.selection[0]));
  const playhead = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  const [active, setActive] = useState<Prop>("scale");
  const all = useMemo(() => (c ? [...PROPS, ...fxProps(c)] : PROPS), [c]);
  const [selKey, setSelKey] = useState<number | null>(null);
  const [size, setSize] = useState({ w: 820, h: 300 });
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ i: number; t0: number; v0: number; x0: number; y0: number; moved: boolean; lockT: boolean } | null>(null);

  // follow the clip: start on a property that has keys
  const keyed = useMemo(() => (c ? all.filter((p) => (keysOf(c, p.key)?.length || 0) > 0) : []), [c, all]);
  useEffect(() => { if (c && !keysOf(c, active)?.length && keyed.length) setActive(keyed[0].key); else if (c && !all.some((p) => p.key === active)) setActive("scale"); }, [c?.id]); // eslint-disable-line
  useEffect(() => { if (c && !all.some((p) => p.key === active)) setActive(keyed[0]?.key || "scale"); }, [all]); // eslint-disable-line
  useEffect(() => { setSelKey(null); }, [c?.id, active]);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.("input,textarea,select")) return;
      if (e.key === "Escape") { e.stopPropagation(); useGraph.setState({ open: false }); }
      if ((e.key === "Delete" || e.key === "Backspace") && selKey !== null && c) { e.stopPropagation(); e.preventDefault(); removeKey(c.id, active, selKey); setSelKey(null); }
    };
    window.addEventListener("keydown", k, true); return () => window.removeEventListener("keydown", k, true);
  }, [open, selKey, c?.id, active]); // eslint-disable-line
  // measure the drawing area
  useEffect(() => {
    if (!open || !box.current) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.max(300, e.contentRect.width), h: Math.max(160, e.contentRect.height) }));
    ro.observe(box.current); return () => ro.disconnect();
  }, [open]);

  if (!open) return null;
  const close = () => useGraph.setState({ open: false });
  const usable = c && !["audio"].includes(c.kind);
  if (!usable || sel.length !== 1) {
    return (
      <div className="graph-panel"><div className="graph-head"><b>Graph editor</b><span className="hint grow">Select one clip, text or sticker to see its keyframes as curves.</span>
        <button className="icon-btn sm" title="Close (Esc)" onClick={close}><XIcon size={14} /></button></div></div>
    );
  }
  const cc = c!;
  const D = Math.max(0.05, cc.duration);
  const keys: Keyframe[] = keysOf(cc, active) || [];
  const W = size.w, H = size.h, iw = W - PAD_L - PAD_R, ih = H - PAD_T - PAD_B;
  // value range: the active curve's keys and values, padded
  const N = Math.max(60, Math.round(iw / 3));
  const curve = Array.from({ length: N + 1 }, (_, i) => valueAt(cc, active, (i / N) * D));
  const def0 = all.find((p) => p.key === active) || PROPS[2];
  let lo = Math.min(...curve, ...keys.map((k) => k.v)), hi = Math.max(...curve, ...keys.map((k) => k.v));
  if (hi - lo < 1e-3) { const m = (lo + hi) / 2, r = active === "rotation" || active === "rotX" || active === "rotY" ? 10 : active === "z" ? 0.5 : def0.fx ? Math.max(0.1, Math.abs(m) * 0.5) : 0.1; lo = m - r; hi = m + r; }
  const padv = (hi - lo) * 0.15; lo -= padv; hi += padv;
  const X = (t: number) => PAD_L + (t / D) * iw, Y = (v: number) => PAD_T + (1 - (v - lo) / (hi - lo)) * ih;
  const unX = (px: number) => Math.max(0, Math.min(D, ((px - PAD_L) / iw) * D)), unY = (py: number) => lo + (1 - (py - PAD_T) / ih) * (hi - lo);
  const def = all.find((p) => p.key === active) || PROPS[2];
  const local = playhead - cc.start;
  const pt = (e: { clientX: number; clientY: number }) => { const r = box.current!.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };

  const onKeyDown = (e: React.PointerEvent, i: number) => {
    e.stopPropagation(); if (e.button !== 0) return;
    try { (e.currentTarget as Element).setPointerCapture(e.pointerId); } catch { /* not a real pointer */ }
    const [x, y] = pt(e); setSelKey(i);
    drag.current = { i, t0: keys[i].t, v0: keys[i].v, x0: x, y0: y, moved: false, lockT: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const [x, y] = pt(e);
    if (!d.moved) { if (Math.hypot(x - d.x0, y - d.y0) < 3) return; d.moved = true; S().beginGesture(); }
    // shift: only up/down (keeps the timing)
    const t = e.shiftKey ? d.t0 : Math.round(unX(X(d.t0) + (x - d.x0)) * fps) / fps;
    const v = d.v0 + (unY(y) - unY(d.y0));
    let ni = d.i;
    S().live((p) => {
      const kf = kOf(p.clips, cc.id, active); if (!kf || !kf[d.i]) return;
      kf[d.i] = { ...kf[d.i], t, v: +v.toFixed(5) };
      const moved = kf[d.i]; kf.sort((a, b) => a.t - b.t); ni = kf.indexOf(moved);
    });
    if (ni !== d.i) { d.i = ni; setSelKey(ni); }
  };
  const onUp = () => { if (drag.current?.moved) S().endGesture(); drag.current = null; };
  const onBg = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const [x] = pt(e); setSelKey(null);
    player.pause(); player.seek(cc.start + Math.min(D - 1e-3, unX(x)));
  };
  const onDbl = (e: React.MouseEvent) => {
    const [x, y] = pt(e); const t = Math.round(unX(x) * fps) / fps;
    const onCurve = Math.abs(Y(valueAt(cc, active, t)) - y) < 14;
    addKey(cc.id, active, t, onCurve ? valueAt(cc, active, t) : unY(y));
  };
  const keyMenu = (e: React.MouseEvent, i: number) => {
    e.preventDefault(); e.stopPropagation(); setSelKey(i);
    const k = keys[i]; const last = i === keys.length - 1;
    openMenu(e, [
      { label: "Easing (move to the next key)", disabled: last, items: EASES.map((ea) => ({ label: ea.name, hint: ea.hint, checked: (k.e || "smooth") === ea.id, onClick: () => setEase(cc.id, active, i, ea.id) })) },
      { label: "Same easing on every key", disabled: last, onClick: () => S().commit((p) => { const kf = kOf(p.clips, cc.id, active); if (kf) for (const f of kf) f.e = k.e; }) },
      { label: "Go to this key", onClick: () => { player.pause(); player.seek(cc.start + k.t); } },
      { separator: true },
      { label: "Delete key", danger: true, onClick: () => { removeKey(cc.id, active, i); setSelKey(null); } },
    ]);
  };

  // time grid: about every 60 px, at a round step
  const steps = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60];
  const step = steps.find((s) => (s / D) * iw >= 60) || 60;
  const ticks: number[] = []; for (let t = 0; t <= D + 1e-6; t += step) ticks.push(+t.toFixed(3));
  const vstep = niceStep((hi - lo) / 4); const vticks: number[] = []; for (let v = Math.ceil(lo / vstep) * vstep; v <= hi; v += vstep) vticks.push(+v.toFixed(6));
  const path = (k: Prop) => {
    const vals = k === active ? curve : Array.from({ length: N + 1 }, (_, i) => valueAt(cc, k, (i / N) * D));
    // other properties: drawn faintly, scaled to fit, so you can see how moves line up
    let a = lo, b = hi;
    if (k !== active) { a = Math.min(...vals); b = Math.max(...vals); if (b - a < 1e-6) { a -= 1; b += 1; } const pp = (b - a) * 0.15; a -= pp; b += pp; }
    return vals.map((v, i) => `${i ? "L" : "M"}${X((i / N) * D).toFixed(1)},${(PAD_T + (1 - (v - a) / (b - a)) * ih).toFixed(1)}`).join("");
  };
  const segEase = selKey !== null && selKey < keys.length - 1 ? keys[selKey].e || "smooth" : null;

  return (
    <div className="graph-panel">
      <div className="graph-head">
        <b>Graph editor</b><span className="hint ellipsis">{cc.label || cc.kind}</span>
        <div className="graph-props">
          {all.filter((p) => cc.kind !== "audio" && (!p.fx || keysOf(cc, p.key)?.length || p.key === active) && (p.key !== "rotX" && p.key !== "rotY" && p.key !== "z" || cc.threeD || cc.kind === "camera" || keysOf(cc, p.key)?.length)).map((p) => {
            const n = keysOf(cc, p.key)?.length || 0;
            return <button key={p.key} className={"chip" + (active === p.key ? " on" : "")} onClick={() => setActive(p.key)} title={n ? `${n} keys` : "No keys yet: double-click the graph to add one"}>
              <i style={{ background: p.color }} />{p.label}{n ? <span className="n">{n}</span> : null}
            </button>;
          })}
          {all.some((p) => p.fx && !keysOf(cc, p.key)?.length && p.key !== active) && <select className="select graph-add" value="" title="Animate one of this clip's effect settings" onChange={(e) => e.target.value && setActive(e.target.value as Prop)}>
            <option value="">+ Effect setting…</option>
            {all.filter((p) => p.fx && !keysOf(cc, p.key)?.length && p.key !== active).map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>}
        </div>
        <button className="icon-btn sm" title="Close (Esc)" onClick={close}><XIcon size={14} /></button>
      </div>
      <div className="graph-body">
        <div className="graph-area" ref={box} onPointerMove={onMove} onPointerUp={onUp}>
          <svg width={W} height={H} onPointerDown={onBg} onDoubleClick={onDbl}>
            {ticks.map((t) => <g key={"t" + t}><line className="gl" x1={X(t)} x2={X(t)} y1={PAD_T} y2={PAD_T + ih} /><text className="gt" x={X(t)} y={H - 7} textAnchor="middle">{fmtT(t)}</text></g>)}
            {vticks.map((v) => <g key={"v" + v}><line className="gl" x1={PAD_L} x2={PAD_L + iw} y1={Y(v)} y2={Y(v)} /><text className="gt" x={PAD_L - 6} y={Y(v) + 3} textAnchor="end">{def.fmt(v)}</text></g>)}
            {keyed.filter((p) => p.key !== active).map((p) => <path key={p.key} d={path(p.key)} className="gc faint" stroke={p.color} />)}
            <path d={path(active)} className="gc" stroke={def.color} />
            {selKey !== null && selKey < keys.length - 1 && <rect className="gseg" x={X(keys[selKey].t)} y={PAD_T} width={Math.max(1, X(keys[selKey + 1].t) - X(keys[selKey].t))} height={ih} />}
            {local >= 0 && local <= D && <line className="gph" x1={X(local)} x2={X(local)} y1={PAD_T - 6} y2={PAD_T + ih} />}
            {keys.map((k, i) => (
              <g key={i} transform={`translate(${X(k.t)},${Y(k.v)})`} className={"gk" + (selKey === i ? " sel" : "")}
                onPointerDown={(e) => onKeyDown(e, i)} onContextMenu={(e) => keyMenu(e, i)} onDoubleClick={(e) => e.stopPropagation()}>
                <title>{`${fmtT(k.t)} · ${def.fmt(k.v)} · ${EASES.find((x) => x.id === (k.e || "smooth"))?.name || "Custom"} (right-click for more)`}</title>
                <rect x={-5} y={-5} width={10} height={10} transform="rotate(45)" fill={def.color} />
              </g>
            ))}
            {!keys.length && <text className="gempty" x={PAD_L + iw / 2} y={PAD_T + ih / 2} textAnchor="middle">No {def.label} keys yet. Double-click here to add one</text>}
          </svg>
        </div>
        <div className="graph-side">
          {selKey !== null && keys[selKey] ? <>
            <div className="hint">Key {selKey + 1} of {keys.length}</div>
            <div className="graph-num"><label>Time</label>
              <input className="input" type="number" step={1 / fps} value={+keys[selKey].t.toFixed(3)} onKeyDown={(e) => e.stopPropagation()}
                onChange={(e) => { const t = Math.max(0, Math.min(D, +e.target.value || 0)); S().commit((p) => { const kf = kOf(p.clips, cc.id, active); if (!kf?.[selKey]) return; const m = kf[selKey]; m.t = t; kf.sort((a, b) => a.t - b.t); setSelKey(kf.indexOf(m)); }); }} /></div>
            <div className="graph-num"><label>Value</label>
              <input className="input" type="number" step={active === "rotation" ? 1 : 0.01} value={+keys[selKey].v.toFixed(4)} onKeyDown={(e) => e.stopPropagation()}
                onChange={(e) => { const v = +e.target.value; if (Number.isFinite(v)) S().commit((p) => { const kf = kOf(p.clips, cc.id, active); if (kf?.[selKey]) kf[selKey].v = v; }); }} /></div>
            {segEase ? <EaseGraph value={segEase} label="Shape of this move" onChange={(id, live) => {
              if (live) { if (!S().gesture) S().beginGesture(); S().live((p) => { const kf = kOf(p.clips, cc.id, active); if (kf?.[selKey]) kf[selKey].e = id; }); }
              else { if (S().gesture) S().endGesture(); setEase(cc.id, active, selKey, id); }
            }} /> : <p className="hint">This is the last key. Select an earlier key to shape the move after it.</p>}
          </> : <p className="hint">
            <b>Drag</b> a key to change when and how much (hold Shift to keep its timing). <b>Double-click</b> to add a key.
            <b> Right-click</b> a key for easing or to delete it. Click a key to shape the move after it.
          </p>}
        </div>
      </div>
    </div>
  );
}

function niceStep(x: number) { const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, x)))); const m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }
function fmtT(t: number) { return t < 10 ? `${+t.toFixed(2)}s` : `${+t.toFixed(1)}s`; }

const kOf = (clips: Clip[], id: string, k: Prop) => { const c = clips.find((q) => q.id === id); return c ? keysOf(c, k) : undefined; };
function addKey(id: string, k: Prop, t: number, v: number) {
  S().commit((p) => {
    const c = p.clips.find((q) => q.id === id); if (!c) return;
    const kf = keysFor(c, k); if (!kf) return;
    const near = kf.findIndex((f) => Math.abs(f.t - t) < 1e-3);
    if (near >= 0) kf[near].v = v; else { kf.push({ t, v: +v.toFixed(5) }); kf.sort((a, b) => a.t - b.t); }
  });
}
function removeKey(id: string, k: Prop, i: number) {
  S().commit((p) => {
    const c = p.clips.find((q) => q.id === id); const kf = c ? keysOf(c, k) : undefined; if (!c || !kf?.[i]) return;
    // deleting the last key leaves the property where that key had it
    const last = kf[i].v; kf.splice(i, 1); tidyKeys(c, k, last);
  });
}
function setEase(id: string, k: Prop, i: number, e: string) {
  S().commit((p) => { const kf = kOf(p.clips, id, k); if (kf?.[i]) kf[i].e = e; });
}
