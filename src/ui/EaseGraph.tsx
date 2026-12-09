// Graph editor for keyframe easing: drag two handles to shape the move (a cubic Bézier, like After Effects / Alight Motion).
// "Value" shows how far the move has got over time; "Speed" shows how fast it's going (the bump = where it's fastest).
import { useRef, useState } from "react";
import { EASES, keyEase } from "../engine/motion";
import { useStore } from "../state/store";

const S = () => useStore.getState();
const SPEC = new Map(EASES.map((e) => [e.id, e.spec]));

/** The Bézier handles of an ease id or spec, or null when it isn't a Bézier (bounce, elastic, hold…). */
export function bezierOf(id: string): [number, number, number, number] | null {
  const spec = SPEC.get(id) ?? id;
  const p = spec.trim().split(/[\s,]+/);
  if (/^(cubicbezier|bezier|cubic)$/i.test(p[0])) { const n = p.slice(1, 5).map(Number); if (n.length === 4 && n.every(Number.isFinite)) return n as [number, number, number, number]; }
  if (/^linear$/i.test(p[0])) return [0, 0, 1, 1];
  return null;
}
/** The ease id for a set of handles: a named one if it matches, else a raw spec. */
export function specOf(b: [number, number, number, number]) {
  const r = b.map((v) => +v.toFixed(3));
  for (const e of EASES) { const q = bezierOf(e.id); if (q && q.every((v, i) => Math.abs(v - r[i]) < 1e-3)) return e.id; }
  return `cubicBezier ${r.join(" ")}`;
}

const W = 240, H = 150, PX = 14, LO = -0.5, HI = 1.5;
const X = (x: number) => PX + x * (W - 2 * PX);
const Y = (y: number) => H - 8 - ((y - LO) / (HI - LO)) * (H - 16);
const unX = (px: number) => (px - PX) / (W - 2 * PX);
const unY = (py: number) => LO + ((H - 8 - py) / (H - 16)) * (HI - LO);

/**
 * Edits one ease. `onChange(id, live)` gets an ease id from EASES or a raw "cubicBezier x1 y1 x2 y2" spec;
 * live = true while dragging (wrapped in one undo step).
 */
