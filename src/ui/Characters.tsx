// Character finder: scans the videos in the project for faces (an AI model on this computer, see electron/facer.cjs),
// groups them into people, and lists every moment a person is on screen, ready to add to the timeline.
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { UserSearch, Plus, Loader2, X, Play } from "lucide-react";
import { useStore, uid, clipEnd } from "../state/store";
import { clipFromMedia, cleanIpcError, mediaUrl, playable, type FaceScan } from "../engine/media";
import { groupPeople, momentsOf, personIn, type Person, type Moment, type FaceRef } from "../engine/faces";
import { fmtTime, srcTime } from "../engine/time";
import { Modal } from "./controls";
import type { Media } from "../types";

interface State {
  open: boolean;
  scans: Record<string, FaceScan>;          // by media id
  scanning: { mediaId: string; name: string; p: number; done: number; total: number; jobId: string } | null;
  errors: Record<string, string>;
  focus: { mediaId: string; t0: number; t1: number } | null;  // "who's in this clip?"
  pick: string | null;                        // chosen person id
  names: Record<string, string>;              // names the user typed, by a face of that person ("mediaId:i")
}
export const useCharacters = create<State>(() => ({ open: false, scans: {}, scanning: null, errors: {}, focus: null, pick: null, names: {} }));
const S = () => useStore.getState();
const C = () => useCharacters.getState();

/** Original videos worth scanning (not copies Cutlyn made from them). */
const scannable = (m: Media) => m.kind === "video" && m.status === "ready" && m.width > 0 && m.duration > 0 && !m.smoothOf && !m.steadyOf && !m.reverseOf && !m.cutoutOf && !m.sharpOf && !m.separated;
/** One look every half second (every second for long files). */
const stepFor = (m: Media) => (m.duration > 600 ? 1 : 0.5);

let running: Promise<void> | null = null;
/** Scan every video not scanned yet (`always`: even with the finder closed, for the assistant). */
export function scanAll(always = false): Promise<void> {
  if (running) return running.then(() => (always ? scanAll(true) : undefined));
  running = scanLoop(always).finally(() => { running = null; });
  return running;
}
async function scanLoop(always: boolean) {
  try {
    for (;;) {
      const todo = S().project.media.filter((m) => scannable(m) && !C().scans[m.id] && !C().errors[m.id]);
      if (!todo.length || (!C().open && !always)) break;
      const m = todo[0], total = S().project.media.filter(scannable).length, done = total - todo.length;
      const jobId = uid("face_");
      useCharacters.setState({ scanning: { mediaId: m.id, name: m.name, p: 0, done, total, jobId } });
      try {
        const r = await window.cw.faceScan({ jobId, file: m.path, duration: m.duration, step: stepFor(m), width: m.width, height: m.height });
        useCharacters.setState((s) => ({ scans: { ...s.scans, [m.id]: r } }));
      } catch (e) {
        const msg = cleanIpcError(e);
        if (msg === "cancelled") break;
        useCharacters.setState((s) => ({ errors: { ...s.errors, [m.id]: msg } }));
      }
    }
  } finally { useCharacters.setState({ scanning: null }); }
}

/** The people found so far (grouped from every scanned video in the project). */
export function currentPeople() {
  const media = S().project.media, all: FaceRef[] = [];
  for (const [mediaId, sc] of Object.entries(C().scans)) if (media.some((m) => m.id === mediaId)) sc.faces.forEach((f, i) => all.push({ mediaId, i, f }));
  return groupPeople(all);
}
export const stepOf = (mediaId: string) => C().scans[mediaId]?.step || 0.5;

/** A picture of numbered faces (JPEG, base64), so the assistant can see who is who. */
export function facesSheet(people: Person[]) {
  const n = Math.min(people.length, 24), cols = Math.min(6, n), rows = Math.ceil(n / cols), cell = 112, pad = 22;
  const cv = document.createElement("canvas"); cv.width = cols * cell; cv.height = rows * (cell + pad);
  const ctx = cv.getContext("2d")!; ctx.fillStyle = "#111"; ctx.fillRect(0, 0, cv.width, cv.height);
  const size = Object.values(C().scans)[0]?.thumb || 48;
  people.slice(0, n).forEach((p, k) => {
    const raw = Uint8Array.from(atob(p.best.f.thumb), (ch) => ch.charCodeAt(0));
    const im = ctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) { im.data[i * 4] = raw[i * 3]; im.data[i * 4 + 1] = raw[i * 3 + 1]; im.data[i * 4 + 2] = raw[i * 3 + 2]; im.data[i * 4 + 3] = 255; }
    const tmp = document.createElement("canvas"); tmp.width = tmp.height = size; tmp.getContext("2d")!.putImageData(im, 0, 0);
    const x = (k % cols) * cell, y = Math.floor(k / cols) * (cell + pad);
    ctx.drawImage(tmp, x + 4, y + 4, cell - 8, cell - 8);
    ctx.fillStyle = "#fff"; ctx.font = "bold 15px sans-serif"; ctx.textAlign = "center"; ctx.fillText(`#${k + 1}`, x + cell / 2, y + cell + 15);
  });
  return cv.toDataURL("image/jpeg", 0.85).split(",")[1];
}

