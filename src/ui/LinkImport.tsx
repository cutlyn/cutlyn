// Import from link: paste a YouTube (or other site) link, pick video + audio / audio only / video only, and the
// download lands in the project (and on the timeline at the playhead). The download itself runs in electron/ytdl.cjs.
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { Link2, X, Loader2, Film, Music2, VideoOff, FolderOpen, Download } from "lucide-react";
import { useStore, uid } from "../state/store";
import { importPaths, cleanIpcError } from "../engine/media";
import { Modal, Seg, Toggle } from "./controls";
import { fmtTime } from "../engine/time";

export type LinkMode = "both" | "audio" | "video";
interface Job { id: string; label: string; p: number; phase: string; speed?: number }
export const useLinkImport = create<{ open: boolean; jobs: Job[] }>(() => ({ open: false, jobs: [] }));
const patch = (id: string, p: Partial<Job>) => useLinkImport.setState((s) => ({ jobs: s.jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) }));
const st = () => useStore.getState();

export const openLinkImport = () => useLinkImport.setState({ open: true });
export const looksLikeLink = (s: string) => /^\s*(https?:\/\/)?([\w-]+\.)+[a-z]{2,}(\/\S*)?\s*$/i.test(s) && /\.|\//.test(s);
const normal = (s: string) => { const t = s.trim(); return /^https?:\/\//i.test(t) ? t : "https://" + t; };

/** Download a link and add it to the project. Resolves with the new media ids (and clip ids if added to the timeline). */
export async function importFromLink(url: string, opts: { mode?: LinkMode; maxHeight?: number; addToTimeline?: boolean; label?: string; section?: { start: number; end: number }; check?: boolean } = {}) {
  const mode = opts.mode || "both";
  const jobId = uid("dl_");
  const label = opts.label || url.replace(/^https?:\/\/(www\.)?/, "").slice(0, 48);
  useLinkImport.setState((s) => ({ jobs: [...s.jobs, { id: jobId, label, p: 0, phase: "starting" }] }));
  try {
    const { file, quality, crop } = await window.cw.linkDownload({ url: normal(url), jobId, mode, maxHeight: opts.maxHeight || 1080, ...(opts.section ? { section: opts.section } : {}), ...(opts.check ? { check: true } : {}) });
    patch(jobId, { p: 1, phase: "adding" });
    const before = new Set(st().project.clips.map((c) => c.id));
    const media = await importPaths([file], { addToTimeline: opts.addToTimeline ?? true, at: st().playhead });
    const m = media[0];
    if (!m) throw new Error("The download couldn't be added");
    if (mode === "video" && m.hasAudio) {
      // "video only" that came as one file with sound: keep the picture, mute its sound
      st().commit((p) => { for (const c of p.clips) if (!before.has(c.id) && c.mediaId === m.id) c.muted = true; });
    }
    const clipIds = st().project.clips.filter((c) => !before.has(c.id)).map((c) => c.id);
    st().notify(`Downloaded “${m.name.replace(/\.[^.]+$/, "")}”${clipIds.length ? " and added it at the playhead" : " to the Media tab"}`, "ok");
    return { mediaId: m.id, clipIds, file, quality, crop };
  } catch (e) {
    const msg = cleanIpcError(e);
    st().notify(msg === "cancelled" ? "Download cancelled" : "Couldn't download that link: " + msg, msg === "cancelled" ? undefined : "error");
    throw new Error(msg);
  } finally {
    useLinkImport.setState((s) => ({ jobs: s.jobs.filter((j) => j.id !== jobId) }));
  }
}

type Info = Awaited<ReturnType<typeof window.cw.linkInfo>>;

export function LinkImportDialog() {
  const open = useLinkImport((s) => s.open);
  const [url, setUrl] = useState("");
  const [info, setInfo] = useState<Info | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const [mode, setMode] = useState<LinkMode>("both");
  const [height, setHeight] = useState(1080);
  const [toTimeline, setToTimeline] = useState(true);
  const [folder, setFolder] = useState("");
  const [imgOk, setImgOk] = useState(true);
  const look = useRef(0);
  const close = () => { look.current++; useLinkImport.setState({ open: false }); setUrl(""); setInfo(null); setErr(""); setLoading(false); };

  useEffect(() => {
    if (!open) return;
    window.cw.linkFolder().then(setFolder).catch(() => {});
    navigator.clipboard?.readText?.().then((t) => { if (t && looksLikeLink(t) && !url) setUrl(t.trim()); }).catch(() => {});
  }, [open]);

  // look the link up as soon as it's pasted (title, length, qualities)
  useEffect(() => {
    setInfo(null); setErr(""); setImgOk(true);
    if (!open || !looksLikeLink(url)) { setLoading(false); return; }
    const n = ++look.current; setLoading(true);
    const t = setTimeout(() => {
      window.cw.linkInfo({ url: normal(url) }).then((i) => {
        if (n !== look.current) return;
        setInfo(i); setLoading(false);
        const best = i.heights.filter((h) => h <= 1080).pop() || i.heights[0] || 1080; setHeight(best);
      }, (e) => { if (n === look.current) { setErr(cleanIpcError(e)); setLoading(false); } });
    }, 350);
    return () => clearTimeout(t);
  }, [url, open]);

  if (!open) return null;
  const qualities = info ? info.heights.filter((h) => h >= 360).slice(-5) : [720, 1080, 1440, 2160];
  const ok = looksLikeLink(url) && !err && !info?.isLive; // no need to wait for the preview
  const start = () => {
    if (!ok) return;
    importFromLink(url, { mode, maxHeight: height, addToTimeline: toTimeline, label: info?.title }).catch(() => {});
    close();
  };

  return (
    <Modal title="Import from link" icon={<Link2 size={18} />} onClose={close} width={560}
      footer={<>
        <span className="hint grow" title={folder}>{folder ? <>Saved to <b>{folder.split(/[\\/]/).slice(-2).join("/")}</b></> : null}</span>
        {folder && <button className="btn" onClick={() => window.cw.reveal(folder)}><FolderOpen size={14} />Folder</button>}
        <button className="btn primary" disabled={!ok} onClick={start}><Download size={14} />Download</button>
      </>}>
      <input className="input" autoFocus placeholder="Paste a YouTube link (or TikTok, Instagram, X, Vimeo…)" value={url}
        style={{ width: "100%", height: 38, fontSize: 14 }}
        onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") start(); if (e.key === "Escape") close(); }} />
      <div className="link-card">
        {loading && <div className="flex hint"><Loader2 size={14} className="spin" />Looking up the video…</div>}
        {!loading && err && <div style={{ color: "var(--err)", fontSize: 12.5 }}>{err}</div>}
        {!loading && !err && !info && <div className="hint">Paste a link to a video. Cutlyn downloads it to your Mac and adds it to your edit.</div>}
        {info && (
          <div className="flex" style={{ gap: 12, alignItems: "flex-start" }}>
            {info.thumbnail && imgOk ? <img src={info.thumbnail} onError={() => setImgOk(false)} alt="" style={{ width: 128, aspectRatio: "16/9", objectFit: "cover", borderRadius: 8, flex: "none" }} />
              : <div style={{ width: 128, aspectRatio: "16/9", borderRadius: 8, background: "var(--panel3)", display: "grid", placeItems: "center", flex: "none" }}><Film size={22} /></div>}
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 600, fontSize: 13.5, lineHeight: 1.3 }}>{info.title}</div>
              <div className="hint">{[info.uploader, info.site, info.duration ? fmtTime(info.duration, 30).slice(0, 5) : ""].filter(Boolean).join(" · ")}</div>
              {info.isLive && <div style={{ color: "var(--err)", fontSize: 12 }}>Live streams can't be downloaded.</div>}
              {info.duration > 1200 && <div className="hint">This one is long ({Math.round(info.duration / 60)} min): it'll take a while and use a lot of disk space.</div>}
            </div>
          </div>
        )}
      </div>
      <div className="row"><label>Get</label>
        <Seg full value={mode} onChange={setMode} options={[{ v: "both", l: <span className="flex" style={{ whiteSpace: "nowrap" }}><Film size={13} />Video + audio</span> }, { v: "audio", l: <span className="flex"><Music2 size={13} />Audio only</span> }, { v: "video", l: <span className="flex"><VideoOff size={13} />Video only</span> }]} />
      </div>
      {mode !== "audio" && qualities.length > 1 && (
        <div className="row"><label>Quality</label>
          <Seg value={height} onChange={setHeight} options={qualities.map((h) => ({ v: h, l: h >= 2160 ? "4K" : h >= 1440 ? "2K" : `${h}p` }))} />
        </div>
      )}
      <div className="row"><label>Add to timeline</label><Toggle on={toTimeline} onChange={setToTimeline} /></div>
      <p className="hint">{mode === "audio" ? "Saves the sound as an .m4a file, great for songs and voice lines." : mode === "video" ? "Saves just the picture, with no sound." : "Saves an .mp4 with picture and sound."} Only download videos you have the right to use.</p>
    </Modal>
  );
}

const PHASE: Record<string, string> = { starting: "Starting…", downloading: "Downloading", audio: "Downloading the sound", finishing: "Putting it together…", adding: "Adding to your edit…", done: "Finishing…" };
const mbs = (b?: number) => (b ? `${(b / 1048576).toFixed(1)} MB/s` : "");

export function LinkImportStatus() {
  const jobs = useLinkImport((s) => s.jobs);
  useEffect(() => window.cw.onLinkProgress(({ jobId, p, phase, speed }) => patch(jobId, { p, phase, speed })), []);
  if (!jobs.length) return null;
  return (
    <div className="sep-status">
      {jobs.map((j) => (
        <div key={j.id} className="sep-job">
          <div className="flex">
            {j.phase === "starting" ? <Loader2 size={14} className="spin" /> : <Download size={14} color="var(--accent2)" />}
            <b className="grow ellipsis">{j.label}</b>
            <button className="icon-btn sm" title="Cancel" onClick={() => window.cw.linkCancel(j.id).catch(() => {})}><X size={13} /></button>
          </div>
          <div className="sep-bar"><div style={{ width: `${Math.round(j.p * 100)}%` }} /></div>
          <div className="hint">{PHASE[j.phase] || "Working…"} {j.phase === "downloading" || j.phase === "audio" ? `${Math.round(j.p * 100)}% ${mbs(j.speed)}` : ""}</div>
        </div>
      ))}
    </div>
  );
}
