import { fontFamilies } from "../platform";
import { useState } from "react";
import { FONTS } from "../presets/text";
import { useFonts, importFontFiles, getGoogleFont, GOOGLE_NAME_RE } from "../engine/fonts";

const ADD = "__add_font__";

/** Font row for the text inspector: your imported fonts first, then the built-in Mac fonts, plus "Add font…". */
export function FontPicker({ value, onChange }: { value: string; onChange: (family: string) => void }) {
  const families = useFonts((s) => s.families); const busy = useFonts((s) => s.busy);
  const [adding, setAdding] = useState(false); const [name, setName] = useState("");
  const known = families.some((f) => f.family === value) || FONTS.includes(value);
  const pick = (v: string) => { if (v === ADD) setAdding(true); else onChange(v); };
  const google = async () => { const fam = await getGoogleFont(name); if (fam) { onChange(fam); setName(""); setAdding(false); } };
  const fromFile = async () => { const fams = await importFontFiles(); if (fams.length) { onChange(fams[0]); setAdding(false); } };
  const valid = GOOGLE_NAME_RE.test(name.trim());
  return (
    <>
      <div className="row"><label>Font</label>
        <select className="select font-picker" value={value} style={{ fontFamily: `"${value}", Helvetica` }} onChange={(e) => pick(e.target.value)}>
          {!known && <option value={value} style={{ fontFamily: `"${value}"` }}>{value}</option>}
          <optgroup label="Your fonts">
            {families.map((f) => <option key={f.family} value={f.family} style={{ fontFamily: `"${f.family}"` }}>{f.family}</option>)}
            <option value={ADD}>Add font…</option>
          </optgroup>
          <optgroup label="Mac fonts">
            {FONTS.map((f) => <option key={f} value={f} style={{ fontFamily: fontFamilies(f) }}>{f}</option>)}
          </optgroup>
        </select>
      </div>
      {adding && (
        <div className="font-add" style={{ margin: "0 0 8px 96px", display: "flex", flexDirection: "column", gap: 6 }}>
          <div className="flex" style={{ gap: 6 }}>
            <input className="input" autoFocus placeholder="Google font, e.g. Bebas Neue" value={name} disabled={!!busy}
              onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter" && valid) google(); if (e.key === "Escape") setAdding(false); }} />
            <button className="btn sm primary" disabled={!valid || !!busy} onClick={google}>{busy ? "Getting…" : "Get"}</button>
          </div>
          <div className="flex" style={{ gap: 6 }}>
            <button className="btn sm" disabled={!!busy} onClick={fromFile}>From file…</button>
            <div style={{ flex: 1 }} />
            <button className="btn sm ghost" onClick={() => setAdding(false)}>Close</button>
          </div>
          <span className="hint">Font files (.ttf .otf .woff .woff2) can also be dropped on the window.</span>
        </div>
      )}
    </>
  );
}
