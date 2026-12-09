import { useEffect, useState } from "react";
import { History, RotateCcw, Save, Loader2 } from "lucide-react";
import { useStore } from "../state/store";
import { Modal } from "./controls";
import { rehydrate } from "../engine/media";
import { fmtTime } from "../engine/time";
import type { Project } from "../types";

type Version = { file: string; time: number; label: string; name: string; clips: number; duration: number };

/** Save a named copy of the current project into its version history. */
export async function snapshotVersion(label: string) {
  const p = useStore.getState().project;
  try { return await window.cw.libSnapshot({ id: p.id, json: JSON.stringify({ ...p, updatedAt: Date.now() }), label }); } catch { return null; }
}

/** Replace the open project with a saved version. Undo (⌘Z) brings the previous state back. */
export async function restoreVersion(file: string) {
  const st = useStore.getState(); const cur = st.project;
  await snapshotVersion("Before restore");
  const v = JSON.parse(await window.cw.libLoadVersion({ id: cur.id, file })) as Project;
  if (!v.tracks || !v.clips) throw new Error("That version couldn't be read");
  st.commit((p) => {
    p.name = v.name; p.width = v.width; p.height = v.height; p.fps = v.fps; p.background = v.background;
    p.tracks = v.tracks; p.clips = v.clips; p.look = v.look; p.adjust = v.adjust; p.beatSourceClipId = v.beatSourceClipId; p.markers = v.markers || [];
    // keep media that's already prepared; add anything the old version used that has since been removed
    const have = new Set(p.media.map((m) => m.id));
    for (const m of v.media) if (!have.has(m.id)) p.media.push(m);
  });
  st.set({ selection: [] });
  rehydrate(useStore.getState().project);
}

const ago = (t: number) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now"; if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`; return new Date(t).toLocaleDateString();
};

export function VersionsDialog() {
  const id = useStore((s) => s.project.id);
  const [list, setList] = useState<Version[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const close = () => useStore.setState({ versionsOpen: false });
  const load = () => window.cw.libVersions(id).then(setList).catch(() => setList([]));
  useEffect(() => { load(); }, [id]);

  const restore = async (v: Version) => {
    setBusy(v.file);
    try { await restoreVersion(v.file); useStore.getState().notify(`Restored the version from ${new Date(v.time).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. ⌘Z undoes it.`, "ok"); close(); }
    catch (e: any) { useStore.getState().notify("Couldn't restore: " + (e?.message || e), "error"); }
    finally { setBusy(null); }
  };
  const saveNow = async () => {
    setBusy("save"); const f = await snapshotVersion("Saved by you"); await load(); setBusy(null);
    useStore.getState().notify(f ? "Saved a version" : "Nothing has changed since the last version", f ? "ok" : "info");
  };

  return (
    <Modal title="Version history" icon={<History size={18} />} onClose={close} width={520}
      footer={<><span className="hint" style={{ marginRight: "auto" }}>A version is saved automatically every few minutes while you edit.</span>
        <button className="btn" onClick={saveNow} disabled={busy === "save"}>{busy === "save" ? <Loader2 size={14} className="spin" /> : <Save size={14} />}Save a version now</button></>}>
      {list === null ? <p className="hint">Loading…</p> : !list.length ? (
        <div className="pack"><div className="desc" style={{ marginBottom: 0 }}>No versions yet. Cutlyn keeps one every few minutes while you edit, and before big changes like restoring or AI edits.</div></div>
      ) : (
        <div className="versions">
          {list.map((v) => (
            <div key={v.file} className="version">
              <div className="grow">
                <div className="t">{new Date(v.time).toLocaleString([], { weekday: "short", hour: "numeric", minute: "2-digit" })} <span className="hint">· {ago(v.time)}</span></div>
                <div className="hint">{v.label ? <b>{v.label} · </b> : null}{v.clips} clip{v.clips === 1 ? "" : "s"} · {fmtTime(v.duration).slice(0, 5)} long</div>
              </div>
              <button className="btn sm" disabled={!!busy} onClick={() => restore(v)}>{busy === v.file ? <Loader2 size={13} className="spin" /> : <RotateCcw size={13} />}Restore</button>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}
