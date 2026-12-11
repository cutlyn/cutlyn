import { hasAudioFx } from "../engine/audiofx";
import { Group as GroupIcon } from "lucide-react";
import { withGroupMembers } from "./clipTools";
import { allKeyLists } from "../engine/keys";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  MousePointer2, Scissors, Copy, Trash2, Magnet, Music2, Eye, EyeOff, Volume2, VolumeX, Lock, Unlock, ZoomIn, ZoomOut, Maximize2,
  Plus, Film, Type, AudioLines, Shuffle, Wand2, SplitSquareHorizontal, Shapes, Sun,
  Layers, Video } from "lucide-react";
import { useStore, clipEnd, projectDuration, trackOff } from "../state/store";
import type { Clip, Media, Project, Track } from "../types";
import { mediaUrl, peaks, onRuntimeChange, importPaths } from "../engine/media";
import { srcTime, timelineBeats } from "../engine/time";
import { snapTime, cutAtBeats } from "../engine/beatsync";
import { player } from "../engine/player";
import { readDrag } from "./controls";
import { applyItem } from "./actions";
import { openClipMenu, openBackgroundMenu, openMenu } from "./ContextMenu";
import { findTransition } from "../state/packs";
import { IS_WIN } from "../platform";

const LANE_H: Record<string, number> = { video: 66, text: 42, audio: 58 };
const RULER = 30;

