import { useMemo, useRef, useState } from "react";
import { AudioLines, Film, Type, Shuffle, Sparkles, Palette, Package, Plus, Search, Upload, Music, Image as ImageIcon, AlertTriangle, Download, Trash2, Check, Zap, Camera, Sun, Wand, Move, LogIn, LogOut, Repeat, Link2 } from "lucide-react";
import { useStore } from "../state/store";
import { usePacks, allTexts, allTransitions, allLooks, allCombos, allMotions, STARTER_PACKS, type MotionPreset } from "../state/packs";
import { EFFECTS } from "../presets/effects";
import { mediaUrl, retryMedia } from "../engine/media";
import { fmtTime } from "../engine/time";
import { dragStart, dragEnd, type DragItem } from "./controls";
import { openLinkImport } from "./LinkImport";
import { importDialog, applyItem, importPackAction, applyTextPreset, primaryClip, importAlightAction, addTextSequence, addCameraClip } from "./actions";
import { CAMERA_MOVES, type CameraMove } from "../presets/camera";
import { CHANNELS, sampleKeys } from "../engine/motion";
import { transitionsOnCuts } from "../engine/beatsync";
import { LiveTransition } from "./TransitionPreview";
import type { Media } from "../types";
import type { TextPreset } from "../presets/text";
import { SHAPES } from "../engine/shapes";
import { ShapeIcon } from "./Inspector";
import { ADJUST_PRESETS } from "../presets/adjustments";
import { OverlayLibrary } from "./Overlays";

const TABS = [
  { id: "media", label: "Media", icon: Film }, { id: "text", label: "Text", icon: Type }, { id: "transitions", label: "Transitions", icon: Shuffle },
  { id: "animate", label: "Animate", icon: Move }, { id: "effects", label: "Effects", icon: Sparkles }, { id: "looks", label: "Looks", icon: Palette }, { id: "packs", label: "Packs", icon: Package },
];

export function Library() {
  const tab = useStore((s) => s.libraryTab);
  const [q, setQ] = useState("");
  return (
    <div className="panel left">
      <div className="tabs">
        {TABS.map((t) => (
          <button key={t.id} className={"tab" + (tab === t.id ? " on" : "")} onClick={() => { useStore.setState({ libraryTab: t.id }); setQ(""); }}>
            <t.icon size={17} strokeWidth={1.8} />{t.label}
          </button>
        ))}
      </div>
      <div className="panel-body">
        {tab !== "packs" && (
          <div className="search-wrap"><Search size={14} /><input className="search" placeholder={`Search ${tab}…`} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.stopPropagation()} /></div>
        )}
        {tab === "media" && <MediaTab q={q} />}
        {tab === "text" && <TextTab q={q} />}
        {tab === "transitions" && <TransitionsTab q={q} />}
        {tab === "animate" && <AnimateTab q={q} />}
        {tab === "effects" && <EffectsTab q={q} />}
        {tab === "looks" && <LooksTab q={q} />}
        {tab === "packs" && <PacksTab />}
      </div>
    </div>
  );
}

const match = (q: string, ...s: (string | undefined)[]) => !q || s.some((x) => x && x.toLowerCase().includes(q.toLowerCase()));
const drag = (item: DragItem) => ({ draggable: true, onDragStart: (e: React.DragEvent) => dragStart(e, item), onDragEnd: dragEnd });

// ------------------------------------------------------------------ media
function MediaTab({ q }: { q: string }) {
  const media = useStore((s) => s.project.media);
  const list = media.filter((m) => match(q, m.name));
  return (
    <>
      <div className="dropzone" onClick={importDialog}>
        <Upload size={22} />
        <b>Import media</b>
        Videos, music, voice lines & images — or drag files anywhere
      </div>
      <button className="btn block mt8" onClick={openLinkImport}><Link2 size={14} />Import from a link (YouTube…)</button>
      {list.length > 0 && <div className="h">In this project <span className="muted" style={{ textTransform: "none", letterSpacing: 0 }}>{list.length}</span></div>}
      <div className="grid2">{list.map((m) => <MediaCard key={m.id} m={m} />)}</div>
    </>
  );
}

