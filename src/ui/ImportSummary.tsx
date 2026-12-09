import { useEffect, useState } from "react";
import { create } from "zustand";
import { PackageCheck, Shuffle, Type, ListOrdered, Move, Palette, Sparkles, ArrowRight, Check, Info, AlertTriangle, Lightbulb } from "lucide-react";
import { useStore } from "../state/store";
import { fmtTime } from "../engine/time";
import { Modal } from "./controls";
import { addTextClip, addTextSequence, applyItem, applyTransitionSmart } from "./actions";

// ------------------------------------------------------------------ data
export type ImportKind = "transition" | "text" | "sequence" | "motion" | "look" | "combo";
export interface ImportedItem {
  kind: ImportKind; id: string; name: string; file: string;
  /** sequences: how many timed lines */ lines?: number;
  /** text styles: the sequence this style is a line of */ partOf?: string;
  sample?: string; anchor?: string;
}
export interface ImportReport { items: ImportedItem[]; notes: string[]; unsupported: string[]; failed: string[]; files: string[] }

/** Which library tab each kind of import lives in. */
export const LIB_TAB: Record<ImportKind, string> = { transition: "transitions", text: "text", sequence: "text", motion: "animate", look: "looks", combo: "effects" };

const useImportSummary = create<{ report: ImportReport | null }>(() => ({ report: null }));
export const openImportSummary = (report: ImportReport) => useImportSummary.setState({ report });
const close = () => useImportSummary.setState({ report: null });

const ANCHOR: Record<string, [string, string]> = {
  in: ["Entry", "plays as the clip starts"], out: ["Exit", "plays as the clip ends"],
  fit: ["Whole clip", "stretches across the clip"], loop: ["Loop", "repeats for the whole clip"],
};

interface KindInfo { label: string; icon: typeof Type; color: string; where: string; what: string; use: string; needsClip?: boolean; needsSelection?: boolean }
function info(it: ImportedItem): KindInfo {
  switch (it.kind) {
    case "transition": return { label: "Transition", icon: Shuffle, color: "#5b8cff", where: "Transitions tab", what: "Plays at the cut between two clips.", use: "Puts it on the selected clip, or on the cut nearest the playhead.", needsClip: true };
    case "sequence": return { label: `Text sequence (${it.lines} line${it.lines === 1 ? "" : "s"})`, icon: ListOrdered, color: "#d0569a", where: "Text tab → Text sequences", what: "Several text lines that pop in one after another, with their original timing.", use: "Adds every line at the playhead. Click a line afterwards to change its words." };
    case "text": return { label: "Text style", icon: Type, color: "#d0569a", where: "Text tab → Styles", what: "A ready-made look (font, colours, animation) for a line of text.", use: "Adds a text clip at the playhead. Type your words in the panel on the right." };
    case "motion": { const a = ANCHOR[it.anchor || ""]; return { label: "Animation", icon: Move, color: "#3fb6a8", where: `Animate tab${a ? ` → ${a[0]}` : ""}`, what: a ? `Moves a clip or text — ${a[1]}.` : "Moves a clip or text.", use: "Animates the selected clips.", needsSelection: true }; }
    case "look": return { label: "Look", icon: Palette, color: "#f0a33c", where: "Looks tab", what: "A colour grade / filter.", use: "Colours the selected clips — or the whole video if nothing is selected." };
    case "combo": return { label: "Effect combo", icon: Sparkles, color: "#8b6cff", where: "Effects tab → One-click combos", what: "A stack of effects added in one click.", use: "Adds the effects to the selected clips.", needsSelection: true };
  }
}

/** Open the item's library tab and point at its card. */
function showInLibrary(it: ImportedItem, all: ImportedItem[]) {
  const target = it.partOf ? all.find((x) => x.id === it.partOf) || it : it;
  useStore.setState({ libraryTab: LIB_TAB[target.kind] });
  close();
  let tries = 0;
  const find = () => {
    const root = document.querySelector(".panel.left .panel-body"); if (!root) return;
    const label = Array.from(root.querySelectorAll<HTMLElement>(".card .label, .card .t")).find((el) => (el.firstChild?.textContent || el.textContent || "").trim() === target.name);
    const card = label?.closest<HTMLElement>(".card");
    if (!card) { if (++tries < 10) setTimeout(find, 60); return; }
    card.scrollIntoView({ block: "center", behavior: "smooth" });
    card.classList.remove("cw-import-flash"); void card.offsetWidth; card.classList.add("cw-import-flash");
    setTimeout(() => card.classList.remove("cw-import-flash"), 2600);
  };
  setTimeout(find, 50);
}

// ------------------------------------------------------------------ panel
export function ImportSummary() {
  const report = useImportSummary((s) => s.report);
  useEffect(() => {
    if (!report) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); close(); } };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [report]);
  if (!report) return null;
  return <Summary report={report} />;
}

