// Windows/Mac differences in the editor's UI: shortcut symbols (⌘ → Ctrl), the computer's name in messages
// (Mac → PC, Finder → File Explorer, Trash → Recycle Bin), font stand-ins and file names from either kind of path.
export const IS_WIN = typeof window !== "undefined" && (window as any).cw?.platform === "win32";
export const MACHINE = IS_WIN ? "PC" : "Mac";

/** "report.mp4" from "C:\\a\\report.mp4" or "/a/report.mp4". */
export const baseName = (p: string) => String(p).split(/[\\/]/).pop() || String(p);

const RULES: [RegExp, string | ((...m: string[]) => string)][] = [
  [/(⇧)?(⌥)?(⇧)?⌘\s?([A-Za-z0-9=\-+\[\],.]|Enter|Return|Delete|Backspace)/g, (_m, s1, alt, s2, key) => `Ctrl+${s1 || s2 ? "Shift+" : ""}${alt ? "Alt+" : ""}${key}`],
  [/\b(this|your|Your|This) Mac\b/g, (_m, w) => `${w} PC`],
  [/\bMac's\b/g, "PC's"],
  [/\bMac fonts\b/g, "System fonts"],
  [/\bShow in Finder\b/g, "Show in File Explorer"],
  [/\bin Finder\b/g, "in File Explorer"],
  [/\bthe Trash\b/g, "the Recycle Bin"],
  [/\bTrash\b/g, "Recycle Bin"],
  [/\bSystem Settings\b/g, "Windows Settings"],
];
/** The text as it should read on this computer. */
export function localText(s: string): string {
  if (!IS_WIN || !s) return s;
  let out = s;
  for (const [re, to] of RULES) out = out.replace(re, to as any);
  return out;
}

/** On Windows, rewrite Mac wording everywhere in the page as it appears (text, tooltips, placeholders). */
export function installPlatformText() {
  if (!IS_WIN) return;
  document.body.classList.add("win");
  const ATTRS = ["title", "placeholder", "label", "aria-label"];
  const fixNode = (n: Node) => {
    if (n.nodeType === 3) { const t = n.nodeValue || ""; if (/[⌘⌥]|Mac|Finder|Trash|System Settings/.test(t)) { const r = localText(t); if (r !== t) n.nodeValue = r; } return; }
    if (n.nodeType !== 1) return;
    const el = n as Element;
    for (const a of ATTRS) { const v = el.getAttribute(a); if (v && /[⌘⌥]|Mac|Finder|Trash/.test(v)) { const r = localText(v); if (r !== v) el.setAttribute(a, r); } }
    if (el.tagName === "SCRIPT" || el.tagName === "STYLE") return;
    for (let c = el.firstChild; c; c = c.nextSibling) fixNode(c);
  };
  fixNode(document.body);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === "characterData") fixNode(m.target);
      else if (m.type === "attributes") fixNode(m.target);
      else m.addedNodes.forEach(fixNode);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  // confirm()/alert() text too
  const c0 = window.confirm.bind(window), a0 = window.alert.bind(window);
  window.confirm = (m?: string) => c0(localText(String(m ?? "")));
  window.alert = (m?: string) => a0(localText(String(m ?? "")));
}

/** Windows stand-ins for the Mac fonts the presets use (same feel, installed on every Windows PC). */
const WIN_FONT: Record<string, string> = {
  "Helvetica Neue": '"Segoe UI", Arial', Helvetica: "Arial", Futura: '"Century Gothic", "Segoe UI"', "Avenir Next": '"Segoe UI", "Century Gothic"',
  "Avenir Next Condensed": '"Bahnschrift Condensed", "Arial Narrow", "Segoe UI"', "Gill Sans": '"Gill Sans MT", "Segoe UI"', Didot: '"Bodoni MT", "Times New Roman"',
  Baskerville: '"Baskerville Old Face", Georgia', Copperplate: '"Copperplate Gothic Bold", "Felix Titling", Georgia', Menlo: "Consolas, \"Cascadia Mono\"",
  "American Typewriter": '"Courier New", Consolas', "Marker Felt": '"Ink Free", "Segoe Print", "Comic Sans MS"', Optima: '"Candara", "Segoe UI"', Rockwell: "Rockwell, Georgia",
};
/** CSS font-family list for a chosen font, with stand-ins when it isn't on this computer. */
export const fontFamilies = (name: string) => `"${name}"${IS_WIN && WIN_FONT[name] ? ", " + WIN_FONT[name] : ""}`;
