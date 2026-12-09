import { useState } from "react";
import { cleanIpcError } from "../engine/media";
import { Download, Smartphone, Gauge, Gem, Feather, Settings2, FolderOpen, CheckCircle2, Wand2, Music2, Zap } from "lucide-react";
import { useStore, projectDuration } from "../state/store";
import type { ExportSettings } from "../types";
import { Modal, Seg, Toggle } from "./controls";
import { runExport, cancelExport, exportRange, type ExportProgress } from "../engine/exporter";
import { player } from "../engine/player";
import { fmtTime, timelineBeats } from "../engine/time";
import { lyricCuts } from "../engine/lyrics";
import { autoSync, transitionsOnCuts, smartTransitionsOnCuts, PATTERNS, syncTargets, type SyncPattern } from "../engine/beatsync";
import { addTransitionSounds } from "../engine/sfx";
import { usePacks, allTransitions } from "../state/packs";

// ------------------------------------------------------------------ export
type PresetId = "social" | "social60" | "max" | "draft" | "custom";
const PRESETS: { id: PresetId; name: string; desc: string; icon: any }[] = [
  { id: "social", name: "TikTok · Reels · Shorts", desc: "1080p · 30fps · H.264 — what the apps expect", icon: Smartphone },
  { id: "social60", name: "Smooth 60fps", desc: "1080p · 60fps · H.264 — buttery motion", icon: Gauge },
  { id: "max", name: "Maximum quality", desc: "4K · HEVC — for archiving / re-editing", icon: Gem },
  { id: "draft", name: "Quick draft", desc: "720p · fastest encode — check your edit", icon: Feather },
];

