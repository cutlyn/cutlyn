import { useMemo, useState } from "react";
import { StabilizeSection } from "./Stabilize";
import { groupMembers, ungroup } from "./clipTools";
import { fxId, keysFor, tidyKeys, valueAt, setValue } from "../engine/keys";
import {
  Film, Type, AudioLines, Image as ImageIcon, Trash2, Gauge, Shuffle, Palette, Sparkles, Volume2, Crop, Move, SlidersHorizontal, Diamond,
  Music2, Clapperboard, Plus, Power, X, AlignLeft, AlignCenter, AlignRight, Wand2, Keyboard, Settings2, Upload, Sun,
} from "lucide-react";
import { useStore, clipEnd } from "../state/store";
import type { Clip, Project, Transform, Adjust, RampId, EffectInst } from "../types";
import { Slider, Toggle, Seg, Section, Color } from "./controls";
import { RAMPS, timelineBeats, fmtTime, srcTime } from "../engine/time";
import { EFFECTS, effectDef } from "../presets/effects";
import { FONTS, ANIM_IN, ANIM_OUT, TEXT_LOOPS, LETTER_ORDERS } from "../presets/text";
import { FontPicker } from "./FontPicker";
import { isLetterAnim } from "../engine/text";
import { IDENTITY } from "../presets/looks";
import { usePacks, allTransitions, allLooks } from "../state/packs";
import { propAt } from "../engine/compositor";
import { syncWordsToBeats, setBeatSource, applyMotion, exportClipToAlight } from "./actions";
import { allMotions } from "../state/packs";
import type { MotionAnchor } from "../types";
import { transitionsOnCuts, cutAtBeats } from "../engine/beatsync";
import { EASES, keyEase } from "../engine/motion";
import { SHAPES, shapePoints } from "../engine/shapes";
import { MaskSection } from "./Masks";
import { Group as GroupIcon, Ungroup as UngroupIcon, RotateCcw, Shapes, SquareDashed, UserRound, UserSearch, Crosshair, Spline, Layers, Video, Box } from "lucide-react";
import { CAMERA_MOVES, findCameraMove, cameraKeyframes } from "../presets/camera";
import { SmoothSlowMo } from "./SlowMo";
import { CurveEditor, CurvePresets, SpeedTools, toCustom, isPresetCurve } from "./Speed";
import { AudioFxSection } from "./AudioFx";
import { EaseGraph } from "./EaseGraph";
import { openGraph } from "./GraphEditor";
import { OverlaySection } from "./Overlays";
import { startPicking, canTrack, clearTrack, addFollowingText, followTrack, useTracking } from "./Tracking";
import { cutoutSubject, canCutout, useCutout } from "./Cutout";
import { UpscaleSection } from "./Upscale";
import { DUCK_DEFAULT, roleOf } from "../engine/ducking";
import { openCharacters } from "./Characters";
import { ColorToolsSection } from "./ColorTools";
import { ColorMatchSection } from "./ColorMatch";
import { separateVoice, useSeparation } from "./Separate";
import type { MaskShape, ShapeKind } from "../types";

/** Tiny picture of an easing curve. */
export function EaseCurve({ id, w = 46, h = 30 }: { id: string; w?: number; h?: number }) {
  const f = keyEase(id); const pts: [number, number][] = [];
  for (let i = 0; i <= 32; i++) { const x = i / 32; pts.push([x, f(x)]); }
  const lo = Math.min(0, ...pts.map((q) => q[1])), hi = Math.max(1, ...pts.map((q) => q[1])); const pad = 3;
  const X = (x: number) => pad + x * (w - pad * 2), Y = (y: number) => h - pad - ((y - lo) / (hi - lo)) * (h - pad * 2);
  return (
    <svg width={w} height={h} className="ease-curve" viewBox={`0 0 ${w} ${h}`}>
      <line x1={X(0)} y1={Y(0)} x2={X(1)} y2={Y(0)} /><line x1={X(0)} y1={Y(1)} x2={X(1)} y2={Y(1)} />
      <path d={pts.map((q, i) => (i ? "L" : "M") + X(q[0]).toFixed(1) + " " + Y(q[1]).toFixed(1)).join(" ")} />
    </svg>
  );
}

const S = () => useStore.getState();
const liveClip = (id: string, fn: (c: Clip) => void) => S().live((p) => { const c = p.clips.find((x) => x.id === id); if (c) fn(c); });
const commitClip = (id: string, fn: (c: Clip) => void) => S().commit((p) => { const c = p.clips.find((x) => x.id === id); if (c) fn(c); });

export function Inspector() {
  const sel = useStore((s) => s.selection);
  const clip = useStore((s) => s.project.clips.find((c) => c.id === s.selection[0]));
  const advanced = useStore((s) => s.advanced);
  const Icon = !clip ? Settings2 : clip.kind === "camera" ? Video : clip.kind === "video" ? Film : clip.kind === "text" ? Type : clip.kind === "shape" ? Shapes : clip.kind === "overlay" ? Sun : clip.kind === "adjust" ? Layers : clip.kind === "group" ? GroupIcon : clip.kind === "audio" ? AudioLines : ImageIcon;
  const title = !clip ? "Project" : clip.kind === "camera" ? clip.label || "Camera" : clip.kind === "text" ? "Text" : clip.kind === "shape" ? clip.label || "Shape" : clip.kind === "overlay" ? clip.label || "Overlay" : clip.kind === "adjust" ? clip.label || "Adjustment layer" : clip.kind === "group" ? clip.label || "Group" : clip.label || "Clip";
  return (
    <div className="panel right">
      <div className="panel-head">
        <div className="panel-title"><Icon size={15} /><span>{title}</span>{sel.length > 1 && <span className="muted" style={{ fontWeight: 400 }}>+{sel.length - 1}</span>}</div>
        <div className="mode-switch"><Seg value={advanced ? 1 : 0} onChange={(v) => S().set({ advanced: !!v })} options={[{ v: 0, l: "Simple" }, { v: 1, l: "Advanced" }]} /></div>
      </div>
      <div className="panel-body" style={{ padding: 0 }}>
        {!clip && <ProjectInspector />}
        {clip && (clip.kind === "video" || clip.kind === "image") && <VisualInspector c={clip} adv={advanced} />}
        {clip && clip.kind === "text" && <TextInspector c={clip} adv={advanced} />}
        {clip && clip.kind === "shape" && <ShapeInspector c={clip} adv={advanced} />}
        {clip && clip.kind === "overlay" && clip.overlay && <OverlayInspector c={clip} adv={advanced} />}
        {clip && clip.kind === "adjust" && <AdjustLayerInspector c={clip} adv={advanced} />}
        {clip && clip.kind === "camera" && <CameraInspector c={clip} />}
        {clip && clip.kind === "group" && <GroupInspector c={clip} adv={advanced} />}
        {clip && clip.kind === "audio" && <AudioInspector c={clip} adv={advanced} />}
        {clip && (
          <div className="section"><button className="btn block danger" onClick={() => S().deleteSelection()}><Trash2 size={14} />Delete {sel.length > 1 ? `${sel.length} clips` : "clip"}</button></div>
        )}
      </div>
    </div>
  );
}

function CameraInspector({ c }: { c: Clip }) {
  const p = useStore((s) => s.project);
  const seen = p.clips.filter((x) => x.kind !== "audio" && x.kind !== "camera" && x.start < clipEnd(c) && clipEnd(x) > c.start);
  const n3d = seen.filter((x) => x.threeD).length;
  const [move, setMove] = useState("");
  return (
    <>
      <Section title="Camera move" icon={<Box size={14} />}>
        <p className="hint" style={{ marginTop: 0 }}>While it plays, this camera changes how the <b>3D layers</b> are seen. {n3d} of the {seen.length} clips under it {n3d === 1 ? "is" : "are"} 3D.</p>
        {n3d < seen.length && <button className="btn sm block" onClick={() => S().commit((P) => { for (const x of P.clips) if (seen.some((y) => y.id === x.id)) x.threeD = true; })}><Box size={13} />Make them all 3D</button>}
        <div className="row mt8"><label>Preset move</label>
          <select className="select" value={move} onChange={(e) => {
            const m = findCameraMove(e.target.value); setMove(""); if (!m) return;
            commitClip(c.id, (x) => { x.keyframes = cameraKeyframes(m, x.duration) as Clip["keyframes"]; x.transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }; x.label = `Camera · ${m.name}`; });
          }}>
            <option value="">Choose a move…</option>
            {CAMERA_MOVES.map((m) => <option key={m.id} value={m.id} title={m.hint}>{m.name}</option>)}
          </select></div>
        <p className="hint">Layers with <b>Depth Z</b> below 0 sit in front of the others and shift against them as the camera moves. Track order still decides what draws on top.</p>
        <Slider label="3D lighting" value={p.light3d ?? 0.6} min={0} max={1} step={0.01} fmt={(v) => (v ? `${Math.round(v * 100)}%` : "Off")} onLive={(v) => S().live((P) => { P.light3d = v; })} />
        <p className="hint">Cards turned away from the camera get darker, like real light. Applies to the whole project.</p>
      </Section>
      <TransformSection c={c} camera />
    </>
  );
}

