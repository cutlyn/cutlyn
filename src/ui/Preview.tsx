import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Play, Pause, SkipBack, SkipForward, ChevronsLeft, ChevronsRight, Smartphone, Upload, Wand2, Link2 } from "lucide-react";
import { useStore, projectDuration } from "../state/store";
import { player } from "../engine/player";
import { Compositor } from "../engine/compositor";
import { fmtTime, timelineBeats } from "../engine/time";
import { Seg } from "./controls";
import { readDrag } from "./controls";
import { applyItem, importDialog } from "./actions";
import { openLinkImport } from "./LinkImport";
import { TrackOverlay } from "./Tracking";
import { MaskOverlay } from "./Masks";
import { openBackgroundMenu } from "./ContextMenu";

export function Preview() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 300, h: 500 });
  const [ms, setMs] = useState(0);
  const W = useStore((s) => s.project.width), H = useStore((s) => s.project.height);
  const hasClips = useStore((s) => s.project.clips.length > 0);
  const hasMedia = useStore((s) => s.project.media.length > 0);
  const safe = useStore((s) => s.safeArea);

  useEffect(() => {
    player.attach(canvasRef.current!);
    let acc = 0, n = 0;
    player.onFrame = (t) => { acc += t; n++; if (n >= 20) { setMs(acc / n); acc = 0; n = 0; } };
    return () => player.detach();
  }, []);

  useLayoutEffect(() => {
    const el = stageRef.current!;
    const fit = () => {
      const r = el.getBoundingClientRect(); const aw = r.width - 32, ah = r.height - 32;
      const k = Math.min(aw / W, ah / H); const h = Math.max(40, Math.floor(H * k));
      setBox({ w: Math.max(40, Math.floor(W * k)), h }); player.setDisplaySize(h);
    };
    fit(); const ro = new ResizeObserver(fit); ro.observe(el); return () => ro.disconnect();
  }, [W, H]);

  // drag on the preview to reposition the selected text / clip
  const dragRef = useRef<{ x: number; y: number; id: string } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    const st = useStore.getState(); let id = st.selection[0];
    let c = st.project.clips.find((x) => x.id === id);
    const vis = Compositor.visibleClips(st.project, st.playhead);
    if (!c || !vis.includes(c)) {
      const top = vis.find((x) => x.kind === "text" || x.kind === "shape") || vis[vis.length - 1];
      if (!top) { st.select([]); return; }
      st.select([top.id]); c = top; id = top.id;
    }
    if (c.kind === "audio") return;
    (e.target as Element).setPointerCapture(e.pointerId);
    dragRef.current = { x: e.clientX, y: e.clientY, id }; st.beginGesture();
  };
  const onMove = (e: React.PointerEvent) => {
    const d = dragRef.current; if (!d) return;
    const dx = (e.clientX - d.x) / box.w, dy = (e.clientY - d.y) / box.h; d.x = e.clientX; d.y = e.clientY;
    useStore.getState().live((p) => {
      const c = p.clips.find((x) => x.id === d.id); if (!c) return;
      if (c.text) { c.text.style.x = clamp(c.text.style.x + dx, -0.2, 1.2); c.text.style.y = clamp(c.text.style.y + dy, -0.2, 1.2); }
      else if (c.shape) { c.shape.x = clamp(c.shape.x + dx, -0.3, 1.3); c.shape.y = clamp(c.shape.y + dy, -0.3, 1.3); }
      else { c.transform.x += dx; c.transform.y += dy; }
    });
  };
  const onUp = () => { if (dragRef.current) { dragRef.current = null; useStore.getState().endGesture(); } };

  const [dropOver, setDropOver] = useState(false);
  const aspect916 = Math.abs(W / H - 9 / 16) < 0.01;

  return (
    <div className="preview">
      <div className="stage" ref={stageRef} onContextMenu={(e) => openBackgroundMenu(e)}
        onDragOver={(e) => { e.preventDefault(); setDropOver(true); }} onDragLeave={() => setDropOver(false)}
        onDrop={(e) => { setDropOver(false); const it = readDrag(e); if (it) { e.preventDefault(); e.stopPropagation(); applyItem(it); } }}>
        <div className="canvas-wrap" style={{ width: box.w, height: box.h, outline: dropOver ? "2px solid var(--accent)" : undefined, cursor: hasClips ? "move" : "default" }}
          onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          <canvas ref={canvasRef} />
          <TrackOverlay w={box.w} h={box.h} />
          <MaskOverlay w={box.w} h={box.h} />
          {safe && aspect916 && (
            <div className="safe">
              <div className="z" style={{ left: 0, right: 0, top: 0, height: "9%" }} /><span className="lbl" style={{ top: 2, left: 4 }}>Top bar</span>
              <div className="z" style={{ right: 0, width: "15%", top: "38%", bottom: "18%" }} /><span className="lbl" style={{ right: 2, top: "38%" }}>Buttons</span>
              <div className="z" style={{ left: 0, right: "15%", bottom: 0, height: "18%" }} /><span className="lbl" style={{ left: 4, bottom: 2 }}>Caption</span>
            </div>
          )}
        </div>
        {!hasClips && (
          <div className="empty">
            <div className="empty-card">
              <div style={{ display: "inline-grid", placeItems: "center", width: 56, height: 56, borderRadius: 16, background: "var(--grad)", boxShadow: "0 8px 30px rgba(91,140,255,.35)" }}><Wand2 size={26} color="#fff" /></div>
              <h2>Make something that hits.</h2>
              <p>{hasMedia ? "Drag clips from the Media tab onto the timeline, or double-click them." : "Drop your clips and a song anywhere in this window to get started."}</p>
              <div className="flex" style={{ gap: 8, justifyContent: "center" }}><button className="btn primary" onClick={importDialog}><Upload size={14} />Import media</button><button className="btn" onClick={openLinkImport}><Link2 size={14} />From a link</button></div>
              <div className="steps">
                <div><b>1 · Add</b>Clips, a song and any voice lines.</div>
                <div><b>2 · Beat Sync</b>One click lines every cut up with the music.</div>
                <div><b>3 · Style</b>Transitions, text, looks — then export.</div>
              </div>
            </div>
          </div>
        )}
      </div>
      <Transport ms={ms} />
    </div>
  );
}
const clamp = (x: number, a: number, b: number) => Math.max(a, Math.min(b, x));