export function Timeline() {
  const [height0, setHeight] = useState(() => +(localStorage.getItem("cw.tlh") || 300));
  // the window may be smaller than when the height was set: always leave the preview at least 300 px
  const [winH, setWinH] = useState(window.innerHeight);
  useEffect(() => { const f = () => setWinH(window.innerHeight); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, []);
  const height = Math.max(150, Math.min(height0, winH - 360));
  const p = useStore((s) => s.project);
  const zoom = useStore((s) => s.zoom);
  const tool = useStore((s) => s.tool);
  const selection = useStore((s) => s.selection);
  const showBeats = useStore((s) => s.showBeats);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headsRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ left: 0, width: 1000 });
  const [snapLine, setSnapLine] = useState<number | null>(null);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [dropLane, setDropLane] = useState<string | null>(null);
  const [, bump] = useState(0);
  useEffect(() => { const off = onRuntimeChange(() => bump((x) => x + 1)); return () => { off(); }; }, []);

  const dur = projectDuration(p);
  const total = Math.max(dur + 30, (view.width / zoom) + 5);
  const lanes = p.tracks; let y = 0;
  const laneY = new Map<string, number>(); for (const t of lanes) { laneY.set(t.id, y); y += LANE_H[t.kind]; }
  const lanesH = y;

  useLayoutEffect(() => {
    const el = scrollRef.current!; const upd = () => { setView({ left: el.scrollLeft, width: el.clientWidth }); if (headsRef.current) headsRef.current.style.transform = `translateY(${-el.scrollTop}px)`; };
    upd(); el.addEventListener("scroll", upd); const ro = new ResizeObserver(upd); ro.observe(el);
    return () => { el.removeEventListener("scroll", upd); ro.disconnect(); };
  }, []);

  // keep the playhead in view while playing
  useEffect(() => useStore.subscribe((s) => {
    if (!s.playing || !scrollRef.current) return;
    const el = scrollRef.current; const x = s.playhead * s.zoom;
    if (x > el.scrollLeft + el.clientWidth - 60 || x < el.scrollLeft) el.scrollLeft = x - 80;
  }), []);

  // ctrl/cmd + wheel (or trackpad pinch) zooms around the pointer
  useEffect(() => {
    const el = scrollRef.current!;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const r = el.getBoundingClientRect(); const px = e.clientX - r.left; const z0 = useStore.getState().zoom;
      const t = (el.scrollLeft + px) / z0; const z = Math.max(8, Math.min(800, z0 * Math.exp(-e.deltaY * 0.01)));
      useStore.setState({ zoom: z }); requestAnimationFrame(() => { el.scrollLeft = t * z - px; });
    };
    el.addEventListener("wheel", onWheel, { passive: false }); return () => el.removeEventListener("wheel", onWheel);
  }, []);

  const timeAt = (clientX: number) => { const r = scrollRef.current!.getBoundingClientRect(); return Math.max(0, (clientX - r.left + scrollRef.current!.scrollLeft) / useStore.getState().zoom); };
  const laneAt = (clientY: number): Track | undefined => {
    const r = scrollRef.current!.getBoundingClientRect(); const yy = clientY - r.top + scrollRef.current!.scrollTop - RULER;
    return p.tracks.find((t) => { const y0 = laneY.get(t.id)!; return yy >= y0 && yy < y0 + LANE_H[t.kind]; });
  };

  // ---------------------------------------------------------------- clip drag / trim
  const drag = useRef<any>(null);
  const onClipDown = (e: React.PointerEvent, c: Clip, mode: "move" | "l" | "r") => {
    e.stopPropagation(); if (e.button !== 0) return;
    const st = useStore.getState(); const track = st.project.tracks.find((t) => t.id === c.trackId);
    if (st.tool === "razor") {
      let t = timeAt(e.clientX);
      if (st.snap) t = snapTime(st.project, t, 8 / st.zoom, new Set([c.id]), st.playhead, true).t;
      st.splitAt(t, [c.id]); return;
    }
    let sel = st.selection;
    if (e.shiftKey || e.metaKey || (IS_WIN && e.ctrlKey)) { sel = sel.includes(c.id) ? sel.filter((x) => x !== c.id) : [...sel, c.id]; st.select(sel); if (!sel.includes(c.id)) return; }
    else if (!sel.includes(c.id)) { sel = [c.id]; st.select(sel); }
    if (track?.locked) return;
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const ids = mode === "move" ? withGroupMembers(st.project, sel) : [c.id];
    drag.current = { mode, id: c.id, x0: e.clientX, moved: false, orig: new Map(st.project.clips.filter((x) => ids.includes(x.id)).map((x) => [x.id, { start: x.start, duration: x.duration, in: x.in, trackId: x.trackId }])) };
  };
  const onClipMove = (e: React.PointerEvent) => {
    const d = drag.current; if (!d) return;
    const st = useStore.getState(); const z = st.zoom;
    if (!d.moved) { const ln = laneAt(e.clientY); if (Math.abs(e.clientX - d.x0) < 3 && (d.mode !== "move" || !ln || ln.id === d.orig.get(d.id).trackId)) return; d.moved = true; st.beginGesture(); }
    const dt = (e.clientX - d.x0) / z; const o = d.orig.get(d.id); const tol = 8 / z; const excl = new Set<string>(d.orig.keys());
    const pr = st.project; const me = pr.clips.find((x) => x.id === d.id)!; const med = pr.media.find((m) => m.id === me.mediaId);
    const finite = (me.kind === "video" || me.kind === "audio") && me.freeze === undefined;
    let hit: number | null = null;
    if (d.mode === "move") {
      let ns = Math.max(0, o.start + dt);
      if (st.snap) {
        const a = snapTime(pr, ns, tol, excl, st.playhead, true), b = snapTime(pr, ns + o.duration, tol, excl, st.playhead, true);
        if (a.hit !== null && (b.hit === null || Math.abs(a.t - ns) <= Math.abs(b.t - ns - o.duration))) { ns = a.t; hit = a.hit; }
        else if (b.hit !== null) { ns = b.t - o.duration; hit = b.hit; }
      }
      const delta = ns - o.start;
      const lane = laneAt(e.clientY); const myTrack = pr.tracks.find((t) => t.id === o.trackId)!;
      const newTrack = lane && lane.kind === myTrack.kind && !lane.locked ? lane.id : o.trackId;
      st.live((P) => {
        for (const [id, oo] of d.orig as Map<string, any>) {
          const c = P.clips.find((x) => x.id === id); if (!c) continue;
          c.start = Math.max(0, oo.start + delta);
          if (oo.trackId === o.trackId) c.trackId = newTrack;
        }
      });
    } else if (d.mode === "l") {
      let ns = Math.min(o.start + o.duration - 0.1, Math.max(0, o.start + dt));
      if (finite) ns = Math.max(ns, o.start - o.in / Math.max(0.01, me.speed));
      if (st.snap) { const a = snapTime(pr, ns, tol, excl, st.playhead, true); if (a.hit !== null) { ns = a.t; hit = a.hit; } }
      const k = ns - o.start;
      st.live((P) => { const c = P.clips.find((x) => x.id === d.id)!; c.start = ns; c.duration = o.duration - k; c.in = Math.max(0, o.in + k * c.speed); });
    } else {
      let ne = Math.max(o.start + 0.1, o.start + o.duration + dt);
      if (finite && med && med.duration > 0) ne = Math.min(ne, o.start + (med.duration - o.in) / Math.max(0.01, me.speed));
      if (st.snap) { const a = snapTime(pr, ne, tol, excl, st.playhead, true); if (a.hit !== null) { ne = a.t; hit = a.hit; } }
      st.live((P) => { const c = P.clips.find((x) => x.id === d.id)!; c.duration = ne - o.start; });
    }
    setSnapLine(hit);
  };
  const onClipUp = () => { if (drag.current?.moved) useStore.getState().endGesture(); drag.current = null; setSnapLine(null); };

  // ---------------------------------------------------------------- playhead scrubbing
  const scrub = useRef(false);
  const onRulerDown = (e: React.PointerEvent) => { (e.currentTarget as Element).setPointerCapture(e.pointerId); scrub.current = true; player.seek(timeAt(e.clientX)); };
  const onRulerMove = (e: React.PointerEvent) => { if (scrub.current) player.seek(timeAt(e.clientX)); };
  const onRulerUp = () => { scrub.current = false; };

  const onLaneDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    useStore.getState().select([]); player.seek(timeAt(e.clientX));
  };

  // ---------------------------------------------------------------- drops from library / Finder
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDropLane(null);
    const lane = laneAt(e.clientY); const st = useStore.getState();
    let t = timeAt(e.clientX); if (st.snap) t = snapTime(st.project, t, 10 / st.zoom, new Set(), st.playhead, true).t;
    if (e.dataTransfer.files.length) {
      const paths = Array.from(e.dataTransfer.files).map((f) => window.cw.pathForFile(f)).filter(Boolean);
      e.stopPropagation(); importPaths(paths, { addToTimeline: true, at: t, trackId: lane?.id }); return;
    }
    const it = readDrag(e); if (!it) return; e.stopPropagation();
    if (it.kind === "media" || it.kind === "text" || it.kind === "shape") { applyItem(it, [], t, lane?.id); return; }
    const target = st.project.clips.find((c) => c.trackId === lane?.id && t >= c.start && t < clipEnd(c));
    if (target) { st.select([target.id]); applyItem(it, [target.id]); }
    else applyItem(it);
  };

  const fitAll = () => { const el = scrollRef.current!; const d = Math.max(5, projectDuration(useStore.getState().project)); useStore.setState({ zoom: Math.max(8, Math.min(800, (el.clientWidth - 40) / d)) }); el.scrollLeft = 0; };

  // ---------------------------------------------------------------- render
  const B = timelineBeats(p);
  const t0 = view.left / zoom - 1, t1 = (view.left + view.width) / zoom + 1;
  const visBeats = showBeats ? B.beats.map((b, i) => ({ b, i })).filter(({ b }) => b >= t0 && b <= t1) : [];
  const beatPx = B.beats.length > 1 ? (B.beats[1] - B.beats[0]) * zoom : 999;

  return (
    <div className={"timeline" + (tool === "razor" ? " tl-razor" : "")} style={{ height }}>
      <div className="tl-resize" title="Drag to resize the timeline · double-click for a small timeline / big preview"
        onDoubleClick={() => { const h = height > 200 ? 150 : 300; setHeight(h); localStorage.setItem("cw.tlh", String(h)); }}
        onPointerDown={(e) => {
        (e.target as Element).setPointerCapture(e.pointerId); const y0 = e.clientY, h0 = height;
        const mv = (ev: PointerEvent) => { const h = Math.max(150, Math.min(window.innerHeight - 360, h0 - (ev.clientY - y0))); setHeight(h); localStorage.setItem("cw.tlh", String(h)); };
        const up = () => { window.removeEventListener("pointermove", mv); window.removeEventListener("pointerup", up); };
        window.addEventListener("pointermove", mv); window.addEventListener("pointerup", up);
      }} />
      <Toolbar onFit={fitAll} />
      <div className="tl-body">
        <div className="tl-heads"><div ref={headsRef} className="tl-heads-inner">{lanes.map((t) => <TrackHead key={t.id} t={t} isBeatSrc={p.clips.some((c) => c.trackId === t.id && c.id === p.beatSourceClipId)} />)}</div></div>
        <div className="tl-scroll" ref={scrollRef}
          onDragOver={(e) => { e.preventDefault(); const l = laneAt(e.clientY); setDropLane(l?.id || null); }} onDragLeave={() => setDropLane(null)} onDrop={onDrop}
          onPointerMove={(e) => { if (tool === "razor") setHoverX(timeAt(e.clientX) * zoom); }} onPointerLeave={() => setHoverX(null)}>
          <div className="tl-canvas" style={{ width: total * zoom, height: lanesH + RULER + 40 }}>
            <div className="ruler" onPointerDown={onRulerDown} onPointerMove={onRulerMove} onPointerUp={onRulerUp}>
              <Ruler left={view.left} width={view.width} zoom={zoom} fps={p.fps} beats={visBeats.map((x) => x.b)} strong={B.strong} beatIdx={visBeats.map((x) => x.i)} markers={p.markers} />
            </div>
            {visBeats.map(({ b, i }) => (beatPx > 6 || B.strong.has(i)) && (
              <div key={i} className="beatline" style={{ left: b * zoom, height: lanesH, background: B.strong.has(i) ? "rgba(255,204,77,.22)" : "rgba(255,204,77,.08)" }} />
            ))}
            {lanes.map((t) => (
              <div key={t.id} className={"lane" + (t.kind === "audio" ? " audio-lane" : "") + (dropLane === t.id ? " drop" : "")} style={{ height: LANE_H[t.kind], opacity: t.hidden || t.muted ? 0.45 : 1 }} onPointerDown={onLaneDown} onContextMenu={(e) => openBackgroundMenu(e, t.id)}>
                {p.clips.filter((c) => c.trackId === t.id && clipEnd(c) >= t0 && c.start <= t1).map((c) => (
                  <ClipView key={c.id} c={c} zoom={zoom} media={p.media.find((m) => m.id === c.mediaId)} sel={selection.includes(c.id)} h={LANE_H[t.kind] - 8}
                    isBeatSrc={p.beatSourceClipId === c.id} viewL={view.left} viewW={view.width}
                    onDown={onClipDown} onMove={onClipMove} onUp={onClipUp} />
                ))}
                {p.clips.filter((c) => c.trackId === t.id && c.transitionIn && c.transitionIn.duration > 0 && c.start >= t0 && c.start <= t1).map((c) => (
                  <TransitionMark key={"t" + c.id} c={c} zoom={zoom} />
                ))}
              </div>
            ))}
            <PlayheadLine height={lanesH + RULER} />
            {snapLine !== null && <div className="snapline" style={{ left: snapLine * zoom }} />}
            {tool === "razor" && hoverX !== null && <div className="razor-line" style={{ left: hoverX, height: lanesH }} />}
          </div>
        </div>
      </div>
    </div>
  );
}

