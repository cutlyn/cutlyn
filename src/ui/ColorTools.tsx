// Curves, HSL and LUT controls (for a clip's colour or the whole video's). The maths lives in engine/color.ts,
// the rendering in the grade shader.
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Spline, Upload } from "lucide-react";
import { useStore } from "../state/store";
import type { Adjust, Clip, CurvePoint, Curves } from "../types";
import { Section, Seg, Slider } from "./controls";
import { curveFn, HSL_RANGES, curvesActive, hslActive } from "../engine/color";

const S = () => useStore.getState();
type Ch = keyof Curves;
const CH: { v: Ch; l: string; color: string }[] = [{ v: "m", l: "All", color: "#e8e8ee" }, { v: "r", l: "Red", color: "#ff5a5a" }, { v: "g", l: "Green", color: "#4ade80" }, { v: "b", l: "Blue", color: "#60a5fa" }];

/** LUT library (shared by every project). */
export const useLuts = create<{ list: { id: string; name: string }[]; loaded: boolean }>(() => ({ list: [], loaded: false }));
export const refreshLuts = () => window.cw.lutList().then((list) => useLuts.setState({ list, loaded: true })).catch(() => {});
export async function importLuts(files?: string[]) {
  try {
    const added = await window.cw.lutImport(files);
    await refreshLuts();
    if (added.length) S().notify(`Added ${added.length === 1 ? `“${added[0].name}”` : `${added.length} LUTs`} to your LUT library`, "ok");
    return added;
  } catch (e: any) { S().notify("Couldn't import that LUT: " + String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), "error"); return []; }
}

/** Read/write the Adjust being edited: a clip's, or the whole video's. */
function useAdjust(c?: Clip) {
  const adj = useStore((s) => (c ? s.project.clips.find((x) => x.id === c.id)?.adjust : s.project.adjust)) || {};
  const edit = (fn: (a: Partial<Adjust>) => void, live = false) => {
    const f = (P: any) => { const a = c ? P.clips.find((x: Clip) => x.id === c.id)!.adjust : P.adjust; fn(a); };
    live ? S().live(f) : S().commit(f);
  };
  return { adj: adj as Partial<Adjust>, edit };
}

