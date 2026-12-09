// Masks (several per clip, pen paths, feather/expand, keyframes, stick to the clip or follow a tracked point) and
// track mattes, plus on-preview editing of the selected mask.
import { useRef, useState } from "react";
import { create } from "zustand";
import { SquareDashed, Diamond, Eye, EyeOff, Trash2, ChevronUp, ChevronDown, PenTool, Layers } from "lucide-react";
import { useStore, clipEnd } from "../state/store";
import type { Clip, MaskData, MaskProp, MaskShape, TrackMatte } from "../types";
import { Slider, Toggle, Section } from "./controls";
import { FontPicker } from "./FontPicker";
import { MASK_SHAPES, MASK_REVEALS, defaultMask, clipMasks, maskVal, maskOutline } from "../engine/shapes";
import { evalClip, trackScreenPos } from "../engine/compositor";
import { timelineBeats } from "../engine/time";
import { ShapeIcon } from "./Inspector";

const S = () => useStore.getState();
/** Which mask of the selected clip is being edited, and whether the pen adds points on the preview. */
export const useMaskEdit = create<{ idx: number; pen: boolean; show: boolean }>(() => ({ idx: 0, pen: false, show: true }));

/** Change the clip's mask list (moving an old single `mask` into `masks` first). */
function editMasks(id: string, fn: (ms: MaskData[], c: Clip) => void, live = false) {
  const f = (p: any) => {
    const c: Clip | undefined = p.clips.find((x: Clip) => x.id === id); if (!c) return;
    if (!c.masks) { c.masks = c.mask ? [c.mask] : []; delete c.mask; }
    fn(c.masks, c);
    if (!c.masks.length) delete c.masks;
  };
  live ? S().live(f) : S().commit(f);
}

/** Set a mask setting: on its keyframe at the playhead if it's animated, else the plain value. */
export function setMaskProp(k: MaskData, prop: MaskProp, v: number, local: number, fps: number) {
  const ks = k.keys?.[prop];
  if (ks?.length) {
    const f = ks.find((q) => Math.abs(q.t - local) < 0.5 / fps);
    if (f) f.v = v; else { ks.push({ t: local, v }); ks.sort((a, b) => a.t - b.t); }
  } else (k as any)[prop] = v;
}

/** A slider for a mask setting with a keyframe diamond. */
function KSlider({ c, i, k, prop, label, min, max, step, fmt }: { c: Clip; i: number; k: MaskData; prop: MaskProp; label: string; min: number; max: number; step?: number; fmt?: (v: number) => string }) {
  const playhead = useStore((s) => s.playhead); const fps = useStore((s) => s.project.fps);
  const local = Math.max(0, Math.min(c.duration, playhead - c.start)); const inClip = playhead >= c.start && playhead <= clipEnd(c);
  const ks = k.keys?.[prop]; const at = ks?.find((q) => Math.abs(q.t - local) < 0.5 / fps);
  const toggle = () => editMasks(c.id, (ms) => {
    const m = ms[i]; if (!m) return; const cur = maskVal(m, prop, local);
    m.keys ??= {}; const list = m.keys[prop];
    if (list?.length && at) { m.keys[prop] = list.filter((q) => q !== list.find((x) => Math.abs(x.t - local) < 0.5 / fps)); if (!m.keys[prop]!.length) { delete m.keys[prop]; (m as any)[prop] = cur; } }
    else if (list?.length) { list.push({ t: local, v: cur }); list.sort((a, b) => a.t - b.t); }
    else m.keys[prop] = [{ t: local, v: cur }];
  });
  return <Slider label={label} value={maskVal(k, prop, local)} min={min} max={max} step={step} fmt={fmt}
    onLive={(v) => editMasks(c.id, (ms) => { if (ms[i]) setMaskProp(ms[i], prop, v, local, fps); }, true)}
    extra={<button className={"kf" + (at ? " on" : "")} disabled={!inClip} title={inClip ? (ks?.length ? "Add / remove keyframe at playhead" : "Animate: add a keyframe at the playhead") : "Move the playhead over this clip to keyframe"} onClick={toggle}><Diamond size={12} fill={at ? "currentColor" : ks?.length ? "rgba(255,255,255,.25)" : "none"} /></button>} />;
}

