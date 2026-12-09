import { useStore, newProject, uid } from "./store";
import { player } from "../engine/player";
import { rehydrate, type LibEntry } from "../engine/media";
import type { Project } from "../types";

const st = () => useStore.getState();
const DEFAULT_NAME = "Untitled Edit";

/** Only projects with something in them are written to the library (an empty "New project" leaves no clutter). */
const worthSaving = (p: Project) => p.clips.length > 0 || p.media.length > 0 || p.name !== DEFAULT_NAME;

let inflight: Promise<void> | null = null; let again = false;
export async function saveNow(force = false): Promise<void> {
  if (inflight) { again = true; return inflight; }
  const p = st().project;
  if (!force && !worthSaving(p)) return;
  useStore.setState({ saveState: "saving" });
  inflight = (async () => {
    try {
      const thumb = player.snapshot();
      const json = JSON.stringify({ ...p, updatedAt: Date.now(), createdAt: p.createdAt || Date.now() });
      await window.cw.libSave({ id: p.id, json, thumb });
      if (st().project === p) useStore.setState({ saveState: "saved", dirty: false });
    } catch (e: any) {
      useStore.setState({ saveState: "unsaved" }); st().notify("Couldn't save the project: " + (e?.message || e), "error");
    } finally { inflight = null; }
  })();
  await inflight;
  if (again) { again = false; return saveNow(force); }
}

/** Debounced autosave while editing. */
let timer: any = 0;
export function startAutosave() {
  return useStore.subscribe((s, prev) => {
    if (s.screen !== "editor" || s.project === prev.project || s.project.id !== prev.project.id || s.gesture) return;
    if (s.saveState !== "unsaved") useStore.setState({ saveState: "unsaved" });
    clearTimeout(timer); timer = setTimeout(() => saveNow(), 1200);
  });
}

export async function listProjects(): Promise<LibEntry[]> { try { return await window.cw.libList(); } catch { return []; } }

export function enterEditor(p: Project, filePath: string | null = null) {
  player.pause();
  st().load(p, filePath);
  useStore.setState({ screen: "editor", libraryTab: "media", selection: [] });
  rehydrate(useStore.getState().project);
}

export async function openFromLibrary(id: string) {
  try {
    const p = JSON.parse(await window.cw.libLoad(id)) as Project;
    if (!p.tracks || !p.clips) throw new Error("bad");
    enterEditor({ ...p, id });
  } catch { st().notify("That project couldn't be opened", "error"); }
}

export async function goHome() {
  clearTimeout(timer);
  if (st().screen === "editor") await saveNow();
  player.pause();
  useStore.setState({ screen: "home", exportOpen: false, beatSyncOpen: false });
}

export function createProject(opts: { width?: number; height?: number; name?: string; setup?: (p: Project) => void } = {}) {
  const p = newProject();
  if (opts.width) { p.width = opts.width; p.height = opts.height!; }
  if (opts.name) p.name = opts.name;
  opts.setup?.(p);
  enterEditor(p);
  if (worthSaving(p)) setTimeout(() => saveNow(), 300);
}

export async function duplicateProject(id: string) { await window.cw.libDuplicate({ id, newId: uid("p_") }); }
export async function renameProject(id: string, name: string) { await window.cw.libRename({ id, name }); }
export async function trashProject(id: string) { await window.cw.libTrash(id); }