function AdjustLayerInspector({ c, adv }: { c: Clip; adv: boolean }) {
  const below = useStore((s) => { const p = s.project; const i = p.tracks.findIndex((t) => t.id === c.trackId);
    return p.clips.filter((x) => x.id !== c.id && x.kind !== "audio" && x.start < clipEnd(c) && clipEnd(x) > c.start && p.tracks.findIndex((t) => t.id === x.trackId) > i).length; });
  const onText = useStore((s) => s.project.tracks.find((t) => t.id === c.trackId)?.kind === "text");
  return (
    <>
      <Section title="Adjustment layer" icon={<Layers size={14} />}>
        <p className="hint" style={{ marginTop: 0 }}>Changes everything below it{onText ? ", text included," : ""} while it's on the timeline: {below} clip{below === 1 ? "" : "s"} right now. Stretch it to cover more, or drag it to a lower track to leave clips out.</p>
        <Slider label="Strength" value={c.transform.opacity} min={0} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => liveClip(c.id, (x) => { x.transform.opacity = v; })} />
        <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.max(0.01, c.duration - c.fadeOut)} step={0.01} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.fadeIn = v; })} />
        <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.max(0.01, c.duration - c.fadeIn)} step={0.01} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.fadeOut = v; })} />
      </Section>
      <LookSection c={c} adv={adv} />
      <AdjustSection c={c} />
      <ColorToolsSection c={c} />
      <EffectsSection c={c} adv={adv} />
      <MotionSection c={c} adv={adv} />
      <MaskSection c={c} adv={adv} />
      {adv && <TransformSection c={c} />}
      {adv && <TransitionSection c={c} adv={adv} />}
    </>
  );
}

/** A group: its layers drawn together as one picture that moves, animates and takes effects as one. */
function GroupInspector({ c, adv }: { c: Clip; adv: boolean }) {
  const clips = useStore((s) => s.project.clips);
  const members = useMemo(() => groupMembers({ clips }, c.id), [clips, c.id]);
  const kinds = members.reduce<Record<string, number>>((o, m) => { const k = m.kind === "text" ? "text" : m.kind === "shape" ? "shape" : m.kind === "adjust" ? "adjustment" : m.kind === "overlay" ? "overlay" : "clip"; o[k] = (o[k] || 0) + 1; return o; }, {});
  const what = Object.entries(kinds).map(([k, n]) => `${n} ${k}${n === 1 ? "" : "s"}`).join(", ") || "nothing yet";
  return (
    <>
      <Section title="Group" icon={<GroupIcon size={14} />}>
        <div className="row"><label>Name</label><input className="input" value={c.label || ""} placeholder="Group" onKeyDown={(e) => e.stopPropagation()}
          onChange={(e) => liveClip(c.id, (x) => { x.label = e.target.value; })} onBlur={() => S().endGesture?.()} /></div>
        <p className="hint" style={{ marginTop: 0 }}>Inside: {what}. They're drawn together, then moved, animated and given effects as one layer, like a precomp in After Effects. Edit them on their own tracks; moving the group moves them too.</p>
        <div className="flex">
          <button className="btn sm" disabled={!members.length} onClick={() => S().select(members.map((m) => m.id))}>Select layers inside</button>
          <button className="btn sm ghost" title="⇧⌘G" onClick={() => ungroup(c.id)}><UngroupIcon size={13} />Ungroup</button>
        </div>
        <Slider label="Opacity" value={c.transform.opacity} min={0} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => liveClip(c.id, (x) => { x.transform.opacity = v; })} />
        <div className="row"><label>Blend</label><select className="select" value={c.blend} onChange={(e) => commitClip(c.id, (x) => { x.blend = e.target.value as Clip["blend"]; })}>
          {(["normal", "screen", "add", "multiply"] as const).map((b) => <option key={b} value={b}>{b[0].toUpperCase() + b.slice(1)}</option>)}</select></div>
      </Section>
      <TransformSection c={c} />
      <EffectsSection c={c} adv={adv} />
      <MotionSection c={c} adv={adv} />
      <LookSection c={c} adv={adv} />
      <MaskSection c={c} adv={adv} />
      {adv && <TransitionSection c={c} adv={adv} />}
    </>
  );
}

function OverlayInspector({ c, adv }: { c: Clip; adv: boolean }) {
  return (
    <>
      <OverlaySection c={c} />
      <TransformSection c={c} />
      <TransitionSection c={c} adv={adv} />
      <MotionSection c={c} adv={adv} />
      <EffectsSection c={c} adv={adv} />
      <MaskSection c={c} adv={adv} />
      {adv && <AdjustSection c={c} />}
    </>
  );
}

// ------------------------------------------------------------------ visual clips
function VisualInspector({ c, adv }: { c: Clip; adv: boolean }) {
  const media = useStore((s) => s.project.media.find((m) => m.id === c.mediaId));
  return (
    <>
      {c.kind === "video" && <SpeedSection c={c} adv={adv} />}
      <TransitionSection c={c} adv={adv} />
      <LookSection c={c} adv={adv} />
      <ColorMatchSection c={c} />
      <MotionSection c={c} adv={adv} />
      <EffectsSection c={c} adv={adv} />
      <MaskSection c={c} adv={adv} />
      <TrackSection c={c} />
      {c.kind === "video" && <UpscaleSection c={c} />}
      {c.kind === "video" && <StabilizeSection c={c} />}
      {c.kind === "video" && <CutoutSection c={c} />}
      {c.kind === "video" && media?.hasAudio && (
        <Section title="Clip audio" icon={<Volume2 size={14} />} defaultOpen={adv}>
          <div className="row"><label>Mute</label><Toggle on={c.muted} onChange={(v) => commitClip(c.id, (x) => { x.muted = v; })} /></div>
          {!c.muted && <Slider label="Volume" value={c.volume} min={0} max={2} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => liveClip(c.id, (x) => { x.volume = v; })} />}
          {(c.ramp !== "none" || c.freeze !== undefined) && <p className="hint">Audio is muted on speed-ramped and frozen clips.</p>}
          <DuckRole c={c} />
        </Section>
      )}
      {c.kind === "video" && media?.hasAudio && !c.muted && c.ramp === "none" && c.freeze === undefined && <AudioFxSection c={c} />}
      <Section title="Framing" icon={<Crop size={14} />} defaultOpen={adv}>
        <div className="row"><label>Fit</label><Seg full value={c.fit} onChange={(v) => commitClip(c.id, (x) => { x.fit = v; })} options={[{ v: "fill", l: "Fill frame" }, { v: "fit", l: "Fit whole" }]} /></div>
        {c.fit === "fill" && <>
          <Slider label="Focus X" value={c.focusX} min={0} max={1} onLive={(v) => liveClip(c.id, (x) => { x.focusX = v; })} title="Which part of the shot stays in frame" />
          <Slider label="Focus Y" value={c.focusY} min={0} max={1} onLive={(v) => liveClip(c.id, (x) => { x.focusY = v; })} />
        </>}
        <p className="hint">Tip: drag on the preview to move the shot.</p>
      </Section>
      {adv && <TransformSection c={c} />}
      {adv && <AdjustSection c={c} />}
      {adv && <ColorToolsSection c={c} />}
      {adv && (
        <Section title="Blend & fades" icon={<SlidersHorizontal size={14} />}>
          <div className="row"><label>Blend</label><select className="select" value={c.blend} onChange={(e) => commitClip(c.id, (x) => { x.blend = e.target.value as any; })}>
            <option value="normal">Normal</option><option value="screen">Screen (overlays, light leaks)</option><option value="add">Add</option><option value="multiply">Multiply</option></select></div>
          <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.max(0.01, c.duration - c.fadeOut)} step={0.01} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.fadeIn = v; })} />
          <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.max(0.01, c.duration - c.fadeIn)} step={0.01} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.fadeOut = v; })} />
          <Slider label="Duration" value={c.duration} min={0.1} max={Math.max(c.duration * 2, 10)} step={0.01} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.duration = v; })} />
        </Section>
      )}
    </>
  );
}

function SpeedSection({ c, adv }: { c: Clip; adv: boolean }) {
  const setSpeed = (v: number, live = false) => (live ? liveClip : commitClip)(c.id, (x) => {
    const span = x.duration * x.speed; x.speed = v; x.duration = Math.max(0.05, span / v); // keep the same footage, change how long it plays
  });
  return (
    <Section title="Speed" icon={<Gauge size={14} />}>
      <div className="pills">{[0.25, 0.5, 1, 1.5, 2, 3].map((v) => <button key={v} className={"pill" + (Math.abs(c.speed - v) < 1e-3 ? " on" : "")} onClick={() => setSpeed(v)}>{v}×</button>)}</div>
      {adv && <Slider label="Speed" value={c.speed} min={0.1} max={8} step={0.01} fmt={(v) => `${v.toFixed(2)}×`} onLive={(v) => setSpeed(v, true)} />}
      {c.freeze === undefined && <>
        <div className="h" style={{ marginTop: 14 }}>Speed curve</div>
        <div className="grid3">
          <div className={"ramp-card" + (c.ramp === "none" ? " on" : "")} title="Same speed all the way" onClick={() => commitClip(c.id, (x) => { x.ramp = "none"; delete x.curve; })}><RampCurve id="none" /><div className="n">Constant</div></div>
          <CurvePresets c={c} />
          <div className={"ramp-card" + (c.ramp === "custom" && !isPresetCurve(c) ? " on" : "")} title="Draw your own speed curve" onClick={() => toCustom(c)}><RampCurve id="custom" /><div className="n">Custom</div></div>
        </div>
        {(adv || (c.ramp !== "none" && c.ramp !== "custom")) && <>
          <div className="h" style={{ marginTop: 12 }}>Classic ramps</div>
          <div className="grid3">
            {RAMPS.filter((r) => r.id !== "none" && r.id !== "custom").map((r) => (
              <div key={r.id} className={"ramp-card" + (c.ramp === r.id ? " on" : "")} title={r.hint} onClick={() => commitClip(c.id, (x) => { x.ramp = r.id; })}>
                <RampCurve id={r.id} /><div className="n">{r.name}</div>
              </div>
            ))}
          </div>
        </>}
        {c.ramp === "custom" && <CurveEditor c={c} />}
      </>}
      <SpeedTools c={c} />
      {c.freeze === undefined && <SmoothSlowMo c={c} />}
    </Section>
  );
}
function RampCurve({ id }: { id: RampId }) {
  const f: Record<RampId, (u: number) => number> = {
    none: () => 0.5, velocity: (u) => (u < 0.5 ? 0.2 : u < 0.78 ? 0.2 + 0.75 * ((u - 0.5) / 0.28) : 0.95), rampDown: (u) => (u > 0.5 ? 0.2 : u > 0.22 ? 0.2 + 0.75 * ((0.5 - u) / 0.28) : 0.95),
    smooth: (u) => 0.15 + 0.8 * Math.pow(Math.abs(u - 0.5) * 2, 2), bullet: (u) => 0.9 - 0.8 * Math.exp(-Math.pow((u - 0.5) / 0.16, 2)), freezeEnd: (u) => (u < 0.7 ? 0.5 : u < 0.78 ? 0.5 - 0.48 * ((u - 0.7) / 0.08) : 0.02),
    custom: (u) => 0.5 + 0.3 * Math.sin(u * Math.PI * 2.5),
  };
  const pts = Array.from({ length: 30 }, (_, i) => { const u = i / 29; return `${(u * 100).toFixed(1)},${(26 - f[id](u) * 24).toFixed(1)}`; }).join(" ");
  return <svg viewBox="0 0 100 28" preserveAspectRatio="none"><polyline points={pts} fill="none" stroke="#ffb547" strokeWidth="2.2" vectorEffect="non-scaling-stroke" /></svg>;
}