const pct = (v: number) => `${Math.round(v * 100)}%`;
const QUICK: { label: string; hint: string; make: () => MaskData }[] = [
  { label: "Split screen", hint: "Shows the right half (turn it with Rotation; put another clip below for the other half)", make: () => ({ ...defaultMask("split"), name: "Split" }) },
  { label: "Spotlight", hint: "A soft circle of light; everything else fades out", make: () => ({ ...defaultMask("ellipse"), w: 0.7, h: 0.7, feather: 0.5, name: "Spotlight" }) },
  { label: "Video in text", hint: "The clip shows only inside big letters", make: () => ({ ...defaultMask("text"), name: "Letters" }) },
  { label: "Cut a hole", hint: "Hides a circle so the clip below shows through", make: () => ({ ...defaultMask("ellipse"), w: 0.4, h: 0.4, invert: true, name: "Hole" }) },
];

export function MaskSection({ c, adv }: { c: Clip; adv: boolean }) {
  const masks = clipMasks(c);
  const { idx: idx0, pen } = useMaskEdit(); const idx = Math.min(idx0, Math.max(0, masks.length - 1));
  const k = masks[idx];
  const add = (m: MaskData) => { editMasks(c.id, (ms) => { ms.push(m); }); useMaskEdit.setState({ idx: masks.length, show: true, pen: m.shape === "path" }); };
  const live = (fn: (x: MaskData, c: Clip) => void) => editMasks(c.id, (ms, cc) => { if (ms[idx]) fn(ms[idx], cc); }, true);
  const commit = (fn: (x: MaskData, c: Clip) => void) => editMasks(c.id, (ms, cc) => { if (ms[idx]) fn(ms[idx], cc); });
  return (
    <>
      <Section title={masks.length > 1 ? `Masks (${masks.length})` : "Mask"} icon={<SquareDashed size={14} />} defaultOpen={adv || masks.length > 0}
        right={masks.length ? <button className="btn sm ghost" onClick={(e) => { e.stopPropagation(); editMasks(c.id, (ms) => { ms.splice(0); }); }}>Remove all</button> : undefined}>
        {!masks.length && <p className="hint" style={{ marginTop: 0 }}>Show this clip only inside shapes you draw. Stack several, animate them with keyframes, or let them follow a tracked point.</p>}
        <div className="shape-pick">{MASK_SHAPES.map((o) => (
          <button key={o.id} title={`Add a ${o.name.toLowerCase()} mask`} onClick={() => add(defaultMask(o.id))}><ShapeIcon type={o.id} size={22} /></button>
        ))}</div>
        <div className="flex mt8" style={{ gap: 6, flexWrap: "wrap" }}>
          {QUICK.map((q) => <button key={q.label} className="btn sm" title={q.hint} onClick={() => add(q.make())}>{q.label}</button>)}
        </div>
        {masks.length > 0 && <div className="mask-list mt8">
          {masks.map((m, i) => (
            <div key={i} className={"mask-row" + (i === idx ? " on" : "")} onClick={() => useMaskEdit.setState({ idx: i, show: true })}>
              <ShapeIcon type={m.shape} size={16} />
              <span className="grow ellipsis">{m.name || `Mask ${i + 1}`} · {MASK_SHAPES.find((o) => o.id === m.shape)?.name.split(" (")[0]}</span>
              {i > 0 && <select className="select xs" value={m.mode ?? "add"} title="How it combines with the masks above" onClick={(e) => e.stopPropagation()}
                onChange={(e) => editMasks(c.id, (ms) => { ms[i].mode = e.target.value as MaskData["mode"]; })}>
                <option value="add">Add</option><option value="subtract">Subtract</option><option value="intersect">Intersect</option></select>}
              <button className="icon-btn sm" title={m.enabled ? "Turn off" : "Turn on"} onClick={(e) => { e.stopPropagation(); editMasks(c.id, (ms) => { ms[i].enabled = !ms[i].enabled; }); }}>{m.enabled ? <Eye size={13} /> : <EyeOff size={13} />}</button>
              {i > 0 && <button className="icon-btn sm" title="Move up" onClick={(e) => { e.stopPropagation(); editMasks(c.id, (ms) => { [ms[i - 1], ms[i]] = [ms[i], ms[i - 1]]; }); useMaskEdit.setState({ idx: i - 1 }); }}><ChevronUp size={13} /></button>}
              {i < masks.length - 1 && <button className="icon-btn sm" title="Move down" onClick={(e) => { e.stopPropagation(); editMasks(c.id, (ms) => { [ms[i + 1], ms[i]] = [ms[i], ms[i + 1]]; }); useMaskEdit.setState({ idx: i + 1 }); }}><ChevronDown size={13} /></button>}
              <button className="icon-btn sm" title="Delete mask" onClick={(e) => { e.stopPropagation(); editMasks(c.id, (ms) => { ms.splice(i, 1); }); }}><Trash2 size={13} /></button>
            </div>
          ))}
        </div>}
        {k && <>
          <div className="row mt8"><label>Shape</label><select className="select" value={k.shape} onChange={(e) => commit((x) => {
            const sh = e.target.value as MaskShape; x.shape = sh;
            if (sh === "text" && !x.text) { x.text = "WOW"; x.w = 0.9; x.h = 0.35; }
            if (sh === "path" && !x.points?.length) { const d = defaultMask("path"); x.points = d.points; x.w = 1; x.h = 1; x.smooth = true; useMaskEdit.setState({ pen: true }); }
          })}>{MASK_SHAPES.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
          {k.shape === "path" && <>
            <div className="row"><label>Pen</label>
              <button className={"btn sm" + (pen ? " primary" : "")} onClick={() => useMaskEdit.setState({ pen: !pen, show: true })}><PenTool size={13} />{pen ? "Adding points" : "Add points"}</button>
              <label style={{ width: "auto", marginLeft: 10 }}>Smooth</label><Toggle on={!!k.smooth} onChange={(v) => commit((x) => { x.smooth = v; })} /></div>
            <p className="hint">{pen ? "Click on the preview to add points. " : ""}Drag points to move them, double-click a point to delete it.</p>
          </>}
          {k.shape === "text" && <>
            <textarea className="textarea" value={k.text || ""} rows={2} onFocus={() => S().beginGesture()} onBlur={() => S().endGesture()} onKeyDown={(e) => e.stopPropagation()} onChange={(e) => { const v = e.target.value; live((x) => { x.text = v; }); }} />
            <FontPicker value={k.font || "Impact"} onChange={(f) => commit((x) => { x.font = f; })} />
          </>}
          <div className="row"><label>Invert</label><Toggle on={k.invert} onChange={(v) => commit((x) => { x.invert = v; })} />
            <label style={{ width: "auto", marginLeft: 12 }} title="Moves, scales and turns with the clip">Moves with clip</label><Toggle on={!!k.stick} onChange={(v) => commit((x) => { x.stick = v; })} /></div>
          {c.track && <div className="row"><label title="Moves with the point tracked on this clip">Follow track</label><Toggle on={!!k.follow} onChange={(v) => commit((x, cc) => {
            if (!v) { delete x.follow; return; }
            const p = S().project; const pos = trackScreenPos(p, cc, S().playhead, timelineBeats(p)); x.follow = { ref: pos ? [pos[0], pos[1]] : [0.5, 0.5] };
          })} /></div>}
          {k.shape !== "split" && <>
            <KSlider c={c} i={idx} k={k} prop="w" label={k.shape === "path" ? "Stretch X" : "Width"} min={0.02} max={2} step={0.005} fmt={pct} />
            <KSlider c={c} i={idx} k={k} prop="h" label={k.shape === "path" ? "Stretch Y" : "Height"} min={0.02} max={2} step={0.005} fmt={pct} />
          </>}
          <KSlider c={c} i={idx} k={k} prop="x" label="X" min={-0.2} max={1.2} step={0.001} />
          <KSlider c={c} i={idx} k={k} prop="y" label="Y" min={-0.2} max={1.2} step={0.001} />
          <KSlider c={c} i={idx} k={k} prop="rotation" label="Rotation" min={-180} max={180} step={0.5} fmt={(v) => `${v.toFixed(0)}°`} />
          {k.shape === "rect" && <Slider label="Corners" value={k.corner} min={0} max={0.5} step={0.005} onLive={(v) => live((x) => { x.corner = v; })} />}
          <KSlider c={c} i={idx} k={k} prop="feather" label="Feather" min={0} max={1} step={0.005} />
          <KSlider c={c} i={idx} k={k} prop="expand" label="Expand" min={-0.2} max={0.2} step={0.001} fmt={(v) => (v > 0 ? "+" : "") + (v * 100).toFixed(1)} />
          <KSlider c={c} i={idx} k={k} prop="opacity" label="Opacity" min={0} max={1} step={0.01} fmt={pct} />
          <div className="row"><label>Reveal</label><select className="select" value={k.reveal} onChange={(e) => commit((x) => { x.reveal = e.target.value; })}>{MASK_REVEALS.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
          {k.reveal !== "none" && <Slider label="Reveal time" value={k.revealDur} min={0.05} max={3} step={0.05} suffix="s" onLive={(v) => live((x) => { x.revealDur = v; })} />}
          <div className="row"><label>Hide</label><select className="select" value={k.hide} onChange={(e) => commit((x) => { x.hide = e.target.value; })}>{MASK_REVEALS.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
          {k.hide !== "none" && <Slider label="Hide time" value={k.hideDur} min={0.05} max={3} step={0.05} suffix="s" onLive={(v) => live((x) => { x.hideDur = v; })} />}
        </>}
      </Section>
      {c.kind !== "audio" && c.kind !== "camera" && <MatteSection c={c} />}
    </>
  );
}

const MATTE_MODES: { v: TrackMatte["mode"]; l: string; hint: string }[] = [
  { v: "alpha", l: "Inside it", hint: "Show this clip only where that track draws something (e.g. inside the letters of a text)" },
  { v: "alphaInv", l: "Outside it", hint: "Show this clip everywhere except where that track draws something" },
  { v: "luma", l: "Where bright", hint: "Show this clip where that track is bright (black hides it)" },
  { v: "lumaInv", l: "Where dark", hint: "Show this clip where that track is dark" },
];
function MatteSection({ c }: { c: Clip }) {
  const allTracks = useStore((s) => s.project.tracks); const tracks = allTracks.filter((t) => t.kind !== "audio" && t.id !== c.trackId);
  const m = c.matte;
  const set = (fn: (x: Clip) => void) => S().commit((p) => { const x = p.clips.find((y) => y.id === c.id); if (x) fn(x); });
  return (
    <Section title="Track matte" icon={<Layers size={14} />} defaultOpen={!!m}>
      <p className="hint" style={{ marginTop: 0 }}>Use another track as a stencil for this clip, like After Effects. That track then works only as the stencil and doesn't show itself. Example: text on a track above, this video "Inside it" = the video plays inside the letters.</p>
      <div className="row"><label>Stencil track</label>
        <select className="select" value={m?.trackId || ""} onChange={(e) => set((x) => { if (!e.target.value) delete x.matte; else x.matte = { trackId: e.target.value, mode: x.matte?.mode || "alpha" }; })}>
          <option value="">None</option>
          {tracks.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.kind})</option>)}
        </select></div>
      {m && <div className="row"><label>Show</label>
        <select className="select" value={m.mode} onChange={(e) => set((x) => { if (x.matte) x.matte.mode = e.target.value as TrackMatte["mode"]; })}>
          {MATTE_MODES.map((o) => <option key={o.v} value={o.v} title={o.hint}>{o.l}</option>)}
        </select></div>}
    </Section>
  );
}

