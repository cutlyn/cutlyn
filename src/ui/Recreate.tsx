// "Recreate this edit" dialog: pick a reference edit, your footage and a song; Cutlyn copies the reference's
// cuts, flashes, black cards and grade onto your clips (src/ai/recreate.ts), then the assistant can add the text.
import { useState } from "react";
import { create } from "zustand";
import { Copy, Sparkles, Link2 } from "lucide-react";
import { useStore } from "../state/store";
import { cleanIpcError } from "../engine/media";
import { recreateEdit } from "../ai/recreate";
import { sendToAssistant, useAssistant } from "../ai/assistant";
import { useLinkImport } from "./LinkImport";
import { Modal, Toggle } from "./controls";

type Result = Awaited<ReturnType<typeof recreateEdit>>;
export const useRecreate = create<{ open: boolean; refId?: string }>(() => ({ open: false }));
export const openRecreate = (refId?: string) => useRecreate.setState({ open: true, refId });
const st = () => useStore.getState();

/** The message that hands the finishing touches to the assistant. */
export function finishPrompt(r: Result, refId: string, refName: string) {
  return [
    `I used "Recreate this edit" to copy the structure of my reference edit "${refName}" (media_id ${refId}) onto my own footage: ${r.shots_placed} shots from ${r.from}s to ${r.to}s on track ${r.track_id}${r.flashes ? `, ${r.flashes} flashes` : ""}${r.grade_clip_id ? ", and an adjustment layer copying its colour grade" : ""}. Timing: ${r.timing}.`,
    `Now finish it so it feels like the reference. Run scan_media on the reference (media_id ${refId}) and look_at_frames on it where you need detail, then copy what the structure didn't: its text (the words, font style, size, position and when each word appears), zooms, shakes, speed ramps and overlays.`,
    `Keep the cuts that are already placed. Only swap a shot's footage (edit_clips source_in, or a different media) if it clearly doesn't fit the moment. Don't put the reference video itself in the edit. Finish with review_edit and fix what it finds.`,
  ].join("\n\n");
}