function Summary({ report }: { report: ImportReport }) {
  const { items, notes, unsupported, failed, files } = report;
  const shown = items.filter((i) => !i.partOf);
  const lineCount = (seqId: string) => items.filter((i) => i.partOf === seqId).length;
  const n = shown.length;
  const fileWord = files.length === 1 ? `“${files[0]}”` : `${files.length} files`;
  const good = notes.length + unsupported.length + failed.length > 0;
  return (
    <Modal width={640} icon={<PackageCheck size={18} color="#3ddc97" />} title="Import summary" onClose={close}
      footer={<>
        <span className="hint grow import-tip"><Lightbulb size={13} />Everything stays in your library (look for the <span className="badge am-badge">AM</span> badge) — click a card to add it, or drag it onto the timeline.</span>
        <button className="btn primary" onClick={close}>Done</button>
      </>}>
      <p className="import-lead">
        {n ? <>Added <b>{n} {n === 1 ? "thing" : "things"}</b> from {fileWord} to your library, in the <b>Alight Motion imports</b> pack. They’re there in every project.</>
          : <>Nothing could be imported from {fileWord}.</>}
      </p>
      {n > 0 && <div className="import-list">{shown.map((it) => <Row key={it.kind + it.id} it={it} all={items} lines={it.kind === "sequence" ? lineCount(it.id) : 0} multi={files.length > 1} />)}</div>}
      {good && (
        <div className="import-good">
          <div className="h" style={{ marginTop: 4 }}><span><Info size={12} style={{ verticalAlign: -2, marginRight: 5 }} />Good to know</span></div>
          <ul>
            {notes.map((t, i) => <li key={"n" + i}>{t}</li>)}
            {unsupported.length > 0 && <li>Some Alight Motion effects have no Cutlyn match yet, so they were left out: {unsupported.join(", ")}.</li>}
            {failed.map((t, i) => <li key={"f" + i} className="import-fail"><AlertTriangle size={12} />Couldn’t import {t}</li>)}
          </ul>
        </div>
      )}
    </Modal>
  );
}

function Row({ it, all, lines, multi }: { it: ImportedItem; all: ImportedItem[]; lines: number; multi: boolean }) {
  const k = info(it);
  const hasSel = useStore((s) => s.selection.some((id) => { const c = s.project.clips.find((x) => x.id === id); return !!c && c.kind !== "audio"; }));
  const hasClip = useStore((s) => s.project.clips.some((c) => c.kind !== "audio"));
  const [done, setDone] = useState<string | null>(null);
  const blocked = k.needsSelection && !hasSel ? "Select a clip first" : k.needsClip && !hasClip ? "Add a clip to the timeline first" : null;
  const use = () => {
    const s = useStore.getState();
    switch (it.kind) {
      case "transition": {
        const r = applyTransitionSmart(it.id); if (!r) return;
        const c = useStore.getState().project.clips.find((x) => x.id === r.clipId);
        const msg = r.atCut ? `Added at the cut at ${fmtTime(c?.start ?? 0).slice(0, 5)}` : "Added to the start of the clip";
        s.notify(`${it.name}: ${msg.toLowerCase()}`, "ok"); setDone(msg); return;
      }
      case "text": addTextClip(it.id); setDone("Text added at the playhead"); return;
      case "sequence": addTextSequence(it.id); setDone("Lines added at the playhead"); return;
      case "motion": applyItem({ kind: "motion", id: it.id }); setDone("Animation added"); return;
      case "combo": applyItem({ kind: "combo", id: it.id }); setDone("Effects added"); return;
      case "look": applyItem({ kind: "look", id: it.id }); setDone(hasSel ? "Look applied" : "Look applied to the whole video"); return;
    }
  };
  return (
    <div className="import-row">
      <div className="import-ic" style={{ color: k.color, background: k.color + "22" }}><k.icon size={17} /></div>
      <div className="import-main">
        <div className="import-name">{it.name}<span className="badge import-kind">{k.label}</span></div>
        <div className="hint">{k.what}{it.kind === "sequence" && lines > 0 ? ` Each line’s style is also in Text → Styles.` : ""}</div>
        <div className="import-where">
          <button className="import-link" onClick={() => showInLibrary(it, all)} title="Open this tab in the library">Find it in <b>{k.where}</b><ArrowRight size={12} /></button>
          {multi && <span className="import-file">from {it.file}</span>}
        </div>
        {done ? <div className="import-done"><Check size={12} />{done}</div> : <div className="import-use-hint">{blocked || k.use}</div>}
      </div>
      <button className={"btn sm" + (blocked ? "" : " primary")} disabled={!!blocked} onClick={use} title={blocked || k.use}>Use it</button>
    </div>
  );
}
