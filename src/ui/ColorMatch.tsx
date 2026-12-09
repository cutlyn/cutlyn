// "Match colour" panel: grade a clip (or every shot) to look like a reference shot, or even them all out.
import { useState } from "react";
import { Pipette } from "lucide-react";
import { useStore } from "../state/store";
import type { Clip } from "../types";
import { Section, Slider } from "./controls";
import { matchColors, shotsExcept } from "../engine/colormatch";

const S = () => useStore.getState();
const errText = (e: any) => String(e?.message || e).replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/, "");

export async function runMatch(ids: string[], ref: string, strength: number, setBusy?: (v: number | null) => void) {
  setBusy?.(0);
  try {
    const r = await matchColors(ids, ref, strength, (p) => setBusy?.(p));
    S().notify(`Matched ${r.matched.length} shot${r.matched.length === 1 ? "" : "s"} to ${r.reference}${r.skipped.length ? ` (${r.skipped.length} skipped)` : ""}. Undo to go back.`, "ok");
    return r;
  } catch (e) { S().notify("Couldn't match the colour: " + errText(e), "error"); return null; }
  finally { setBusy?.(null); }
}

export function ColorMatchSection({ c }: { c: Clip }) {
  const project = useStore((s) => s.project);
  const others = shotsExcept(project, c.id);
  const [ref, setRef] = useState<string>("");
  const [strength, setStrength] = useState(0.85);
  const [busy, setBusy] = useState<number | null>(null);
  const name = (x: Clip) => x.label || project.media.find((m) => m.id === x.mediaId)?.name || "Clip";
  const refId = ref && others.some((o) => o.id === ref) ? ref : others[0]?.id || "";
  const fmtT = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;
  return (
    <Section title="Match colour" icon={<Pipette size={14} />} defaultOpen={false}>
      {others.length === 0 ? <p className="hint" style={{ margin: 0 }}>Add another shot to match this one to.</p> : <>
        <div className="row"><label>Look like</label>
          <select className="select" value={refId} onChange={(e) => setRef(e.target.value)}>
            {others.map((o) => <option key={o.id} value={o.id}>{fmtT(o.start)} · {name(o).slice(0, 34)}</option>)}
          </select>
        </div>
        <Slider label="Strength" value={strength} min={0.2} max={1} step={0.01} fmt={(v) => `${Math.round(v * 100)}%`} onLive={setStrength} />
        <div className="flex" style={{ gap: 6, flexWrap: "wrap", marginTop: 6 }}>
          <button className="btn sm primary" disabled={busy !== null || !refId} onClick={() => runMatch([c.id], refId, strength, setBusy)}>Match this shot</button>
          <button className="btn sm" disabled={busy !== null} title="Every other shot takes on this clip's colours" onClick={() => runMatch(others.map((o) => o.id), c.id, strength, setBusy)}>Match all to this</button>
          <button className="btn sm ghost" disabled={busy !== null || others.length < 1} title="Evens out shots from different sources so they look like one film" onClick={() => runMatch([c.id, ...others.map((o) => o.id)], "average", strength, setBusy)}>Even out all</button>
        </div>
        {busy !== null && <p className="hint">Comparing colours… {Math.round(busy * 100)}%</p>}
        <p className="hint">Replaces the shot's own look and colour settings with matching curves (see Curves). Undo puts them back.</p>
      </>}
    </Section>
  );
}
