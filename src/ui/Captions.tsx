// Auto captions: speech (or a song's vocals) → word-timed text clips on a "Captions" track.
// Recognition runs on this Mac (electron/captions.cjs + native/cwspeech.swift); songs are first split with voice separation.
import { useEffect, useState } from "react";
import { create } from "zustand";
import { Captions as CaptionsIcon, X } from "lucide-react";
import { useStore, uid, clipEnd, makeTrack, baseClip } from "../state/store";
import { cleanIpcError } from "../engine/media";
import { srcTime } from "../engine/time";
import { allTexts, usePacks } from "../state/packs";
import type { Clip, TextAnim } from "../types";
import { Modal, Seg } from "./controls";

export interface CaptionWord { w: string; t: number; d: number; c?: number }
export interface CaptionOptions {
  clipId?: string;
  /** "speech" = dialogue / talking; "song" = separate the vocals from the music first */
  source?: "speech" | "song";
  locale?: string;
  /** most words on screen at once (1 = one word at a time) */
  maxWords?: number;
  /** "build" = words pop in one by one as they're said, "line" = the whole line at once */
  anim?: "build" | "line";
  stylePreset?: string;
  uppercase?: boolean;
  /** replace captions this made before for the same clip */
  replace?: boolean;
}
interface Job { id: string; label: string; p: number; phase: string }
export const useCaptions = create<{ open: boolean; jobs: Job[] }>(() => ({ open: false, jobs: [] }));
const st = () => useStore.getState();
const patch = (id: string, x: Partial<Job>) => useCaptions.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...x } : j)) }));
export const openCaptions = () => useCaptions.setState({ open: true });

export const CAPTION_STYLES = ["hypeSub", "kinetic", "minimalCaps", "impact", "villainGlow", "lowerThird"];
export const LOCALES = [
  { v: "en-US", l: "English (US)" }, { v: "en-GB", l: "English (UK)" }, { v: "es-ES", l: "Spanish" }, { v: "es-MX", l: "Spanish (Mexico)" },
  { v: "fr-FR", l: "French" }, { v: "de-DE", l: "German" }, { v: "it-IT", l: "Italian" }, { v: "pt-BR", l: "Portuguese (Brazil)" },
  { v: "ja-JP", l: "Japanese" }, { v: "ko-KR", l: "Korean" }, { v: "zh-CN", l: "Chinese (Mandarin)" },
];

/** Clips whose sound can be captioned, the beat-source song or voice clips first. */
export function captionableClips(): Clip[] {
  const p = st().project;
  const ok = p.clips.filter((c) => (c.kind === "audio" || c.kind === "video") && p.media.find((m) => m.id === c.mediaId)?.hasAudio);
  const rank = (c: Clip) => { const m = p.media.find((x) => x.id === c.mediaId); return m?.separated === "voice" ? 0 : c.id === p.beatSourceClipId ? 1 : c.kind === "audio" ? 2 : 3; };
  return ok.sort((a, b) => rank(a) - rank(b) || a.start - b.start);
}

