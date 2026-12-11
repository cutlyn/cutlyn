// Find a shot: type what you're looking for ("a car explosion", "someone crying in the rain") and every video in the
// project is searched by an AI model on this computer (CLIP, see electron/clipper.cjs). Results go onto the timeline.
import { useEffect, useMemo, useRef, useState } from "react";
import { create } from "zustand";
import { ScanSearch, Plus, Loader2, X, Play, Search } from "lucide-react";
import { useStore, uid } from "../state/store";
import { cleanIpcError, mediaUrl, playable, type ShotScan } from "../engine/media";
import { rankShots, queryTexts, mixQuery, type ShotHit } from "../engine/shots";
import { addMoments } from "./Characters";
import { Modal } from "./controls";
import type { Media } from "../types";

interface State {
  open: boolean;
  scans: Record<string, ShotScan>;
  scanning: { mediaId: string; name: string; p: number; done: number; total: number; jobId: string } | null;
  errors: Record<string, string>;
  query: string;
  /** search as soon as the window shows (opened with words already in) */
  auto?: boolean;
}
export const useShots = create<State>(() => ({ open: false, scans: {}, scanning: null, errors: {}, query: "" }));
const S = () => useStore.getState();
const Z = () => useShots.getState();

/** Original videos worth searching (not copies Cutlyn made from them). */
const searchable = (m: Media) => m.kind === "video" && m.status === "ready" && m.duration > 0 && !m.smoothOf && !m.steadyOf && !m.reverseOf && !m.cutoutOf && !m.sharpOf && !m.separated;
/** One look a second (every two for long files). */
const stepFor = (m: Media) => (m.duration > 900 ? 2 : 1);

let running: Promise<void> | null = null;
/** Look through every video not looked at yet (`always`: even with the window closed, for the assistant). */
export function scanShots(always = false): Promise<void> {
  if (running) return running.then(() => (always ? scanShots(true) : undefined));
  running = loop(always).finally(() => { running = null; });
  return running;
}
async function loop(always: boolean) {
  try {
    for (;;) {
      const todo = S().project.media.filter((m) => searchable(m) && !Z().scans[m.id] && !Z().errors[m.id]);
      if (!todo.length || (!Z().open && !always)) break;
      const m = todo[0], total = S().project.media.filter(searchable).length, jobId = uid("shot_");
      useShots.setState({ scanning: { mediaId: m.id, name: m.name, p: 0, done: total - todo.length, total, jobId } });
      try {
        const r = await window.cw.shotScan({ jobId, file: m.path, start: 0, duration: m.duration, step: stepFor(m) });
        useShots.setState((s) => ({ scans: { ...s.scans, [m.id]: r } }));
      } catch (e) {
        const msg = cleanIpcError(e);
        if (msg === "cancelled") break;
        useShots.setState((s) => ({ errors: { ...s.errors, [m.id]: msg } }));
      }
    }
  } finally { useShots.setState({ scanning: null }); }
}

/** Search every video in the project for `q`; best moments first. */
export async function searchShots(q: string, limit = 12): Promise<ShotHit[]> {
  if (!q.trim()) return [];
  await scanShots(true);
  const ids = new Set(S().project.media.map((m) => m.id));
  const scans = Object.fromEntries(Object.entries(Z().scans).filter(([id]) => ids.has(id)));
  if (!Object.keys(scans).length) return [];
  return rankShots(scans, mixQuery(await window.cw.shotText(queryTexts(q))), { limit });
}

export function openShots(query?: string) { useShots.setState({ open: true, ...(query ? { query, auto: true } : {}) }); scanShots(); }
function close() {
  const sc = Z().scanning; if (sc) window.cw.shotCancel(sc.jobId).catch(() => {});
  useShots.setState({ open: false });
}

const pics = new Map<string, string>();
function thumbUrl(h: ShotHit) {
  const k = `${h.mediaId}:${h.t}`; let url = pics.get(k);
  if (!url) {
    const [w, hh] = h.size, raw = Uint8Array.from(atob(h.thumb), (c) => c.charCodeAt(0));
    const cv = document.createElement("canvas"); cv.width = w; cv.height = hh;
    const ctx = cv.getContext("2d")!, img = ctx.createImageData(w, hh);
    for (let i = 0; i < w * hh; i++) { img.data[i * 4] = raw[i * 3]; img.data[i * 4 + 1] = raw[i * 3 + 1]; img.data[i * 4 + 2] = raw[i * 3 + 2]; img.data[i * 4 + 3] = 255; }
    ctx.putImageData(img, 0, 0); url = cv.toDataURL(); pics.set(k, url);
  }
  return url;
}
/** The results as one numbered picture, for the assistant to look at. */
export function shotsSheet(hits: ShotHit[]) {
  const n = Math.min(hits.length, 24), cols = Math.min(4, n), rows = Math.ceil(n / cols), w = 192, h = 108, pad = 20;
  const cv = document.createElement("canvas"); cv.width = cols * w; cv.height = rows * (h + pad);
  const ctx = cv.getContext("2d")!; ctx.fillStyle = "#111"; ctx.fillRect(0, 0, cv.width, cv.height);
  return new Promise<string>((done) => {
    let left = n;
    hits.slice(0, n).forEach((hit, k) => {
      const im = new Image();
      im.onload = im.onerror = () => {
        const x = (k % cols) * w, y = Math.floor(k / cols) * (h + pad);
        try { ctx.drawImage(im, x + 3, y + 3, w - 6, h - 6); } catch {}
        ctx.fillStyle = "#fff"; ctx.font = "bold 14px sans-serif"; ctx.textAlign = "center"; ctx.fillText(`#${k + 1}`, x + w / 2, y + h + 15);
        if (!--left) done(cv.toDataURL("image/jpeg", 0.85).split(",")[1]);
      };
      im.src = thumbUrl(hit);
    });
  });
}
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
const IDEAS = ["an explosion", "a close-up of a face", "someone running", "a city at night", "a sword fight", "rain"];