function TransitionSection({ c, adv }: { c: Clip; adv: boolean }) {
  const packs = usePacks((s) => s.packs);
  const list = allTransitions(packs);
  const prev = useStore((s) => s.project.clips.find((x) => x.trackId === c.trackId && x !== c && Math.abs(clipEnd(x) - c.start) < 0.02));
  const cur = c.transitionIn;
  const cats = ["Hype", "Smooth", "Motion", "3D", "Stylized"];
  return (
    <Section title="Transition in" icon={<Shuffle size={14} />}>
      <div className="row">
        <select className="select" value={cur?.type || "cut"} onChange={(e) => {
          const t = list.find((x) => x.id === e.target.value)!;
          commitClip(c.id, (x) => { x.transitionIn = t.id === "cut" ? null : { type: t.id, duration: Math.min(t.duration, x.duration * 0.9), params: {} }; });
        }}>
          {cats.map((cat) => <optgroup key={cat} label={cat}>{list.filter((t) => t.category === cat).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>)}
        </select>
      </div>
      {cur && cur.type !== "cut" && <Slider label="Length" value={cur.duration} min={0.06} max={Math.max(0.1, Math.min(2, c.duration))} step={0.01} suffix="s" onLive={(v) => liveClip(c.id, (x) => { if (x.transitionIn) x.transitionIn.duration = v; })} />}
      {!prev && cur && <p className="hint">No clip right before this one, so it transitions from {c.trackId ? "the layer below / black" : "black"}.</p>}
      <div className="flex mt8">
        <button className="btn sm" onClick={() => cur && transitionsOnCuts(cur.type)} disabled={!cur}>Use on all cuts</button>
        {adv && <button className="btn sm" onClick={() => transitionsOnCuts("random:Hype")}>Random hype on all</button>}
      </div>
    </Section>
  );
}

function LookSection({ c, adv }: { c: Clip; adv: boolean }) {
  const packs = usePacks((s) => s.packs);
  const looks = allLooks(packs);
  return (
    <Section title="Look" icon={<Palette size={14} />}>
      <div className="row">
        <select className="select" value={c.look?.id || "none"} onChange={(e) => commitClip(c.id, (x) => { x.look = e.target.value === "none" ? null : { id: e.target.value, amount: 1 }; })}>
          {looks.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </div>
      {c.look && <Slider label="Strength" value={c.look.amount} min={0} max={1.5} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => liveClip(c.id, (x) => { if (x.look) x.look.amount = v; })} />}
      {!adv && <p className="hint">More looks in the <b>Looks</b> tab. Nothing selected = grade the whole video.</p>}
    </Section>
  );
}

const ANCHOR_OPTS: { v: MotionAnchor; l: string; title: string }[] = [
  { v: "in", l: "Start", title: "Plays as the clip starts" }, { v: "out", l: "End", title: "Plays as the clip ends" },
  { v: "fit", l: "Whole", title: "Stretches across the whole clip" }, { v: "loop", l: "Loop", title: "Repeats for the whole clip" },
];
function MotionSection({ c, adv }: { c: Clip; adv: boolean }) {
  const [adding, setAdding] = useState(false);
  const packs = usePacks((s) => s.packs);
  const list = c.motions || [];
  const hasMove = list.length > 0 || Object.values(c.keyframes || {}).some((k) => k && k.length > 1) || c.effects.some((e) => ["shake", "punch", "pushIn", "pullOut", "pan"].includes(e.type));
  const upd = (uid: string, fn: (m: NonNullable<Clip["motions"]>[0]) => void, live = false) => (live ? liveClip : commitClip)(c.id, (x) => { const m = x.motions?.find((y) => y.uid === uid); if (m) fn(m); });
  return (
    <Section title="Animations" icon={<Move size={14} />} defaultOpen={list.length > 0} right={<button className="icon-btn sm" title="Add animation" onClick={() => setAdding(!adding)}><Plus size={14} /></button>}>
      {adding && (
        <div className="pills" style={{ marginBottom: 10 }}>
          {allMotions(packs).map((m) => <button key={m.id} className="pill" onClick={() => { applyMotion([c.id], m); setAdding(false); }}>{m.name}</button>)}
        </div>
      )}
      {!list.length && !adding && <p className="hint" style={{ margin: 0 }}>No animations. Click + or pick one in the <b>Animate</b> tab — Alight Motion presets you import show up there too.</p>}
      {list.map((m) => (
        <div key={m.uid} className={"fx-item anim-item" + (m.enabled ? "" : " off")}>
          <div className="top">
            <span className="nm">{m.name}{m.source === "alight" && <span className="badge am-badge">AM</span>}</span>
            <button className="icon-btn sm" title={m.enabled ? "Turn off" : "Turn on"} onClick={() => upd(m.uid, (x) => { x.enabled = !x.enabled; })}><Power size={13} color={m.enabled ? "var(--ok)" : undefined} /></button>
            <button className="icon-btn sm" title="Remove" onClick={() => commitClip(c.id, (x) => { x.motions = (x.motions || []).filter((y) => y.uid !== m.uid); })}><X size={13} /></button>
          </div>
          <div className="body">
            <div className="row"><label>Plays</label><Seg value={m.anchor} options={ANCHOR_OPTS} onChange={(v) => upd(m.uid, (x) => { x.anchor = v; })} /></div>
            <Slider label="Strength" value={m.strength} min={0} max={2} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => upd(m.uid, (x) => { x.strength = v; }, true)} />
            {(adv || m.anchor !== "fit") && <Slider label="Speed" value={m.speed} min={0.25} max={4} step={0.01} fmt={(v) => `${v.toFixed(2)}×`} title="Faster or slower than designed" onLive={(v) => upd(m.uid, (x) => { x.speed = v; }, true)} />}
            {adv && <p className="hint" style={{ margin: "2px 0 0" }}>{m.duration.toFixed(2)}s curve · {Object.keys(m.tracks).join(", ")}</p>}
          </div>
        </div>
      ))}
      {hasMove && <button className="btn sm block mt8" onClick={() => exportClipToAlight(c.id)} title="Save this clip's movement as an .xml preset Alight Motion can open"><Upload size={13} />Export movement for Alight Motion</button>}
    </Section>
  );
}

function EffectsSection({ c, adv }: { c: Clip; adv: boolean }) {
  const [adding, setAdding] = useState(false);
  return (
    <Section title="Effects" icon={<Sparkles size={14} />} right={<>
      {c.effects.some((e) => e.keys) && <button className="icon-btn sm" title="See the animated effect settings as curves" onClick={openGraph}><Spline size={14} /></button>}
      <button className="icon-btn sm" title="Add effect" onClick={() => setAdding(!adding)}><Plus size={14} /></button></>}>
      {adding && (
        <div className="pills" style={{ marginBottom: 10 }}>
          {EFFECTS.map((e) => <button key={e.type} className="pill" onClick={() => { S().addEffect(c.id, e.type); setAdding(false); }}>{e.name}</button>)}
        </div>
      )}
      {c.effects.length === 0 && !adding && <p className="hint" style={{ margin: 0 }}>No effects yet. Click + or drag one from the <b>Effects</b> tab.</p>}
      {c.effects.map((e) => {
        const def = effectDef(e.type); if (!def) return null;
        const params = def.params.filter((p) => adv || p.simple);
        return (
          <div key={e.uid} className={"fx-item" + (e.enabled ? "" : " off")}>
            <div className="top">
              <span className="nm">{def.name}</span>
              <button className="icon-btn sm" title={e.enabled ? "Turn off" : "Turn on"} onClick={() => S().updateEffect(c.id, e.uid, { enabled: !e.enabled })}><Power size={13} color={e.enabled ? "var(--ok)" : undefined} /></button>
              <button className="icon-btn sm" title="Remove" onClick={() => S().removeEffect(c.id, e.uid)}><X size={13} /></button>
            </div>
            <div className="body">
              {params.map((p) => p.color
                ? <div className="row" key={p.key}><label>{p.label}</label><Color value={"#" + (Math.round(e.params[p.key] ?? p.def) >>> 0).toString(16).padStart(6, "0").slice(-6)}
                    onChange={(v) => liveClip(c.id, (x) => { const ee = x.effects.find((y) => y.uid === e.uid); if (ee) ee.params[p.key] = parseInt(v.slice(1), 16); })} /></div>
                : p.options
                ? <div className="row" key={p.key}><label>{p.label}</label><select className="select" value={Math.round(e.params[p.key] ?? p.def)} onChange={(ev) => S().updateEffect(c.id, e.uid, { params: { [p.key]: +ev.target.value } })}>
                    {p.options.map((o, i) => <option key={o} value={i}>{o}</option>)}</select></div>
                : p.toggle
                ? <div className="row" key={p.key}><label>{p.label}</label><Toggle on={!!e.params[p.key]} onChange={(v) => S().updateEffect(c.id, e.uid, { params: { [p.key]: v ? 1 : 0 } })} /></div>
                : (p.key === "beatEvery" && !e.params.everyBeat && e.type !== "beatPulse") ? null
                : <FxSlider key={p.key} c={c} e={e} p={p} />)}
            </div>
          </div>
        );
      })}
    </Section>
  );
}