function PlayheadLine({ height }: { height: number }) {
  const x = useStore((s) => s.playhead * s.zoom);
  return <div className="playhead" style={{ left: x - 1, height }} />;
}

function TransitionMark({ c, zoom }: { c: Clip; zoom: number }) {
  const d = c.transitionIn!.duration; const name = findTransition(c.transitionIn!.type)?.name || c.transitionIn!.type;
  return (
    <>
      <div className="tzone" style={{ left: (c.start - d / 2) * zoom, width: d * zoom }} />
      <div className="tbadge" title={`${name} · ${d.toFixed(2)}s — click to edit`} style={{ left: c.start * zoom }}
        onPointerDown={(e) => { e.stopPropagation(); useStore.getState().select([c.id]); }}><Shuffle size={11} /></div>
    </>
  );
}

// ------------------------------------------------------------------ ruler
function Ruler({ left, width, zoom, fps, beats, strong, beatIdx, markers }: { left: number; width: number; zoom: number; fps: number; beats: number[]; strong: Set<number>; beatIdx: number[]; markers: number[] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const cv = ref.current!; const dpr = window.devicePixelRatio || 1;
    cv.width = width * dpr; cv.height = RULER * dpr; cv.style.width = width + "px"; cv.style.height = RULER + "px"; cv.style.left = left + "px";
    const g = cv.getContext("2d")!; g.scale(dpr, dpr); g.clearRect(0, 0, width, RULER);
    const steps = [1 / fps, 2 / fps, 5 / fps, 10 / fps, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300];
    const major = steps.find((s) => s * zoom >= 80) || 600; const minor = steps.slice().reverse().find((s) => s * zoom >= 10 && s < major) || major / 5;
    g.font = "10.5px -apple-system, sans-serif"; g.textBaseline = "top";
    const tA = left / zoom, tB = (left + width) / zoom;
    for (let t = Math.floor(tA / minor) * minor; t <= tB; t += minor) {
      const x = Math.round(t * zoom - left) + 0.5; const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      g.strokeStyle = isMajor ? "#555b70" : "#2c3040"; g.beginPath(); g.moveTo(x, isMajor ? 12 : 20); g.lineTo(x, RULER); g.stroke();
      if (isMajor) { g.fillStyle = "#8d93a5"; g.fillText(label(t, major), x + 4, 4); }
    }
    beats.forEach((b, k) => {
      const x = b * zoom - left; const s = strong.has(beatIdx[k]);
      g.fillStyle = s ? "#ffcc4d" : "rgba(255,204,77,.55)"; g.beginPath(); g.arc(x, RULER - 5, s ? 3 : 1.8, 0, Math.PI * 2); g.fill();
    });
    g.fillStyle = "#2dd4ef"; for (const m of markers) { const x = m * zoom - left; g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 5, 0); g.lineTo(x, 8); g.fill(); }
  });
  return <canvas ref={ref} />;
}
const label = (t: number, major: number) => {
  const m = Math.floor(t / 60), s = t % 60;
  if (major < 1) return `${m}:${String(Math.floor(s)).padStart(2, "0")}.${String(Math.round((s % 1) * 100)).padStart(2, "0")}`;
  return `${m}:${String(Math.round(s)).padStart(2, "0")}`;
};