function MediaCard({ m }: { m: Media }) {
  const th = m.thumbs; const mid = th ? Math.floor(th.count / 2) : 0;
  const bg = th ? { backgroundImage: `url("${mediaUrl(th.sprite)}")`, backgroundSize: `${th.count * 100}% 100%`, backgroundPosition: `${th.count > 1 ? (mid / (th.count - 1)) * 100 : 0}% 0` } : m.kind === "image" ? { backgroundImage: `url("${mediaUrl(m.path)}")` } : {};
  const busy = m.status === "probing" || m.status === "proxying";
  return (
    <div className="card" {...drag({ kind: "media", id: m.id })} title={m.path} onDoubleClick={() => applyItem({ kind: "media", id: m.id })}>
      <div className="media-thumb" style={bg}>
        {m.kind === "audio" && <Music size={26} color="#3ddc97" />}
        <span className="kind">{m.kind === "video" ? <Film size={11} /> : m.kind === "audio" ? <Music size={11} /> : <ImageIcon size={11} />}</span>
        {m.kind !== "image" && m.duration > 0 && <span className="dur">{fmtTime(m.duration).slice(0, 5)}</span>}
        {busy && <div className="progress-ring">{m.status === "probing" ? "Reading…" : "Optimizing for editing…"}<div className="bar"><div style={{ width: `${Math.round((m.progress || 0) * 100)}%` }} /></div></div>}
        {m.status === "error" && (
          <div className="progress-ring media-error" title={m.error}>
            <AlertTriangle size={18} />
            <span>{/disk space/i.test(m.error || "") ? "Not enough disk space" : /missing/i.test(m.error || "") ? "File is missing" : "Couldn't prepare this file"}</span>
            {!/missing/i.test(m.error || "") && <button className="btn sm" onClick={(e) => { e.stopPropagation(); retryMedia(m.id); }}>Retry</button>}
          </div>
        )}
      </div>
      <div className="label">{m.name}</div>
      <div className="sub">{m.kind === "audio" ? (m.beats ? `${Math.round(m.beats.bpm)} BPM · ${m.beats.beats.length} beats` : "Finding beats…") : m.width ? `${m.width}×${m.height}${m.kind === "video" ? ` · ${Math.round(m.fps)}fps` : ""}` : "…"}</div>
      {m.status === "ready" && <button className="add" title="Add to timeline" onClick={(e) => { e.stopPropagation(); applyItem({ kind: "media", id: m.id }); }}><Plus size={14} /></button>}
    </div>
  );
}

// ------------------------------------------------------------------ text
export function textCss(p: TextPreset, size = 17): React.CSSProperties {
  const s = p.style; const glow = s.glow > 0 ? `0 0 ${6 * s.glow}px ${s.glowColor}, 0 0 ${16 * s.glow}px ${s.glowColor}` : s.shadow > 0 ? "0 2px 6px rgba(0,0,0,.8)" : "none";
  return {
    fontFamily: `"${s.font}", Helvetica`, fontWeight: s.weight, fontStyle: s.italic ? "italic" : "normal", color: s.color, fontSize: size,
    letterSpacing: `${s.letterSpacing}em`, textTransform: s.uppercase ? "uppercase" : "none", textShadow: glow,
    WebkitTextStroke: s.stroke > 0 ? `${Math.max(0.6, s.stroke / 6)}px ${s.strokeColor}` : undefined,
    background: s.box ? s.boxColor : undefined, padding: s.box ? "2px 6px" : undefined, borderRadius: s.box ? 4 : undefined,
    ...(s.gradient && !s.box ? {
      backgroundImage: `linear-gradient(${90 + (s.gradAngle ?? 0)}deg, ${s.color}, ${s.gradMid ? s.gradMid + ", " : ""}${s.gradColor || s.color})`,
      WebkitBackgroundClip: "text", backgroundClip: "text", WebkitTextFillColor: "transparent", textShadow: "none",
      filter: s.glow > 0 ? `drop-shadow(0 0 ${5 * s.glow}px ${s.glowColor})` : s.shadow > 0 ? "drop-shadow(0 2px 4px rgba(0,0,0,.8))" : undefined,
    } : {}),
  };
}