/** An effect setting's slider, with a keyframe diamond so it can change over time (like Alight / After Effects). */
function FxSlider({ c, e, p }: { c: Clip; e: EffectInst; p: { key: string; label: string; min: number; max: number; step: number; def: number } }) {
  const playhead = useStore((s) => s.playhead); const fps = useStore((s) => s.project.fps);
  const local = Math.max(0, Math.min(c.duration, playhead - c.start)); const inClip = playhead >= c.start && playhead <= clipEnd(c);
  const id = fxId(e, p.key); const kf = e.keys?.[p.key];
  const onKey = !!kf?.find((f) => Math.abs(f.t - local) < 0.5 / fps);
  const toggle = () => commitClip(c.id, (x) => {
    const list = keysFor(x, id); if (!list) return;
    const i = list.findIndex((f) => Math.abs(f.t - local) < 0.5 / fps);
    if (i >= 0) { const last = list[i].v; list.splice(i, 1); tidyKeys(x, id, last); }
    else { list.push({ t: local, v: valueAt(x, id, local, p.def) }); list.sort((a, b) => a.t - b.t); }
  });
  return <Slider label={p.label} value={valueAt(c, id, local, p.def)} min={p.min} max={p.max} step={p.step}
    onLive={(v) => liveClip(c.id, (x) => setValue(x, id, local, v, 0.5 / fps))}
    extra={<button className={"kf" + (onKey ? " on" : "") + (kf?.length ? " has" : "")} disabled={!inClip}
      title={inClip ? (kf?.length ? `${kf.length} keyframes. Add / remove one at the playhead` : "Animate this setting: add a keyframe at the playhead") : "Move the playhead over this clip to keyframe"}
      onClick={toggle}><Diamond size={12} fill={onKey ? "currentColor" : "none"} /></button>} />;
}

const mbFmt = (v: number) => (v <= 0.01 ? "Off" : Math.abs(v - 1) < 0.05 ? "Film (180°)" : `${Math.round(v * 180)}°`);
/** Motion blur for one clip: follows the project's setting until changed. */
function MotionBlurRow({ c }: { c: Clip }) {
  const def = useStore((s) => s.project.mblur ?? 1);
  return <>
    <Slider label="Motion blur" title="How much this clip smears when it moves, zooms or turns (180° is like a film camera)" value={c.mblur ?? def} min={0} max={3} step={0.05} fmt={mbFmt}
      onLive={(v) => liveClip(c.id, (x) => { x.mblur = v; })}
      extra={c.mblur !== undefined ? <button className="icon-btn sm" title="Use the project's motion blur" onClick={() => commitClip(c.id, (x) => { delete x.mblur; })}><RotateCcw size={12} /></button> : undefined} />
  </>;
}

type TFDef = { key: keyof Transform; label: string; min: number; max: number; step: number; fmt?: (v: number) => string; hint?: string };
const deg = (v: number) => `${v.toFixed(1)}°`;
/** Extra rows for a 3D layer. */
const TF3D: TFDef[] = [
  { key: "rotX", label: "Tilt X", min: -180, max: 180, step: 0.5, fmt: deg, hint: "Tips the top edge away (+) or toward you (−)" },
  { key: "rotY", label: "Turn Y", min: -180, max: 180, step: 0.5, fmt: deg, hint: "Turns the right edge away (+) or toward you (−)" },
  { key: "z", label: "Depth Z", min: -0.9, max: 3, step: 0.005, fmt: (v) => v.toFixed(2), hint: "Distance from the camera: + is further away (smaller), − is closer (bigger)" },
];
/** A camera's controls. */
const TFCAM: TFDef[] = [
  { key: "rotY", label: "Orbit", min: -180, max: 180, step: 0.5, fmt: deg, hint: "Circles the camera around the scene" },
  { key: "rotX", label: "Tilt", min: -89, max: 89, step: 0.5, fmt: deg, hint: "Looks down on (+) or up at (−) the scene" },
  { key: "rotation", label: "Roll", min: -180, max: 180, step: 0.5, fmt: deg, hint: "Tilts the horizon" },
  { key: "z", label: "Dolly", min: -3, max: 0.95, step: 0.005, fmt: (v) => v.toFixed(2), hint: "Moves the camera in (+) or back (−)" },
  { key: "x", label: "Pan X", min: -1, max: 1, step: 0.001 }, { key: "y", label: "Pan Y", min: -1, max: 1, step: 0.001 },
  { key: "scale", label: "Zoom", min: 0.3, max: 4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%`, hint: "Lens zoom (above 100% hides the frame edges when it turns)" },
];
const TF: TFDef[] = [
  { key: "x", label: "Position X", min: -1, max: 1, step: 0.001 }, { key: "y", label: "Position Y", min: -1, max: 1, step: 0.001 },
  { key: "scale", label: "Scale", min: 0.1, max: 4, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` }, { key: "rotation", label: "Rotation", min: -180, max: 180, step: 0.5, fmt: (v) => `${v.toFixed(1)}°` },
  { key: "opacity", label: "Opacity", min: 0, max: 1, step: 0.01, fmt: (v) => `${Math.round(v * 100)}%` },
];
function TransformSection({ c, camera }: { c: Clip; camera?: boolean }) {
  const project = useStore((s) => s.project);
  const playhead = useStore((s) => s.playhead); const fps = useStore((s) => s.project.fps);
  const local = Math.max(0, Math.min(c.duration, playhead - c.start)); const inClip = playhead >= c.start && playhead <= clipEnd(c);
  const hasKfAt = (k: keyof Transform) => (c.keyframes[k] || []).find((f) => Math.abs(f.t - local) < 0.5 / fps);
  const setVal = (k: keyof Transform, v: number) => liveClip(c.id, (x) => {
    const kf = x.keyframes[k];
    if (kf && kf.length) { const f = kf.find((f) => Math.abs(f.t - local) < 0.5 / fps); if (f) f.v = v; else { kf.push({ t: local, v }); kf.sort((a, b) => a.t - b.t); } }
    else x.transform[k] = v;
  });
  const toggleKf = (k: keyof Transform) => commitClip(c.id, (x) => {
    const kf = (x.keyframes[k] ||= []); const i = kf.findIndex((f) => Math.abs(f.t - local) < 0.5 / fps);
    if (i >= 0) kf.splice(i, 1); else { kf.push({ t: local, v: propAt(x, k, local) }); kf.sort((a, b) => a.t - b.t); }
    if (!kf.length) delete x.keyframes[k];
  });
  // the move the playhead is inside: for each property, the keyframe that starts the segment under the playhead
  const segs = (Object.keys(c.keyframes) as (keyof Transform)[]).map((k) => {
    const kf = c.keyframes[k] || []; const i = kf.findIndex((f, j) => j < kf.length - 1 && local >= f.t - 0.5 / fps && local < kf[j + 1].t - 0.5 / fps);
    return i >= 0 ? { k, i, e: kf[i].e || "smooth" } : null;
  }).filter(Boolean) as { k: keyof Transform; i: number; e: string }[];
  const hasMoves = Object.values(c.keyframes).some((k) => k && k.length > 1);
  const curEase = segs[0]?.e ?? "smooth";
  const [graph, setGraph] = useState(true);
  const setEase = (id: string, all: boolean, live = false) => (live ? liveClip : commitClip)(c.id, (x) => {
    for (const k of Object.keys(x.keyframes) as (keyof Transform)[]) {
      const kf = x.keyframes[k]; if (!kf) continue;
      kf.forEach((f, j) => { if (all || segs.some((sg) => sg.k === k && sg.i === j)) { if (id === "smooth") delete f.e; else f.e = id; } });
    }
  });
  return (
    <Section title={camera ? "Camera & keyframes" : "Transform & keyframes"} icon={camera ? <Video size={14} /> : <Move size={14} />}>
      {(camera ? TFCAM : [...TF, ...(c.threeD ? TF3D : [])]).map((t) => (
        <div key={t.key} title={t.hint}>
        <Slider label={t.label} value={propAt(c, t.key, local)} min={t.min} max={t.max} step={t.step} fmt={t.fmt} onLive={(v) => setVal(t.key, v)}
          extra={<button className={"kf" + (hasKfAt(t.key) ? " on" : "")} disabled={!inClip} title={inClip ? "Add / remove keyframe at playhead" : "Move the playhead over this clip to keyframe"} onClick={() => toggleKf(t.key)}><Diamond size={12} fill={hasKfAt(t.key) ? "currentColor" : "none"} /></button>} />
        </div>
      ))}
      {!camera && (
        <div className="row"><label title="Lets the clip tilt, turn and move in depth; a camera layer then sees it in perspective">3D layer</label>
          <Toggle on={!!c.threeD} onChange={(v) => commitClip(c.id, (x) => { x.threeD = v || undefined; })} />
          {c.threeD && !project.clips.some((x) => x.kind === "camera") && <span className="hint" style={{ marginLeft: 8 }}>Add a camera in Animate → 3D camera</span>}</div>
      )}
      {!camera && (
        <div className="row"><label title="Moves, turns and scales with another clip (its transform becomes relative to that clip)">Parent</label>
          <select className="select" value={c.parent || ""} onChange={(e) => commitClip(c.id, (x) => { x.parent = e.target.value || undefined; })}>
            <option value="">None</option>
            {project.clips.filter((x) => x.id !== c.id && x.kind !== "audio" && x.kind !== "camera" && x.parent !== c.id).map((x) => (
              <option key={x.id} value={x.id}>{(x.kind === "text" ? x.text?.content.replace(/\n/g, " ") : x.label || project.media.find((m) => m.id === x.mediaId)?.name || x.kind)?.slice(0, 34)} · {x.start.toFixed(1)}s</option>
            ))}
          </select></div>
      )}
      {hasMoves && (
        <div className="ease-row">
          <label title="How the move between two keyframes speeds up and slows down">Easing</label>
          <select className="select" value={curEase} disabled={!segs.length} title={EASES.find((e) => e.id === curEase)?.hint}
            onChange={(e) => setEase(e.target.value, false)}>
            {!EASES.some((e) => e.id === curEase) && <option value={curEase}>Custom curve</option>}
            {EASES.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}</select>
          <button className={"btn sm ghost" + (graph ? " on" : "")} disabled={!segs.length} title="Shape the easing in a graph" onClick={() => setGraph(!graph)}><Spline size={13} /></button>
          <button className="btn sm ghost" title="Use this easing for every keyframe on this clip" onClick={() => setEase(curEase, true)}>All</button>
        </div>
      )}
      {hasMoves && graph && segs.length > 0 && (
        <EaseGraph value={curEase} onChange={(id, live) => setEase(id, false, live)}
          label={`Move ${segs[0].i + 1} → ${segs[0].i + 2} · ${[...new Set(segs.map((sg) => ([...(camera ? TFCAM : TF), ...TF3D].find((t) => t.key === sg.k)?.label ?? String(sg.k)).replace("Position ", ""))).values()].join(", ")}`} />
      )}
      {hasMoves && !segs.length && <p className="hint" style={{ marginTop: 2 }}>Put the playhead between two keyframes to choose how that move eases.</p>}
      {!camera && <MotionBlurRow c={c} />}
      <div className="flex mt8">
        <button className="btn sm" onClick={() => commitClip(c.id, (x) => { x.transform = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 }; x.keyframes = {}; })}>Reset</button>
        <span className="hint">{Object.values(c.keyframes).reduce((n, k) => n + (k?.length || 0), 0)} keyframes</span>
        <button className="btn sm" title="See and edit the keyframes as curves" onClick={openGraph}><Spline size={13} />Graph</button>
      </div>
    </Section>
  );
}