export function ShotFinder() {
  const st = useShots();
  const media = useStore((s) => s.project.media);
  const [hits, setHits] = useState<ShotHit[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<ShotHit | null>(null);
  const [err, setErr] = useState("");
  const asked = useRef("");
  useEffect(() => window.cw.onShotProgress(({ jobId, p }) => useShots.setState((s) => (s.scanning?.jobId === jobId ? { scanning: { ...s.scanning, p } } : {}))), []);
  useEffect(() => { if (st.open) scanShots(); }, [st.open, media.length]);
  const nScanned = useMemo(() => Object.keys(st.scans).filter((id) => media.some((m) => m.id === id)).length, [st.scans, media]);

  const run = async (q = Z().query) => {
    if (!q.trim()) return;
    asked.current = q; setBusy(true); setErr(""); setPreview(null);
    try { const r = await searchShots(q); if (asked.current === q) setHits(r); }
    catch (e) { setErr(cleanIpcError(e)); }
    finally { setBusy(false); }
  };
  useEffect(() => { if (st.open && st.auto) { useShots.setState({ auto: false }); run(st.query); } }, [st.open, st.auto]); // eslint-disable-line react-hooks/exhaustive-deps
  // when more videos finish, search again so new ones join in
  useEffect(() => { if (st.open && asked.current && !busy) run(asked.current); }, [nScanned]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!st.open) return null;

  const sc = st.scanning, nVideos = media.filter(searchable).length;
  const mName = (id: string) => media.find((m) => m.id === id)?.name.replace(/\.[^.]+$/, "") || "Video";
  return (
    <Modal title="Find a shot" icon={<ScanSearch size={18} />} onClose={close} width={760}
      footer={<>
        <span className="hint grow">{sc ? <><Loader2 size={12} className="spin" /> Looking through {sc.name.replace(/\.[^.]+$/, "")} ({sc.done + 1} of {sc.total}) {Math.round(sc.p * 100)}%</>
          : nVideos ? `Searching ${nScanned} video${nScanned === 1 ? "" : "s"} with an AI model on your computer; nothing is uploaded.` : "Import some videos first."}</span>
        {sc && <button className="btn sm" onClick={() => window.cw.shotCancel(sc.jobId)}><X size={13} />Stop</button>}
        <button className="btn" onClick={close}>Done</button>
      </>}>
      <form className="flex" style={{ gap: 8, marginBottom: 10 }} onSubmit={(e) => { e.preventDefault(); run(); }}>
        <input className="input grow" autoFocus placeholder="Describe the shot, e.g. “a car explosion at night”" value={st.query}
          onKeyDown={(e) => e.stopPropagation()} onChange={(e) => useShots.setState({ query: e.target.value })} />
        <button className="btn primary" disabled={!st.query.trim() || busy}>{busy ? <Loader2 size={14} className="spin" /> : <Search size={14} />}Find</button>
      </form>
      {err && <p className="hint" style={{ color: "var(--danger, #f66)" }}>{err}</p>}
      {!hits ? (
        <div className="sf-ideas"><span className="hint">Try:</span>{IDEAS.map((q) => <button key={q} className="chip" onClick={() => { useShots.setState({ query: q }); run(q); }}>{q}</button>)}</div>
      ) : !hits.length ? <p className="hint">{busy ? "Searching…" : "Nothing found yet."}</p> : (
        <div className="sf-grid">
          {hits.map((h, i) => (
            <div key={`${h.mediaId}:${h.t}`} className={"sf-hit" + (preview === h ? " on" : "")}>
              <button className="sf-pic" title="Watch this shot" onClick={() => setPreview(preview === h ? null : h)}>
                <img src={thumbUrl(h)} alt="" draggable={false} />{i === 0 && <span className="sf-best">Best match</span>}<Play size={14} className="sf-play" />
              </button>
              <div className="flex" style={{ gap: 4 }}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="cf-name" title={mName(h.mediaId)}>{mName(h.mediaId)}</div>
                  <small className="hint">{clock(h.start)} · {(h.end - h.start).toFixed(1)} s</small>
                </div>
                <button className="btn sm" title="Add this shot at the end of your video track" onClick={() => { addMoments([h as any]); S().notify("Shot added to the timeline", "ok"); }}><Plus size={13} />Add</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {preview && <ShotPreview h={preview} />}
    </Modal>
  );
}

function ShotPreview({ h }: { h: ShotHit }) {
  const m = useStore((s) => s.project.media.find((x) => x.id === h.mediaId));
  return (
    <video className="cf-preview" key={`${h.mediaId}${h.start}`} src={m ? mediaUrl(playable(m)) : ""} muted autoPlay playsInline
      onLoadedMetadata={(e) => { e.currentTarget.currentTime = h.start; }}
      onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= h.end) e.currentTarget.currentTime = h.start; }} />
  );
}