// ------------------------------------------------------------------ track header
function TrackHead({ t, isBeatSrc }: { t: Track; isBeatSrc: boolean }) {
  const st = useStore.getState();
  const color = t.kind === "video" ? "var(--video)" : t.kind === "text" ? "var(--text-clip)" : "var(--audio)";
  const Icon = t.kind === "video" ? Film : t.kind === "text" ? Type : AudioLines;
  const [edit, setEdit] = useState(false);
  const stencil = useStore((s) => s.project.clips.some((c) => c.matte?.trackId === t.id));
  const off = useStore((s) => trackOff(s.project, t));
  const menu = (e: React.MouseEvent) => {
    e.preventDefault();
    const p = st.project; const i = p.tracks.findIndex((x) => x.id === t.id); const n = p.clips.filter((c) => c.trackId === t.id).length;
    openMenu(e, [
      { label: "Rename", onClick: () => setEdit(true) },
      { label: t.solo ? "Stop solo" : t.kind === "audio" ? "Solo (hear only this)" : "Solo (show only this)", checked: !!t.solo, onClick: () => st.updateTrack(t.id, { solo: !t.solo }) },
      { separator: true },
      { label: "Move up", hint: t.kind !== "audio" ? "draws in front" : undefined, disabled: i <= 0, onClick: () => st.moveTrack(t.id, -1) },
      { label: "Move down", disabled: i >= p.tracks.length - 1, onClick: () => st.moveTrack(t.id, 1) },
      { label: "Duplicate track", onClick: () => st.duplicateTrack(t.id) },
      ...(t.kind === "video" ? [{ label: t.front ? "Draw behind text" : "Draw in front of text", checked: !!t.front, onClick: () => st.updateTrack(t.id, { front: !t.front }) }] : []),
      { separator: true },
      { label: n ? `Delete track and its ${n} clip${n > 1 ? "s" : ""}` : "Delete track", danger: true, onClick: () => { st.removeTrack(t.id); st.notify("Track deleted. Undo brings it back"); } },
    ]);
  };
  return (
    <div className={"th" + (off ? " off" : "") + (t.solo ? " solo" : "")} style={{ height: LANE_H[t.kind] }} onContextMenu={menu}>
      <div className="nm" onDoubleClick={() => setEdit(true)}>
        <span className="dot" style={{ background: color }} /><Icon size={13} color="var(--muted)" />
        {edit ? <input className="input" autoFocus defaultValue={t.name} style={{ height: 22, padding: "0 4px" }} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          onBlur={(e) => { st.updateTrack(t.id, { name: e.target.value || t.name }); setEdit(false); }} /> : <span title={t.front ? `${t.name}: drawn in front of the text, so text sits behind the person` : t.name}>{t.name}{t.front ? " ↑" : ""}</span>}
        {stencil && !edit && <span className="stencil-tag" title="Used as a track matte (stencil) by another clip: it shapes that clip and doesn't draw itself">matte</span>}
        {isBeatSrc && <Music2 size={12} color="var(--beat)" />}
      </div>
      {t.kind === "audio"
        ? <button className={"icon-btn sm"} title={t.muted ? "Unmute" : "Mute"} onClick={() => st.updateTrack(t.id, { muted: !t.muted })}>{t.muted ? <VolumeX size={14} color="var(--err)" /> : <Volume2 size={14} />}</button>
        : <button className="icon-btn sm" title={t.hidden ? "Show" : "Hide"} onClick={() => st.updateTrack(t.id, { hidden: !t.hidden })}>{t.hidden ? <EyeOff size={14} color="var(--err)" /> : <Eye size={14} />}</button>}
      <button className={"icon-btn sm solo-btn" + (t.solo ? " on" : "")} title={t.solo ? "Stop solo" : t.kind === "audio" ? "Solo: hear only this track" : "Solo: show only this track"} onClick={() => st.updateTrack(t.id, { solo: !t.solo })}>S</button>
      <button className="icon-btn sm" title={t.locked ? "Unlock" : "Lock"} onClick={() => st.updateTrack(t.id, { locked: !t.locked })}>{t.locked ? <Lock size={13} color="var(--warn)" /> : <Unlock size={13} />}</button>
    </div>
  );
}