const ADJ: { key: keyof Adjust; label: string; min: number; max: number }[] = [
  { key: "exposure", label: "Exposure", min: -1, max: 1 }, { key: "contrast", label: "Contrast", min: -1, max: 1 }, { key: "saturation", label: "Saturation", min: -1, max: 1 },
  { key: "temperature", label: "Temperature", min: -1, max: 1 }, { key: "tint", label: "Tint", min: -1, max: 1 }, { key: "fade", label: "Fade", min: 0, max: 1 },
  { key: "vignette", label: "Vignette", min: 0, max: 1 }, { key: "grain", label: "Grain", min: 0, max: 1 }, { key: "bloom", label: "Bloom", min: 0, max: 1.5 },
  { key: "soften", label: "Soften", min: 0, max: 1 }, { key: "sharpen", label: "Sharpen", min: 0, max: 1 }, { key: "mono", label: "Monochrome", min: 0, max: 1 },
];
function AdjustSection({ c, project }: { c?: Clip; project?: boolean }) {
  const p = useStore((s) => s.project);
  const adj = (c ? c.adjust : p.adjust) || {};
  const set = (k: keyof Adjust, v: number) => S().live((P) => { const tgt = c ? P.clips.find((x) => x.id === c.id)!.adjust : P.adjust; (tgt as any)[k] = v; });
  return (
    <Section title="Color adjust" icon={<SlidersHorizontal size={14} />} defaultOpen={!project}
      right={<button className="btn sm ghost" onClick={() => S().commit((P) => { if (c) P.clips.find((x) => x.id === c.id)!.adjust = {}; else P.adjust = {}; })}>Reset</button>}>
      {ADJ.map((a) => <Slider key={a.key} label={a.label} value={(adj[a.key] as number) ?? (IDENTITY[a.key] as number)} min={a.min} max={a.max} onLive={(v) => set(a.key, v)} />)}
      <p className="hint">These stack on top of the Look.</p>
    </Section>
  );
}

// ------------------------------------------------------------------ shapes & masks
/** Small outline icon of a shape. */
export function ShapeIcon({ type, size = 26 }: { type: ShapeKind | MaskShape; size?: number }) {
  if (type === "text") return <svg width={size} height={size} viewBox="-12 -12 24 24"><text x="0" y="5" textAnchor="middle" fontSize="13" fontWeight="900" fill="currentColor">Aa</text></svg>;
  if (type === "path") return <svg width={size} height={size} viewBox="-12 -12 24 24"><path d="M-8 -3 C-6 -10 4 -10 7 -5 C10 0 6 9 -1 8 C-7 7 -10 3 -8 -3Z" fill="currentColor" fillOpacity={0.85} /><circle cx="-8" cy="-3" r="1.8" fill="#fff" /><circle cx="7" cy="-5" r="1.8" fill="#fff" /></svg>;
  if (type === "split") return <svg width={size} height={size} viewBox="-12 -12 24 24"><rect x="-9" y="-9" width="18" height="18" rx="2" fill="none" stroke="currentColor" strokeWidth="1.5" /><rect x="0" y="-9" width="9" height="18" fill="currentColor" fillOpacity={0.85} /></svg>;
  const { pts, closed } = shapePoints(type, 9, type === "line" ? 0.01 : type === "arrow" ? 4.5 : type === "rect" ? 6.5 : 9, type === "rect" ? 0.15 : 0);
  return <svg width={size} height={size} viewBox="-12 -12 24 24"><path d={pts.map((q, i) => (i ? "L" : "M") + q[0].toFixed(2) + " " + q[1].toFixed(2)).join(" ") + (closed ? "Z" : "")}
    fill={type === "ring" || type === "line" ? "none" : "currentColor"} fillOpacity={0.85} stroke="currentColor" strokeWidth={type === "ring" || type === "line" ? 2 : 0} strokeLinejoin="round" /></svg>;
}

function ShapeInspector({ c, adv }: { c: Clip; adv: boolean }) {
  const s = c.shape!;
  const live = (fn: (x: NonNullable<Clip["shape"]>) => void) => liveClip(c.id, (x) => { if (x.shape) fn(x.shape); });
  const commit = (fn: (x: NonNullable<Clip["shape"]>) => void) => commitClip(c.id, (x) => { if (x.shape) fn(x.shape); });
  const outlineOnly = s.type === "ring" || s.type === "line";
  return (
    <>
      <Section title="Shape" icon={<Shapes size={14} />}>
        <div className="shape-pick">{SHAPES.map((o) => (
          <button key={o.id} className={s.type === o.id ? "on" : ""} title={o.name} onClick={() => commitClip(c.id, (x) => { if (x.shape) { x.shape.type = o.id; if ((o.id === "ring" || o.id === "line") && !x.shape.stroke) x.shape.stroke = 6; } x.label = o.name; })}><ShapeIcon type={o.id} size={22} /></button>
        ))}</div>
        {!outlineOnly && <div className="row"><label>Fill</label><Toggle on={s.fill} onChange={(v) => commit((x) => { x.fill = v; if (!v && !x.stroke) x.stroke = 6; })} />{s.fill && <Color value={s.color} onChange={(v) => live((x) => { x.color = v; })} />}</div>}
        {outlineOnly && <div className="row"><label>Color</label><Color value={s.strokeColor} onChange={(v) => live((x) => { x.strokeColor = v; })} /></div>}
        {s.fill && !outlineOnly && <div className="row"><label>Gradient</label><Toggle on={!!s.gradient} onChange={(v) => commit((x) => { x.gradient = v; if (v && !x.gradColor) x.gradColor = "#5b8cff"; })} />{s.gradient && <Color value={s.gradColor || s.color} onChange={(v) => live((x) => { x.gradColor = v; })} />}</div>}
        {s.gradient && s.fill && !outlineOnly && <Slider label="Angle" value={s.gradAngle ?? 0} min={-180} max={180} step={1} fmt={(v) => `${Math.round(v)}°`} onLive={(v) => live((x) => { x.gradAngle = v; })} />}
        <Slider label={outlineOnly ? "Thickness" : "Outline"} value={s.stroke} min={0} max={40} step={0.5} onLive={(v) => live((x) => { x.stroke = v; })} extra={!outlineOnly ? <Color value={s.strokeColor} onChange={(v) => live((x) => { x.strokeColor = v; })} /> : undefined} />
        <Slider label="Width" value={s.w} min={0.02} max={2} step={0.005} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => live((x) => { x.w = v; })} />
        {s.type !== "line" && <Slider label="Height" value={s.h} min={0.02} max={2} step={0.005} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => live((x) => { x.h = v; })} />}
        <Slider label="Rotation" value={s.rotation} min={-180} max={180} step={0.5} fmt={(v) => `${v.toFixed(0)}°`} onLive={(v) => live((x) => { x.rotation = v; })} />
        {s.type === "rect" && <Slider label="Corners" value={s.corner} min={0} max={0.5} step={0.005} onLive={(v) => live((x) => { x.corner = v; })} />}
        {s.type === "star" && <>
          <Slider label="Points" value={s.points} min={3} max={16} step={1} fmt={(v) => String(Math.round(v))} onLive={(v) => live((x) => { x.points = Math.round(v); })} />
          <Slider label="Inner" value={s.inner} min={0.1} max={0.95} step={0.01} onLive={(v) => live((x) => { x.inner = v; })} />
        </>}
        <Slider label="Glow" value={s.glow} min={0} max={2} onLive={(v) => live((x) => { x.glow = v; })} extra={<Color value={s.glowColor} onChange={(v) => live((x) => { x.glowColor = v; })} />} />
        <p className="hint">Drag the shape on the preview to move it.</p>
      </Section>
      <Section title="Draw on" icon={<Wand2 size={14} />} defaultOpen={adv || s.drawOn > 0 || s.drawOff > 0}>
        <Slider label="Draw on" value={s.drawOn} min={0} max={3} step={0.05} suffix="s" title="The outline draws itself in at the start" onLive={(v) => live((x) => { x.drawOn = v; if (v > 0 && !x.stroke) x.stroke = 6; })} />
        <Slider label="Draw off" value={s.drawOff} min={0} max={3} step={0.05} suffix="s" onLive={(v) => live((x) => { x.drawOff = v; if (v > 0 && !x.stroke) x.stroke = 6; })} />
      </Section>
      <TransformSection c={c} />
      <TransitionSection c={c} adv={adv} />
      <MotionSection c={c} adv={adv} />
      <EffectsSection c={c} adv={adv} />
      <MaskSection c={c} adv={adv} />
      <TrackSection c={c} />
      {adv && <AdjustSection c={c} />}
      {adv && <ColorToolsSection c={c} />}
    </>
  );
}

