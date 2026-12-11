import { IS_WIN } from "./platform";
import { groupClips, ungroup, canGroup } from "./ui/clipTools";
import { Menu } from "lucide-react";
import { useEffect, useState } from "react";
import { Undo2, Redo2, Download, Wand2, Save, CheckCircle2, AlertCircle, Info, ChevronLeft, Loader2, Check, History, Sparkles } from "lucide-react";
import { VersionsDialog } from "./ui/Versions";
import { ImportSummary } from "./ui/ImportSummary";
import { ContextMenuHost } from "./ui/ContextMenu";
import { GraphEditor } from "./ui/GraphEditor";
import { AssistantPanel } from "./ui/Assistant";
import { Guard } from "./ui/ErrorBoundary";
import { copyEffects, pasteEffects } from "./ui/clipTools";
import { SeparationStatus, separateSelection } from "./ui/Separate";
import { CutoutStatus, cutoutSelection } from "./ui/Cutout";
import { TrackingStatus } from "./ui/Tracking";
import { LinkImportDialog, LinkImportStatus, openLinkImport } from "./ui/LinkImport";
import { CaptionsDialog, CaptionsStatus, openCaptions } from "./ui/Captions";
import { RecreateDialog, openRecreate } from "./ui/Recreate";
import { CharacterFinder, openCharacters } from "./ui/Characters";
import { ShotFinder, openShots } from "./ui/Shots";
import { Captions as CaptionsIcon, Copy as CopyIcon } from "lucide-react";
import { exportStill } from "./engine/exporter";
import { useStore, clipEnd, projectDuration } from "./state/store";

/** Open the export dialog, or say why there is nothing to export yet. */
function openExport() {
  const st = useStore.getState();
  if (projectDuration(st.project) <= 0) {
    st.notify(st.project.media.length ? "Nothing to export yet. Drag a clip from Media onto the timeline first." : "Nothing to export yet. Import a clip and put it on the timeline first.", "info");
    return;
  }
  st.set({ exportOpen: true });
}
import { usePacks, STARTER_PACKS } from "./state/packs";
import { Library } from "./ui/Library";
import { Preview } from "./ui/Preview";
import { Inspector } from "./ui/Inspector";
import { Timeline } from "./ui/Timeline";
import { ExportDialog, BeatSyncDialog } from "./ui/Dialogs";
import { Home } from "./ui/Home";
import { goHome, saveNow, startAutosave } from "./state/library";
import { importDialog, newProjectAction, openProject, saveProject, importPackAction, importAlightAction, routeDroppedPaths } from "./ui/actions";
import { importPaths } from "./engine/media";
import { player } from "./engine/player";
import { timelineBeats } from "./engine/time";

function TopBar() {
  const name = useStore((s) => s.project.name);
  const saveState = useStore((s) => s.saveState);
  const canUndo = useStore((s) => s.past.length > 0), canRedo = useStore((s) => s.future.length > 0);
  const assistantOpen = useStore((s) => s.assistantOpen);
  const st = useStore.getState();
  return (
    <div className="topbar">
      {IS_WIN && <button className="icon-btn win-menu" title="Menu (File, Edit, View)" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); window.cw.showMenu({ x: r.left, y: r.bottom + 4 }); }}><Menu size={17} /></button>}
      <button className="home-btn" title="Back to all projects (⇧⌘H)" onClick={goHome}><ChevronLeft size={16} /><div className="brand"><div className="logo"><Wand2 size={13} color="#fff" /></div><span className="grad-text" style={{ fontSize: 15 }}>Cutlyn</span></div></button>
      <input className="project-name" value={name} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
        onChange={(e) => useStore.setState((s) => ({ project: { ...s.project, name: e.target.value }, dirty: true }))} />
      <span className="save-state">{saveState === "saving" ? <><Loader2 size={12} className="spin" />Saving…</> : saveState === "saved" ? <><Check size={12} />Saved</> : <>● Edited</>}</span>
      <div className="spacer" />
      <button className="icon-btn" title="Save now (⌘S) — projects also save automatically" onClick={() => saveProject()}><Save size={16} /></button>
      <div style={{ width: 1, height: 20, background: "var(--border)", margin: "0 4px" }} />
      <button className="icon-btn" title="Undo (⌘Z)" disabled={!canUndo} onClick={st.undo}><Undo2 size={16} /></button>
      <button className="icon-btn" title="Redo (⇧⌘Z)" disabled={!canRedo} onClick={st.redo}><Redo2 size={16} /></button>
      <div style={{ width: 1, height: 20, background: "var(--border)", margin: "0 4px" }} />
      <button className="icon-btn" title="Version history — go back to an earlier version" onClick={() => st.set({ versionsOpen: true })}><History size={16} /></button>
      <div style={{ width: 1, height: 20, background: "var(--border)", margin: "0 4px" }} />
      <button className={"btn" + (assistantOpen ? " on" : "")} title="AI assistant (⌘K)" onClick={() => st.set({ assistantOpen: !assistantOpen })}><Sparkles size={14} />Assistant</button>
      <button className="btn" title="Copy the cuts, flashes and grade of another edit onto your footage (⌥⌘R)" onClick={() => openRecreate()}><CopyIcon size={14} />Recreate</button>
      <button className="btn" title="Turn speech or lyrics into captions (⌥⌘T)" onClick={openCaptions}><CaptionsIcon size={14} />Captions</button>
      <button className="btn" onClick={() => st.set({ beatSyncOpen: true })}><Wand2 size={14} />Beat Sync</button>
      <button className="btn primary" onClick={openExport}><Download size={14} />Export</button>
    </div>
  );
}