// ------------------------------------------------------------------ on-preview editing
type Drag = { kind: "move" | "size" | "rot" | "pt"; i?: number; sx: number; sy: number; start: MaskData; ang0?: number };

/** Outline and handles of the selected clip's active mask over the preview (w × h px). */
export function MaskOverlay({ w, h }: { w: number; h: number }) {
  const sel = useStore((s) => s.selection.length === 1 ? s.project.clips.find((c) => c.id === s.selection[0]) : undefined);
  const playhead = useStore((s) => s.playhead); const project = useStore((s) => s.project);
  const { idx: idx0, pen, show } = useMaskEdit();
  const drag = useRef<Drag | null>(null); const [, force] = useState(0);
  if (!sel || !show) return null;
  const masks = clipMasks(sel); if (!masks.length) return null;
  const idx = Math.min(idx0, masks.length - 1); const k = masks[idx]; if (!k) return null;
  const W = project.width, H = project.height, m = Math.min(W, H); const local = Math.max(0, Math.min(sel.duration, playhead - sel.start));
  const fps = project.fps; const B = timelineBeats(project);
  // frame px → overlay px, through the clip's pose (if the mask sticks to it) and its tracked point (if it follows)
  const fx = k.stick ? evalClip(sel, Math.max(sel.start, Math.min(clipEnd(sel) - 1e-3, playhead)), W, H, B) : null;
  const tp = k.follow && sel.track ? trackScreenPos(project, sel, playhead, B) : null;
  const toView = (x: number, y: number): [number, number] => {
    if (tp && k.follow) { x += (tp[0] - k.follow.ref[0]) * W; y += (tp[1] - k.follow.ref[1]) * H; }
    if (fx) { const a = (fx.rot * Math.PI) / 180, s = fx.scale, dx = x - W / 2, dy = y - H / 2; x = W / 2 + fx.tx + s * (dx * Math.cos(a) - dy * Math.sin(a)); y = H / 2 + fx.ty + s * (dx * Math.sin(a) + dy * Math.cos(a)); }
    return [(x / W) * w, (y / H) * h];
  };
  /** overlay px delta → frame px delta (undoing the clip's rotation and scale) */
  const toFrameD = (dx: number, dy: number): [number, number] => {
    let X = (dx / w) * W, Y = (dy / h) * H;
    if (fx) { const a = (-fx.rot * Math.PI) / 180, s = fx.scale || 1; [X, Y] = [(X * Math.cos(a) - Y * Math.sin(a)) / s, (X * Math.sin(a) + Y * Math.cos(a)) / s]; }
    return [X, Y];
  };
  const cx = maskVal(k, "x", local) * W, cy = maskVal(k, "y", local) * H, mw = maskVal(k, "w", local), mh = maskVal(k, "h", local), rot = maskVal(k, "rotation", local);
  const ra = (rot * Math.PI) / 180;
  const local2frame = (px: number, py: number): [number, number] => [cx + px * Math.cos(ra) - py * Math.sin(ra), cy + px * Math.sin(ra) + py * Math.cos(ra)];
  const outline = k.shape === "split" ? [] : k.shape === "text" ? [[-mw * m / 2, -mh * m / 2], [mw * m / 2, -mh * m / 2], [mw * m / 2, mh * m / 2], [-mw * m / 2, mh * m / 2]] as [number, number][] : maskOutline(k, mw, mh, W, H);
  const path = outline.map((q, i) => { const [x, y] = toView(...local2frame(q[0], q[1])); return (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1); }).join(" ") + (outline.length ? "Z" : "");
  const [vx, vy] = toView(cx, cy);
  const half: [number, number] = k.shape === "path" ? (() => { const ps = (k.points || []).map((q) => [q[0] * W * mw, q[1] * H * mh]); return [Math.max(10, ...ps.map((q) => Math.abs(q[0]))), Math.max(10, ...ps.map((q) => Math.abs(q[1])))]; })() : [mw * m / 2, mh * m / 2];
  const [sx, sy] = toView(...local2frame(half[0], half[1]));
  const [rx, ry] = toView(...local2frame(0, -half[1] - 60));
  const splitA = toView(...local2frame(0, -Math.hypot(W, H))), splitB = toView(...local2frame(0, Math.hypot(W, H)));

  const edit = (fn: (x: MaskData) => void) => editMasks(sel.id, (ms) => { if (ms[idx]) fn(ms[idx]); }, true);
  const down = (e: React.PointerEvent, kind: Drag["kind"], i?: number) => {
    e.stopPropagation(); e.preventDefault(); (e.currentTarget as Element).setPointerCapture(e.pointerId);
    S().beginGesture(); drag.current = { kind, i, sx: e.clientX, sy: e.clientY, start: structuredClone(k), ang0: Math.atan2(e.clientY - (e.currentTarget.closest("svg")!.getBoundingClientRect().top + vy), e.clientX - (e.currentTarget.closest("svg")!.getBoundingClientRect().left + vx)) };
  };
  const move = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return; e.stopPropagation();
    const [dX, dY] = toFrameD(e.clientX - d.sx, e.clientY - d.sy); const s0 = d.start;
    const x0 = maskVal(s0, "x", local), y0 = maskVal(s0, "y", local), w0 = maskVal(s0, "w", local), h0 = maskVal(s0, "h", local), r0 = maskVal(s0, "rotation", local);
    const a0 = (r0 * Math.PI) / 180; const lx = dX * Math.cos(a0) + dY * Math.sin(a0), ly = -dX * Math.sin(a0) + dY * Math.cos(a0);
    edit((x) => {
      if (d.kind === "move") { setMaskProp(x, "x", x0 + dX / W, local, fps); setMaskProp(x, "y", y0 + dY / H, local, fps); }
      else if (d.kind === "size") {
        if (k.shape === "path") { setMaskProp(x, "w", Math.max(0.05, w0 * (half[0] + lx) / half[0]), local, fps); setMaskProp(x, "h", Math.max(0.05, h0 * (half[1] + ly) / half[1]), local, fps); }
        else { setMaskProp(x, "w", Math.max(0.02, w0 + (2 * lx) / m), local, fps); setMaskProp(x, "h", Math.max(0.02, h0 + (2 * ly) / m), local, fps); }
      } else if (d.kind === "rot") {
        const r = e.currentTarget.closest("svg")!.getBoundingClientRect(); const ang = Math.atan2(e.clientY - (r.top + vy), e.clientX - (r.left + vx));
        let deg = r0 + ((ang - d.ang0!) * 180) / Math.PI; if (e.shiftKey) deg = Math.round(deg / 15) * 15;
        setMaskProp(x, "rotation", ((deg + 540) % 360) - 180, local, fps);
      } else if (d.kind === "pt" && x.points && d.i !== undefined) {
        const p0 = s0.points![d.i]; x.points[d.i] = [p0[0] + lx / (W * w0), p0[1] + ly / (H * h0)];
      }
    });
  };
  const up = (e: React.PointerEvent) => { if (drag.current) { e.stopPropagation(); drag.current = null; S().endGesture(); force((n) => n + 1); } };
  // pen: a click adds a point on the nearest edge
  const penClick = (e: React.PointerEvent) => {
    if (!pen || k.shape !== "path") return; e.stopPropagation(); e.preventDefault();
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const [dX, dY] = toFrameD(e.clientX - r.left - vx, e.clientY - r.top - vy);
    const lx = dX * Math.cos(ra) + dY * Math.sin(ra), ly = -dX * Math.sin(ra) + dY * Math.cos(ra);
    const q: [number, number] = [lx / (W * (mw || 1)), ly / (H * (mh || 1))];
    editMasks(sel.id, (ms) => {
      const x = ms[idx]; if (!x) return; const pts = (x.points ||= []);
      if (pts.length < 2) { pts.push(q); return; }
      let best = pts.length, bd = Infinity;
      for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; const d = segDist(q, a, b); if (d < bd) { bd = d; best = i + 1; } }
      pts.splice(best, 0, q);
    });
  };
  return (
    <svg className="mask-overlay" width={w} height={h} style={{ pointerEvents: pen && k.shape === "path" ? "auto" : "none", cursor: pen ? "crosshair" : undefined }}
      onPointerDown={penClick} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
      {k.shape === "split"
        ? <line x1={splitA[0]} y1={splitA[1]} x2={splitB[0]} y2={splitB[1]} className="mask-line" />
        : <path d={path} className="mask-line" style={{ pointerEvents: "stroke", cursor: "move" }} onPointerDown={(e) => down(e, "move")} />}
      <circle cx={vx} cy={vy} r={7} className="mask-h center" onPointerDown={(e) => down(e, "move")}><title>Drag to move the mask</title></circle>
      {k.shape !== "split" && <rect x={sx - 5} y={sy - 5} width={10} height={10} className="mask-h" style={{ cursor: "nwse-resize" }} onPointerDown={(e) => down(e, "size")}><title>Drag to resize</title></rect>}
      <circle cx={rx} cy={ry} r={6} className="mask-h rot" onPointerDown={(e) => down(e, "rot")}><title>Drag to rotate (Shift snaps to 15°)</title></circle>
      {k.shape === "path" && (k.points || []).map((q, i) => {
        const [x, y] = toView(...local2frame(q[0] * W * mw, q[1] * H * mh));
        return <circle key={i} cx={x} cy={y} r={5} className="mask-h pt" onPointerDown={(e) => down(e, "pt", i)}
          onDoubleClick={(e) => { e.stopPropagation(); editMasks(sel.id, (ms) => { const pts = ms[idx]?.points; if (pts && pts.length > 3) pts.splice(i, 1); }); }}><title>Drag to move · double-click to delete</title></circle>;
      })}
    </svg>
  );
}
function segDist(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1]; const L = dx * dx + dy * dy || 1e-9;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}
