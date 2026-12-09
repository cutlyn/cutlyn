// Cutlyn — custom fonts: imported font files and Google Fonts, kept in userData/fonts with a small JSON index.
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");
const zlib = require("zlib");

const FONT_EXT = ["ttf", "otf", "woff", "woff2"];
const MAX_FILE = 12 * 1024 * 1024; // one font file
const MAX_GOOGLE_TOTAL = 40 * 1024 * 1024; // all files of one Google family
const MAX_GOOGLE_FILES = 40;

// ---------------------------------------------------------------- font file parsing (sfnt / WOFF / WOFF2)
function sniff(buf) {
  if (buf.length < 12) return null;
  const tag = buf.toString("latin1", 0, 4);
  if (tag === "wOFF") return "woff";
  if (tag === "wOF2") return "woff2";
  if (tag === "OTTO") return "otf";
  if (tag === "true" || buf.readUInt32BE(0) === 0x00010000) return "ttf";
  if (tag === "ttcf") return "ttc";
  return null;
}

/** Returns { tag: Buffer } for the tables we care about (name, OS/2, fvar), decompressing WOFF/WOFF2 if needed. */
function readTables(buf) {
  const want = new Set(["name", "OS/2", "fvar"]);
  const out = {};
  const kind = sniff(buf);
  if (kind === "ttf" || kind === "otf" || kind === "ttc") {
    let off = 0;
    if (kind === "ttc") off = buf.readUInt32BE(12); // first font of the collection
    const n = buf.readUInt16BE(off + 4);
    for (let i = 0; i < n; i++) {
      const r = off + 12 + i * 16; const tag = buf.toString("latin1", r, r + 4);
      if (!want.has(tag)) continue;
      const o = buf.readUInt32BE(r + 8), l = buf.readUInt32BE(r + 12);
      if (o + l <= buf.length) out[tag] = buf.subarray(o, o + l);
    }
  } else if (kind === "woff") {
    const n = buf.readUInt16BE(12);
    for (let i = 0; i < n; i++) {
      const r = 44 + i * 20; const tag = buf.toString("latin1", r, r + 4);
      if (!want.has(tag)) continue;
      const o = buf.readUInt32BE(r + 4), cl = buf.readUInt32BE(r + 8), ol = buf.readUInt32BE(r + 12);
      const raw = buf.subarray(o, o + cl);
      out[tag] = cl < ol ? zlib.inflateSync(raw) : raw;
    }
  } else if (kind === "woff2") {
    const KNOWN = ["cmap", "head", "hhea", "hmtx", "maxp", "name", "OS/2", "post", "cvt ", "fpgm", "glyf", "loca", "prep", "CFF ", "VORG", "EBDT", "EBLC", "gasp", "hdmx", "kern", "LTSH", "PCLT", "VDMX", "vhea", "vmtx", "BASE", "GDEF", "GPOS", "GSUB", "EBSC", "JSTF", "MATH", "CBDT", "CBLC", "COLR", "CPAL", "SVG ", "sbix", "acnt", "avar", "bdat", "bloc", "bsln", "cvar", "fdsc", "feat", "fmtx", "fvar", "gvar", "hsty", "just", "lcar", "mort", "morx", "opbd", "prop", "trak", "Zapf", "Silf", "Glat", "Gloc", "Feat", "Sill"];
    const flavor = buf.readUInt32BE(4); const n = buf.readUInt16BE(12); const compLen = buf.readUInt32BE(20);
    let p = 48;
    const b128 = () => { let v = 0; for (let i = 0; i < 5; i++) { const b = buf[p++]; v = v * 128 + (b & 0x7f); if (!(b & 0x80)) return v; } throw new Error("bad woff2"); };
    const dir = [];
    for (let i = 0; i < n; i++) {
      const flags = buf[p++]; let tag;
      if ((flags & 0x3f) === 0x3f) { tag = buf.toString("latin1", p, p + 4); p += 4; } else tag = KNOWN[flags & 0x3f];
      const orig = b128(); const ver = (flags >> 6) & 3;
      const transformed = tag === "glyf" || tag === "loca" ? ver === 0 : ver !== 0;
      const len = transformed ? b128() : orig;
      dir.push({ tag, len });
    }
    if (flavor === 0x74746366) { // collection directory: skip it
      p += 4; const fonts = b128();
      for (let f = 0; f < fonts; f++) { const nt = b128(); p += 4; for (let k = 0; k < nt; k++) b128(); }
    }
    const data = zlib.brotliDecompressSync(buf.subarray(p, p + compLen));
    let o = 0;
    for (const t of dir) { if (want.has(t.tag)) out[t.tag] = data.subarray(o, o + t.len); o += t.len; }
  }
  return out;
}