export function EaseGraph({ value, onChange, label }: { value: string; onChange: (id: string, live: boolean) => void; label?: string }) {
  const [mode, setMode] = useState<"value" | "speed">("value");
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<0 | 1 | null>(null);
  const bz = bezierOf(value);
  const f = keyEase(value);
  const N = 96;
  const vals = Array.from({ length: N + 1 }, (_, i) => f(i / N));
  let path: string;
  if (mode === "value") path = vals.map((v, i) => `${i ? "L" : "M"}${X(i / N).toFixed(1)},${Y(Math.max(LO, Math.min(HI, v))).toFixed(1)}`).join("");
  else {
    const sp = vals.map((v, i) => Math.abs(((vals[Math.min(N, i + 1)] - vals[Math.max(0, i - 1)]) * N) / (i === 0 || i === N ? 1 : 2)));
    const mx = Math.max(1.5, ...sp.filter(Number.isFinite));
    path = sp.map((v, i) => `${i ? "L" : "M"}${X(i / N).toFixed(1)},${(H - 8 - (Math.min(v, mx) / mx) * (H - 22)).toFixed(1)}`).join("");
  }

  const at = (e: { clientX: number; clientY: number }) => {
    const r = svg.current!.getBoundingClientRect();
    return [unX(((e.clientX - r.left) / r.width) * W), unY(((e.clientY - r.top) / r.height) * H)];
  };
  const set = (b: [number, number, number, number], live: boolean) => onChange(specOf(b), live);
  const onDown = (e: React.PointerEvent) => {
    if (mode !== "value") return;
    const [x, y] = at(e);
    const cur = bz ?? [0.42, 0, 0.58, 1]; // a non-Bézier ease becomes "smooth" when you start shaping it
    const d0 = Math.hypot(x - cur[0], (y - cur[1]) * 0.6), d1 = Math.hypot(x - cur[2], (y - cur[3]) * 0.6);
    drag.current = d0 <= d1 ? 0 : 1;
    S().beginGesture();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    onMove(e, cur);
  };
  const onMove = (e: React.PointerEvent, base?: number[]) => {
    const h = drag.current; if (h === null) return;
    let [x, y] = at(e);
    x = Math.max(0, Math.min(1, x)); y = Math.max(LO, Math.min(HI, y));
    if (e.shiftKey) { x = Math.round(x * 20) / 20; y = Math.round(y * 20) / 20; }
    const b = [...(base ?? bz ?? [0.42, 0, 0.58, 1])] as [number, number, number, number];
    b[h * 2] = x; b[h * 2 + 1] = y;
    set(b, true);
  };
  const onUp = () => { if (drag.current !== null) { drag.current = null; S().endGesture(); } };

  const named = EASES.find((e) => e.id === value);
  return (
    <div className="ease-graph">
      <div className="flex" style={{ gap: 6, marginBottom: 4 }}>
        <span className="hint grow">{label ?? (named ? named.name : "Custom curve")}{named ? <> · <span style={{ opacity: 0.75 }}>{named.hint}</span></> : null}</span>
        <div className="seg sm">
          <button className={mode === "value" ? "on" : ""} onClick={() => setMode("value")}>Value</button>
          <button className={mode === "speed" ? "on" : ""} onClick={() => setMode("speed")}>Speed</button>
        </div>
      </div>
      <svg ref={svg} className={"ease-box" + (mode === "value" ? "" : " ro")} viewBox={`0 0 ${W} ${H}`} onPointerDown={onDown} onPointerMove={(e) => onMove(e)} onPointerUp={onUp} onPointerCancel={onUp}>
        {mode === "value" ? <>
          <line x1={X(0)} y1={Y(0)} x2={X(1)} y2={Y(0)} className="base" /><line x1={X(0)} y1={Y(1)} x2={X(1)} y2={Y(1)} className="base" />
          {[0.25, 0.5, 0.75].map((v) => <line key={v} x1={X(v)} y1={Y(LO)} x2={X(v)} y2={Y(HI)} />)}
          <text x={X(0) + 2} y={Y(0) - 3}>start</text><text x={X(0) + 2} y={Y(1) - 3}>end</text>
          {bz && <>
            <line x1={X(0)} y1={Y(0)} x2={X(bz[0])} y2={Y(bz[1])} className="arm" />
            <line x1={X(1)} y1={Y(1)} x2={X(bz[2])} y2={Y(bz[3])} className="arm" />
          </>}
          <path d={path} className="curve" />
          {bz && <>
            <circle cx={X(bz[0])} cy={Y(bz[1])} r={5.5} className="h1" />
            <circle cx={X(bz[2])} cy={Y(bz[3])} r={5.5} className="h2" />
          </>}
        </> : <>
          <line x1={X(0)} y1={H - 8} x2={X(1)} y2={H - 8} className="base" />
          {[0.25, 0.5, 0.75].map((v) => <line key={v} x1={X(v)} y1={8} x2={X(v)} y2={H - 8} />)}
          <path d={path} className="curve speed" />
          <text x={X(0) + 2} y={16}>fast</text><text x={X(0) + 2} y={H - 12}>still</text>
        </>}
      </svg>
      <div className="ease-chips">
        {EASES.map((e) => (
          <button key={e.id} className={"ease-chip" + (e.id === value ? " on" : "")} title={e.hint} onClick={() => onChange(e.id, false)}>
            <MiniCurve id={e.id} />{e.name}
          </button>
        ))}
      </div>
      <p className="hint">{mode === "value" ? (bz ? "Drag the two handles to shape the move. Hold Shift to snap." : "Drag anywhere to turn this into a curve you can shape.") : "How fast it moves over the move: the peak is where it's quickest."}</p>
    </div>
  );
}

function MiniCurve({ id }: { id: string }) {
  const f = keyEase(id); const w = 22, h = 14;
  const pts = Array.from({ length: 17 }, (_, i) => [i / 16, f(i / 16)]);
  const lo = Math.min(0, ...pts.map((p) => p[1])), hi = Math.max(1, ...pts.map((p) => p[1]));
  return <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}><path d={pts.map((p, i) => `${i ? "L" : "M"}${(1 + p[0] * (w - 2)).toFixed(1)},${(h - 1 - ((p[1] - lo) / (hi - lo)) * (h - 2)).toFixed(1)}`).join("")} /></svg>;
}