function TrackSection({ c }: { c: Clip }) {
  const busy = useTracking((s) => s.jobs.some((j) => j.clipId === c.id) || s.picking === c.id);
  const clips = useStore((s) => s.project.clips), media = useStore((s) => s.project.media);
  const others = clips.filter((x) => x.id !== c.id && x.track?.pts.length && x.start < c.start + c.duration && x.start + x.duration > c.start)
    .map((x) => ({ id: x.id, name: x.label || media.find((m) => m.id === x.mediaId)?.name || "clip" }));
  const followers = clips.filter((x) => x.follow?.clipId === c.id).length;
  // how much of the clip's own part of the track it lost hold of
  const lostPct = (() => {
    if (!c.track) return 0; const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
    const inClip = c.track.pts.filter((q) => q[0] >= a && q[0] <= b); return inClip.length ? Math.round((inClip.filter((q) => q[3] < 0.4).length / inClip.length) * 100) : 0;
  })();
  if (!c.track && !canTrack(c) && !others.length && !c.follow) return null;
  return (
    <Section title="Motion tracking" icon={<Crosshair size={14} />} defaultOpen={!!c.track || !!c.follow}>
      {c.kind === "video" && (c.track ? <>
        <p className="hint">Tracked{followers ? ` · ${followers} clip${followers > 1 ? "s" : ""} follow it` : ""}{lostPct >= 10 ? ` · lost it for about ${lostPct}% of the clip` : ""}. The preview shows the spot, its box and the path it took{lostPct >= 10 ? " (red dots = lost)" : ""}.</p>
        <div className="flex" style={{ gap: 6, flexWrap: "wrap" }}>
          <button className="btn primary sm" onClick={() => addFollowingText(c.id)}>Add text that follows</button>
          <button className="btn sm" disabled={busy} title="Where it slipped: move the playhead there, then show it the right spot. It re-tracks from there on and keeps the part before." onClick={() => startPicking(c.id, true)}>{busy ? "Show it in the preview…" : "Fix from here"}</button>
          <button className="btn sm" disabled={busy} onClick={() => startPicking(c.id)}>Track something else</button>
          <button className="btn sm" onClick={() => clearTrack(c.id)}>Remove</button>
        </div>
      </> : canTrack(c) && <>
        <p className="hint">Follow something that moves (a face, a hand, a car), then make text or stickers move with it. In the preview, drag a box around it (or click a spot).</p>
        <button className="btn primary sm" disabled={busy} onClick={() => startPicking(c.id)}><Crosshair size={13} />{busy ? "Drag a box in the preview…" : "Pick what to track"}</button>
      </>)}
      {(others.length > 0 || c.follow) && !c.track && (
        <div className="row mt8"><label>Follow</label>
          <select className="input" value={c.follow?.clipId || ""} onChange={(e) => followTrack(c.id, e.target.value || null)}>
            <option value="">Nothing</option>
            {others.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
          </select>
        </div>
      )}
      {c.follow && <p className="hint">Moves with the tracked spot. Drag it in the preview to change where it sits.</p>}
    </Section>
  );
}

function CutoutSection({ c }: { c: Clip }) {
  const busy = useCutout((s) => s.jobs.length > 0);
  const isCut = useStore((s) => !!s.project.media.find((m) => m.id === c.mediaId)?.cutoutOf);
  const ok = canCutout(c);
  return (
    <Section title="Cut out subject" icon={<UserRound size={14} />} defaultOpen={false}>
      {isCut ? <p className="hint">This clip is a cutout: its background is transparent.</p> : <>
        <p className="hint">An AI model on your Mac finds the person in this clip. Takes about 5× the clip's length.</p>
        <button className="btn sm" style={{ marginBottom: 6 }} title="Find every moment this person is on screen in all your videos (⌥⌘F)" onClick={() => openCharacters(c.id)}><UserSearch size={13} />Find more shots of this person</button>
        <div className="flex" style={{ gap: 6, flexWrap: "wrap" }}>
          <button className="btn primary sm" disabled={!ok || busy} onClick={() => cutoutSubject(c.id, "behind").catch(() => {})}>Put text behind them</button>
          <button className="btn sm" disabled={!ok || busy} onClick={() => cutoutSubject(c.id, "remove").catch(() => {})}>Remove background</button>
        </div>
      </>}
    </Section>
  );
}

// ------------------------------------------------------------------ text
const groupOpts = (list: { id: string; name: string; group: string }[]) => [...new Set(list.map((o) => o.group))].map((g) => (
  <optgroup key={g} label={g}>{list.filter((o) => o.group === g).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</optgroup>
));
function TextInspector({ c, adv }: { c: Clip; adv: boolean }) {
  const t = c.text!; const s = t.style; const a = t.anim;
  const beats = useStore((st) => timelineBeats(st.project).beats);
  const live = (fn: (x: NonNullable<Clip["text"]>) => void) => liveClip(c.id, (x) => { if (x.text) fn(x.text); });
  const commit = (fn: (x: NonNullable<Clip["text"]>) => void) => commitClip(c.id, (x) => { if (x.text) fn(x.text); });
  const words = (s.uppercase ? t.content.toUpperCase() : t.content).split(/\s+/).filter(Boolean);
  return (
    <>
      <Section title="Text" icon={<Type size={14} />}>
        <textarea className="textarea" value={t.content} onFocus={() => S().beginGesture()} onBlur={() => S().endGesture()}
          onKeyDown={(e) => e.stopPropagation()} onChange={(e) => { const v = e.target.value; live((x) => { x.content = v; x.anim.wordTimes = undefined; }); }} />
        <FontPicker value={s.font} onChange={(f) => commit((x) => { x.style.font = f; })} />
        <Slider label="Size" value={s.size} min={16} max={300} step={1} onLive={(v) => live((x) => { x.style.size = v; })} />
        <div className="row"><label>Color</label><Color value={s.color} onChange={(v) => live((x) => { x.style.color = v; })} />
          <div style={{ flex: 1 }} /><Seg value={s.align} onChange={(v) => commit((x) => { x.style.align = v; })} options={[{ v: "left", l: <AlignLeft size={13} /> }, { v: "center", l: <AlignCenter size={13} /> }, { v: "right", l: <AlignRight size={13} /> }]} /></div>
        <div className="row"><label>CAPS</label><Toggle on={s.uppercase} onChange={(v) => commit((x) => { x.style.uppercase = v; })} /><label style={{ width: "auto", marginLeft: 12 }}>Italic</label><Toggle on={s.italic} onChange={(v) => commit((x) => { x.style.italic = v; })} /></div>
      </Section>
      <Section title="Glow & outline" icon={<Sparkles size={14} />}>
        <Slider label="Glow" value={s.glow} min={0} max={1.5} onLive={(v) => live((x) => { x.style.glow = v; })} extra={<Color value={s.glowColor} onChange={(v) => live((x) => { x.style.glowColor = v; })} />} />
        <Slider label="Outline" value={s.stroke} min={0} max={20} step={0.5} onLive={(v) => live((x) => { x.style.stroke = v; })} extra={<Color value={s.strokeColor} onChange={(v) => live((x) => { x.style.strokeColor = v; })} />} />
        <Slider label="Outline 2" value={s.stroke2 ?? 0} min={0} max={20} step={0.5} onLive={(v) => live((x) => { x.style.stroke2 = v; if (!x.style.stroke2Color) x.style.stroke2Color = "#ff2d55"; })} extra={<Color value={s.stroke2Color || "#ff2d55"} onChange={(v) => live((x) => { x.style.stroke2Color = v; })} />} />
        <Slider label="Shadow" value={s.shadow} min={0} max={1} onLive={(v) => live((x) => { x.style.shadow = v; })} extra={<Color value={s.shadowColor || "#000000"} onChange={(v) => live((x) => { x.style.shadowColor = v; })} />} />
        {s.shadow > 0 && <>
          <Slider label="Distance" value={s.shadowDist ?? 0.05} min={0} max={0.5} step={0.005} onLive={(v) => live((x) => { x.style.shadowDist = v; })} />
          <Slider label="Softness" value={s.shadowBlur ?? 0.3} min={0} max={1} onLive={(v) => live((x) => { x.style.shadowBlur = v; })} />
          <Slider label="Direction" value={s.shadowAngle ?? 90} min={-180} max={180} step={1} fmt={(v) => `${Math.round(v)}°`} onLive={(v) => live((x) => { x.style.shadowAngle = v; })} />
        </>}
        <Slider label="3D depth" value={s.extrude ?? 0} min={0} max={0.4} step={0.005} onLive={(v) => live((x) => { x.style.extrude = v; })} extra={<Color value={s.extrudeColor || "#7a2a00"} onChange={(v) => live((x) => { x.style.extrudeColor = v; })} />} />
        {(s.extrude ?? 0) > 0 && <Slider label="3D angle" value={s.extrudeAngle ?? 45} min={-180} max={180} step={1} fmt={(v) => `${Math.round(v)}°`} onLive={(v) => live((x) => { x.style.extrudeAngle = v; })} />}
        <div className="row"><label>Gradient</label><Toggle on={!!s.gradient} onChange={(v) => commit((x) => { x.style.gradient = v; if (v && !x.style.gradColor) x.style.gradColor = "#ff5ad8"; })} />
          {s.gradient && <><Color value={s.color} onChange={(v) => live((x) => { x.style.color = v; })} /><Color value={s.gradMid || s.color} onChange={(v) => live((x) => { x.style.gradMid = v; })} /><Color value={s.gradColor || s.color} onChange={(v) => live((x) => { x.style.gradColor = v; })} />
            {s.gradMid && <button className="btn sm ghost" title="Two colours only" onClick={() => commit((x) => { x.style.gradMid = undefined; })}>2</button>}</>}</div>
        {s.gradient && <Slider label="Angle" value={s.gradAngle ?? 0} min={-180} max={180} step={1} fmt={(v) => `${Math.round(v)}°`} onLive={(v) => live((x) => { x.style.gradAngle = v; })} />}
        <div className="row"><label>Background</label><Toggle on={s.box} onChange={(v) => commit((x) => { x.style.box = v; })} />{s.box && <><Color value={s.boxColor} onChange={(v) => live((x) => { x.style.boxColor = v; })} /></>}</div>
        {s.box && <Slider label="BG opacity" value={s.boxOpacity} min={0} max={1} onLive={(v) => live((x) => { x.style.boxOpacity = v; })} />}
      </Section>
      <Section title="Animation" icon={<Wand2 size={14} />}>
        <div className="row"><label>In</label><select className="select" value={a.in} onChange={(e) => commit((x) => { x.anim.in = e.target.value; if (isLetterAnim(x.anim.in) && x.anim.inDur < 0.5) x.anim.inDur = 0.7; })}>{groupOpts(ANIM_IN)}</select></div>
        <div className="row"><label>Out</label><select className="select" value={a.out} onChange={(e) => commit((x) => { x.anim.out = e.target.value; if (isLetterAnim(x.anim.out) && x.anim.outDur < 0.4) x.anim.outDur = 0.5; })}>{groupOpts(ANIM_OUT)}</select></div>
        {(isLetterAnim(a.in) || isLetterAnim(a.out)) && <div className="row"><label>Letter order</label><select className="select" value={a.order || "ltr"} onChange={(e) => commit((x) => { x.anim.order = e.target.value; })}>{LETTER_ORDERS.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>}
        <div className="row"><label title="Movement while the text is on screen">While on</label><select className="select" value={a.loop || "none"} onChange={(e) => commit((x) => { x.anim.loop = e.target.value === "none" ? undefined : e.target.value; })}>{TEXT_LOOPS.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select></div>
        {a.loop && <Slider label="Amount" value={a.loopAmt ?? 1} min={0} max={2.5} step={0.01} onLive={(v) => live((x) => { x.anim.loopAmt = v; })} />}
        {a.loop && <Slider label="Loop speed" value={a.loopSpeed ?? 1} min={0.1} max={4} step={0.01} suffix="×" onLive={(v) => live((x) => { x.anim.loopSpeed = v; })} />}
        <Slider label="In speed" value={a.inDur} min={0.05} max={2} step={0.01} suffix="s" onLive={(v) => live((x) => { x.anim.inDur = v; })} />
        {(adv || isLetterAnim(a.out)) && <Slider label="Out speed" value={a.outDur} min={0.05} max={2} step={0.01} suffix="s" onLive={(v) => live((x) => { x.anim.outDur = v; })} />}
        <div className="flex mt8">
          <button className="btn sm" disabled={!beats.length} title={beats.length ? "Each word pops on a beat" : "Add music to get beats"} onClick={() => syncWordsToBeats(c.id, beats)}><Music2 size={13} />Words on beats</button>
          {a.wordTimes && <button className="btn sm ghost" onClick={() => commit((x) => { x.anim.wordTimes = undefined; })}>Even timing</button>}
        </div>
      </Section>
      <Section title="Accent words" icon={<Palette size={14} />} defaultOpen={adv || s.accentWords.length > 0}>
        <p className="hint" style={{ marginTop: 0 }}>Tap words to color them.</p>
        <div className="word-pick">{words.map((w, i) => (
          <button key={i} className={s.accentWords.includes(i) ? "on" : ""} style={s.accentWords.includes(i) ? { color: s.accentColor } : undefined}
            onClick={() => commit((x) => { const set = new Set(x.style.accentWords); set.has(i) ? set.delete(i) : set.add(i); x.style.accentWords = [...set].sort((p, q) => p - q); })}>{w}</button>
        ))}</div>
        <div className="row"><label>Accent color</label><Color value={s.accentColor} onChange={(v) => live((x) => { x.style.accentColor = v; })} /></div>
      </Section>
      <Section title="Position" icon={<Move size={14} />} defaultOpen={adv}>
        <Slider label="X" value={s.x} min={0} max={1} onLive={(v) => live((x) => { x.style.x = v; })} />
        <Slider label="Y" value={s.y} min={0} max={1} onLive={(v) => live((x) => { x.style.y = v; })} />
        <div className="pills">{[["Top", 0.18], ["Center", 0.5], ["Lower", 0.72], ["Caption", 0.82]].map(([l, v]) => <button key={l as string} className={"pill" + (Math.abs(s.y - (v as number)) < 0.01 ? " on" : "")} onClick={() => commit((x) => { x.style.y = v as number; x.style.x = 0.5; })}>{l}</button>)}</div>
        <p className="hint">Or drag the text right on the preview.</p>
        {adv && <MotionBlurRow c={c} />}
      </Section>
      {adv && (
        <Section title="Typography" icon={<Type size={14} />}>
          <div className="row"><label>Weight</label><Seg value={s.weight} onChange={(v) => commit((x) => { x.style.weight = v; })} options={[300, 400, 600, 700, 800, 900].map((w) => ({ v: w, l: String(w) }))} /></div>
          <Slider label="Spacing" value={s.letterSpacing} min={-0.1} max={1} onLive={(v) => live((x) => { x.style.letterSpacing = v; })} />
          <Slider label="Line height" value={s.lineHeight} min={0.7} max={2} onLive={(v) => live((x) => { x.style.lineHeight = v; })} />
        </Section>
      )}
      <TransitionSection c={c} adv={adv} />
      <MotionSection c={c} adv={adv} />
      <EffectsSection c={c} adv={adv} />
      <MaskSection c={c} adv={adv} />
      <TrackSection c={c} />
    </>
  );
}

// ------------------------------------------------------------------ audio
function AudioInspector({ c, adv }: { c: Clip; adv: boolean }) {
  const media = useStore((s) => s.project.media.find((m) => m.id === c.mediaId));
  const isSrc = useStore((s) => s.project.beatSourceClipId === c.id);
  const b = media?.beats;
  return (
    <>
      <Section title="Volume" icon={<Volume2 size={14} />}>
        <Slider label="Volume" value={c.volume} min={0} max={2} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => liveClip(c.id, (x) => { x.volume = v; })} />
        <Slider label="Fade in" value={c.fadeIn} min={0} max={Math.max(0.01, c.duration - c.fadeOut)} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.fadeIn = v; })} />
        <Slider label="Fade out" value={c.fadeOut} min={0} max={Math.max(0.01, c.duration - c.fadeIn)} suffix="s" onLive={(v) => liveClip(c.id, (x) => { x.fadeOut = v; })} />
        <div className="row"><label>Mute</label><Toggle on={c.muted} onChange={(v) => commitClip(c.id, (x) => { x.muted = v; })} /></div>
          <DuckRole c={c} />
      </Section>
      <AudioFxSection c={c} />
      <SeparateSection c={c} />
      <Section title="Beats" icon={<Music2 size={14} />}>
        {!b ? <p className="hint">Analyzing the rhythm…</p> : <>
          <div className="stat"><span>Tempo</span><b>{b.bpm.toFixed(1)} BPM</b></div>
          <div className="stat"><span>Beats found</span><b>{b.beats.length}</b></div>
          <div className="stat"><span>Drops</span><b>{b.drops.length ? b.drops.map((d) => fmtTime(d).slice(0, 5)).join(", ") : "—"}</b></div>
          <div className="row mt8"><label>Beat source</label><Toggle on={isSrc} onChange={(v) => setBeatSource(v ? c.id : null)} title="Snapping, Beat Sync and beat effects follow this clip" /></div>
          {adv && <>
            <div className="h">Fine-tune grid</div>
            <div className="flex">
              {[-0.02, -0.005, 0.005, 0.02].map((d) => <button key={d} className="btn sm" onClick={() => S().commit((P) => { const m = P.media.find((x) => x.id === c.mediaId); if (m?.beats) { m.beats = { ...m.beats, beats: m.beats.beats.map((x) => x + d), strong: m.beats.strong.map((x) => x + d), offset: m.beats.offset + d }; } })}>{d > 0 ? "+" : ""}{Math.round(d * 1000)}ms</button>)}
            </div>
            <div className="flex mt8">
              <button className="btn sm" onClick={() => S().commit((P) => { const m = P.media.find((x) => x.id === c.mediaId); if (m?.beats) { const bt = m.beats.beats; const nb: number[] = []; for (let i = 0; i < bt.length; i++) { nb.push(bt[i]); if (i < bt.length - 1) nb.push((bt[i] + bt[i + 1]) / 2); } m.beats = { ...m.beats, beats: nb, bpm: m.beats.bpm * 2 }; } })}>Double tempo</button>
              <button className="btn sm" onClick={() => S().commit((P) => { const m = P.media.find((x) => x.id === c.mediaId); if (m?.beats) m.beats = { ...m.beats, beats: m.beats.beats.filter((_, i) => i % 2 === 0), bpm: m.beats.bpm / 2 }; })}>Half tempo</button>
            </div>
          </>}
          <p className="hint">Beats show as yellow ticks on the timeline. Clips snap to them while you drag.</p>
        </>}
      </Section>
      <Section title="Speed" icon={<Gauge size={14} />} defaultOpen={adv}>
        <div className="pills">{[0.5, 0.75, 1, 1.25, 1.5, 2].map((v) => <button key={v} className={"pill" + (Math.abs(c.speed - v) < 1e-3 ? " on" : "")} onClick={() => commitClip(c.id, (x) => { const span = x.duration * x.speed; x.speed = v; x.duration = span / v; })}>{v}×</button>)}</div>
      </Section>
    </>
  );
}