/** Open the finder. With a clip, it starts on the person who's most in that clip. */
export function openCharacters(clipId?: string) {
  const c = clipId ? S().project.clips.find((x) => x.id === clipId) : undefined;
  let focus: State["focus"] = null;
  if (c?.kind === "video" && c.mediaId) {
    // a sharper/smooth copy points back at its original, which is what gets scanned
    const m = S().project.media.find((x) => x.id === c.mediaId);
    const orig = c.sharp?.mediaId || c.smooth?.mediaId || m?.sharpOf || m?.smoothOf || c.mediaId;
    const a = srcTime(c, 0), b = srcTime(c, c.duration);
    focus = c.sharp || c.smooth || m?.sharpOf || m?.smoothOf ? null : { mediaId: orig, t0: Math.min(a, b), t1: Math.max(a, b) };
  }
  useCharacters.setState({ open: true, focus, pick: null });
  scanAll();
}
function close() {
  const sc = C().scanning; if (sc) window.cw.faceCancel(sc.jobId).catch(() => {});
  useCharacters.setState({ open: false });
}

// face pictures: 48 × 48 RGB from the scan, turned into images once
const thumbs = new Map<string, string>();
function faceImg(r: FaceRef, size: number) {
  const k = `${r.mediaId}:${r.i}`;
  let url = thumbs.get(k);
  if (!url) {
    const raw = Uint8Array.from(atob(r.f.thumb), (ch) => ch.charCodeAt(0));
    const cv = document.createElement("canvas"); cv.width = cv.height = size;
    const ctx = cv.getContext("2d")!, img = ctx.createImageData(size, size);
    for (let i = 0; i < size * size; i++) { img.data[i * 4] = raw[i * 3]; img.data[i * 4 + 1] = raw[i * 3 + 1]; img.data[i * 4 + 2] = raw[i * 3 + 2]; img.data[i * 4 + 3] = 255; }
    ctx.putImageData(img, 0, 0); url = cv.toDataURL(); thumbs.set(k, url);
  }
  return url;
}
const Face = ({ r, size = 56, scanSize }: { r: FaceRef; size?: number; scanSize: number }) => <img className="cf-face" src={faceImg(r, scanSize)} width={size} height={size} alt="" draggable={false} />;

/** 75.4 → "1:15" */
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** Put moments on the timeline, one after another at the end of the main video track (or at the playhead). */
export function addMoments(list: Moment[], at?: number) {
  const s = S(), p = s.project;
  const track = p.tracks.filter((t) => t.kind === "video" && !t.front).slice(-1)[0] || p.tracks.find((t) => t.kind === "video");
  if (!track) return [];
  let t = at ?? p.clips.filter((c) => c.trackId === track.id).reduce((mx, c) => Math.max(mx, clipEnd(c)), 0);
  const clips: ReturnType<typeof clipFromMedia>[] = [];
  for (const mo of list) {
    const m = p.media.find((x) => x.id === mo.mediaId); if (!m) continue;
    const c = clipFromMedia(m, t, track.id);
    c.in = mo.start; c.duration = Math.max(0.3, Math.min(m.duration - mo.start, mo.end - mo.start));
    clips.push(c); t += c.duration;
  }
  if (clips.length) { s.addClips(clips); s.select(clips.map((c) => c.id)); }
  return clips.map((c) => c.id);
}

