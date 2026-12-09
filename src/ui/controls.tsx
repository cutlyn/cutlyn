import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useStore } from "../state/store";

/** Slider that makes one undo step per drag (live preview while dragging). */
export function Slider(props: {
  label?: string; value: number; min: number; max: number; step?: number; onLive: (v: number) => void; onCommit?: () => void;
  fmt?: (v: number) => string; suffix?: string; extra?: ReactNode; title?: string;
}) {
  const { value, min, max, step = 0.01 } = props;
  const pct = ((value - min) / (max - min || 1)) * 100;
  const [edit, setEdit] = useState<string | null>(null);
  const begin = () => useStore.getState().beginGesture();
  const end = () => { useStore.getState().endGesture(); props.onCommit?.(); };
  const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
  const shown = props.fmt ? props.fmt(value) : value.toFixed(decimals) + (props.suffix || "");
  return (
    <div className="row" title={props.title}>
      {props.label && <label>{props.label}</label>}
      <div className="slider">
        <input type="range" min={min} max={max} step={step} value={value} style={{ ["--p" as any]: `${Math.max(0, Math.min(100, pct))}%` }}
          onPointerDown={begin} onPointerUp={end} onKeyDown={begin} onKeyUp={end}
          onChange={(e) => props.onLive(parseFloat(e.target.value))}
          onDoubleClick={() => { /* handled by reset buttons where relevant */ }} />
        <input className="num" value={edit ?? shown} onFocus={() => setEdit(String(+value.toFixed(3)))} onChange={(e) => setEdit(e.target.value)}
          onBlur={() => { if (edit !== null) { const v = parseFloat(edit); if (!isNaN(v)) { begin(); props.onLive(Math.max(min, Math.min(max, v))); end(); } } setEdit(null); }}
          onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); e.stopPropagation(); }} />
      </div>
      {props.extra}
    </div>
  );
}

export function Toggle({ on, onChange, title }: { on: boolean; onChange: (v: boolean) => void; title?: string }) {
  return <button className={"toggle" + (on ? " on" : "")} title={title} onClick={() => onChange(!on)} />;
}

export function Seg<T extends string | number>({ value, options, onChange, full }: { value: T; options: { v: T; l: ReactNode; title?: string }[]; onChange: (v: T) => void; full?: boolean }) {
  return (
    <div className={"seg" + (full ? " full" : "")}>
      {options.map((o) => <button key={String(o.v)} title={o.title} className={o.v === value ? "on" : ""} onClick={() => onChange(o.v)}>{o.l}</button>)}
    </div>
  );
}

export function Section({ title, icon, children, right, defaultOpen = true }: { title: string; icon?: ReactNode; children: ReactNode; right?: ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={"section" + (open ? "" : " closed")}>
      <div className="section-h" onClick={() => setOpen(!open)}>
        <span className="l">{icon}{title}</span>
        <span className="flex" onClick={(e) => e.stopPropagation()}>{right}<ChevronDown size={14} className="chev" onClick={() => setOpen(!open)} /></span>
      </div>
      {open && children}
    </div>
  );
}

export function Color({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : "#ffffff";
  return <input type="color" className="color" value={hex} onPointerDown={() => useStore.getState().beginGesture()}
    onChange={(e) => onChange(e.target.value)} onBlur={() => useStore.getState().endGesture()} />;
}

export function Modal({ title, icon, onClose, children, footer, width }: { title: ReactNode; icon?: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; width?: number }) {
  return (
    <div className="modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={width ? { width } : undefined}>
        <div className="modal-h"><h3>{icon}{title}</h3><button className="icon-btn" onClick={onClose}>✕</button></div>
        <div className="modal-b">{children}</div>
        {footer && <div className="modal-f">{footer}</div>}
      </div>
    </div>
  );
}

/** Data carried by drag-and-drop from the library onto the timeline / preview. */
export type DragItem = { kind: "media" | "text" | "shape" | "overlay" | "adjust" | "transition" | "effect" | "combo" | "look" | "motion"; id: string };
export const DND = "application/x-cutlyn";
let current: DragItem | null = null;
export const dragStart = (e: React.DragEvent, item: DragItem) => {
  current = item; e.dataTransfer.setData(DND, JSON.stringify(item)); e.dataTransfer.effectAllowed = "copy";
};
export const dragEnd = () => { current = null; };
export const currentDrag = () => current;
export const readDrag = (e: React.DragEvent): DragItem | null => {
  try { const s = e.dataTransfer.getData(DND); return s ? JSON.parse(s) : current; } catch { return current; }
};