// ------------------------------------------------------------------ clip
const ClipView = memo(function ClipView({ c, zoom, media, sel, h, isBeatSrc, viewL, viewW, onDown, onMove, onUp }: {
  c: Clip; zoom: number; media?: Media; sel: boolean; h: number; isBeatSrc: boolean; viewL: number; viewW: number;
  onDown: (e: React.PointerEvent, c: Clip, m: "move" | "l" | "r") => void; onMove: (e: React.PointerEvent) => void; onUp: () => void;
}) {
  const x = c.start * zoom, w = Math.max(4, c.duration * zoom);
  const visL = Math.max(0, viewL - x - 200), visR = Math.min(w, viewL + viewW - x + 200);
  const badges: string[] = [];
  if (c.freeze !== undefined) badges.push("FREEZE");
  else if (c.speed !== 1 && c.kind !== "text") badges.push(`${+c.speed.toFixed(2)}×`);
  if (c.ramp === "custom") badges.push("CURVE"); else if (c.ramp !== "none" && c.freeze === undefined) badges.push("RAMP");
  if (c.reversed) badges.push("REV");
  if (hasAudioFx(c)) badges.push(c.audioFx?.preset === "slowedReverb" ? "SLOWED" : "SOUND FX");
  if (c.look) badges.push("LOOK");
  if (c.groupId) badges.push("IN GROUP");
  return (
    <div className={`clip ${c.kind}${sel ? " sel" : ""}`} style={{ left: x, width: w }}
      onPointerDown={(e) => { if (e.button !== 0) return; onDown(e, c, "move"); }} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}
      onContextMenu={(e) => openClipMenu(e, c.id)}>
      {c.color && <div className="clip-color" style={{ background: c.color }} />}
      {c.kind === "video" && media?.thumbs && <Filmstrip c={c} media={media} zoom={zoom} h={h} w={w} visL={visL} visR={visR} />}
      {c.kind === "image" && media && <div className="strip" style={{ backgroundImage: `url("${mediaUrl(media.path)}")`, backgroundSize: `auto ${h}px`, backgroundRepeat: "repeat-x" }} />}
      {c.kind === "audio" && media && <Wave c={c} media={media} zoom={zoom} h={h} visL={visL} visR={visR} />}
      <div className="cl">
        {c.kind === "text" ? <><Type size={11} />{c.text?.content.replace(/\n/g, " ")}</> : c.kind === "shape" ? <><Shapes size={11} />{c.label || "Shape"}</> : c.kind === "overlay" ? <><Sun size={11} />{c.label || "Overlay"}</> : c.kind === "adjust" ? <><Layers size={11} />{c.label || "Adjustment"}</> : c.kind === "camera" ? <><Video size={11} />{c.label || "Camera"}</> : c.kind === "group" ? <><GroupIcon size={11} />{c.label || "Group"}</> : <>{isBeatSrc && <span className="badge" style={{ color: "var(--beat)" }}>♪ BEATS</span>}{c.label || media?.name}</>}
        {badges.map((b) => <span key={b} className="badge">{b}</span>)}
      </div>
      {c.effects.length > 0 && <div className="fx-dot"><span>✦ {c.effects.length}</span></div>}
      {w > 30 && <KeyDiamonds c={c} zoom={zoom} />}
      {c.kind !== "camera" && w > 24 && <Fades c={c} zoom={zoom} w={w} h={h} />}
      <div className="hdl l" onPointerDown={(e) => { if (e.button === 0) onDown(e, c, "l"); }} />
      <div className="hdl r" onPointerDown={(e) => { if (e.button === 0) onDown(e, c, "r"); }} />
    </div>
  );
});

