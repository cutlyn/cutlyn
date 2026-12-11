import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { Group as GroupIcon, Ungroup as UngroupIcon, ChevronRight, Scissors, Copy, Trash2, Paintbrush, ClipboardPaste, Eraser, Gauge, Unlink, Volume2, VolumeX, Music2, Tag, Image as ImageIcon, AlignHorizontalJustifyStart, Sparkles, Wand2, AudioLines, UserRound, Crosshair } from "lucide-react";
import { useStore, clipEnd } from "../state/store";
import { copyEffects, pasteEffects, clearEffects, setSpeed, detachAudio, toggleMute, setColorLabel, closeGaps, useStyleClipboard, LABEL_COLORS, canGroup, groupClips, ungroup } from "./clipTools";
import { setBeatSource } from "./actions";
import { cutAtBeats } from "../engine/beatsync";
import { exportStill } from "../engine/exporter";
import { separateVoice, canSeparate } from "./Separate";
import { cutoutSubject, canCutout } from "./Cutout";
import { startPicking, canTrack, addFollowingText } from "./Tracking";

export interface MenuItem {
  label?: string; icon?: ReactNode; hint?: string; disabled?: boolean; danger?: boolean; checked?: boolean;
  onClick?: () => void; items?: MenuItem[]; separator?: boolean; swatch?: string;
}
interface MenuState { x: number; y: number; items: MenuItem[] }
export const useContextMenu = create<{ menu: MenuState | null }>(() => ({ menu: null }));
export const openMenu = (e: { clientX: number; clientY: number }, items: MenuItem[]) => useContextMenu.setState({ menu: { x: e.clientX, y: e.clientY, items } });
export const closeMenu = () => useContextMenu.setState({ menu: null });

export function ContextMenuHost() {
  const menu = useContextMenu((s) => s.menu);
  useEffect(() => {
    if (!menu) return;
    const off = (e: Event) => { if (!(e.target as Element)?.closest?.(".cm-menu")) closeMenu(); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); closeMenu(); } };
    window.addEventListener("pointerdown", off, true); window.addEventListener("keydown", key, true);
    window.addEventListener("blur", closeMenu); window.addEventListener("resize", closeMenu);
    return () => { window.removeEventListener("pointerdown", off, true); window.removeEventListener("keydown", key, true); window.removeEventListener("blur", closeMenu); window.removeEventListener("resize", closeMenu); };
  }, [menu]);
  if (!menu) return null;
  return <MenuList items={menu.items} x={menu.x} y={menu.y} />;
}

function MenuList({ items, x, y, sub }: { items: MenuItem[]; x: number; y: number; sub?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [open, setOpen] = useState<number | null>(null);
  useLayoutEffect(() => {
    const r = ref.current!.getBoundingClientRect(); let nx = x, ny = y;
    if (nx + r.width > window.innerWidth - 6) nx = sub ? x - r.width - (ref.current!.parentElement?.getBoundingClientRect().width || 0) + 4 : window.innerWidth - r.width - 6;
    if (ny + r.height > window.innerHeight - 6) ny = Math.max(6, window.innerHeight - r.height - 6);
    setPos({ x: Math.max(6, nx), y: ny });
  }, [x, y]);
  return (
    <div ref={ref} className="cm-menu" style={{ left: pos.x, top: pos.y }} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => it.separator ? <div key={i} className="cm-sep" /> : (
        <div key={i} className={"cm-item" + (it.disabled ? " disabled" : "") + (it.danger ? " danger" : "") + (open === i ? " open" : "")}
          onPointerEnter={() => setOpen(it.items ? i : null)}
          onClick={() => { if (it.disabled || it.items) return; closeMenu(); it.onClick?.(); }}>
          <span className="ic">{it.swatch !== undefined ? <span className="swatch" style={{ background: it.swatch || "transparent", borderStyle: it.swatch ? "solid" : "dashed" }} /> : it.checked ? "✓" : it.icon}</span>
          <span className="lb">{it.label}</span>
          {it.hint && <span className="kb">{it.hint}</span>}
          {it.items && <ChevronRight size={13} className="kb" />}
          {it.items && open === i && <SubMenu items={it.items} />}
        </div>
      ))}
    </div>
  );
}
function SubMenu({ items }: { items: MenuItem[] }) {
  const ref = useRef<HTMLSpanElement>(null); const [r, setR] = useState<DOMRect | null>(null);
  useLayoutEffect(() => { setR(ref.current!.parentElement!.getBoundingClientRect()); }, []);
  return <span ref={ref}>{r && <MenuList items={items} x={r.right - 4} y={r.top - 5} sub />}</span>;
}