function Transport({ ms }: { ms: number }) {
  const playing = useStore((s) => s.playing);
  const playhead = useStore((s) => s.playhead);
  const fps = useStore((s) => s.project.fps);
  const dur = useStore((s) => projectDuration(s.project));
  const scale = useStore((s) => s.previewScale);
  const safe = useStore((s) => s.safeArea);
  const jumpBeat = (dir: number) => {
    const { beats } = timelineBeats(useStore.getState().project); const t = useStore.getState().playhead;
    const b = dir > 0 ? beats.find((x) => x > t + 0.01) : [...beats].reverse().find((x) => x < t - 0.01);
    if (b !== undefined) player.seek(b);
  };
  return (
    <div className="transport">
      <div className="timecode">{fmtTime(playhead, fps)} <span className="tot">/ {fmtTime(dur, fps)}</span></div>
      <div className="spacer" style={{ WebkitAppRegion: "no-drag" } as any} />
      <button className="icon-btn skip-far" title="Go to start (Home)" onClick={() => player.seek(0)}><ChevronsLeft size={17} /></button>
      <button className="icon-btn" title="Previous beat (Shift+←)" onClick={() => jumpBeat(-1)}><SkipBack size={16} /></button>
      <button className="play-btn" title="Play / Pause (Space)" onClick={() => player.toggle()}>{playing ? <Pause size={18} fill="#0b0c10" /> : <Play size={18} fill="#0b0c10" style={{ marginLeft: 2 }} />}</button>
      <button className="icon-btn" title="Next beat (Shift+→)" onClick={() => jumpBeat(1)}><SkipForward size={16} /></button>
      <button className="icon-btn skip-far" title="Go to end (End)" onClick={() => player.seek(dur)}><ChevronsRight size={17} /></button>
      <div className="spacer" style={{ WebkitAppRegion: "no-drag" } as any} />
      <Seg value={scale} onChange={(v) => useStore.setState({ previewScale: v })} options={[{ v: 0.34, l: "Fast", title: "Lower preview resolution for smooth playback" }, { v: 0.5, l: "Half" }, { v: 1, l: "Full" }]} />
      <button className={"icon-btn" + (safe ? " on" : "")} title="TikTok / Reels safe zones" onClick={() => useStore.setState({ safeArea: !safe })}><Smartphone size={16} /></button>
    </div>
  );
}
