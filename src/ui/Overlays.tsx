// Overlays in the library (animated tiles) and the overlay clip's controls in the Inspector.
import { useEffect, useRef } from "react";
import { Sun, Shuffle } from "lucide-react";
import { Program, createQuad } from "../engine/gl";
import { OVERLAY } from "../engine/shaders";
import { OVERLAYS, OVERLAY_TYPES, OVERLAY_HAS, type OverlayPreset } from "../presets/overlays";
import type { Clip, OverlayData, OverlayKind } from "../types";
import { useStore } from "../state/store";
import { Section, Slider, Color, Seg, dragStart, dragEnd, type DragItem } from "./controls";
import { applyItem } from "./actions";
const drag = (item: DragItem) => ({ draggable: true, onDragStart: (e: React.DragEvent) => dragStart(e, item), onDragEnd: dragEnd });

// one small shared WebGL canvas draws every tile (copied into each tile's 2D canvas)
let gl: WebGL2RenderingContext | null = null, prog: Program | null = null, glCanvas: HTMLCanvasElement | null = null;
const TW = 192, TH = 108;
const hex = (h: string) => { const n = parseInt((h || "#000000").replace("#", "").slice(0, 6), 16) || 0; return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]; };
function drawThumb(d: OverlayData, t: number, out: HTMLCanvasElement) {
  if (!gl) {
    glCanvas = document.createElement("canvas"); glCanvas.width = TW; glCanvas.height = TH;
    gl = glCanvas.getContext("webgl2", { premultipliedAlpha: true, preserveDrawingBuffer: true }); if (!gl) return;
    prog = new Program(gl, OVERLAY); gl.bindVertexArray(createQuad(gl));
  }
  const g = gl!; g.viewport(0, 0, TW, TH); g.clearColor(0, 0, 0, 1); g.clear(g.COLOR_BUFFER_BIT);
  prog!.use().v2("uOut", TW, TH).i("uType", OVERLAY_TYPES[d.type]).f("uTime", t * d.speed + d.seed * 3.7).f("uIntensity", d.intensity).f("uScale", d.scale)
    .f("uSeed", d.seed).f("uAngle", d.angle).v3("uColor", hex(d.color)).v3("uColor2", hex(d.color2)).v2("uPos", d.x, d.y);
  g.drawArrays(g.TRIANGLE_STRIP, 0, 4);
  const ctx = out.getContext("2d")!; ctx.fillStyle = "#07080c"; ctx.fillRect(0, 0, TW, TH); ctx.drawImage(glCanvas!, 0, 0);
}

function Tile({ o }: { o: OverlayPreset }) {
  const ref = useRef<HTMLCanvasElement>(null); const raf = useRef(0); const t0 = useRef(0);
  useEffect(() => { if (ref.current) drawThumb(o.data, 2.2, ref.current); return () => cancelAnimationFrame(raf.current); }, [o]);
  const play = () => { t0.current = performance.now(); const tick = () => { if (ref.current) drawThumb(o.data, 2.2 + (performance.now() - t0.current) / 1000, ref.current); raf.current = requestAnimationFrame(tick); }; tick(); };
  const stop = () => { cancelAnimationFrame(raf.current); if (ref.current) drawThumb(o.data, 2.2, ref.current); };
  return (
    <div className="ov-tile" title={`${o.name}: ${o.hint}. Click to add at the playhead, or drag onto the timeline`} {...drag({ kind: "overlay", id: o.id })}
      onClick={() => applyItem({ kind: "overlay", id: o.id })} onMouseEnter={play} onMouseLeave={stop}>
      <canvas ref={ref} width={TW} height={TH} />
      <div className="t">{o.name}</div>
    </div>
  );
}

