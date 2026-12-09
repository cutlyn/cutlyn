// The "Sound effects" panel: presets (slowed + reverb, bass boosted, muffled…) and fine controls.
import { Waves } from "lucide-react";
import { useStore } from "../state/store";
import { Slider, Section, Toggle } from "./controls";
import { AUDIO_PRESETS, hasAudioFx } from "../engine/audiofx";
import type { AudioFx, Clip } from "../types";

const st = () => useStore.getState();
const edit = (id: string, fn: (fx: AudioFx, c: Clip) => void, live = false) =>
  (live ? st().live : st().commit)((p) => { const c = p.clips.find((x) => x.id === id); if (!c) return; const fx = c.audioFx ? { ...c.audioFx } : {}; fn(fx, c); delete fx.preset; c.audioFx = fx; });

/** Where the song's drop is inside the clip (seconds from the clip start), if it has one. */
function dropIn(c: Clip): number | undefined {
  const m = st().project.media.find((x) => x.id === c.mediaId);
  const d = (m?.beats?.drops || []).map((s) => (s - c.in) / c.speed).find((t) => t > 0.5 && t < c.duration - 0.2);
  return d;
}

/** Apply a sound preset. Speed presets (slowed / sped up) only change the speed of audio clips. */
export function applyAudioPreset(clipId: string, presetId: string) {
  const pr = AUDIO_PRESETS.find((p) => p.id === presetId); if (!pr) throw new Error("Unknown sound preset " + presetId);
  st().commit((p) => {
    const c = p.clips.find((x) => x.id === clipId); if (!c) return;
    const old = AUDIO_PRESETS.find((x) => x.id === c.audioFx?.preset);
    c.audioFx = { ...structuredClone(pr.fx), preset: pr.id };
    if (pr.fx.muffleUntil !== undefined) {
      const ph = st().playhead - c.start;
      c.audioFx.muffleUntil = +(dropIn(c) ?? (ph > 0.3 && ph < c.duration ? ph : Math.min(pr.fx.muffleUntil, c.duration / 2))).toFixed(3);
    }
    if (c.kind === "audio") {
      const want = pr.speed ?? (old?.speed ? 1 : undefined);
      if (want && Math.abs(want - c.speed) > 1e-3) { const span = c.duration * c.speed; c.speed = want; c.duration = Math.max(0.05, span / want); }
    }
    if (presetId === "clean") delete c.audioFx;
  });
}

export function AudioFxSection({ c }: { c: Clip }) {
  const fx = c.audioFx || {};
  const on = hasAudioFx(c);
  const playhead = useStore((s) => s.playhead);
  return (
    <Section title="Sound effects" icon={<Waves size={14} />} defaultOpen={on}>
      <div className="grid3">
        {AUDIO_PRESETS.map((p) => (
          <button key={p.id} className={"pill fx-pill" + ((fx.preset ?? (on ? "" : "clean")) === p.id ? " on" : "")} title={p.hint} onClick={() => applyAudioPreset(c.id, p.id)}>{p.name}</button>
        ))}
      </div>
      {c.kind === "video" && <p className="hint">Slowed and Sped Up change speed only on music clips; on video clips you get just the sound.</p>}
      <div className="h" style={{ marginTop: 12 }}>Reverb</div>
      <Slider label="Amount" value={fx.reverb?.mix ?? 0} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => edit(c.id, (f) => { f.reverb = v > 0 ? { size: 0.6, ...f.reverb, mix: v } : undefined; }, true)} />
      {!!fx.reverb?.mix && <Slider label="Room size" value={fx.reverb.size ?? 0.6} min={0} max={1} fmt={(v) => (v < 0.3 ? "room" : v < 0.65 ? "hall" : "huge")} onLive={(v) => edit(c.id, (f) => { if (f.reverb) f.reverb = { ...f.reverb, size: v }; }, true)} />}
      <div className="h" style={{ marginTop: 12 }}>Tone</div>
      <Slider label="Bass" value={fx.bass ?? 0} min={-12} max={15} step={0.5} fmt={(v) => `${v > 0 ? "+" : ""}${v} dB`} onLive={(v) => edit(c.id, (f) => { f.bass = v || undefined; }, true)} />
      <Slider label="Treble" value={fx.treble ?? 0} min={-12} max={12} step={0.5} fmt={(v) => `${v > 0 ? "+" : ""}${v} dB`} onLive={(v) => edit(c.id, (f) => { f.treble = v || undefined; }, true)} />
      <Slider label="Muffled" value={fx.muffle ?? 0} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => edit(c.id, (f) => { f.muffle = v || undefined; }, true)} />
      {!!fx.muffle && <>
        <div className="row"><label>Opens up</label>
          <Toggle on={fx.muffleUntil !== undefined} onChange={(v) => edit(c.id, (f, x) => { f.muffleUntil = v ? +(dropIn(x) ?? Math.max(0.3, Math.min(x.duration - 0.1, playhead - x.start > 0 ? playhead - x.start : x.duration / 2))).toFixed(3) : undefined; })} title="Muffled at first, then clear (e.g. at the drop)" /></div>
        {fx.muffleUntil !== undefined && <>
          <Slider label="At" value={fx.muffleUntil} min={0} max={c.duration} step={0.01} suffix="s" onLive={(v) => edit(c.id, (f) => { f.muffleUntil = v; }, true)} />
          <div className="flex" style={{ gap: 6 }}>
            <button className="btn sm grow" onClick={() => edit(c.id, (f, x) => { f.muffleUntil = +Math.max(0, Math.min(x.duration, playhead - x.start)).toFixed(3); })}>At the playhead</button>
            {dropIn(c) !== undefined && <button className="btn sm grow" onClick={() => edit(c.id, (f, x) => { f.muffleUntil = +dropIn(x)!.toFixed(3); })}>At the drop</button>}
          </div>
        </>}
      </>}
      <div className="h" style={{ marginTop: 12 }}>Space</div>
      <Slider label="Echo" value={fx.echo?.mix ?? 0} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => edit(c.id, (f) => { f.echo = v > 0 ? { time: 0.32, feedback: 0.45, ...f.echo, mix: v } : undefined; }, true)} />
      {!!fx.echo?.mix && <Slider label="Echo time" value={fx.echo.time ?? 0.32} min={0.05} max={1.2} step={0.01} suffix="s" onLive={(v) => edit(c.id, (f) => { if (f.echo) f.echo = { ...f.echo, time: v }; }, true)} />}
      <Slider label="8D (circling)" value={fx.pan8d ?? 0} min={0} max={1} fmt={(v) => `${Math.round(v * 100)}%`} onLive={(v) => edit(c.id, (f) => { f.pan8d = v || undefined; }, true)} />
      <div className="row"><label>Phone / radio</label><Toggle on={!!fx.phone} onChange={(v) => edit(c.id, (f) => { f.phone = v || undefined; })} /></div>
      <p className="hint">Changes play while you drag. Exports sound the same as the preview.</p>
    </Section>
  );
}
