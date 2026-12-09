// Custom fonts: files the user imported and Google Fonts fetched by name. The main process keeps the files in
// userData/fonts (electron/fonts.cjs); here they become FontFaces in document.fonts so canvas text and CSS can use them.
import { create } from "zustand";
import { useStore } from "../state/store";
import { FONTS } from "../presets/text";
import { fontString } from "./text";
import { player } from "./player";
import type { Project, TextStyle } from "../types";

export interface CustomFamily { family: string; source: "file" | "google"; faces: number }
interface FontsState { families: CustomFamily[]; busy: string | null }
/** Installed custom font families (for the font picker), and what is downloading right now. */
export const useFonts = create<FontsState>(() => ({ families: [], busy: null }));

export const FONT_FILE_RE = /\.(ttf|otf|woff2?)$/i;
export const GOOGLE_NAME_RE = /^[A-Za-z0-9 ]{1,60}$/;

const faces = new Map<string, FontFace>(); // by file name in userData/fonts
const notify = (t: string, k?: "info" | "error" | "ok") => useStore.getState().notify(t, k);

async function addFace(e: CwFontEntry) {
  if (faces.has(e.file)) return;
  const data = await window.cw.fontRead(e.file);
  const face = new FontFace(e.family, data as unknown as ArrayBuffer, { weight: e.weight, style: e.style, ...(e.unicodeRange ? { unicodeRange: e.unicodeRange } : {}) });
  await face.load();
  document.fonts.add(face); faces.set(e.file, face);
}

/** Load (or refresh) every saved font into document.fonts. Safe to call again after adding fonts. */
export async function loadInstalledFonts() {
  if (!window.cw?.fontsList) return;
  const list = await window.cw.fontsList().catch(() => [] as CwFontEntry[]);
  await Promise.all(list.map((e) => addFace(e).catch((err) => console.warn("Couldn't load font", e.family, e.file, err))));
  for (const [file, f] of faces) if (!list.some((e) => e.file === file)) { document.fonts.delete(f); faces.delete(file); }
  const by = new Map<string, CustomFamily>();
  for (const e of list) {
    if (!faces.has(e.file)) continue;
    const k = e.family.toLowerCase(); const cur = by.get(k);
    if (cur) cur.faces++; else by.set(k, { family: e.family, source: e.source, faces: 1 });
  }
  useFonts.setState({ families: [...by.values()].sort((a, b) => a.family.localeCompare(b.family)) });
  player.requestRender();
}