export function OverlayLibrary({ q }: { q: string }) {
  const m = (o: OverlayPreset) => !q || `${o.name} ${o.hint} ${o.category} overlay`.toLowerCase().includes(q.toLowerCase());
  const list = OVERLAYS.filter(m); if (!list.length) return null;
  const cats = ["Light", "Film", "Atmosphere", "Particles"] as const;
  return (
    <>
      <div className="h">Overlays</div>
      <p className="hint" style={{ marginTop: 0 }}>Hover to preview. Added over the clip at the playhead with Screen blend. Recolour, move and speed them up in the panel on the right.</p>
      {cats.map((c) => list.some((o) => o.category === c) && (
        <div key={c}><div className="hint" style={{ margin: "6px 0 4px", fontWeight: 600 }}>{c}</div>
          <div className="ov-grid">{list.filter((o) => o.category === c).map((o) => <Tile key={o.id} o={o} />)}</div></div>
      ))}
    </>
  );
}

const KINDS: { v: OverlayKind; l: string }[] = [
  { v: "lightLeak", l: "Light leak" }, { v: "flare", l: "Lens flare" }, { v: "rays", l: "Light rays" }, { v: "filmBurn", l: "Film burn" }, { v: "dust", l: "Film dust" },
  { v: "smoke", l: "Smoke" }, { v: "bokeh", l: "Bokeh" }, { v: "embers", l: "Embers" }, { v: "snow", l: "Snow" }, { v: "sparkles", l: "Sparkles" },
];

export function OverlaySection({ c }: { c: Clip }) {
  const o = c.overlay!;
  const S = useStore.getState;
  const set = (fn: (x: OverlayData) => void, live = true) => { const f = (p: any) => { const x = p.clips.find((y: Clip) => y.id === c.id); if (x?.overlay) fn(x.overlay); }; live ? S().live(f) : S().commit(f); };
  const has = OVERLAY_HAS[o.type];
  return (
    <Section title="Overlay" icon={<Sun size={14} />}>
      <div className="row"><label>Type</label>
        <select className="input" value={o.type} onChange={(e) => set((x) => { x.type = e.target.value as OverlayKind; }, false)}>
          {KINDS.map((k) => <option key={k.v} value={k.v}>{k.l}</option>)}
        </select>
      </div>
      <div className="row"><label>Colours</label>
        <span className="flex" style={{ gap: 8 }}>
          <Color value={o.color} onChange={(v) => set((x) => { x.color = v; })} />
          <Color value={o.color2} onChange={(v) => set((x) => { x.color2 = v; })} />
        </span>
      </div>
      <Slider label="Strength" value={o.intensity} min={0} max={2} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => set((x) => { x.intensity = v; })} />
      <Slider label="Size" value={o.scale} min={0.2} max={3} step={0.01} fmt={(v) => `${v.toFixed(2)}×`} onLive={(v) => set((x) => { x.scale = v; })} />
      <Slider label="Speed" value={o.speed} min={0} max={4} step={0.01} fmt={(v) => `${v.toFixed(2)}×`} onLive={(v) => set((x) => { x.speed = v; })} />
      {has.pos && <>
        <Slider label="Source X" value={o.x} min={-0.2} max={1.2} step={0.005} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => set((x) => { x.x = v; })} />
        <Slider label="Source Y" value={o.y} min={-0.2} max={1.2} step={0.005} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => set((x) => { x.y = v; })} />
      </>}
      {has.angle && <Slider label="Direction" value={o.angle} min={-3.1416} max={3.1416} step={0.01} fmt={(v) => `${Math.round((v * 180) / Math.PI)}°`} onLive={(v) => set((x) => { x.angle = v; })} />}
      <div className="row"><label>Blend</label>
        <Seg<string> value={c.blend} onChange={(v) => S().commit((p) => { const x = p.clips.find((y) => y.id === c.id); if (x) x.blend = v as Clip["blend"]; })} options={[{ v: "screen", l: "Screen" }, { v: "add", l: "Add" }, { v: "normal", l: "Normal" }]} />
      </div>
      <button className="btn sm block" onClick={() => set((x) => { x.seed = Math.round(Math.random() * 900) / 10 + 1; }, false)}><Shuffle size={13} />Randomize</button>
    </Section>
  );
}