export function ExportDialog() {
  const p = useStore((s) => s.project);
  const hasSel = useStore((s) => s.selection.length > 0);
  const [preset, setPreset] = useState<PresetId>("social");
  const [res, setRes] = useState(1080);
  const [fps, setFps] = useState(p.fps);
  const [codec, setCodec] = useState<ExportSettings["codec"]>("h264");
  const [quality, setQuality] = useState(18);
  const [speed, setSpeed] = useState("hw");
  const [range, setRange] = useState<"all" | "selection">("all");
  const [prog, setProg] = useState<ExportProgress | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const close = () => { if (prog && prog.stage !== "done") return; useStore.setState({ exportOpen: false }); };

  const choose = (id: PresetId) => {
    setPreset(id);
    if (id === "social") { setRes(1080); setFps(30); setCodec("h264"); setQuality(18); setSpeed("hw"); }
    if (id === "social60") { setRes(1080); setFps(60); setCodec("h264"); setQuality(18); setSpeed("hw"); }
    if (id === "max") { setRes(2160); setFps(p.fps); setCodec("hevc"); setQuality(16); setSpeed("slow"); }
    if (id === "draft") { setRes(720); setFps(30); setCodec("h264"); setQuality(24); setSpeed("hw"); }
  };
  // short side = res, keep project aspect
  const short = Math.min(p.width, p.height); const k = res / short;
  const W = Math.round((p.width * k) / 2) * 2, H = Math.round((p.height * k) / 2) * 2;
  const settings: ExportSettings = { width: W, height: H, fps, codec, container: codec === "prores" ? "mov" : "mp4", crf: quality, speedPreset: speed, range };
  const [r0, r1] = exportRange(p, settings);
  const mbps = codec === "prores" ? 180 * (W * H) / (1920 * 1080) : (W * H * fps) / (1920 * 1080 * 30) * (codec === "hevc" ? 6 : 9) * Math.pow(2, (18 - quality) / 6);
  const sizeMB = ((mbps + 0.25) * (r1 - r0)) / 8;

  const start = async () => {
    setErr(null); setDone(null);
    let out: string | null = null;
    try { out = await window.cw.chooseExportFile({ name: p.name, container: settings.container }); }
    catch (e: any) { setErr("Couldn't open the save window: " + cleanIpcError(e)); return; }
    if (!out) return;
    player.pause();
    setProg({ frame: 0, frames: 1, fps: 0, eta: 0, stage: "render" });
    try {
      const path = await runExport(settings, out, setProg);
      if (path) { setDone(path); useStore.getState().notify("Export finished", "ok"); } else setProg(null);
    } catch (e: any) { setErr(cleanIpcError(e)); setProg(null); }
  };

  if (done) return (
    <Modal title="Your video is ready" icon={<CheckCircle2 size={20} color="var(--ok)" />} onClose={() => useStore.setState({ exportOpen: false })}
      footer={<><button className="btn" onClick={() => useStore.setState({ exportOpen: false })}>Done</button><button className="btn primary" onClick={() => window.cw.reveal(done)}><FolderOpen size={14} />Show in Finder</button></>}>
      <p className="hint" style={{ wordBreak: "break-all" }}>{done}</p>
    </Modal>
  );

  if (prog) {
    const pct = prog.stage === "render" ? (prog.frame / prog.frames) * 100 : 100;
    return (
      <Modal title={prog.stage === "audio" ? "Mixing audio…" : "Rendering…"} icon={<Download size={18} />} onClose={() => {}}
        footer={<button className="btn danger" onClick={() => { cancelExport(); }}>Cancel</button>}>
        <div className="big-progress"><div style={{ width: `${pct}%` }} /></div>
        <div className="kv">
          <span>Frame <b>{prog.frame}</b> / {prog.frames}</span>
          {prog.fps > 0 && <span><b>{prog.fps.toFixed(1)}</b> fps</span>}
          {prog.eta > 0 && <span>About <b>{prog.eta < 60 ? `${Math.ceil(prog.eta)}s` : `${Math.ceil(prog.eta / 60)} min`}</b> left</span>}
        </div>
        <p className="hint">Every frame is rendered with the same engine as the preview, at full resolution.</p>
      </Modal>
    );
  }

  return (
    <Modal title="Export video" icon={<Download size={18} />} onClose={close}
      footer={<><span className="hint" style={{ marginRight: "auto" }}>{W}×{H} · {fps}fps · {fmtTime(r1 - r0, fps).slice(0, 5)} · ~{sizeMB < 1 ? sizeMB.toFixed(1) : Math.round(sizeMB)} MB</span>
        <button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={r1 - r0 <= 0} onClick={start}><Download size={14} />Export</button></>}>
      {r1 - r0 <= 0 && <div className="pack" style={{ color: "var(--muted, #aaa)" }}>Nothing to export yet. {range === "selection" ? "The selected clips have no length." : "Put at least one clip on the timeline first."}</div>}
      {err && <div className="pack" style={{ borderColor: "var(--err)", color: "var(--err)", whiteSpace: "pre-wrap", maxHeight: 140, overflow: "auto", fontSize: 11.5 }}>{err}</div>}
      <div className="preset-grid">
        {PRESETS.map((x) => (
          <div key={x.id} className={"preset" + (preset === x.id ? " on" : "")} onClick={() => choose(x.id)}>
            <div className="ic"><x.icon size={17} /></div><div><div className="t">{x.name}</div><div className="d">{x.desc}</div></div>
          </div>
        ))}
      </div>
      <div className="h mt12"><span className="flex"><Settings2 size={13} />Render settings</span></div>
      <div className="row"><label>Resolution</label><Seg value={res} onChange={(v) => { setRes(v); setPreset("custom"); }} options={[{ v: 720, l: "720p" }, { v: 1080, l: "1080p" }, { v: 1440, l: "2K" }, { v: 2160, l: "4K" }]} /></div>
      <div className="row"><label>Frame rate</label><Seg value={fps} onChange={(v) => { setFps(v); setPreset("custom"); }} options={[24, 25, 30, 50, 60].map((f) => ({ v: f, l: String(f) }))} /></div>
      <div className="row"><label>Format</label><Seg value={codec} onChange={(v) => { setCodec(v); setPreset("custom"); }} options={[{ v: "h264", l: "H.264 (MP4)", title: "Plays everywhere" }, { v: "hevc", l: "HEVC (MP4)", title: "Smaller files" }, { v: "prores", l: "ProRes (MOV)", title: "Editing master, huge files" }]} /></div>
      {codec !== "prores" && <div className="row"><label>Quality</label><Seg value={quality} onChange={(v) => { setQuality(v); setPreset("custom"); }} options={[{ v: 24, l: "Small" }, { v: 20, l: "Good" }, { v: 18, l: "High" }, { v: 14, l: "Max" }]} /></div>}
      {codec !== "prores" && <div className="row"><label>Encode</label><Seg value={speed} onChange={(v) => { setSpeed(v); setPreset("custom"); }} options={[{ v: "hw", l: "Fastest", title: "Uses your Mac's video chip. Files are a little bigger for the same quality" }, { v: "veryfast", l: "Fast" }, { v: "medium", l: "Balanced" }, { v: "slow", l: "Smallest file" }]} /></div>}
      <div className="row"><label>Range</label><Seg value={range} onChange={setRange} options={[{ v: "all", l: `Whole video (${fmtTime(projectDuration(p)).slice(0, 5)})` }, ...(hasSel ? [{ v: "selection" as const, l: "Selected clips" }] : [])]} /></div>
    </Modal>
  );
}

// ------------------------------------------------------------------ beat sync
const LYRIC_PATTERNS = [
  { id: "lyricLines" as const, name: "Lyric lines", hint: "A new shot each time the singer starts a line" },
  { id: "lyricWords" as const, name: "Lyric words", hint: "Cuts on the sung words, for fast lyric edits" },
];