/** How loud/visible a clip is at local time t because of its fades (0..1), as the timeline draws it. */
export const fadeEnv = (c: Clip, t: number) => Math.max(0, Math.min(1, c.fadeIn > 0 ? t / c.fadeIn : 1, c.fadeOut > 0 ? (c.duration - t) / c.fadeOut : 1));

/** Fades drawn on the clip (the faded part shaded, with the fade line), and knobs on the top corners to drag them
 *  inwards, any length (CapCut-style). Works for sound and picture: one fade does both. */
function Fades({ c, zoom, w, h }: { c: Clip; zoom: number; w: number; h: number }) {
  const [drag, setDrag] = useState<null | { side: "in" | "out"; v: number }>(null);
  const fi = Math.min(c.fadeIn, c.duration) * zoom, fo = Math.min(c.fadeOut, c.duration) * zoom;
  const start = (e: React.PointerEvent, side: "in" | "out") => {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault();
    const st = useStore.getState(); if (!st.selection.includes(c.id)) st.select([c.id]);
    const x0 = e.clientX, v0 = side === "in" ? c.fadeIn : c.fadeOut, el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId); st.beginGesture(); setDrag({ side, v: v0 });
    const move = (ev: PointerEvent) => {
      const cur = useStore.getState().project.clips.find((x) => x.id === c.id); if (!cur) return;
      const other = side === "in" ? cur.fadeOut : cur.fadeIn, dx = (ev.clientX - x0) / zoom;
      let v = Math.max(0, Math.min(cur.duration - other, v0 + (side === "in" ? dx : -dx)));
      if (v * zoom < 3) v = 0; // a tiny drag back to the corner means no fade
      v = Math.round(v * 100) / 100;
      useStore.getState().live((p) => { const x = p.clips.find((y) => y.id === c.id); if (x) { if (side === "in") x.fadeIn = v; else x.fadeOut = v; } });
      setDrag({ side, v });
    };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); useStore.getState().endGesture(); setDrag(null); };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
  };
  const reset = (e: React.MouseEvent, side: "in" | "out") => { e.stopPropagation(); useStore.getState().commit((p) => { const x = p.clips.find((y) => y.id === c.id); if (x) { if (side === "in") x.fadeIn = 0; else x.fadeOut = 0; } }); };
  return (
    <>
      {(fi > 0 || fo > 0) && (
        <svg className="fade-art" width={w} height={h} viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none">
          {fi > 0 && <><path d={`M0 0 L${fi} 0 L0 ${h} Z`} className="fade-shade" /><path d={`M0 ${h} L${fi} 0`} className="fade-line" /></>}
          {fo > 0 && <><path d={`M${w} 0 L${w - fo} 0 L${w} ${h} Z`} className="fade-shade" /><path d={`M${w - fo} 0 L${w} ${h}`} className="fade-line" /></>}
        </svg>
      )}
      <div className={"fade-knob in" + (c.fadeIn > 0 ? " on" : "")} style={{ left: Math.max(9, Math.min(fi, w - 9)) }} title={c.fadeIn > 0 ? `Fade in: ${c.fadeIn.toFixed(2)} s (drag to change, double-click to remove)` : "Drag right to fade in"}
        onPointerDown={(e) => start(e, "in")} onDoubleClick={(e) => reset(e, "in")} />
      <div className={"fade-knob out" + (c.fadeOut > 0 ? " on" : "")} style={{ left: Math.max(9, Math.min(w - fo, w - 9)) }} title={c.fadeOut > 0 ? `Fade out: ${c.fadeOut.toFixed(2)} s (drag to change, double-click to remove)` : "Drag left to fade out"}
        onPointerDown={(e) => start(e, "out")} onDoubleClick={(e) => reset(e, "out")} />
      {drag && <div className="fade-tip" style={{ left: drag.side === "in" ? Math.min(fi, w - 40) : Math.max(40, w - fo) }}>{drag.side === "in" ? "Fade in" : "Fade out"} {drag.v.toFixed(1)} s</div>}
    </>
  );
}