/** Is this one of the user's imported / downloaded families (and loaded)? */
export const isCustomFont = (family: string) => {
  const f = family.toLowerCase();
  for (const face of document.fonts) if (face.status === "loaded" && face.family.replace(/^["']|["']$/g, "").toLowerCase() === f) return true;
  return false;
};

let probe: CanvasRenderingContext2D | null = null;
/** Can text be drawn with this family right now? (Built-in list, our FontFaces, or a font installed on the Mac.) */
export function fontAvailable(family: string) {
  if (FONTS.some((f) => f.toLowerCase() === family.toLowerCase()) || isCustomFont(family)) return true;
  try {
    probe ||= document.createElement("canvas").getContext("2d"); if (!probe) return false;
    const w = (f: string) => { probe!.font = `40px ${f}`; return probe!.measureText("mmmmWWWwwil1|0Oq").width; };
    return ["monospace", "serif"].some((g) => Math.abs(w(`"${family.replace(/"/g, "")}", ${g}`) - w(g)) > 0.5);
  } catch { return false; }
}

/** Add font files: from the open dialog, or the given paths (drag & drop). Returns the families added. */
export async function importFontFiles(paths?: string[]): Promise<string[]> {
  const r = paths ? await window.cw.fontsImportPaths(paths) : await window.cw.fontsImport();
  if (r.added.length) await loadInstalledFonts();
  const fams = [...new Set(r.added.map((e) => e.family))];
  if (fams.length) notify(fams.length === 1 ? `Added font “${fams[0]}”` : `Added ${fams.length} fonts: ${fams.slice(0, 3).join(", ")}${fams.length > 3 ? "…" : ""}`, "ok");
  if (r.failed.length) notify(`Couldn't add ${r.failed[0].file}${r.failed.length > 1 ? ` and ${r.failed.length - 1} more` : ""}: ${r.failed[0].error}`, "error");
  return fams;
}

/** Download a Google font by name (e.g. "Bebas Neue"). Returns its family name, or null if it failed. */
export async function getGoogleFont(name: string, opts: { weights?: number[]; quiet?: boolean } = {}): Promise<string | null> {
  name = name.replace(/\s+/g, " ").trim();
  if (!GOOGLE_NAME_RE.test(name)) { if (!opts.quiet) notify("Font names can only use letters, numbers and spaces", "error"); return null; }
  useFonts.setState({ busy: name });
  try {
    const r = await window.cw.fontsGoogle({ name, weights: opts.weights });
    await loadInstalledFonts();
    if (!opts.quiet) notify(`Added “${r.family}” from Google Fonts`, "ok");
    return r.family;
  } catch (e: any) {
    if (!opts.quiet) notify(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), "error");
    return null;
  } finally { useFonts.setState({ busy: null }); }
}

/** Google font names used by Alight Motion text (font="googlefonts?name=Roboto&amp;weight=500"), with the weights used. */
export function alightGoogleFonts(texts: string[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  for (const t of texts) for (const m of t.matchAll(/googlefonts\?([^"'<>\s]+)/g)) {
    const q = new URLSearchParams(m[1].replace(/&amp;/g, "&"));
    const name = (q.get("name") || q.get("family") || "").replace(/\+/g, " ").trim(); if (!name) continue;
    const w = parseInt(q.get("weight") || "", 10); const list = out.get(name) || [];
    if (w && !list.includes(w)) list.push(w);
    out.set(name, list);
  }
  return out;
}

/** Before converting Alight Motion text: fetch the Google fonts it uses that aren't here yet. Offline → nothing happens. */
export async function fetchAlightFonts(texts: string[]): Promise<{ fetched: string[]; failed: string[] }> {
  const want = [...alightGoogleFonts(texts)].filter(([n]) => GOOGLE_NAME_RE.test(n) && !fontAvailable(n)).slice(0, 8);
  if (!want.length) return { fetched: [], failed: [] };
  notify(`Getting font${want.length > 1 ? "s" : ""} ${want.map(([n]) => n).join(", ")} from Google Fonts…`);
  const res = await Promise.all(want.map(async ([n, weights]) => [n, await getGoogleFont(n, { weights, quiet: true })] as const));
  return { fetched: res.filter(([, f]) => f).map(([n]) => n), failed: res.filter(([, f]) => !f).map(([n]) => n) };
}

const styleKey = (s: TextStyle) => fontString(s, 48);
const fontsInUse = (p: Project) => {
  const m = new Map<string, string>();
  for (const c of p.clips) if (c.kind === "text" && c.text) { const k = styleKey(c.text.style); m.set(k, (m.get(k) || "") + c.text.content); }
  for (const c of p.clips) for (const k0 of c.masks ?? (c.mask ? [c.mask] : [])) if (k0.enabled && k0.shape === "text") { const k = `${k0.weight ?? 900} 40px "${k0.font || "Impact"}"`; m.set(k, (m.get(k) || "") + (k0.text || "").toUpperCase()); }
  return m;
};
/** Wait until every font the project's text uses is ready (custom faces load lazily per weight / unicode range). */
export async function ensureProjectFonts(p: Project, timeoutMs = 4000) {
  const jobs = [...fontsInUse(p)].map(([font, text]) => document.fonts.load(font, text.slice(0, 200) || "A").catch(() => []));
  await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, timeoutMs))]);
}

let watching = false;
/** Redraw the preview whenever fonts finish loading, and pre-load the fonts the open project uses. */
export function watchFonts() {
  if (watching) return; watching = true;
  document.fonts.addEventListener("loadingdone", () => player.requestRender());
  let last = "";
  const check = (p: Project) => {
    const key = [...fontsInUse(p).keys()].sort().join("|"); if (key === last) return; last = key;
    ensureProjectFonts(p).then(() => player.requestRender());
  };
  useStore.subscribe((s, prev) => { if (s.project !== prev.project) check(s.project); });
  check(useStore.getState().project);
}