export function BeatSyncDialog() {
  const p = useStore((s) => s.project);
  const sel = useStore((s) => s.selection);
  const packs = usePacks((s) => s.packs);
  const [pattern, setPattern] = useState<SyncPattern | "lyricLines" | "lyricWords">("dynamic");
  const [phase, setPhase] = useState<string | null>(null);
  const [fit, setFit] = useState(true);
  const [trans, setTrans] = useState<string>("smart");
  const [sounds, setSounds] = useState(true);
  const [busy, setBusy] = useState(false);
  const B = timelineBeats(p);
  const src = p.clips.find((c) => c.id === p.beatSourceClipId); const m = src && p.media.find((x) => x.id === src.mediaId);
  const targets = syncTargets(p, sel);
  const close = () => useStore.setState({ beatSyncOpen: false });
  const go = async () => {
    let n = 0;
    if (pattern === "lyricLines" || pattern === "lyricWords") {
      setBusy(true); setPhase("Listening to the vocals");
      try {
        const r = await lyricCuts({ mode: pattern === "lyricWords" ? "words" : "lines", fitSpeed: fit }, (ph, p) => setPhase(`${ph}${p > 0 && p < 1 ? ` ${Math.round(p * 100)}%` : ""}`));
        n = r.cuts; if ("note" in r && r.note) useStore.getState().notify(r.note);
      } catch (e: any) { useStore.getState().notify("Couldn't cut on the lyrics: " + cleanIpcError(e), "error"); }
      finally { setBusy(false); setPhase(null); }
    } else n = autoSync(pattern, { fitSpeed: fit });
    if (!n) return;
    const parts = [`Synced ${n} clip${n === 1 ? "" : "s"}`];
    if (trans === "smart") { const r = smartTransitionsOnCuts(false, { quiet: true }); if (r.transitions) parts.push(`${r.transitions} smart transition${r.transitions === 1 ? "" : "s"}`); }
    else if (trans !== "keep") transitionsOnCuts(trans);
    if (sounds) {
      setBusy(true);
      try { const k = await addTransitionSounds(false, { quiet: true }); if (k) parts.push(`${k} transition sound${k === 1 ? "" : "s"}`); }
      catch (e: any) { useStore.getState().notify("Synced, but couldn't add transition sounds: " + cleanIpcError(e), "error"); setBusy(false); close(); return; }
      setBusy(false);
    }
    if (trans === "smart" || sounds) useStore.getState().notify(parts.join(" · "), "ok");
    close();
  };
  return (
    <Modal title="Beat Sync" icon={<Wand2 size={18} />} onClose={close} width={560}
      footer={<><button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={busy || (!B.beats.length && !pattern.startsWith("lyric")) || !targets.length} onClick={go}><Zap size={14} />{busy ? (phase ? phase + "…" : "Adding sounds…") : <>Sync {targets.length} clip{targets.length === 1 ? "" : "s"}</>}</button></>}>
      {!m?.beats ? (
        <div className="pack"><div className="flex"><Music2 size={16} />No beats yet</div><div className="desc" style={{ marginBottom: 0 }}>Add a song to the timeline first. Cutlyn analyzes it automatically and uses it as the beat source.</div></div>
      ) : (
        <div className="pack flex" style={{ gap: 18 }}>
          <Music2 size={22} color="var(--beat)" />
          <div style={{ flex: 1 }}><div style={{ fontWeight: 650 }}>{src?.label}</div><div className="hint">{m.beats.bpm.toFixed(1)} BPM · {B.beats.length} beats on the timeline{m.beats.drops.length ? ` · drop at ${fmtTime(m.beats.drops[0]).slice(0, 5)}` : ""}</div></div>
        </div>
      )}
      <div className="h">Cut pattern</div>
      <div className="preset-grid">
        {PATTERNS.map((x) => (
          <div key={x.id} className={"preset" + (pattern === x.id ? " on" : "")} onClick={() => setPattern(x.id)}>
            <div><div className="t">{x.name}</div><div className="d">{x.hint}</div></div>
          </div>
        ))}
        {LYRIC_PATTERNS.map((x) => (
          <div key={x.id} className={"preset" + (pattern === x.id ? " on" : "")} onClick={() => setPattern(x.id)}>
            <div><div className="t">{x.name} <span className="badge" style={{ fontSize: 9.5, color: "var(--beat)" }}>LYRICS</span></div><div className="d">{x.hint}</div></div>
          </div>
        ))}
      </div>
      <div className="h">Options</div>
      <div className="row"><label style={{ width: 200 }}>Slow clips down if they're too short</label><Toggle on={fit} onChange={setFit} /></div>
      <div className="row"><label>Transitions</label>
        <select className="select" value={trans} onChange={(e) => setTrans(e.target.value)}>
          <option value="smart">Smart (follows the music: big hits on drops)</option>
          <option value="keep">Keep current</option>
          <option value="random:Hype">Random hype (whips, zooms, impacts)</option>
          <option value="random:Smooth">Random smooth</option>
          <option value="cut">Hard cuts only</option>
          {allTransitions(packs).filter((t) => t.duration > 0).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </div>
      <div className="row"><label style={{ width: 200 }} title="Whooshes, impacts and risers lined up on every cut that has a transition, on an SFX track">Transition sounds</label><Toggle on={sounds} onChange={setSounds} /></div>
      <p className="hint">{sel.length ? "Syncing your selected clips." : "Syncing every clip on the main video track — select clips first to sync only those."} One undo (⌘Z) reverts everything.</p>
    </Modal>
  );
}