/** Keyframe times on a clip (position, scale, 3D, masks…) as small diamonds; click one to jump there. */
function KeyDiamonds({ c, zoom }: { c: Clip; zoom: number }) {
  const ts = new Set<number>();
  for (const ks of allKeyLists(c)) for (const k of ks) ts.add(Math.round(k.t * 100) / 100);
  for (const m of c.masks || []) for (const ks of Object.values(m.keys || {})) for (const k of (ks as { t: number }[]) || []) ts.add(Math.round(k.t * 100) / 100);
  const list = [...ts].filter((t) => t >= -1e-3 && t <= c.duration + 1e-3);
  if (!list.length) return null;
  return (
    <div className="kf-row">
      {list.map((t) => (
        <span key={t} className="kf" style={{ left: t * zoom }} title={`Keyframe at ${(c.start + t).toFixed(2)} s`}
          onPointerDown={(e) => { e.stopPropagation(); useStore.getState().select([c.id]); player.seek(c.start + t); }} />
      ))}
    </div>
  );
}

function Filmstrip({ c, media, zoom, h, w, visL, visR }: { c: Clip; media: Media; zoom: number; h: number; w: number; visL: number; visR: number }) {
  const th = media.thumbs!; const tw = Math.max(20, (th.tileW * h) / th.tileH);
  const tiles: React.ReactElement[] = [];
  const first = Math.max(0, Math.floor(visL / tw)), last = Math.min(Math.ceil(w / tw), Math.ceil(visR / tw));
  for (let i = first; i < last && tiles.length < 120; i++) {
    const st = srcTime(c, (i * tw + tw / 2) / zoom); const idx = Math.max(0, Math.min(th.count - 1, Math.floor(st / th.interval)));
    tiles.push(<div key={i} style={{ position: "absolute", left: i * tw, top: 0, width: tw, height: "100%",
      backgroundImage: `url("${mediaUrl(th.sprite)}")`, backgroundSize: `${th.count * tw}px ${h}px`, backgroundPosition: `${-idx * tw}px 0`, opacity: 0.85 }} />);
  }
  return <div className="strip">{tiles}</div>;
}

