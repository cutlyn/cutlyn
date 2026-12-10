import { useEffect, useMemo, useRef, useState } from "react";
import {
  Wand2, Home as HomeIcon, LayoutGrid, Package, Plus, FolderOpen, Search, MoreHorizontal, Pencil, Copy, Trash2, FolderSearch,
  Clapperboard, Upload, Sparkles, Keyboard, Film, Clock, Download, MemoryStick,
} from "lucide-react";
import { useStore } from "../state/store";
import { listProjects, openFromLibrary, createProject, duplicateProject, renameProject, trashProject } from "../state/library";
import { mediaUrl, importPaths, type LibEntry } from "../engine/media";
import { TEMPLATES, applyTemplate, type Template } from "../presets/templates";
import { findOverlay } from "../presets/overlays";
import { lowMemPref, setLowMemPref, smallMachine, totalMemGB, type LowMemPref } from "../engine/lowmem";
import { TEXT_PRESETS } from "../presets/text";
import { textCss, PacksTab } from "./Library";
import { openProject, importDialog, routeDroppedPaths, importAlightAction } from "./actions";
import { fmtTime } from "../engine/time";

const FORMATS = [
  { w: 1080, h: 1920, ratio: "9:16", name: "TikTok · Reels · Shorts" },
  { w: 1920, h: 1080, ratio: "16:9", name: "YouTube" },
  { w: 1080, h: 1080, ratio: "1:1", name: "Square" },
  { w: 1080, h: 1350, ratio: "4:5", name: "Instagram feed" },
];
const ratioOf = (w: number, h: number) => FORMATS.find((f) => Math.abs(f.w / f.h - w / h) < 0.01)?.ratio || `${w}×${h}`;

function ago(ts: number) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return "just now"; if (s < 3600) return `${Math.floor(s / 60)} min ago`; if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) { const d = Math.floor(s / 86400); return d === 1 ? "yesterday" : `${d} days ago`; }
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(ts).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}
const greeting = () => { const h = new Date().getHours(); return h < 5 ? "Up late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening"; };

type View = "home" | "projects" | "packs";

export function Home() {
  const [view, setView] = useState<View>("home");
  const [projects, setProjects] = useState<LibEntry[] | null>(null);
  const refresh = () => listProjects().then(setProjects);
  useEffect(() => { refresh(); const f = () => refresh(); window.addEventListener("focus", f); return () => window.removeEventListener("focus", f); }, []);

  // drop files on the home screen → new project with them on the timeline
  const [drag, setDrag] = useState(false);
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); e.stopPropagation(); setDrag(false);
    const paths = Array.from(e.dataTransfer.files).map((f) => window.cw.pathForFile(f)).filter(Boolean);
    if (!paths.length) return;
    routeDroppedPaths(paths).then((media) => { if (media.length) { createProject(); importPaths(media, { addToTimeline: true }); } });
  };

  return (
    <div className="home" onDragOver={(e) => { e.preventDefault(); if (Array.from(e.dataTransfer.types).includes("Files")) setDrag(true); }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDrag(false); }} onDrop={onDrop}>
      <aside className="home-side">
        <div className="home-brand"><div className="logo"><Wand2 size={15} color="#fff" /></div><span className="grad-text">Cutlyn</span></div>
        <button className="btn primary block" style={{ height: 36, marginBottom: 14 }} onClick={() => createProject()}><Plus size={15} />New project</button>
        <nav>
          <NavItem icon={HomeIcon} label="Home" on={view === "home"} onClick={() => setView("home")} />
          <NavItem icon={LayoutGrid} label="All projects" on={view === "projects"} onClick={() => setView("projects")} count={projects?.length} />
          <NavItem icon={Package} label="Preset packs" on={view === "packs"} onClick={() => setView("packs")} />
        </nav>
        <div style={{ flex: 1 }} />
        <UpdateNotice />
        <button className="nav-item" onClick={importAlightAction} title="Bring in .xml presets (transitions, animations, filters) from Alight Motion"><Sparkles size={16} />Import Alight Motion preset…</button>
        <button className="nav-item" onClick={openProject}><FolderOpen size={16} />Open project file…</button>
        <div className="home-foot">Cutlyn 1.0 · Projects save automatically</div>
      </aside>

      <main className="home-main">
        <div className="home-drag" />
        {view === "home" && <HomeView projects={projects} onAll={() => setView("projects")} refresh={refresh} />}
        {view === "projects" && <ProjectsView projects={projects} refresh={refresh} />}
        {view === "packs" && <div className="home-section" style={{ maxWidth: 640 }}><h1 className="home-h1">Preset packs</h1><p className="muted" style={{ marginTop: -6 }}>Transitions, animations, looks, text styles and effect combos you can share as a single file. Alight Motion presets (.xml) convert into a pack too.</p><div className="mt12"><PacksTab /></div></div>}
      </main>
      {drag && <div className="drop-overlay"><div>Drop clips & music to start a new edit<br /><span style={{ fontSize: 13, opacity: 0.7 }}>or Alight Motion presets to add them to your library</span></div></div>}
    </div>
  );
}