function SeparateSection({ c }: { c: Clip }) {
  const busy = useSeparation((s) => s.jobs.length > 0);
  const go = (mode: "split" | "voice" | "music") => separateVoice(c.id, mode).catch(() => {});
  return (
    <Section title="Separate voice" icon={<AudioLines size={14} />} defaultOpen={false}>
      <p className="hint">Splits the voice from the music with AI on your Mac. It takes about as long as the sound itself. The original clip is muted, not deleted.</p>
      <div className="flex mt8" style={{ flexWrap: "wrap" }}>
        <button className="btn sm" disabled={busy} onClick={() => go("split")}>Voice + music</button>
        <button className="btn sm" disabled={busy} onClick={() => go("voice")}>Only voice</button>
        <button className="btn sm" disabled={busy} onClick={() => go("music")}>Remove voice</button>
      </div>
    </Section>
  );
}

// ------------------------------------------------------------------ project
const ASPECTS = [{ l: "9:16", w: 1080, h: 1920, n: "TikTok" }, { l: "16:9", w: 1920, h: 1080, n: "YouTube" }, { l: "1:1", w: 1080, h: 1080, n: "Square" }, { l: "4:5", w: 1080, h: 1350, n: "Feed" }];
/** Auto-ducking: music gets quieter while voices are heard. */
function DuckSection() {
  const d = useStore((s) => s.project.duck) || DUCK_DEFAULT;
  const p = useStore((s) => s.project);
  const voices = p.clips.filter((c) => (c.kind === "audio" || c.kind === "video") && !c.muted && roleOf(p, c) === "voice" && p.media.find((m) => m.id === c.mediaId)?.hasAudio).length;
  const set = (fn: (x: { on: boolean; amount: number }) => void, live = false) => (live ? S().live : S().commit)((P) => { P.duck = { ...DUCK_DEFAULT, ...P.duck }; fn(P.duck); });
  return (
    <Section title="Auto-ducking" icon={<AudioLines size={14} />} defaultOpen={d.on}>
      <div className="row"><label>Lower music under voices</label><Toggle on={d.on} onChange={(v) => set((x) => { x.on = v; })} /></div>
      {d.on && <Slider label="How much quieter" value={d.amount} min={3} max={30} step={1} fmt={(v) => `${Math.round(v)} dB`} onLive={(v) => set((x) => { x.amount = v; }, true)} />}
      <p className="hint">{d.on
        ? voices ? `The music dips while someone talks in your ${voices} voice clip${voices === 1 ? "" : "s"} (movie dialogue, voice lines), then comes back up.` : "Add a clip with talking in it (a movie line or voice-over) and the music will dip under it."
        : "Movie lines and voice-overs stay clear: the song gets quieter only while someone is talking."}</p>
    </Section>
  );
}