export function ColorToolsSection({ c }: { c?: Clip }) {
  const { adj } = useAdjust(c);
  const [tab, setTab] = useState<"curves" | "hsl" | "lut">("curves");
  const active = [curvesActive(adj.curves) && "curves", hslActive(adj.hsl) && "HSL", adj.lut && "LUT"].filter(Boolean).join(" · ");
  return (
    <Section title="Curves · HSL · LUT" icon={<Spline size={14} />} defaultOpen={!!active}
      right={active ? <span className="hint" style={{ marginRight: 6 }}>{active}</span> : undefined}>
      <Seg full value={tab} onChange={setTab} options={[{ v: "curves", l: "Curves" }, { v: "hsl", l: "HSL" }, { v: "lut", l: "LUT" }]} />
      <div className="mt8">
        {tab === "curves" && <CurvesPanel c={c} />}
        {tab === "hsl" && <HslPanel c={c} />}
        {tab === "lut" && <LutPanel c={c} />}
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ curves
const PRESETS: { id: string; name: string; curves: Curves }[] = [
  { id: "contrast", name: "S-curve", curves: { m: [[0, 0], [0.25, 0.2], [0.75, 0.82], [1, 1]] } },
  { id: "crush", name: "Crushed blacks", curves: { m: [[0, 0], [0.18, 0.02], [0.6, 0.62], [1, 0.97]] } },
  { id: "matte", name: "Matte fade", curves: { m: [[0, 0.09], [0.3, 0.27], [0.75, 0.78], [1, 0.95]] } },
  { id: "tealOrange", name: "Teal shadows", curves: { r: [[0, 0], [0.3, 0.25], [0.7, 0.75], [1, 1]], g: [[0, 0.02], [1, 1]], b: [[0, 0.06], [0.35, 0.38], [0.75, 0.72], [1, 0.95]] } },
  { id: "cyanDark", name: "Cyan night", curves: { m: [[0, 0], [0.2, 0.08], [0.7, 0.72], [1, 1]], r: [[0, 0], [0.5, 0.42], [1, 0.95]], g: [[0, 0.02], [0.5, 0.52], [1, 1]], b: [[0, 0.05], [0.5, 0.56], [1, 1]] } },
];

function CurvesPanel({ c }: { c?: Clip }) {
  const { adj, edit } = useAdjust(c);
  const [ch, setCh] = useState<Ch>("m");
  const svg = useRef<SVGSVGElement>(null);
  const drag = useRef<number | null>(null);
  const pts: CurvePoint[] = adj.curves?.[ch] || [[0, 0], [1, 1]];
  const col = CH.find((x) => x.v === ch)!.color;
  const f = curveFn(pts);
  const path = Array.from({ length: 65 }, (_, i) => { const x = i / 64; return `${i ? "L" : "M"}${(x * 200).toFixed(1)},${((1 - Math.max(0, Math.min(1, f(x)))) * 200).toFixed(1)}`; }).join("");
  const setPts = (next: CurvePoint[], live: boolean) => edit((a) => { a.curves = { ...(a.curves || {}), [ch]: next.map(([x, y]) => [+x.toFixed(4), +y.toFixed(4)] as CurvePoint) }; }, live);
  const at = (e: { clientX: number; clientY: number }) => { const r = svg.current!.getBoundingClientRect(); return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, 1 - (e.clientY - r.top) / r.height))] as CurvePoint; };

  const onDown = (e: React.PointerEvent) => {
    const [x, y] = at(e);
    let i = pts.findIndex((p) => Math.abs(p[0] - x) < 0.05 && Math.abs(p[1] - y) < 0.08);
    if (e.altKey || e.detail === 2) { // remove a point (not the ends)
      if (i > 0 && i < pts.length - 1) setPts(pts.filter((_, j) => j !== i), false); return;
    }
    S().beginGesture();
    let next = pts.map((p) => [...p] as CurvePoint);
    if (i < 0) { next.push([x, y]); next.sort((a, b) => a[0] - b[0]); i = next.findIndex((p) => p[0] === x && p[1] === y); setPts(next, true); }
    drag.current = i; (e.target as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const i = drag.current; if (i === null) return;
    const [x, y] = at(e); const next = pts.map((p) => [...p] as CurvePoint);
    const lo = i > 0 ? next[i - 1][0] + 0.01 : 0, hi = i < next.length - 1 ? next[i + 1][0] - 0.01 : 1;
    next[i] = [i === 0 ? Math.min(x, hi) : i === next.length - 1 ? Math.max(x, lo) : Math.max(lo, Math.min(hi, x)), y];
    setPts(next, true);
  };
  const onUp = () => { if (drag.current !== null) { drag.current = null; S().endGesture(); } };

  return (
    <>
      <Seg full value={ch} onChange={setCh} options={CH.map((x) => ({ v: x.v, l: <span style={{ color: x.v === ch ? x.color : undefined }}>{x.l}</span> }))} />
      <svg ref={svg} className="curve-box" viewBox="0 0 200 200" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        {[50, 100, 150].map((v) => <g key={v}><line x1={v} y1={0} x2={v} y2={200} /><line x1={0} y1={v} x2={200} y2={v} /></g>)}
        <line x1={0} y1={200} x2={200} y2={0} className="diag" />
        {ch !== "m" && adj.curves?.m && <path d={(() => { const g = curveFn(adj.curves!.m); return Array.from({ length: 33 }, (_, i) => { const x = i / 32; return `${i ? "L" : "M"}${x * 200},${(1 - g(x)) * 200}`; }).join(""); })()} className="ghost" />}
        <path d={path} style={{ stroke: col }} className="curve" />
        {pts.map(([x, y], i) => <circle key={i} cx={x * 200} cy={(1 - y) * 200} r={5} style={{ fill: col }} />)}
      </svg>
      <p className="hint">Click to add a point, drag to bend, double-click a point to remove it.</p>
      <div className="flex" style={{ gap: 5, flexWrap: "wrap" }}>
        {PRESETS.map((p) => <button key={p.id} className="btn sm" onClick={() => edit((a) => { a.curves = structuredClone(p.curves); })}>{p.name}</button>)}
        <button className="btn sm ghost" onClick={() => edit((a) => { if (ch === "m") delete a.curves; else if (a.curves) delete a.curves[ch]; })}>Reset {ch === "m" ? "all" : CH.find((x) => x.v === ch)!.l.toLowerCase()}</button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ HSL
function HslPanel({ c }: { c?: Clip }) {
  const { adj, edit } = useAdjust(c);
  const [r, setR] = useState(3); // greens: the one people change most (e.g. teal grade)
  const h = adj.hsl || new Array(24).fill(0);
  const set = (k: number, v: number) => edit((a) => { const arr = a.hsl ? [...a.hsl] : new Array(24).fill(0); arr[r * 3 + k] = v; a.hsl = arr; }, true);
  return (
    <>
      <div className="hsl-swatches">
        {HSL_RANGES.map((x, i) => (
          <button key={x.id} title={x.name} className={"hsl-sw" + (i === r ? " on" : "") + (h.slice(i * 3, i * 3 + 3).some((v) => Math.abs(v) > 1e-3) ? " changed" : "")}
            style={{ background: x.swatch }} onClick={() => setR(i)} />
        ))}
      </div>
      <div className="hint" style={{ margin: "6px 0 2px" }}>{HSL_RANGES[r].name}</div>
      <Slider label="Hue" value={h[r * 3]} min={-1} max={1} step={0.01} fmt={(v) => `${Math.round(v * 45)}°`} onLive={(v) => set(0, v)} />
      <Slider label="Saturation" value={h[r * 3 + 1]} min={-1} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}`} onLive={(v) => set(1, v)} />
      <Slider label="Lightness" value={h[r * 3 + 2]} min={-1} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}`} onLive={(v) => set(2, v)} />
      <div className="flex" style={{ gap: 5, flexWrap: "wrap" }}>
        <button className="btn sm" title="Greens and yellows toward teal, oranges kept warm" onClick={() => edit((a) => { const v = new Array(24).fill(0); v[3 * 3] = 0.9; v[3 * 3 + 1] = -0.2; v[2 * 3] = 0.6; v[2 * 3 + 1] = -0.4; v[4 * 3 + 1] = 0.2; v[1 * 3 + 1] = 0.1; a.hsl = v; })}>Teal greens</button>
        <button className="btn sm" title="Desaturate everything except reds" onClick={() => edit((a) => { const v = new Array(24).fill(0); for (let i = 1; i < 8; i++) v[i * 3 + 1] = i === 7 ? -0.6 : -1; v[1] = 0.3; a.hsl = v; })}>Only red</button>
        <button className="btn sm" title="Dark, rich blues" onClick={() => edit((a) => { const v = new Array(24).fill(0); v[5 * 3 + 1] = 0.3; v[5 * 3 + 2] = -0.4; v[4 * 3] = 0.3; a.hsl = v; })}>Deep blues</button>
        <button className="btn sm ghost" onClick={() => edit((a) => { delete a.hsl; })}>Reset</button>
      </div>
    </>
  );
}