function NavItem({ icon: Icon, label, on, onClick, count }: { icon: any; label: string; on: boolean; onClick: () => void; count?: number }) {
  return <button className={"nav-item" + (on ? " on" : "")} onClick={onClick}><Icon size={16} />{label}{count ? <span className="count">{count}</span> : null}</button>;
}

// ------------------------------------------------------------------ home
function HomeView({ projects, onAll, refresh }: { projects: LibEntry[] | null; onAll: () => void; refresh: () => void }) {
  const recent = (projects || []).slice(0, 8);
  return (
    <div className="home-section">
      <h1 className="home-h1">{greeting()}.</h1>
      <p className="home-sub">What are we making today?</p>

      <div className="create-row">
        <div className="create-hero" onClick={async () => { const paths = await window.cw.importMedia(); if (paths.length) { createProject(); importPaths(paths, { addToTimeline: true }); } }}>
          <div className="hero-glow" />
          <Upload size={26} />
          <div className="t">Start from your clips</div>
          <div className="d">Pick videos and a song — they go straight onto the timeline, beats detected.</div>
        </div>
        {FORMATS.map((f) => (
          <div key={f.ratio} className="create-card" onClick={() => createProject({ width: f.w, height: f.h })}>
            <div className="frame-ico"><i style={{ width: (f.w / Math.max(f.w, f.h)) * 44, height: (f.h / Math.max(f.w, f.h)) * 44 }}><Plus size={14} /></i></div>
            <div className="t">{f.ratio}</div><div className="d">{f.name}</div>
          </div>
        ))}
      </div>

      <Templates />

      <div className="row-h"><h2><Clock size={16} />Recent projects</h2>{(projects?.length || 0) > recent.length && <button className="btn sm ghost" onClick={onAll}>View all {projects!.length}</button>}</div>
      {projects === null ? <div className="muted">Loading…</div>
        : recent.length === 0 ? <EmptyProjects />
        : <div className="proj-grid">{recent.map((p) => <ProjectCard key={p.id} p={p} refresh={refresh} />)}</div>}

      <div className="tips">
        <div><Keyboard size={15} /><b>Space</b> play · <b>S</b> split · <b>⌘Z</b> undo · <b>⇧←/→</b> jump beats</div>
        <div><Film size={15} />Drop files anywhere on this screen to start a new edit</div>
      </div>
      <LowMemSwitch />
    </div>
  );
}

function LowMemSwitch() {
  const [pref, setPref] = useState(lowMemPref());
  const on = pref === "on" || (pref === "auto" && smallMachine());
  const gb = Math.round(totalMemGB());
  const set = (v: LowMemPref) => { setLowMemPref(v); setPref(v); useStore.setState({ previewScale: (v === "on" || (v === "auto" && smallMachine())) ? 0.5 : 1 }); };
  return (
    <div className={"lowmem" + (on ? " on" : "")}>
      <MemoryStick size={16} />
      <div className="grow">
        <b>Low-memory mode {on ? "is on" : "is off"}</b>{pref === "auto" && on ? ` (this computer has ${gb} GB of memory)` : ""}
        <div className="hint">For computers with 4–6 GB: keeps fewer videos loaded, lighter edit copies and preview sound. Your exports stay full quality.</div>
      </div>
      <button className={"btn sm" + (on ? "" : " primary")} onClick={() => set(on ? (smallMachine() ? "off" : "auto") : (smallMachine() ? "auto" : "on"))}>{on ? "Turn off" : "Turn on"}</button>
    </div>
  );
}