/** Music or voice, for auto-ducking. */
function DuckRole({ c }: { c: Clip }) {
  const on = useStore((s) => !!s.project.duck?.on);
  const role = useStore((s) => roleOf(s.project, c));
  if (!on) return null;
  return (
    <div className="row"><label title="For auto-ducking: voices make the music dip; music dips under them">This sound is</label>
      <Seg value={role} onChange={(v) => commitClip(c.id, (x) => { x.audioRole = v; })}
        options={[{ v: "music" as const, l: "Music" }, { v: "voice" as const, l: "Voice" }, { v: "none" as const, l: "Neither" }]} /></div>
  );
}

function ProjectInspector() {
  const p = useStore((s) => s.project);
  const packs = usePacks((s) => s.packs);
  const audioClips = p.clips.filter((c) => c.kind === "audio");
  const B = timelineBeats(p);
  const src = p.clips.find((c) => c.id === p.beatSourceClipId); const srcMedia = src && p.media.find((m) => m.id === src.mediaId);
  return (
    <>
      <Section title="Format" icon={<Clapperboard size={14} />}>
        <div className="aspect-grid">
          {ASPECTS.map((a) => {
            const on = p.width === a.w && p.height === a.h; const k = 22 / Math.max(a.w, a.h);
            return <div key={a.l} className={"aspect" + (on ? " on" : "")} onClick={() => S().commit((P) => { P.width = a.w; P.height = a.h; })}>
              <i style={{ width: a.w * k, height: a.h * k }} />{a.l}<span style={{ fontSize: 10, color: "var(--dim)" }}>{a.n}</span></div>;
          })}
        </div>
        <div className="row mt12"><label>Frame rate</label><Seg value={p.fps} onChange={(v) => S().commit((P) => { P.fps = v; })} options={[24, 25, 30, 60].map((f) => ({ v: f, l: String(f) }))} /></div>
        <div className="row"><label>Background</label><Color value={p.background} onChange={(v) => S().live((P) => { P.background = v; })} /></div>
        <Slider label="Motion blur" title="How much anything that moves (text, stickers, zooms, 3D, camera moves) smears along its movement, like a real camera. Each clip can change it." value={p.mblur ?? 1} min={0} max={3} step={0.05} fmt={mbFmt} onLive={(v) => S().live((P) => { P.mblur = Math.abs(v - 1) < 0.03 ? undefined : v; })} />
      </Section>
      <Section title="Whole-video look" icon={<Palette size={14} />}>
        <div className="row"><select className="select" value={p.look?.id || "none"} onChange={(e) => S().setLook("project", e.target.value === "none" ? null : { id: e.target.value, amount: 1 })}>
          {allLooks(packs).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</select></div>
        {p.look && <Slider label="Strength" value={p.look.amount} min={0} max={1.5} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => S().live((P) => { if (P.look) P.look.amount = v; })} />}
      </Section>
      <AdjustSection project />
      <ColorToolsSection />
      <DuckSection />
      <Section title="Music & beats" icon={<Music2 size={14} />}>
        {audioClips.length === 0 ? <p className="hint">Add a song — Cutlyn detects its beats so cuts, effects and text can hit on time.</p> : <>
          <div className="row"><label>Beat source</label><select className="select" value={p.beatSourceClipId || ""} onChange={(e) => setBeatSource(e.target.value || null)}>
            <option value="">None</option>{audioClips.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</select></div>
          {srcMedia?.beats && <>
            <div className="stat"><span>Tempo</span><b>{srcMedia.beats.bpm.toFixed(1)} BPM</b></div>
            <div className="stat"><span>Beats on timeline</span><b>{B.beats.length}</b></div>
          </>}
          <button className="btn primary block mt12" onClick={() => S().set({ beatSyncOpen: true })}><Wand2 size={14} />Beat Sync…</button>
        </>}
      </Section>
      <Section title="Shortcuts" icon={<Keyboard size={14} />} defaultOpen={false}>
        {[["Space", "Play / pause"], ["S", "Split at playhead"], ["C / V", "Razor / select"], ["⌫  ·  ⇧⌫", "Delete · ripple delete"], ["⌘D", "Duplicate"], ["⌘Z  ·  ⇧⌘Z", "Undo · redo"],
          ["← →", "Step one frame"], ["⇧← ⇧→", "Jump to beat"], ["N  ·  B", "Snap · beat grid"], ["M", "Add marker"], ["⌘E", "Export"], ["Z", "Fit timeline"]].map(([k, d]) => (
          <div className="stat" key={k}><span>{d}</span><span className="kbd">{k}</span></div>
        ))}
      </Section>
    </>
  );
}