export function RecreateDialog() {
  const { open, refId: want } = useRecreate();
  const media = useStore((s) => s.project.media);
  const vids = media.filter((m) => m.kind === "video" && !m.smoothOf && !m.steadyOf && !m.reverseOf && !/\.cutout\.webm$/.test(m.path));
  const songs = media.filter((m) => m.kind === "audio" && !m.separated);
  const [refId, setRefId] = useState<string | undefined>(undefined);
  const ref = vids.find((m) => m.id === (refId ?? want)) || vids[0];
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const footage = vids.filter((m) => m.id !== ref?.id && !skip.has(m.id));
  const [song, setSong] = useState("reference");
  const songV = song === "reference" && ref && !ref.hasAudio ? (songs[0]?.id ?? "timeline") : song;
  const [grade, setGrade] = useState(true);
  const [flashes, setFlashes] = useState(true);
  const [finish, setFinish] = useState(true);
  const [busy, setBusy] = useState<{ phase: string; p: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [done, setDone] = useState<Result | null>(null);
  const hasKey = useAssistant((s) => !!s.config?.hasKey);
  if (!open) return null;
  const close = () => { if (busy) return; setErr(null); setDone(null); useRecreate.setState({ open: false, refId: undefined }); };
  const notReady = [ref, ...footage].filter((m) => m && m.status !== "ready");
  const go = async () => {
    if (!ref) return; setErr(null); setDone(null); setBusy({ phase: "Starting", p: 0 });
    try {
      const r = await recreateEdit({ referenceId: ref.id, footageIds: footage.map((m) => m.id), song: songV, grade, flashes }, (phase, p) => setBusy({ phase, p }));
      setDone(r);
      st().notify(`Recreated ${r.shots_placed} shots from ${ref.name.replace(/\.[^.]+$/, "")}`, "ok");
      if (finish && hasKey) { useRecreate.setState({ open: false }); setDone(null); st().set({ assistantOpen: true }); sendToAssistant(finishPrompt(r, ref.id, ref.name)); }
    } catch (e) { setErr(cleanIpcError(e)); }
    finally { setBusy(null); }
  };
  const toggle = (id: string) => setSkip((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  return (
    <Modal title="Recreate an edit" icon={<Copy size={18} />} onClose={close} width={560}
      footer={done ? <>
        <span className="hint" style={{ marginRight: "auto" }}>Undo (⌘Z) takes it all back.</span>
        {hasKey && <button className="btn" onClick={() => { const r = done; close(); st().set({ assistantOpen: true }); sendToAssistant(finishPrompt(r, ref!.id, ref!.name)); }}><Sparkles size={14} />Let the assistant add the text</button>}
        <button className="btn primary" onClick={close}>Done</button>
      </> : <>
        <span className="hint" style={{ marginRight: "auto" }}>Copies the cuts, flashes and grade onto your footage.</span>
        <button className="btn" disabled={!!busy} onClick={close}>Cancel</button>
        <button className="btn primary" disabled={!!busy || !ref || !footage.length || notReady.length > 0} onClick={go}><Copy size={14} />Recreate</button>
      </>}>
      {busy ? (
        <div style={{ padding: "18px 0" }}>
          <div className="sep-bar"><div style={{ width: `${Math.round(busy.p * 100)}%` }} /></div>
          <p className="hint">{busy.phase}…</p>
        </div>
      ) : done ? (
        <div>
          <div className="pack">Placed <b>{done.shots_placed}</b> shots ({done.from}s–{done.to}s){done.flashes ? <>, <b>{done.flashes}</b> flashes</> : null}{done.black_cards ? <>, <b>{done.black_cards}</b> black cards</> : null}{done.grade_clip_id ? <>, and a <b>Reference grade</b> adjustment layer</> : null}.</div>
          <p className="hint">Timing: {done.timing}. The reference: {String((done.reference as any).grade)}, median shot {String((done.reference as any).median_shot_s)}s.</p>
          {done.warnings?.map((w, i) => <p key={i} className="hint" style={{ color: "var(--warn, #f5b14c)" }}>{w}</p>)}
          {!hasKey && <p className="hint">Add your API key in the Assistant to have it copy the reference's text too.</p>}
        </div>
      ) : vids.length < 2 ? (
        <div className="pack">
          Import the edit you want to copy and at least one video of your own footage first (drag them in, or use Import from a link).
          <div style={{ marginTop: 10 }}><button className="btn sm" onClick={() => { close(); useLinkImport.setState({ open: true }); }}><Link2 size={13} />Import from a link</button></div>
        </div>
      ) : <>
        {err && <div className="pack" style={{ borderColor: "var(--err)", color: "var(--err)" }}>{err}</div>}
        <div className="row"><label>Edit to copy</label>
          <select className="select" value={ref?.id} onChange={(e) => setRefId(e.target.value)}>
            {vids.map((m) => <option key={m.id} value={m.id}>{m.name.slice(0, 50)} · {m.duration.toFixed(0)}s</option>)}
          </select></div>
        <div className="h mt12">Your footage</div>
        <div className="rc-list">
          {vids.filter((m) => m.id !== ref?.id).map((m) => (
            <label key={m.id} className="rc-item">
              <input type="checkbox" checked={!skip.has(m.id)} onChange={() => toggle(m.id)} />
              <span className="grow ellipsis">{m.name}</span>
              <span className="hint">{m.width && m.height ? `${Math.min(m.width, m.height)}p · ` : ""}{m.duration.toFixed(0)}s</span>
            </label>
          ))}
        </div>
        <div className="row mt12"><label>Song</label>
          <select className="select" value={songV} onChange={(e) => setSong(e.target.value)}>
            {ref?.hasAudio && <option value="reference">The reference's own sound</option>}
            {songs.map((m) => <option key={m.id} value={m.id}>{m.name.slice(0, 50)}</option>)}
            <option value="timeline">The song already on the timeline</option>
          </select></div>
        {songV !== "reference" && <p className="hint">Cuts are copied in beats, so they land on the same beats of your song.</p>}
        <div className="row"><label>Copy the grade</label><Toggle on={grade} onChange={setGrade} /></div>
        <div className="row"><label>Copy flashes</label><Toggle on={flashes} onChange={setFlashes} /></div>
        {hasKey && <div className="row"><label>Then the assistant adds the text</label><Toggle on={finish} onChange={setFinish} title="It looks at the reference and copies its words, text style, zooms and shakes" /></div>}
        {notReady.length > 0 && <p className="hint">Waiting for {notReady.map((m) => m!.name).join(", ")} to finish importing…</p>}
        <p className="hint">Each shot of the reference gets the most similar moment of your footage (by movement and brightness), at the same time or on the same beat.</p>
      </>}
    </Modal>
  );
}