function EmptyProjects() {
  return (
    <div className="empty-proj">
      <Clapperboard size={30} />
      <div className="t">No projects yet</div>
      <div className="d">Your edits will show up here and save automatically as you work.</div>
      <div className="flex" style={{ justifyContent: "center", marginTop: 12 }}>
        <button className="btn primary" onClick={() => createProject()}><Plus size={14} />New project</button>
        <button className="btn" onClick={async () => { createProject(); await importDialog(); }}><Upload size={14} />Import clips</button>
      </div>
    </div>
  );
}

const TPL_TAGS = ["All", "Fan edit", "Lyrics", "Mood", "Story", "Social"] as const;
function Templates() {
  const [tag, setTag] = useState<(typeof TPL_TAGS)[number]>("All");
  const [all, setAll] = useState(false);
  const list = TEMPLATES.filter((t) => tag === "All" || t.tag === tag);
  const shown = all ? list : list.slice(0, 6);
  return (
    <>
      <div className="row-h">
        <h2><Sparkles size={16} />Start from a template</h2>
        <div className="tpl-tags">{TPL_TAGS.map((x) => <button key={x} className={"chip" + (tag === x ? " on" : "")} onClick={() => { setTag(x); setAll(false); }}>{x}</button>)}</div>
        {list.length > 6 && <button className="btn sm ghost" onClick={() => setAll(!all)}>{all ? "Show less" : `See all ${list.length}`}</button>}
      </div>
      <div className="tpl-row">{shown.map((t) => <TemplateCard key={t.id} t={t} />)}</div>
    </>
  );
}

function TemplateCard({ t }: { t: Template }) {
  const preset = TEXT_PRESETS.find((x) => x.id === t.texts[0]?.preset);
  const portrait = t.height > t.width;
  return (
    <div className="tpl-card" onClick={() => createProject({ setup: (p) => applyTemplate(t, p) })}>
      <div className="tpl-prev" style={{ background: `radial-gradient(ellipse at 30% 20%, ${t.bg[1]}, ${t.bg[0]} 70%)` }}>
        <div className={"tpl-frame" + (portrait ? " portrait" : t.width === t.height ? " square" : "")}>
          {preset && <span style={{ ...textCss({ ...preset, sample: t.texts[0].content }, 12), maxWidth: "92%" }}>{t.texts[0].content}</span>}
        </div>
        {t.overlay && <span className="tpl-glow" style={{ background: `radial-gradient(circle at 75% 15%, ${findOverlay(t.overlay.id)?.data.color || "#fff"}, transparent 60%)` }} />}
        <span className="ratio">{ratioOf(t.width, t.height)}</span>
      </div>
      <div className="tpl-info"><div className="t">{t.name}</div><div className="d">{t.desc}</div></div>
    </div>
  );
}

// ------------------------------------------------------------------ all projects
function ProjectsView({ projects, refresh }: { projects: LibEntry[] | null; refresh: () => void }) {
  const [q, setQ] = useState(""); const [sort, setSort] = useState<"recent" | "name" | "created">("recent");
  const [fmt, setFmt] = useState("all");
  const list = useMemo(() => {
    let l = (projects || []).filter((p) => !q || p.name.toLowerCase().includes(q.toLowerCase()));
    if (fmt !== "all") l = l.filter((p) => ratioOf(p.width, p.height) === fmt);
    return [...l].sort((a, b) => sort === "name" ? a.name.localeCompare(b.name) : sort === "created" ? b.createdAt - a.createdAt : b.updatedAt - a.updatedAt);
  }, [projects, q, sort, fmt]);
  return (
    <div className="home-section">
      <div className="between"><h1 className="home-h1">All projects</h1><button className="btn primary" onClick={() => createProject()}><Plus size={14} />New project</button></div>
      <div className="proj-tools">
        <div className="search-wrap" style={{ margin: 0, flex: 1, maxWidth: 360 }}><Search size={14} /><input className="search" placeholder="Search projects…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="chips" style={{ margin: 0 }}>{["all", "9:16", "16:9", "1:1", "4:5"].map((f) => <button key={f} className={"chip" + (fmt === f ? " on" : "")} onClick={() => setFmt(f)}>{f === "all" ? "All formats" : f}</button>)}</div>
        <select className="select" style={{ flex: "none", width: 160 }} value={sort} onChange={(e) => setSort(e.target.value as any)}>
          <option value="recent">Last edited</option><option value="created">Date created</option><option value="name">Name</option>
        </select>
      </div>
      {projects === null ? <div className="muted">Loading…</div>
        : projects.length === 0 ? <EmptyProjects />
        : list.length === 0 ? <div className="muted mt12">No projects match.</div>
        : <div className="proj-grid">{list.map((p) => <ProjectCard key={p.id} p={p} refresh={refresh} />)}</div>}
    </div>
  );
}