// ------------------------------------------------------------------ menus
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/** Right-click on a timeline clip. Acts on the whole selection when the clip is part of it. */
export function openClipMenu(e: React.MouseEvent, clipId: string) {
  e.preventDefault(); e.stopPropagation();
  const st = useStore.getState();
  if (!st.selection.includes(clipId)) st.select([clipId]);
  const sel = useStore.getState().selection;
  const p = st.project; const clips = p.clips.filter((c) => sel.includes(c.id)); const c = p.clips.find((x) => x.id === clipId)!;
  const media = p.media.find((m) => m.id === c.mediaId);
  const many = sel.length > 1; const n = many ? ` (${sel.length})` : "";
  const ph = st.playhead; const canSplit = clips.some((x) => ph > x.start + 1 / 60 && ph < clipEnd(x) - 1 / 60);
  const copy = useStyleClipboard.getState().copy;
  const timed = clips.filter((x) => x.kind === "video" || x.kind === "audio");
  const visual = c.kind !== "audio";
  const hasBeats = !!p.beatSourceClipId;
  const items: MenuItem[] = [
    { label: "Split at playhead", icon: <Scissors size={14} />, hint: "S", disabled: !canSplit, onClick: () => st.splitAt(ph, sel) },
    { label: "Duplicate" + n, icon: <Copy size={14} />, hint: "⌘D", onClick: () => st.duplicateSelection() },
    c.kind === "group"
      ? { label: "Ungroup", icon: <UngroupIcon size={14} />, hint: "⇧⌘G", onClick: () => ungroup(c.id) }
      : { label: "Group" + n, icon: <GroupIcon size={14} />, hint: "⌘G", disabled: !canGroup(sel), onClick: () => groupClips(sel) },
    { separator: true },
    { label: "Copy effects", icon: <Paintbrush size={14} />, hint: "⌥⌘C", disabled: many, onClick: () => copyEffects(c.id) },
    { label: copy ? `Paste effects from ${copy.label}` + n : "Paste effects", icon: <ClipboardPaste size={14} />, hint: "⌥⌘V", disabled: !copy || (sel.length === 1 && copy.from === c.id), onClick: () => pasteEffects(sel) },
    { label: "Remove all effects" + n, icon: <Eraser size={14} />, disabled: !clips.some((x) => x.effects.length || x.look || x.motions?.length || Object.keys(x.adjust || {}).length || Object.keys(x.keyframes || {}).length || x.mask || x.masks?.length || x.matte), onClick: () => clearEffects(sel) },
  ];
  if (timed.length) {
    items.push({ separator: true });
    const cur = timed.length === 1 ? timed[0].speed : null;
    items.push({ label: "Speed", icon: <Gauge size={14} />, items: SPEEDS.map((s) => ({ label: `${s}×${s === 1 ? " (normal)" : ""}`, checked: cur !== null && Math.abs(cur - s) < 1e-3, onClick: () => setSpeed(timed.map((x) => x.id), s) })) });
    const muted = timed.every((x) => x.muted);
    items.push({ label: muted ? "Unmute" + n : "Mute" + n, icon: muted ? <Volume2 size={14} /> : <VolumeX size={14} />, onClick: () => toggleMute(timed.map((x) => x.id)) });
    if (!many && c.kind === "video" && media?.hasAudio) items.push({ label: "Detach audio", icon: <Unlink size={14} />, onClick: () => detachAudio(c.id) });
    if (!many && canTrack(c)) items.push({ label: c.track ? "Motion tracking" : "Track motion…", icon: <Crosshair size={14} />, ...(c.track
      ? { items: [{ label: "Add text that follows", onClick: () => addFollowingText(c.id) }, { label: "Track another spot", onClick: () => startPicking(c.id) }] }
      : { onClick: () => startPicking(c.id) }) });
    if (!many && canCutout(c)) items.push({ label: "Cut out subject", icon: <UserRound size={14} />, items: [
      { label: "Put text behind the person", hint: "⌥⌘B", onClick: () => cutoutSubject(c.id, "behind").catch(() => {}) },
      { label: "Remove the background", onClick: () => cutoutSubject(c.id, "remove").catch(() => {}) },
    ] });
    if (!many && canSeparate(c)) items.push({ label: "Separate voice", icon: <AudioLines size={14} />, items: [
      { label: "Voice and music on their own tracks", hint: "⌥⌘S", onClick: () => separateVoice(c.id, "split").catch(() => {}) },
      { label: "Keep only the voice", onClick: () => separateVoice(c.id, "voice").catch(() => {}) },
      { label: "Remove the voice (keep the music)", onClick: () => separateVoice(c.id, "music").catch(() => {}) },
    ] });
    if (!many && c.kind === "audio") items.push({ label: p.beatSourceClipId === c.id ? "Beat source ✓" : "Use as beat source", icon: <Music2 size={14} />, disabled: p.beatSourceClipId === c.id, onClick: () => setBeatSource(c.id) });
  }
  if (!many && (c.kind === "video" || c.kind === "image") && hasBeats) items.push({ label: "Cut on every beat", icon: <Sparkles size={14} />, onClick: () => cutAtBeats(c.id, 1) });
  items.push({ separator: true });
  items.push({ label: "Color label", icon: <Tag size={14} />, items: LABEL_COLORS.map((l) => ({ label: l.name, swatch: l.id, checked: false, onClick: () => setColorLabel(sel, l.id) })) });
  if (visual) items.push({ label: "Save this frame as PNG…", icon: <ImageIcon size={14} />, onClick: () => { const t = ph >= c.start && ph < clipEnd(c) ? ph : c.start + Math.min(0.5, c.duration / 2); exportStill(t); } });
  items.push({ label: "Close gaps on this track", icon: <AlignHorizontalJustifyStart size={14} />, onClick: () => closeGaps([c.trackId]) });
  items.push({ label: "Ask the AI about this clip…", icon: <Wand2 size={14} />, onClick: () => useStore.setState({ assistantOpen: true }) });
  items.push({ separator: true });
  items.push({ label: "Delete" + n, icon: <Trash2 size={14} />, hint: "⌫", danger: true, onClick: () => st.deleteSelection() });
  items.push({ label: "Ripple delete" + n, icon: <Trash2 size={14} />, hint: "⇧⌫", danger: true, onClick: () => st.deleteSelection(true) });
  openMenu(e, items);
}

/** Right-click on empty timeline space or the preview. */
export function openBackgroundMenu(e: React.MouseEvent, trackId?: string) {
  e.preventDefault();
  const st = useStore.getState(); const copy = useStyleClipboard.getState().copy;
  const items: MenuItem[] = [
    { label: "Save this frame as PNG…", icon: <ImageIcon size={14} />, disabled: !st.project.clips.some((c) => c.kind !== "audio"), onClick: () => exportStill() },
    { label: copy ? `Paste effects from ${copy.label}` : "Paste effects", icon: <ClipboardPaste size={14} />, hint: "⌥⌘V", disabled: !copy || !st.selection.length, onClick: () => pasteEffects() },
    { label: trackId ? "Close gaps on this track" : "Close all gaps", icon: <AlignHorizontalJustifyStart size={14} />, onClick: () => closeGaps(trackId ? [trackId] : undefined) },
    { separator: true },
    { label: "Ask the AI assistant…", icon: <Wand2 size={14} />, onClick: () => useStore.setState({ assistantOpen: true }) },
  ];
  openMenu(e, items);
}