function Wave({ c, media, zoom, h, visL, visR }: { c: Clip; media: Media; zoom: number; h: number; visL: number; visR: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pk = peaks.get(media.id);
  useEffect(() => {
    const cv = ref.current; if (!cv || !pk) return;
    const W = Math.max(1, Math.min(8000, Math.round(visR - visL))); const dpr = window.devicePixelRatio || 1;
    cv.width = W * dpr; cv.height = h * dpr; cv.style.width = W + "px"; cv.style.height = h + "px"; cv.style.left = visL + "px";
    const g = cv.getContext("2d")!; g.scale(dpr, dpr); g.clearRect(0, 0, W, h);
    const nb = pk.length / 2; const mid = h * 0.58; const amp = h * 0.4;
    g.fillStyle = "rgba(80, 230, 160, .75)";
    for (let x = 0; x < W; x++) {
      const s0 = c.in + ((visL + x) / zoom) * c.speed, s1 = c.in + ((visL + x + 1) / zoom) * c.speed;
      let mn = 0, mx = 0; const b0 = Math.floor(s0 * 120), b1 = Math.max(b0 + 1, Math.floor(s1 * 120));
      for (let b = b0; b < b1 && b < nb; b++) { if (b < 0) continue; mn = Math.min(mn, pk[b * 2]); mx = Math.max(mx, pk[b * 2 + 1]); }
      const env = fadeEnv(c, (visL + x + 0.5) / zoom);
      const y0 = mid - mx * amp * env, y1 = mid - mn * amp * env; g.fillRect(x, y0, 1, Math.max(1, y1 - y0));
    }
  });
  return pk ? <canvas ref={ref} className="wave" /> : null;
}

// ------------------------------------------------------------------ toolbar
function Toolbar({ onFit }: { onFit: () => void }) {
  const tool = useStore((s) => s.tool), snap = useStore((s) => s.snap), showBeats = useStore((s) => s.showBeats), zoom = useStore((s) => s.zoom);
  const sel = useStore((s) => s.selection);
  const one = useStore((s) => s.project.clips.find((c) => c.id === s.selection[0]));
  const hasBeats = useStore((s) => !!s.project.beatSourceClipId);
  const st = useStore.getState();
  const [addOpen, setAddOpen] = useState(false);
  return (
    <div className="tl-toolbar">
      <div className="seg">
        <button className={tool === "select" ? "on" : ""} title="Select (V)" onClick={() => st.set({ tool: "select" })}><MousePointer2 size={14} /></button>
        <button className={tool === "razor" ? "on" : ""} title="Razor — click to cut (C)" onClick={() => st.set({ tool: "razor" })}><Scissors size={14} /></button>
      </div>
      <div className="sep" />
      <button className="icon-btn" title="Split at playhead (S)" onClick={() => st.splitAt(st.playhead)}><SplitSquareHorizontal size={16} /></button>
      <button className="icon-btn" title="Duplicate (⌘D)" disabled={!sel.length} onClick={() => st.duplicateSelection()}><Copy size={15} /></button>
      <button className="icon-btn" title="Delete (⌫) · Ripple delete (⇧⌫)" disabled={!sel.length} onClick={() => st.deleteSelection()}><Trash2 size={15} /></button>
      <div className="sep" />
      <button className={"icon-btn" + (snap ? " on" : "")} title="Snap to beats & edges (N)" onClick={() => st.set({ snap: !snap })}><Magnet size={15} /></button>
      <button className={"icon-btn" + (showBeats ? " on" : "")} title="Show beat grid (B)" onClick={() => st.set({ showBeats: !showBeats })}><Music2 size={15} /></button>
      <button className="btn sm primary" title="Line every cut up with the music" onClick={() => st.set({ beatSyncOpen: true })}><Wand2 size={13} />Beat Sync</button>
      {one && (one.kind === "video" || one.kind === "image") && hasBeats && <button className="btn sm" title="Chop this clip into shots on every beat" onClick={() => cutAtBeats(one.id, 1)}><Scissors size={13} />Cut on beats</button>}
      <div style={{ flex: 1 }} />
      <div style={{ position: "relative" }}>
        <button className="btn sm ghost" onClick={() => setAddOpen(!addOpen)}><Plus size={14} />Track</button>
        {addOpen && (
          <div style={{ position: "absolute", right: 0, bottom: 32, background: "var(--panel2)", border: "1px solid var(--border2)", borderRadius: 10, padding: 4, zIndex: 20, minWidth: 150, boxShadow: "0 10px 30px rgba(0,0,0,.5)" }} onMouseLeave={() => setAddOpen(false)}>
            {(["video", "text", "audio"] as const).map((k) => (
              <button key={k} className="btn ghost sm block" style={{ justifyContent: "flex-start" }} onClick={() => { st.addTrack(k); setAddOpen(false); }}>
                {k === "video" ? <Film size={13} /> : k === "text" ? <Type size={13} /> : <AudioLines size={13} />}{k === "video" ? "Video / overlay" : k === "text" ? "Text" : "Audio"} track
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="sep" />
      <button className="icon-btn" title="Zoom out (−)" onClick={() => st.set({ zoom: Math.max(8, zoom / 1.4) })}><ZoomOut size={15} /></button>
      <input type="range" className="zoom-slider" min={Math.log(8)} max={Math.log(800)} step={0.01} value={Math.log(zoom)} onChange={(e) => st.set({ zoom: Math.exp(+e.target.value) })} />
      <button className="icon-btn" title="Zoom in (+)" onClick={() => st.set({ zoom: Math.min(800, zoom * 1.4) })}><ZoomIn size={15} /></button>
      <button className="icon-btn" title="Fit timeline (Z)" onClick={onFit}><Maximize2 size={14} /></button>
    </div>
  );
}