// ------------------------------------------------------------------ project card
function ProjectCard({ p, refresh }: { p: LibEntry; refresh: () => void }) {
  const [menu, setMenu] = useState(false); const [renaming, setRenaming] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const off = (e: MouseEvent) => { if (!menuRef.current?.contains(e.target as Node)) setMenu(false); };
    window.addEventListener("mousedown", off); return () => window.removeEventListener("mousedown", off);
  }, [menu]);
  const notify = useStore.getState().notify;
  const portrait = p.height > p.width;
  return (
    <div className="proj-card" onClick={() => !renaming && !menu && openFromLibrary(p.id)}>
      <div className="proj-thumb">
        {p.thumb ? <img src={`${mediaUrl(p.thumb)}?v=${p.thumbV}`} className={portrait ? "portrait" : ""} draggable={false} />
          : <div className="no-thumb"><Clapperboard size={24} /></div>}
        <span className="ratio">{ratioOf(p.width, p.height)}</span>
        {p.duration > 0 && <span className="dur">{fmtTime(p.duration).slice(0, 5)}</span>}
        <div className="open-hint">Open</div>
      </div>
      <div className="proj-info">
        <div style={{ minWidth: 0, flex: 1 }}>
          {renaming
            ? <input className="input" autoFocus defaultValue={p.name} style={{ height: 26, width: "100%" }} onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") (e.target as HTMLInputElement).blur(); if (e.key === "Escape") setRenaming(false); }}
                onBlur={async (e) => { const v = e.target.value.trim(); setRenaming(false); if (v && v !== p.name) { await renameProject(p.id, v); refresh(); } }} />
            : <div className="t" title={p.name}>{p.name}</div>}
          <div className="d">Edited {ago(p.updatedAt)} · {p.clips} clip{p.clips === 1 ? "" : "s"}</div>
        </div>
        <div className="menu-wrap" ref={menuRef} onClick={(e) => e.stopPropagation()}>
          <button className="icon-btn sm" title="More" onClick={() => setMenu(!menu)}><MoreHorizontal size={16} /></button>
          {menu && (
            <div className="ctx-menu">
              <button onClick={() => { setMenu(false); openFromLibrary(p.id); }}><FolderOpen size={14} />Open</button>
              <button onClick={() => { setMenu(false); setRenaming(true); }}><Pencil size={14} />Rename</button>
              <button onClick={async () => { setMenu(false); await duplicateProject(p.id); refresh(); notify("Project duplicated", "ok"); }}><Copy size={14} />Duplicate</button>
              <button onClick={() => { setMenu(false); window.cw.libReveal(p.id); }}><FolderSearch size={14} />Show in Finder</button>
              <div className="sep" />
              <button className="danger" onClick={async () => {
                setMenu(false);
                if (!confirm(`Move “${p.name}” to the Trash?\n\nYou can restore it from the Trash in Finder. Your original video files aren't touched.`)) return;
                await trashProject(p.id); refresh(); notify("Moved to the Trash", "ok");
              }}><Trash2 size={14} />Move to Trash</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/** "A new version is available": checked once per start against the latest GitHub release. */
let updateChecked: Promise<{ version: string; url: string; current: string } | null> | null = null;
function UpdateNotice() {
  const [upd, setUpd] = useState<{ version: string; url: string } | null>(null);
  useEffect(() => {
    updateChecked ??= window.cw.checkUpdate?.().catch(() => null) ?? Promise.resolve(null);
    let live = true; updateChecked.then((u) => live && setUpd(u)); return () => { live = false; };
  }, []);
  if (!upd) return null;
  return (
    <div className="update-card">
      <div><b>Cutlyn {upd.version} is out</b><span>New features and fixes. Your projects stay as they are.</span></div>
      <button className="btn sm primary" onClick={() => window.cw.openUrl(upd.url)}><Download size={13} />Get the update</button>
    </div>
  );
}