function parseName(t) {
  const count = t.readUInt16BE(2), strOff = t.readUInt16BE(4);
  const found = {}; // nameID -> best string (Windows English first)
  for (let i = 0; i < count; i++) {
    const r = 6 + i * 12;
    const plat = t.readUInt16BE(r), enc = t.readUInt16BE(r + 2), lang = t.readUInt16BE(r + 4), id = t.readUInt16BE(r + 6);
    const len = t.readUInt16BE(r + 8), off = t.readUInt16BE(r + 10);
    if (![1, 2, 4, 16, 17].includes(id)) continue;
    const raw = t.subarray(strOff + off, strOff + off + len);
    let s = null, score = 0;
    if (plat === 3 || plat === 0) { s = ""; for (let k = 0; k + 1 < raw.length; k += 2) s += String.fromCharCode(raw.readUInt16BE(k)); score = plat === 3 && lang === 0x409 ? 3 : 2; }
    else if (plat === 1 && enc === 0) { s = raw.toString("latin1"); score = lang === 0 ? 1 : 0; }
    if (s && (!found[id] || found[id].score < score)) found[id] = { s: s.trim(), score };
  }
  return Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.s]));
}

/** { family, weight, style } from the font's own tables; family falls back to the file name. */
function fontInfo(buf, fileName) {
  let family = null, weight = "400", style = "normal";
  try {
    const t = readTables(buf);
    if (t.name) { const n = parseName(t.name); family = n[16] || n[1] || null; const sub = (n[17] || n[2] || "").toLowerCase(); if (/italic|oblique/.test(sub)) style = "italic"; }
    if (t["OS/2"] && t["OS/2"].length >= 64) {
      const w = t["OS/2"].readUInt16BE(4); if (w >= 1 && w <= 1000) weight = String(w);
      if (t["OS/2"].readUInt16BE(62) & 1) style = "italic";
    }
    if (t.fvar && t.fvar.length >= 16) {
      const axesOff = t.fvar.readUInt16BE(4), axes = t.fvar.readUInt16BE(8), size = t.fvar.readUInt16BE(10);
      for (let i = 0; i < axes; i++) {
        const r = axesOff + i * size; if (r + 16 > t.fvar.length) break;
        if (t.fvar.toString("latin1", r, r + 4) === "wght") { const lo = Math.round(t.fvar.readInt32BE(r + 4) / 65536), hi = Math.round(t.fvar.readInt32BE(r + 12) / 65536); if (lo < hi) weight = `${lo} ${hi}`; }
      }
    }
  } catch {}
  if (!family) family = path.basename(fileName).replace(/\.[^.]+$/, "").replace(/[-_](thin|light|regular|medium|semibold|bold|black|italic|variable|vf)+$/i, "").replace(/[-_]+/g, " ").trim() || "Custom Font";
  family = family.replace(/["\\\r\n]/g, "").slice(0, 80);
  return { family, weight, style };
}

// ---------------------------------------------------------------- store (userData/fonts + index.json)
function makeStore(app) {
  const dir = () => path.join(app.getPath("userData"), "fonts");
  const indexFile = () => path.join(dir(), "index.json");
  let queue = Promise.resolve();
  const locked = (fn) => { const r = queue.then(fn, fn); queue = r.catch(() => {}); return r; };

  async function readIndex() {
    try { const j = JSON.parse(await fsp.readFile(indexFile(), "utf8")); return Array.isArray(j.fonts) ? j.fonts.filter((f) => f && f.file && f.family && fs.existsSync(path.join(dir(), path.basename(f.file)))) : []; }
    catch { return []; }
  }
  async function writeIndex(fonts) {
    await fsp.mkdir(dir(), { recursive: true });
    const tmp = indexFile() + ".tmp"; await fsp.writeFile(tmp, JSON.stringify({ version: 1, fonts }, null, 1)); await fsp.rename(tmp, indexFile());
  }
  const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "font";

  /** Save font bytes; an entry with the same family/weight/style/range is replaced. */
  async function save(entries) {
    return locked(async () => {
      await fsp.mkdir(dir(), { recursive: true });
      const fonts = await readIndex(); const added = [];
      for (const e of entries) {
        const hash = crypto.createHash("sha1").update(e.buf).digest("hex").slice(0, 10);
        const file = `${slug(e.family)}-${String(e.weight).replace(/\s+/g, "_")}-${e.style}-${hash}.${e.ext}`;
        await fsp.writeFile(path.join(dir(), file), e.buf);
        const entry = { family: e.family, weight: String(e.weight), style: e.style, file, source: e.source, ...(e.unicodeRange ? { unicodeRange: e.unicodeRange } : {}), added: Date.now() };
        const same = (f) => f.family.toLowerCase() === e.family.toLowerCase() && f.weight === entry.weight && f.style === entry.style && (f.unicodeRange || "") === (entry.unicodeRange || "");
        for (const old of fonts.filter(same)) if (old.file !== file) await fsp.unlink(path.join(dir(), path.basename(old.file))).catch(() => {});
        const rest = fonts.filter((f) => !same(f)); fonts.length = 0; fonts.push(...rest, entry);
        added.push(entry);
      }
      await writeIndex(fonts);
      return added;
    });
  }

  async function importFile(file) {
    const ext = path.extname(file).slice(1).toLowerCase();
    if (!FONT_EXT.includes(ext)) throw new Error("not a font file");
    const st = await fsp.stat(file);
    if (!st.isFile() || st.size > MAX_FILE) throw new Error("file too large");
    const buf = await fsp.readFile(file);
    const kind = sniff(buf);
    if (!kind || kind === "ttc") throw new Error("not a font file");
    const info = fontInfo(buf, file);
    return (await save([{ ...info, buf, ext: kind, source: "file" }]))[0];
  }

  return { dir, readIndex, save, importFile, locked, writeIndex };
}

// ---------------------------------------------------------------- Google Fonts
const GOOGLE_NAME = /^[A-Za-z0-9 ]{1,60}$/;
async function fetchCapped(url, cap) {
  const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
  const len = parseInt(res.headers.get("content-length") || "0", 10);
  if (len > cap) throw new Error("download too large");
  const chunks = []; let size = 0;
  for await (const c of res.body) { size += c.length; if (size > cap) throw new Error("download too large"); chunks.push(Buffer.from(c)); }
  return Buffer.concat(chunks);
}

function parseCss(css) {
  const faces = [];
  for (const m of css.matchAll(/@font-face\s*{([^}]*)}/g)) {
    const body = m[1];
    const get = (k) => { const r = new RegExp(`${k}\\s*:\\s*([^;]+);`).exec(body); return r ? r[1].trim() : null; };
    const family = (get("font-family") || "").replace(/^['"]|['"]$/g, "");
    const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)\s'"]+)\)/.exec(body);
    if (!family || !url) continue;
    faces.push({ family, url: url[1], weight: (get("font-weight") || "400").replace(/\s+/g, " "), style: get("font-style") === "italic" ? "italic" : "normal", unicodeRange: get("unicode-range") });
  }
  return faces;
}

async function googleFont(store, name, weights) {
  name = String(name || "").replace(/\s+/g, " ").trim();
  if (!GOOGLE_NAME.test(name)) throw new Error("Font names can only use letters, numbers and spaces");
  const fam = encodeURIComponent(name).replace(/%20/g, "+");
  const ws = [...new Set((Array.isArray(weights) ? weights : []).map((w) => Math.round(Number(w))).filter((w) => w >= 100 && w <= 900 && w % 100 === 0))].sort((a, b) => a - b);
  const tries = [`${fam}:wght@100..900`, ...(ws.length ? [`${fam}:wght@${ws.join(";")}`] : []), fam];
  let css = null, lastErr = null;
  for (const q of tries) {
    try { css = (await fetchCapped(`https://fonts.googleapis.com/css2?family=${q}&display=swap`, 512 * 1024)).toString("utf8"); if (css.includes("@font-face")) break; css = null; }
    catch (e) { lastErr = e; if (e.status && e.status !== 400) break; }
  }
  if (!css) throw new Error(lastErr && lastErr.status === 400 ? `“${name}” isn't a Google font` : `Couldn't reach Google Fonts${lastErr ? ` (${lastErr.message})` : ""}`);
  const faces = parseCss(css).slice(0, MAX_GOOGLE_FILES);
  if (!faces.length) throw new Error(`No font files found for “${name}”`);
  const entries = []; let total = 0;
  for (const f of faces) {
    const buf = await fetchCapped(f.url, MAX_FILE);
    total += buf.length; if (total > MAX_GOOGLE_TOTAL) throw new Error("download too large");
    const kind = sniff(buf); if (!kind || kind === "ttc") throw new Error("Google sent a file that isn't a font");
    entries.push({ family: f.family.replace(/["\\]/g, ""), weight: f.weight, style: f.style, unicodeRange: f.unicodeRange, buf, ext: kind, source: "google" });
  }
  const added = await store.save(entries);
  return { family: entries[0].family, fonts: added };
}

// ---------------------------------------------------------------- IPC
function registerFontIpc({ ipcMain, dialog, app, getWin }) {
  const store = makeStore(app);
  const importMany = async (paths) => {
    const added = [], failed = [];
    for (const p of (paths || []).slice(0, 200)) {
      try { added.push(await store.importFile(String(p))); } catch (e) { failed.push({ file: path.basename(String(p)), error: e.message }); }
    }
    return { added, failed };
  };
  ipcMain.handle("fonts:list", () => store.readIndex());
  ipcMain.handle("fonts:read", async (_e, file) => {
    const f = path.basename(String(file || ""));
    if (!(await store.readIndex()).some((x) => x.file === f)) throw new Error("unknown font");
    return fsp.readFile(path.join(store.dir(), f));
  });
  ipcMain.handle("fonts:importDialog", async () => {
    const r = await dialog.showOpenDialog(getWin(), { title: "Add fonts", properties: ["openFile", "multiSelections"], filters: [{ name: "Fonts", extensions: FONT_EXT }] });
    return r.canceled ? { added: [], failed: [] } : importMany(r.filePaths);
  });
  ipcMain.handle("fonts:importPaths", (_e, paths) => importMany(paths));
  ipcMain.handle("fonts:google", (_e, { name, weights } = {}) => googleFont(store, name, weights));
  ipcMain.handle("fonts:remove", (_e, family) => store.locked(async () => {
    const fonts = await store.readIndex(); const fam = String(family || "").toLowerCase();
    const gone = fonts.filter((f) => f.family.toLowerCase() === fam);
    for (const f of gone) await fsp.unlink(path.join(store.dir(), path.basename(f.file))).catch(() => {});
    await store.writeIndex(fonts.filter((f) => f.family.toLowerCase() !== fam));
    return gone.length;
  }));
}

module.exports = { registerFontIpc, fontInfo, parseCss, sniff };