function Toast() {
  const t = useStore((s) => s.toast);
  if (!t) return null;
  const Icon = t.kind === "ok" ? CheckCircle2 : t.kind === "error" ? AlertCircle : Info;
  return <div key={t.id} className={"toast " + t.kind}><Icon size={16} color={t.kind === "ok" ? "var(--ok)" : t.kind === "error" ? "var(--err)" : "var(--accent2)"} />{t.text}</div>;
}

const isTyping = (e: Event) => { const t = e.target as HTMLElement; return t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable); };

export function App() {
  const screen = useStore((s) => s.screen);
  const exportOpen = useStore((s) => s.exportOpen);
  const beatSyncOpen = useStore((s) => s.beatSyncOpen);
  const versionsOpen = useStore((s) => s.versionsOpen);
  const assistantOpen = useStore((s) => s.assistantOpen);
  const [fileDrag, setFileDrag] = useState(false);

  useEffect(() => {
    // first run: install the starter packs so the library is full of goodies
    if (!localStorage.getItem("cw.firstRun")) { STARTER_PACKS.forEach((p) => usePacks.getState().install(p)); localStorage.setItem("cw.firstRun", "1"); }

    const offAuto = startAutosave();
    const offMenu = window.cw.onMenu(async (cmd) => {
      const st = useStore.getState();
      if (cmd === "flushClose") { if (st.screen === "editor") await saveNow().catch(() => {}); window.cw.closeNow(); return; }
      if (cmd === "home") return goHome();
      if ((cmd === "undo" || cmd === "redo") && isTyping({ target: document.activeElement } as any)) { document.execCommand(cmd); return; }
      switch (cmd) {
        case "new": return newProjectAction();
        case "open": return openProject();
        case "save": return saveProject();
        case "saveAs": return saveProject(true);
        case "import": return importDialog();
        case "importLink": return st.screen === "editor" && openLinkImport();
        case "importPack": return importPackAction();
        case "importAlight": return importAlightAction();
        case "export": return st.screen === "editor" && openExport();
        case "exportFrame": return st.screen === "editor" && exportStill();
        case "versions": return st.screen === "editor" && st.set({ versionsOpen: true });
        case "copyEffects": return st.screen === "editor" && copyEffects();
        case "pasteEffects": return st.screen === "editor" && pasteEffects();
        case "separateVoice": return st.screen === "editor" && separateSelection();
        case "captions": return st.screen === "editor" && openCaptions();
        case "recreate": return st.screen === "editor" && openRecreate();
        case "characters": return st.screen === "editor" && openCharacters(st.selection[0]);
        case "shots": return st.screen === "editor" && openShots();
        case "textBehind": return st.screen === "editor" && cutoutSelection("behind");
        case "assistant": return st.screen === "editor" && st.set({ assistantOpen: !st.assistantOpen });
        case "undo": return st.screen === "editor" && st.undo();
        case "redo": return st.screen === "editor" && st.redo();
      }
    });
    const offProg = window.cw.onProxyProgress(({ id, p }) => useStore.getState().updateMedia(id, { progress: p }));

    const onKey = (e: KeyboardEvent) => {
      if (isTyping(e)) return;
      const st = useStore.getState(); if (st.screen !== "editor") return; const meta = e.metaKey || e.ctrlKey; const fps = st.project.fps;
      if (st.exportOpen || st.beatSyncOpen || st.versionsOpen) { if (e.key === "Escape") st.set({ exportOpen: false, beatSyncOpen: false, versionsOpen: false }); return; }
      const k = e.key.toLowerCase();
      if (k === " ") { e.preventDefault(); player.toggle(); }
      else if (k === "s" && !meta) st.splitAt(st.playhead);
      else if ((k === "backspace" || k === "delete") && !meta) { e.preventDefault(); st.deleteSelection(e.shiftKey); }
      else if (k === "d" && meta) { e.preventDefault(); st.duplicateSelection(); }
      else if (k === "g" && meta && !e.altKey) {
        e.preventDefault();
        const g = st.selection.map((id) => st.project.clips.find((c) => c.id === id)).find((c) => c?.kind === "group");
        if (e.shiftKey) { if (g) ungroup(g.id); }
        else if (canGroup(st.selection)) groupClips(st.selection);
      }
      else if (k === "a" && meta) { e.preventDefault(); st.select(st.project.clips.map((c) => c.id)); }
      else if (k === "e" && meta) { e.preventDefault(); openExport(); }
      else if (k === "c" && !meta) st.set({ tool: "razor" });
      else if (k === "v" && !meta) st.set({ tool: "select" });
      else if (k === "n" && !meta) st.set({ snap: !st.snap });
      else if (k === "b" && !meta) st.set({ showBeats: !st.showBeats });
      else if (k === "m" && !meta) st.commit((p) => { p.markers = [...p.markers, st.playhead].sort((a, b) => a - b); });
      else if (k === "escape") st.select([]);
      else if (k === "home") player.seek(0);
      else if (k === "end") player.seek(st.project.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 0));
      else if (k === "arrowleft" || k === "arrowright") {
        e.preventDefault(); const dir = k === "arrowright" ? 1 : -1;
        if (e.shiftKey) {
          const { beats } = timelineBeats(st.project); const t = st.playhead;
          const b = dir > 0 ? beats.find((x) => x > t + 0.01) : [...beats].reverse().find((x) => x < t - 0.01);
          if (b !== undefined) player.seek(b);
        } else player.seek(st.playhead + dir / fps);
      }
      else if (k === "=" || k === "+") st.set({ zoom: Math.min(800, st.zoom * 1.3) });
      else if (k === "-") st.set({ zoom: Math.max(8, st.zoom / 1.3) });
      else if (k === "z" && !meta) { const d = st.project.clips.reduce((m, c) => Math.max(m, clipEnd(c)), 5); st.set({ zoom: Math.max(8, Math.min(800, (window.innerWidth - 560) / d)) }); }
    };
    window.addEventListener("keydown", onKey);

    // drag files from Finder anywhere into the window
    let depth = 0;
    const hasFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files");
    const enter = (e: DragEvent) => { if (hasFiles(e) && useStore.getState().screen === "editor") { depth++; setFileDrag(true); } };
    const leave = (e: DragEvent) => { if (hasFiles(e)) { depth = Math.max(0, depth - 1); if (!depth) setFileDrag(false); } };
    const over = (e: DragEvent) => { e.preventDefault(); };
    const drop = (e: DragEvent) => {
      e.preventDefault(); depth = 0; setFileDrag(false);
      if (!e.dataTransfer?.files.length || useStore.getState().screen !== "editor") return;
      const paths = Array.from(e.dataTransfer.files).map((f) => window.cw.pathForFile(f)).filter(Boolean);
      routeDroppedPaths(paths).then((media) => { if (media.length) importPaths(media, { addToTimeline: true }); });
    };
    window.addEventListener("dragenter", enter); window.addEventListener("dragleave", leave); window.addEventListener("dragover", over); window.addEventListener("drop", drop);
    return () => { offAuto(); offMenu(); offProg(); window.removeEventListener("keydown", onKey); window.removeEventListener("dragenter", enter); window.removeEventListener("dragleave", leave); window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
  }, []);

  if (screen === "home") return <><Home /><Toast /></>;
  return (
    <div className="app">
      <TopBar />
      <div className={"main" + (assistantOpen ? " with-ai" : "")}>
        <Guard name="library"><Library /></Guard>
        <Guard name="preview"><Preview /></Guard>
        <Guard name="inspector"><Inspector /></Guard>
        {assistantOpen && <Guard name="assistant"><AssistantPanel /></Guard>}
      </div>
      <Guard name="timeline"><Timeline /></Guard>
      {exportOpen && <ExportDialog />}
      {beatSyncOpen && <BeatSyncDialog />}
      {versionsOpen && <VersionsDialog />}
      <ImportSummary />
      <GraphEditor />
      <ContextMenuHost />
      <SeparationStatus />
      <CaptionsStatus />
      <CaptionsDialog />
      <RecreateDialog />
      <CharacterFinder />
      <ShotFinder />
      <CutoutStatus />
      <LinkImportStatus />
      <TrackingStatus />
      <LinkImportDialog />
      {fileDrag && <div className="drop-overlay"><div>Drop to add to your edit</div></div>}
      <Toast />
    </div>
  );
}