// ------------------------------------------------------------------ LUT
function LutPanel({ c }: { c?: Clip }) {
  const { adj, edit } = useAdjust(c);
  const { list, loaded } = useLuts();
  useEffect(() => { if (!loaded) refreshLuts(); }, [loaded]);
  const cur = adj.lut;
  return (
    <>
      <div className="row"><label>LUT</label>
        <select className="input" value={cur?.id || ""} onChange={(e) => {
          const id = e.target.value; const l = list.find((x) => x.id === id);
          edit((a) => { if (!id) delete a.lut; else a.lut = { id, name: l?.name, amount: a.lut?.amount ?? 1 }; });
        }}>
          <option value="">None</option>
          {list.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          {cur && !list.some((l) => l.id === cur.id) && <option value={cur.id}>{cur.name || "Missing LUT"} (not in your library)</option>}
        </select>
      </div>
      {cur && <Slider label="Amount" value={cur.amount ?? 1} min={0} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => edit((a) => { if (a.lut) a.lut.amount = v; }, true)} />}
      <button className="btn sm block mt8" onClick={async () => { const added = await importLuts(); if (added[0]) edit((a) => { a.lut = { id: added[0].id, name: added[0].name, amount: 1 }; }); }}><Upload size={13} />Import .cube LUTs…</button>
      <p className="hint">Use any 3D LUT (.cube) from Premiere, Resolve, CapCut packs or LUT sites. Imported LUTs are saved in Cutlyn and work in every project.</p>
    </>
  );
}