/** Group words into short lines: break on a pause, at punctuation, past maxWords or when a line runs long. */
export function groupWords(words: CaptionWord[], maxWords: number) {
  const lines: CaptionWord[][] = []; let cur: CaptionWord[] = [];
  for (const w of words) {
    const prev = cur[cur.length - 1];
    const gap = prev ? w.t - (prev.t + prev.d) : 0;
    if (cur.length && (cur.length >= maxWords || gap > 0.45 || /[.!?,;:]$/.test(prev!.w) || w.t + w.d - cur[0].t > 2.6)) { lines.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) lines.push(cur);
  return lines;
}

const clean = (w: string) => w.replace(/[.,!?;:"“”]+/g, "").trim();

/** Caption a clip. Resolves with the new text clip ids. */
export async function autoCaptions(o: CaptionOptions = {}): Promise<{ clipIds: string[]; words: number; text: string; trackId: string }> {
  const p0 = st().project;
  const c = (o.clipId ? p0.clips.find((x) => x.id === o.clipId) : captionableClips()[0]);
  if (!c) throw new Error("Put a clip with sound (speech or a song) on the timeline first");
  const m = p0.media.find((x) => x.id === c.mediaId);
  if (!m || !m.hasAudio || m.status !== "ready") throw new Error("That clip has no sound to caption (or hasn't finished importing)");
  const source = o.source ?? (m.separated === "voice" ? "speech" : c.kind === "audio" ? "song" : "speech");
  const jobId = uid("cap_");
  useCaptions.setState((s) => ({ jobs: [...s.jobs, { id: jobId, label: c.label || m.name, p: 0, phase: source === "song" ? "separating" : "listening" }] }));
  try {
    // the part of the file the clip plays
    const a = Math.min(srcTime(c, 0), srcTime(c, c.duration)), b = Math.max(srcTime(c, 0), srcTime(c, c.duration));
    let file = m.path, fileStart = 0;
    if (source === "song" && m.separated !== "voice") {
      // same range rule as voice separation, so an earlier separation is reused from the cache
      let s0 = Math.max(0, Math.floor(a - 2)), e0 = Math.min(m.duration || b + 2, Math.ceil(b + 2));
      if (e0 - s0 > 0.85 * m.duration) { s0 = 0; e0 = 0; }
      const r = await window.cw.separate({ jobId, file: m.path, start: s0, duration: e0 > 0 ? e0 - s0 : 0 });
      file = r.voice; fileStart = s0;
    }
    patch(jobId, { phase: "listening" });
    const r = await window.cw.captions({ jobId, file, start: a - fileStart, duration: b - a, locale: o.locale || "en-US" });
    // source seconds → timeline seconds
    const toT = (s: number) => c.start + (s / Math.max(1e-4, (b - a) / c.duration));
    const words = r.words.map((w) => ({ ...w, t: toT(w.t), d: w.d * (c.duration / Math.max(1e-4, b - a)) })).filter((w) => clean(w.w) && w.t < clipEnd(c) && w.t + w.d > c.start);
    if (!words.length) throw new Error(source === "song" ? "No words were heard in the vocals" : "No speech was heard in that clip. If it's a song, choose Song.");

    const placed = placeCaptions(c, words, o);
    const ids = placed.clipIds, trackId = placed.trackId;
    st().select(ids);
    st().notify(`Added ${ids.length} captions (${words.length} words)${r.onDevice === false ? "" : ", made on this Mac"}.`, "ok");
    return { clipIds: ids, words: words.length, text: words.map((w) => w.w).join(" "), trackId };
  } finally {
    useCaptions.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}


/** Put caption text clips for `words` (timeline seconds) on a Captions track. Used by autoCaptions. */
export function placeCaptions(c: Clip, words: CaptionWord[], o: CaptionOptions = {}) {
  const p0 = st().project;
  const presets = allTexts(usePacks.getState().packs);
  const preset = presets.find((x) => x.id === o.stylePreset) || presets.find((x) => x.id === "hypeSub") || presets[0];
  const vertical = p0.height > p0.width;
  const lines = groupWords(words, Math.max(1, Math.min(8, o.maxWords ?? 3)));
  const anim = o.anim ?? "build";
  const ids: string[] = []; let trackId = "";
  st().commit((p) => {
    if (o.replace !== false) p.clips = p.clips.filter((x) => !(x.kind === "text" && x.label?.startsWith("Caption") && x.captionOf === c.id));
    const first = words[0].t, last = words[words.length - 1].t + words[words.length - 1].d + 0.5;
    let t = p.tracks.find((x) => x.kind === "text" && x.name.startsWith("Captions") && !p.clips.some((y) => y.trackId === x.id && y.start < last && clipEnd(y) > first));
    if (!t) { const n = p.tracks.filter((x) => x.name.startsWith("Captions")).length; t = makeTrack("text", n ? `Captions ${n + 1}` : "Captions"); p.tracks.unshift(t); }
    trackId = t.id;
    lines.forEach((ln, i) => {
      const s = ln[0].t, lastW = ln[ln.length - 1];
      const next = lines[i + 1]?.[0].t ?? Infinity;
      const e = Math.min(next, Math.max(lastW.t + lastW.d + 0.35, s + 0.3));
      const content = ln.map((w) => clean(w.w)).join(" ");
      const style = { ...structuredClone(preset.style), y: preset.style.y > 0.6 ? preset.style.y : vertical ? 0.72 : 0.84, ...(o.uppercase !== undefined ? { uppercase: o.uppercase } : {}) };
      if (ln.length > 1 || anim === "line") style.size = Math.min(style.size, vertical ? 92 : 72);
      const an: TextAnim = anim === "build" && ln.length > 1
        ? { ...structuredClone(preset.anim), in: "wordPop", out: "none", inDur: 0.12, outDur: 0.1, wordTimes: ln.map((w) => +(w.t - s).toFixed(3)) }
        : { ...structuredClone(preset.anim), in: "pop", out: "none", inDur: 0.12, outDur: 0.1, wordTimes: undefined };
      const clip = baseClip({ trackId: t!.id, kind: "text", start: s, duration: Math.max(0.12, e - s), label: `Caption: ${content.slice(0, 30)}`,
        text: { content, style, anim: an, presetId: preset.id } });
      clip.captionOf = c.id;
      p.clips.push(clip); ids.push(clip.id);
    });
  });
  return { clipIds: ids, trackId };
}

export function CaptionsStatus() {
  const jobs = useCaptions((s) => s.jobs);
  useEffect(() => window.cw.onCaptionsProgress(({ jobId, p }) => patch(jobId, { p })), []);
  if (!jobs.length) return null;
  return (
    <div className="sep-status" style={{ bottom: 150 }}>
      {jobs.map((j) => (
        <div key={j.id} className="sep-job">
          <div className="flex"><CaptionsIcon size={14} color="var(--accent2)" /><b className="grow ellipsis">Captions: {j.label}</b>
            <button className="icon-btn sm" title="Cancel" onClick={() => { window.cw.captionsCancel(j.id); window.cw.separateCancel(j.id).catch(() => {}); }}><X size={13} /></button></div>
          <div className="sep-bar"><div style={{ width: `${Math.round(j.p * 100)}%` }} /></div>
          <div className="hint">{j.phase === "separating" ? "Separating the vocals first…" : "Listening for words…"}</div>
        </div>
      ))}
    </div>
  );
}

export function CaptionsDialog() {
  const open = useCaptions((s) => s.open);
  const clips = useStore((s) => s.project.clips); void clips;
  const list = open ? captionableClips() : [];
  const sel = useStore((s) => s.selection);
  const pre = list.find((c) => sel.includes(c.id)) || list[0];
  const [clipId, setClipId] = useState<string | undefined>(pre?.id);
  const cur = list.find((c) => c.id === clipId) || pre;
  const media = useStore((s) => s.project.media);
  const m = cur && media.find((x) => x.id === cur.mediaId);
  const [source, setSource] = useState<"speech" | "song" | null>(null);
  const src = source ?? (m?.separated === "voice" ? "speech" : cur?.kind === "audio" ? "song" : "speech");
  const [maxWords, setMaxWords] = useState(3);
  const [anim, setAnim] = useState<"build" | "line">("build");
  const [style, setStyle] = useState("hypeSub");
  const [locale, setLocale] = useState(() => (navigator.language && LOCALES.some((l) => l.v === navigator.language) ? navigator.language : "en-US"));
  const [err, setErr] = useState<string | null>(null);
  const presets = allTexts(usePacks.getState().packs).filter((t) => CAPTION_STYLES.includes(t.id));
  if (!open) return null;
  const close = () => { setErr(null); useCaptions.setState({ open: false }); };
  const go = async () => {
    setErr(null);
    try {
      const stt = await window.cw.captionsStatus(locale);
      if (stt.auth === "denied" || stt.auth === "restricted") { setErr("Cutlyn isn't allowed to use speech recognition. Turn it on in System Settings → Privacy & Security → Speech Recognition."); return; }
      if (!stt.supported) { setErr("macOS can't recognise speech in that language."); return; }
      if (!stt.onDevice) { setErr("Your Mac doesn't have the speech model for this language yet. Turn on Dictation in System Settings → Keyboard (it downloads the model), then try again."); return; }
    } catch { /* the job itself will report it */ }
    close();
    autoCaptions({ clipId: cur?.id, source: src, maxWords, anim, stylePreset: style, locale }).catch((e) => {
      const msg = cleanIpcError(e); if (msg === "cancelled") st().notify("Captions cancelled"); else st().notify("Couldn't make captions: " + msg, "error");
    });
  };
  return (
    <Modal title="Auto captions" icon={<CaptionsIcon size={18} />} onClose={close}
      footer={<><span className="hint" style={{ marginRight: "auto" }}>Runs on this Mac. The first time, macOS asks to allow speech recognition.</span>
        <button className="btn" onClick={close}>Cancel</button><button className="btn primary" disabled={!cur} onClick={go}><CaptionsIcon size={14} />Make captions</button></>}>
      {!cur && <div className="pack">Put a clip with sound on the timeline first.</div>}
      {err && <div className="pack" style={{ borderColor: "var(--err)", color: "var(--err)" }}>{err}</div>}
      {cur && <>
        <div className="row"><label>Sound from</label>
          <select className="select" value={cur.id} onChange={(e) => { setClipId(e.target.value); setSource(null); }}>
            {list.map((c) => { const mm = media.find((x) => x.id === c.mediaId); return <option key={c.id} value={c.id}>{(c.label || mm?.name || "Clip").slice(0, 40)} · {c.start.toFixed(1)}s</option>; })}
          </select></div>
        <div className="row"><label>It's</label><Seg value={src} onChange={(v) => setSource(v)} options={[{ v: "speech", l: "Talking" }, { v: "song", l: "A song", title: "Separates the vocals from the music first, so the words are heard clearly" }]} /></div>
        <div className="row"><label>Words at once</label><Seg value={maxWords} onChange={setMaxWords} options={[{ v: 1, l: "1" }, { v: 2, l: "2" }, { v: 3, l: "3" }, { v: 5, l: "5" }, { v: 8, l: "Line" }]} /></div>
        <div className="row"><label>Show words</label><Seg value={anim} onChange={setAnim} options={[{ v: "build", l: "As they're said" }, { v: "line", l: "Whole line" }]} /></div>
        <div className="row"><label>Language</label><select className="select" value={locale} onChange={(e) => setLocale(e.target.value)}>{LOCALES.map((l) => <option key={l.v} value={l.v}>{l.l}</option>)}</select></div>
        <div className="h mt12">Style</div>
        <div className="flex" style={{ gap: 6, flexWrap: "wrap" }}>
          {presets.map((t) => <button key={t.id} className={"btn sm" + (style === t.id ? " primary" : "")} style={{ fontFamily: t.style.font, fontWeight: t.style.weight, fontStyle: t.style.italic ? "italic" : undefined }} onClick={() => setStyle(t.id)}>{t.name}</button>)}
        </div>
      </>}
    </Modal>
  );
}