export function CharacterFinder() {
  const st = useCharacters();
  const media = useStore((s) => s.project.media);
  const [preview, setPreview] = useState<Moment | null>(null);
  useEffect(() => window.cw.onFaceProgress(({ jobId, p }) => useCharacters.setState((s) => (s.scanning?.jobId === jobId ? { scanning: { ...s.scanning, p } } : {}))), []);
  // new videos imported while it's open get scanned too
  useEffect(() => { if (st.open) scanAll(); }, [st.open, media.length]);

  const people = useMemo(() => {
    const all: FaceRef[] = [];
    for (const [mediaId, sc] of Object.entries(st.scans)) if (media.some((m) => m.id === mediaId)) sc.faces.forEach((f, i) => all.push({ mediaId, i, f }));
    return groupPeople(all);
  }, [st.scans, media]);
  const scanSize = Object.values(st.scans)[0]?.thumb || 48;
  const shown = people.filter((p) => p.faces.length >= 2 || people.length <= 12);
  const focusPerson = st.focus ? personIn(people, st.focus.mediaId, st.focus.t0, st.focus.t1) : null;
  const pick = people.find((p) => p.id === st.pick) || focusPerson || null;
  const nameOf = (p: Person) => st.names[p.faces.map((r) => `${r.mediaId}:${r.i}`).find((k) => st.names[k]) || ""] || "";
  const moments = pick ? momentsOf(pick, (id) => st.scans[id]?.step || 0.5).sort((a, b) => a.mediaId.localeCompare(b.mediaId) || a.start - b.start) : [];
  const mName = (id: string) => media.find((m) => m.id === id)?.name.replace(/\.[^.]+$/, "") || "Video";
  const totalTime = moments.reduce((s, m) => s + (m.end - m.start), 0);
  if (!st.open) return null;

  const sc = st.scanning;
  const nVideos = media.filter(scannable).length;
  return (
    <Modal title="Character finder" icon={<UserSearch size={18} />} onClose={close} width={760}
      footer={<>
        <span className="hint grow">{sc ? <><Loader2 size={12} className="spin" /> Looking for faces in {sc.name.replace(/\.[^.]+$/, "")} ({sc.done + 1} of {sc.total}) {Math.round(sc.p * 100)}%</>
          : nVideos ? `Searched ${Object.keys(st.scans).length} video${Object.keys(st.scans).length === 1 ? "" : "s"}. Faces are found by an AI model on your computer; nothing is uploaded.` : "Import some videos first."}</span>
        {sc && <button className="btn sm" onClick={() => window.cw.faceCancel(sc.jobId)}><X size={13} />Stop</button>}
        <button className="btn" onClick={close}>Done</button>
      </>}>
      <div className="cf">
        <div className="cf-people">
          {!shown.length && <p className="hint">{sc ? "Finding faces…" : nVideos ? "No faces found in your videos." : "Import a video to find the people in it."}</p>}
          {shown.map((p, k) => (
            <button key={p.id} className={"cf-person" + (pick?.id === p.id ? " on" : "")} title={`${p.faces.length} looks`} onClick={() => { useCharacters.setState({ pick: p.id }); setPreview(null); }}>
              <Face r={p.best} scanSize={scanSize} />
              <span className="ellipsis">{nameOf(p) || `Person ${k + 1}`}</span>
              <small>{(n => `${n} shot${n === 1 ? "" : "s"}`)(momentsOf(p, (id) => st.scans[id]?.step || 0.5).length)}</small>
            </button>
          ))}
        </div>
        <div className="cf-moments">
          {!pick ? <p className="hint">Pick a person to see every moment they're on screen.</p> : <>
            <div className="flex" style={{ gap: 8, marginBottom: 8 }}>
              <Face r={pick.best} size={40} scanSize={scanSize} />
              <input className="input grow" placeholder="Name this person (optional)" value={nameOf(pick)} onKeyDown={(e) => e.stopPropagation()}
                onChange={(e) => { const v = e.target.value; useCharacters.setState((s) => ({ names: { ...s.names, [`${pick.best.mediaId}:${pick.best.i}`]: v } })); }} />
              <button className="btn primary sm" title="Adds every moment, one after another, at the end of your video track"
                onClick={() => { const ids = addMoments(moments); S().notify(`Added ${ids.length} shot${ids.length === 1 ? "" : "s"} of ${nameOf(pick) || "this person"} (${fmtTime(totalTime)}).`, "ok"); }}>
                <Plus size={13} />Add all {moments.length}
              </button>
            </div>
            <div className="cf-list">
              {moments.map((mo, i) => (
                <div key={i} className={"cf-moment" + (preview === mo ? " on" : "")}>
                  <Face r={mo.best} size={44} scanSize={scanSize} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="cf-name" title={mName(mo.mediaId)}>{mName(mo.mediaId)}</div>
                    <small className="hint">{clock(mo.start)} – {clock(mo.end)} · {(mo.end - mo.start).toFixed(1)} s</small>
                  </div>
                  <button className="icon-btn sm" title="Watch this moment" onClick={() => setPreview(preview === mo ? null : mo)}><Play size={13} /></button>
                  <button className="btn sm" title="Add this moment at the end of your video track" onClick={() => { addMoments([mo]); S().notify("Shot added to the timeline", "ok"); }}><Plus size={13} />Add</button>
                </div>
              ))}
            </div>
            {preview && <MomentPreview mo={preview} />}
          </>}
        </div>
      </div>
    </Modal>
  );
}

/** Plays a moment from the editing copy, looping. */
function MomentPreview({ mo }: { mo: Moment }) {
  const m = useStore((s) => s.project.media.find((x) => x.id === mo.mediaId));
  const src = m ? mediaUrl(playable(m)) : "";
  return (
    <video className="cf-preview" key={`${mo.mediaId}${mo.start}`} src={src} muted autoPlay playsInline
      onLoadedMetadata={(e) => { e.currentTarget.currentTime = mo.start; }}
      onTimeUpdate={(e) => { if (e.currentTarget.currentTime >= mo.end) e.currentTarget.currentTime = mo.start; }} />
  );
}