function TextTab({ q }: { q: string }) {
  const packs = usePacks((s) => s.packs);
  const sel = useStore((s) => s.selection);
  const texts = allTexts(packs); const list = texts.filter((t) => match(q, t.name, t.sample));
  const seqs = packs.flatMap((p) => p.sequences || []);
  const cur = useStore((s) => s.project.clips.find((c) => c.id === s.selection[0]));
  const editing = cur?.kind === "text";
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>{editing ? "Click a style to restyle the selected text." : "Click to add text at the playhead, or drag onto the timeline."}</p>
      <button className="btn sm block" style={{ marginBottom: 10 }} onClick={importAlightAction} title="Text styles and their animations from Alight Motion presets (.xml)"><Download size={13} />Import text from Alight Motion</button>
      {(!q || match(q, "shapes", ...SHAPES.map((x) => x.name))) && <>
        <div className="h">Shapes</div>
        <div className="shape-grid">{SHAPES.filter((x) => !q || match(q, "shapes", x.name)).map((x) => (
          <div key={x.id} className="shape-tile" title={`${x.name} — click to add, or drag onto the timeline`} {...drag({ kind: "shape", id: x.id })} onClick={() => applyItem({ kind: "shape", id: x.id })}><ShapeIcon type={x.id} size={24} /></div>
        ))}</div>
      </>}
      {seqs.length > 0 && !q && <>
        <div className="h">Text sequences</div>
        <div style={{ display: "grid", gap: 6, marginBottom: 10 }}>
          {seqs.map((sq) => {
            const lines = sq.items.map((it) => texts.find((t) => t.id === it.textId)).filter(Boolean) as TextPreset[];
            const len = Math.max(...sq.items.map((i) => i.start + i.duration)) - Math.min(...sq.items.map((i) => i.start));
            return (
              <div key={sq.id} className="card seq-card" title="Adds every line at the playhead with its original timing" onClick={() => addTextSequence(sq.id)}>
                <div className="seq-lines">{lines.slice(0, 4).map((t) => <span key={t.id} style={textCss(t, 11)}>{t.sample}</span>)}</div>
                <div className="label">{sq.name}<span className="badge am-badge">AM</span></div>
                <div className="sub">{sq.items.length} lines · {len.toFixed(1)}s · click to add at the playhead</div>
              </div>
            );
          })}
        </div>
        <div className="h">Styles</div>
      </>}
      <div className="grid2">
        {list.map((t) => (
          <div key={t.id} className={"card" + (editing && cur?.text?.presetId === t.id ? " active" : "")} {...drag({ kind: "text", id: t.id })}
            onClick={() => editing ? applyTextPreset(sel[0], t.id) : applyItem({ kind: "text", id: t.id })}>
            <div className="text-card"><span style={textCss(t)}>{t.sample}</span></div>
            <div className="label">{t.name}{t.source === "alight" && <span className="badge am-badge">AM</span>}{t.motions?.length ? <Move size={11} style={{ marginLeft: 5, verticalAlign: -1, opacity: 0.7 }} /> : null}</div>
          </div>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ transitions
const anim = (shader: number) => ({ 1: "k-fade", 2: "k-fade", 9: "k-fade", 3: "k-flash", 13: "k-flash", 4: "k-whip", 10: "k-whip", 15: "k-whip", 5: "k-zoom", 6: "k-zoom", 14: "k-zoom", 7: "k-spin", 8: "k-glitch", 16: "k-glitch", 11: "k-wipe", 12: "k-circle" } as Record<number, string>)[shader] || "";
// Hover previews for the 3D / shape-wipe shaders (17+) need the preset's params (direction, shape, glow).
type TrLike = { shader: number; params: Record<string, number> };
const trDir = (p: Record<string, number>) => { const x = p.dirX ?? 0, y = p.dirY ?? 0; return Math.abs(x) >= Math.abs(y) ? (x < 0 ? "d-l" : "d-r") : (y < 0 ? "d-u" : "d-d"); };
const SHAPE_CLS = ["s-diamond", "s-star", "s-heart", "s-hex"];
const trAnim = (t: TrLike) => {
  const p = t.params, glow = p.glow ? " glow" : "";
  switch (t.shader) {
    case 17: return "k-cube " + trDir(p);
    case 18: return "k-flip " + trDir(p);
    case 19: return (p.doors ?? 1) > 1.5 ? "k-doors" : "k-door " + trDir(p);
    case 20: return "k-tilt " + trDir(p);
    case 21: return "k-shape " + (SHAPE_CLS[Math.round(p.shape ?? 0)] || SHAPE_CLS[0]) + glow;
    case 22: return "k-blinds " + (Math.abs(p.dirY ?? 1) >= Math.abs(p.dirX ?? 0) ? "d-v" : "d-h");
    case 23: return (p.slide ? "k-split" : "k-barn") + (p.vertical ? " d-v" : "");
    case 24: return "k-clock" + glow;
    case 25: return p.luma ? "k-fade" : "k-dissolve" + glow;
    case 26: return "k-zoomblur";
    case 27: return "k-smear " + trDir(p);
    default: return anim(t.shader);
  }
};
const trVars = (t: TrLike): any => {
  const rgb = `rgb(${(t.params.r ?? 1) * 255},${(t.params.g ?? 1) * 255},${(t.params.b ?? 1) * 255})`;
  return t.shader === 3 ? { "--flash": rgb } : t.params.glow ? { "--glow": rgb } : undefined;
};

function TransitionsTab({ q }: { q: string }) {
  const packs = usePacks((s) => s.packs);
  const [cat, setCat] = useState("All");
  const [hover, setHover] = useState<string | null>(null);
  const cur = useStore((s) => s.project.clips.find((c) => c.id === s.selection[0]));
  const list = allTransitions(packs).filter((t) => (cat === "All" || t.category === cat) && match(q, t.name, t.hint));
  return (
    <>
      <div className="chips">{["All", "Pro", "Hype", "Smooth", "Motion", "Stylized", "3D"].map((c) => <button key={c} className={"chip" + (cat === c ? " on" : "")} onClick={() => setCat(c)}>{c}</button>)}</div>
      <p className="hint" style={{ marginTop: 0 }}>Select a clip, then click — the transition plays <i>into</i> that clip. Hover to preview.</p>
      <div className="flex" style={{ marginBottom: 10 }}>
        <button className="btn sm" onClick={() => transitionsOnCuts("random:Pro")} title="A random Pro transition on every cut"><Zap size={13} />Pro on all cuts</button>
        <button className="btn sm" onClick={() => transitionsOnCuts("cut")} title="Remove transitions from every cut">Clear all</button>
      </div>
      <div className="grid2">
        {list.map((t) => (
          <div key={t.id} title={t.hint} className={"card" + (cur?.transitionIn?.type === t.id ? " active" : "")} {...drag({ kind: "transition", id: t.id })} onClick={() => applyItem({ kind: "transition", id: t.id })}
            onMouseEnter={() => setHover(t.id)} onMouseLeave={() => setHover((h) => (h === t.id ? null : h))}>
            <div className={"tr-preview " + (hover === t.id ? "" : trAnim(t))} style={trVars(t)}>
              <div className="a" /><div className="b" /><div className="e" /><div className="glyph"><Shuffle size={16} /></div>
              {hover === t.id && t.duration > 0 && <LiveTransition id={t.id} />}
              {t.post && <span className="badge pro-badge">PRO</span>}
            </div>
            <div className="label">{t.name}{t.source === "alight" && <span className="badge am-badge">AM</span>}</div>
            <div className="sub">{t.duration ? `${t.duration.toFixed(2)}s · ${t.category}` : t.category}</div>
          </div>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ animations
const ANCHORS = [
  { id: "in", label: "Entry", hint: "plays as the clip starts", icon: LogIn },
  { id: "out", label: "Exit", hint: "plays as the clip ends", icon: LogOut },
  { id: "fit", label: "Whole clip", hint: "stretches across the clip", icon: Move },
  { id: "loop", label: "Loop", hint: "repeats for the whole clip", icon: Repeat },
] as const;
function AnimateTab({ q }: { q: string }) {
  const packs = usePacks((s) => s.packs);
  const list = allMotions(packs).filter((m) => match(q, m.name, m.hint, m.tags));
  const amCount = packs.find((p) => p.id === "alight-motion");
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>Select a clip or text, then click an animation. Fine-tune timing and strength in the panel on the right.</p>
      <button className="btn block" onClick={importAlightAction} style={{ marginBottom: 6 }}><Download size={14} />Import from Alight Motion (.xml)</button>
      <p className="hint" style={{ marginTop: 0 }}>Transitions land in <b>Transitions</b>, filters in <b>Looks</b>, effect stacks in <b>Effects</b>{amCount ? "" : " — or drop the files onto the window"}.</p>
      <CameraLibrary q={q} />
      {ANCHORS.map((a) => {
        const items = list.filter((m) => m.anchor === a.id); if (!items.length) return null;
        return (
          <div key={a.id}>
            <div className="h"><a.icon size={12} style={{ verticalAlign: -2, marginRight: 4 }} />{a.label} <span className="muted" style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· {a.hint}</span></div>
            <div className="grid2">
              {items.map((m) => (
                <div key={m.id} className="card" title={m.hint} {...drag({ kind: "motion", id: m.id })} onClick={() => applyItem({ kind: "motion", id: m.id })}>
                  <MotionThumb m={m} />
                  <div className="label">{m.name}{m.source === "alight" && <span className="badge am-badge">AM</span>}</div>
                  <div className="sub">{m.duration.toFixed(2)}s{m.hint ? ` · ${m.hint}` : ""}</div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
      {!list.length && <p className="hint">No animations match “{q}”.</p>}
    </>
  );
}
/** 3D camera moves: each adds a camera layer over the clip under the playhead and makes what it covers 3D. */
function CameraLibrary({ q }: { q: string }) {
  const list = CAMERA_MOVES.filter((m) => match(q, m.name, m.hint, "3d camera"));
  if (!list.length) return null;
  return (
    <div>
      <div className="h"><Camera size={12} style={{ verticalAlign: -2, marginRight: 4 }} />3D camera <span className="muted" style={{ fontWeight: 400, textTransform: "none", letterSpacing: 0 }}>· adds a camera over the clip at the playhead</span></div>
      <div className="grid2">
        {list.map((m) => (
          <div key={m.id} className="card" title={m.hint} onClick={() => { const c = addCameraClip(m.id); if (c) useStore.getState().notify(`Added a ${m.name} camera — the clips under it are now 3D layers`, "ok"); }}>
            <CameraThumb m={m} />
            <div className="label">{m.name}</div>
            <div className="sub">{m.hint}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
/** Plays the move on a little card in CSS 3D on hover (the card moves the opposite way to the camera). */
function CameraThumb({ m }: { m: CameraMove }) {
  const frames = useMemo(() => {
    const at = (k: string, f: number, d: number) => { const ks = (m.keys as any)[k] as [number, number][] | undefined; if (!ks?.length) return d; if (f <= ks[0][0]) return ks[0][1];
      for (let i = 0; i < ks.length - 1; i++) if (f <= ks[i + 1][0]) { const u = (f - ks[i][0]) / (ks[i + 1][0] - ks[i][0] || 1); const e = u * u * (3 - 2 * u); return ks[i][1] + (ks[i + 1][1] - ks[i][1]) * e; }
      return ks[ks.length - 1][1]; };
    return Array.from({ length: 21 }, (_, i) => { const f = i / 20;
      return { offset: f, transform: `perspective(140px) translateZ(${at("z", f, 0) * 60}px) rotateZ(${-at("rotation", f, 0)}deg) rotateX(${-at("rotX", f, 0)}deg) rotateY(${-at("rotY", f, 0)}deg) translate(${-at("x", f, 0) * 100}%, ${-at("y", f, 0) * 100}%) scale(${0.62 * at("scale", f, 1)})` }; });
  }, [m]);
  const ref = useRef<HTMLDivElement>(null); const anim = useRef<Animation | null>(null);
  const play = () => { anim.current?.cancel(); anim.current = ref.current?.animate(frames, { duration: 1600, iterations: Infinity, direction: "alternate" }) || null; };
  const stop = () => { anim.current?.cancel(); anim.current = null; };
  return (
    <div className="motion-thumb" onMouseEnter={play} onMouseLeave={stop} style={{ overflow: "hidden" }}>
      <div ref={ref} className="motion-tile" style={{ transform: `perspective(140px) scale(0.62)`, width: "70%", height: "70%" }}><Camera size={14} /></div>
    </div>
  );
}

/** A little square that plays the animation's movement on hover. */
function MotionThumb({ m }: { m: MotionPreset }) {
  const frames = useMemo(() => {
    const n = 24; const out: Keyframe[] = []; const D = Math.max(0.05, m.duration);
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * D; const v: Record<string, number> = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1, blur: 0, exposure: 0, rotX: 0, rotY: 0, z: 0, pivotX: 0, pivotY: 0, pivotZ: 0, pivotZh: 0 };
      for (const ch of CHANNELS) { const k = m.tracks[ch]; if (k?.length && ch in v) v[ch] = sampleKeys(k, t); }
      // 3D ones turn in CSS perspective around the same pivot (the tile is ~50 px)
      const pz = -(v.pivotZ + v.pivotZh) * 50;
      const turn = v.rotX || v.rotY || v.z || v.pivotX || v.pivotY || pz
        ? `perspective(160px) translateZ(${-v.z * 50}px) translate3d(${v.pivotX * 100}%, ${v.pivotY * 100}%, ${pz}px) rotateY(${v.rotY}deg) rotateX(${v.rotX}deg) translate3d(${-v.pivotX * 100}%, ${-v.pivotY * 100}%, ${-pz}px) ` : "";
      out.push({ offset: i / n, transform: `translate(${v.x * 100}%, ${v.y * 100}%) ${turn}scale(${v.scale}) rotate(${v.rotation}deg)`, opacity: Math.max(0, Math.min(1, v.opacity)),
        filter: `blur(${Math.min(6, v.blur * 6)}px) brightness(${1 + Math.max(-0.8, v.exposure)})` });
    }
    return out;
  }, [m]);
  const ref = useRef<HTMLDivElement>(null); const anim = useRef<Animation | null>(null);
  const play = () => { anim.current?.cancel(); anim.current = ref.current?.animate(frames, { duration: Math.max(300, m.duration * 1000) * (m.anchor === "loop" ? 1 : 1.0), iterations: Infinity, easing: "linear" }) || null; };
  const stop = () => { anim.current?.cancel(); anim.current = null; };
  return (
    <div className="motion-thumb" onMouseEnter={play} onMouseLeave={stop}>
      <div ref={ref} className="motion-tile"><Move size={14} /></div>
    </div>
  );
}

// ------------------------------------------------------------------ effects
const catIcon: Record<string, any> = { Camera, Motion: Zap, Stylize: Wand, Light: Sun, Music: AudioLines };
function AdjustLibrary({ q }: { q: string }) {
  const list = ADJUST_PRESETS.filter((p) => match(q, p.name, p.hint, "adjustment layer"));
  if (!list.length) return null;
  return (
    <>
      <div className="h">Adjustment layers</div>
      <p className="hint" style={{ marginTop: 0 }}>A layer that changes everything below it. Click to add at the playhead, or drag onto the timeline.</p>
      <div className="adj-grid">
        {list.map((p) => (
          <div key={p.id} className="adj-tile" title={p.hint} {...drag({ kind: "adjust", id: p.id })} onClick={() => applyItem({ kind: "adjust", id: p.id })}>
            <div className="sw" style={{ background: p.swatch }} /><div className="t">{p.name}</div>
          </div>
        ))}
      </div>
    </>
  );
}

function EffectsTab({ q }: { q: string }) {
  const packs = usePacks((s) => s.packs);
  const combos = allCombos(packs).filter((c) => match(q, c.name, c.hint));
  const fx = EFFECTS.filter((e) => match(q, e.name, e.hint, e.category));
  const cats = ["Music", "Camera", "Stylize", "Light", "Motion"].filter((c) => fx.some((e) => e.category === c));
  return (
    <>
      <p className="hint" style={{ marginTop: 0 }}>Select a clip and click to add. Effects with <b>beat</b> options hit in time with your music automatically.</p>
      <AdjustLibrary q={q} />
      <OverlayLibrary q={q} />
      {combos.length > 0 && <div className="h">One-click combos</div>}
      <div className="grid2">
        {combos.map((c) => (
          <div key={c.id} className="card fx-card" {...drag({ kind: "combo", id: c.id })} onClick={() => applyItem({ kind: "combo", id: c.id })}>
            <div className="fx-icon" style={{ background: "linear-gradient(135deg,rgba(139,108,255,.3),rgba(45,212,239,.25))" }}><Sparkles size={16} /></div>
            <div style={{ minWidth: 0 }}><div className="t">{c.name}</div><div className="d">{c.hint}</div></div>
          </div>
        ))}
      </div>
      {cats.map((cat) => {
        const Icon = catIcon[cat] || Sparkles;
        return (
          <div key={cat}>
            <div className="h">{cat}</div>
            <div style={{ display: "grid", gap: 6 }}>
              {fx.filter((e) => e.category === cat).map((e) => (
                <div key={e.type} className="card fx-card" {...drag({ kind: "effect", id: e.type })} onClick={() => applyItem({ kind: "effect", id: e.type })}>
                  <div className="fx-icon"><Icon size={16} /></div>
                  <div style={{ minWidth: 0 }}><div className="t">{e.name}{e.params.some((p) => p.key === "everyBeat") && <span className="badge" style={{ marginLeft: 6, fontSize: 9.5, color: "var(--beat)" }}>BEAT</span>}{e.category === "Music" && <span className="badge" style={{ marginLeft: 6, fontSize: 9.5, color: "var(--beat)" }}>MUSIC</span>}</div><div className="d">{e.hint}</div></div>
                </div>
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
}

// ------------------------------------------------------------------ looks
function LooksTab({ q }: { q: string }) {
  const packs = usePacks((s) => s.packs);
  const sel = useStore((s) => s.selection);
  const clips = useStore((s) => s.project.clips);
  const projLook = useStore((s) => s.project.look);
  const visual = clips.filter((c) => sel.includes(c.id) && c.kind !== "audio");
  const target = visual.length ? visual[0].look : projLook;
  const list = allLooks(packs).filter((l) => match(q, l.name, l.tags));
  return (
    <>
      <div className="pack" style={{ padding: "8px 10px" }}>
        <div className="flex" style={{ fontSize: 12 }}><Palette size={14} />Applying to <b>{visual.length ? `${visual.length} selected clip${visual.length > 1 ? "s" : ""}` : "the whole video"}</b></div>
        {!visual.length && <div className="hint" style={{ marginTop: 2 }}>Select clips first to grade them individually.</div>}
      </div>
      <div className="grid3">
        {list.map((l) => (
          <div key={l.id} className={"card" + ((target?.id ?? "none") === l.id ? " active" : "")} {...drag({ kind: "look", id: l.id })} onClick={() => applyItem({ kind: "look", id: l.id })} title={l.tags}>
            <div className="look-swatch" style={{ background: `linear-gradient(135deg, ${l.swatch[0]}, ${l.swatch[1]})` }} />
            <div className="label" style={{ fontSize: 11.5 }}>{l.name}</div>
          </div>
        ))}
      </div>
    </>
  );
}

// ------------------------------------------------------------------ packs
export function PacksTab() {
  const packs = usePacks((s) => s.packs);
  const installed = new Set(packs.map((p) => p.id));
  const exportTemplate = async () => {
    const tpl = {
      format: "cutlyn-pack", version: 1, id: "my-pack", name: "My Pack", author: "You", description: "Describe your pack",
      transitions: [{ id: "myWhip", name: "My Whip", category: "Hype", shader: 4, duration: 0.28, params: { dirX: 1, dirY: 0, blur: 1.2 }, hint: "Custom whip" }],
      looks: [{ id: "myLook", name: "My Look", swatch: ["#101820", "#ffd08a"], adjust: { contrast: 0.2, temperature: 0.15, vignette: 0.3 } }],
      texts: [], combos: [{ id: "myCombo", name: "My Combo", hint: "Shake + glow", effects: [{ type: "shake", params: { intensity: 0.8 } }, { type: "glow" }] }],
    };
    const f = await window.cw.exportPack({ json: JSON.stringify(tpl, null, 2), name: "my-pack" });
    if (f) useStore.getState().notify("Template saved — edit it and import it back", "ok");
  };
  return (
    <>
      <button className="btn primary block" onClick={importPackAction}><Download size={14} />Import preset pack (.cwpack / .json)</button>
      <button className="btn block mt8" onClick={importAlightAction}><Sparkles size={14} />Import Alight Motion presets (.xml / .zip)</button>
      <p className="hint">Packs add transitions, animations, looks, text styles and effect combos. Alight Motion presets are converted into the “Alight Motion imports” pack. Share packs with friends — they're simple files.</p>
      <div className="h">Installed</div>
      {packs.length === 0 && <p className="hint">No packs yet. Try a starter pack below.</p>}
      {packs.map((p) => (
        <div className="pack" key={p.id}>
          <div className="name"><span>{p.name}</span><button className="icon-btn sm danger" title="Remove" onClick={() => usePacks.getState().remove(p.id)}><Trash2 size={13} /></button></div>
          {p.description && <div className="desc">{p.description}</div>}
          <Counts p={p} />
        </div>
      ))}
      <div className="h">Starter packs</div>
      {STARTER_PACKS.map((p) => (
        <div className="pack" key={p.id}>
          <div className="name"><span>{p.name}</span>
            {installed.has(p.id) ? <span className="flex muted" style={{ fontSize: 12 }}><Check size={13} />Installed</span>
              : <button className="btn sm" onClick={() => { usePacks.getState().install(p); useStore.getState().notify(`Installed “${p.name}”`, "ok"); }}><Plus size={13} />Install</button>}
          </div>
          <div className="desc">{p.description}</div>
          <Counts p={p} />
        </div>
      ))}
      <button className="btn block mt12" onClick={exportTemplate}><Upload size={14} />Save a pack template to edit</button>
    </>
  );
}
function Counts({ p }: { p: any }) {
  return <div className="counts">{p.sequences?.length ? <span>{p.sequences.length} text sequence{p.sequences.length > 1 ? "s" : ""}</span> : null}<span>{p.transitions?.length || 0} transitions</span>{p.motions?.length ? <span>{p.motions.length} animations</span> : null}<span>{p.looks?.length || 0} looks</span><span>{p.texts?.length || 0} text</span><span>{p.combos?.length || 0} combos</span></div>;
}
export { primaryClip };
