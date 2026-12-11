// Cutlyn — Electron main process: windows, files, media protocol, ffmpeg (proxies, thumbs, export).
require("./hide.cjs");
const { app, BrowserWindow, ipcMain, dialog, protocol, shell, Menu, safeStorage } = require("electron");
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");
const { spawn } = require("child_process");

const PLAT = require("./platform.cjs");
const { FFMPEG, FFPROBE, IS_WIN, MACHINE, unpacked } = PLAT;

protocol.registerSchemesAsPrivileged([
  { scheme: "media", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true, corsEnabled: true } },
]);

if (process.env.CUTLYN_SELFTEST && process.env.CUTLYN_USERDATA) app.setPath("userData", process.env.CUTLYN_USERDATA);
// Cutlyn was called Cutwave: bring the old app's projects and settings along once (tests only with an explicit test folder)
try {
  const from = process.env.CUTLYN_SELFTEST ? process.env.CUTLYN_MIGRATE_FROM : path.join(app.getPath("appData"), "Cutwave");
  const r = require("./migrate.cjs").migrateFromCutwave(from, app.getPath("userData"));
  if (r === "done") console.log("Brought over projects and settings from Cutwave");
} catch (e) { console.error("Couldn't bring over Cutwave data:", e.message); }

let win = null;
let allowClose = false;
const cacheDir = () => path.join(app.getPath("userData"), "media-cache");

const MIME = {
  ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm",
  ".mp3": "audio/mpeg", ".wav": "audio/wav", ".m4a": "audio/mp4", ".aac": "audio/aac", ".ogg": "audio/ogg", ".flac": "audio/flac",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif",
};

// media://local/<encoded absolute path>, with HTTP Range support so <video> can seek
function handleMedia(request) {
  const url = new URL(request.url);
  const filePath = decodeURIComponent(url.pathname.slice(1));
  let stat;
  try { stat = fs.statSync(filePath); } catch { return new Response("not found", { status: 404 }); }
  const type = MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
  const range = request.headers.get("range");
  const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "Access-Control-Allow-Origin": "*" };
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (!m || start >= stat.size) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${stat.size}` } });
    end = Math.min(end, stat.size - 1);
    const stream = fs.createReadStream(filePath, { start, end });
    return new Response(nodeToWeb(stream), {
      status: 206,
      headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${stat.size}`, "Content-Length": String(end - start + 1) },
    });
  }
  return new Response(nodeToWeb(fs.createReadStream(filePath)), { status: 200, headers: { ...headers, "Content-Length": String(stat.size) } });
}
function nodeToWeb(stream) {
  return require("stream").Readable.toWeb(stream);
}

function run(bin, args, onStderr, timeoutMs = 0) {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
    if (timeoutMs) { const t = setTimeout(() => { p.kill("SIGKILL"); }, timeoutMs); p.on("close", () => clearTimeout(t)); }
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => { err += d; if (onStderr) onStderr(String(d)); });
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(out) : reject(new Error(err.slice(-1500) || "ffmpeg failed"))));
  });
}

async function probe(file) {
  const out = await run(FFPROBE, ["-v", "error", "-show_streams", "-show_format", "-of", "json", file]);
  const j = JSON.parse(out);
  const v = (j.streams || []).find((s) => s.codec_type === "video" && !(s.disposition && s.disposition.attached_pic));
  const a = (j.streams || []).find((s) => s.codec_type === "audio");
  let fps = 30;
  if (v && v.avg_frame_rate && v.avg_frame_rate !== "0/0") { const [n, d] = v.avg_frame_rate.split("/").map(Number); if (d) fps = n / d; }
  let rot = 0;
  if (v && v.side_data_list) for (const sd of v.side_data_list) if (sd.rotation) rot = sd.rotation;
  let w = v ? v.width : 0, h = v ? v.height : 0;
  if (Math.abs(rot) === 90) [w, h] = [h, w];
  return {
    duration: parseFloat((j.format && j.format.duration) || (v && v.duration) || (a && a.duration) || "0"),
    hasVideo: !!v, hasAudio: !!a, width: w, height: h, fps,
    vcodec: v ? v.codec_name : null, acodec: a ? a.codec_name : null,
  };
}

const cacheKey = async (file) => {
  const st = await fsp.stat(file);
  return crypto.createHash("sha1").update(file + "|" + st.size + "|" + st.mtimeMs).digest("hex").slice(0, 16);
};

// ---------- disk space
async function freeBytes(dir) { try { const s = await fsp.statfs(dir); return s.bavail * s.bsize; } catch { return Infinity; } }
const gb = (b) => (b >= 1e9 ? (b / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(b / 1e6)) + " MB");
/** Rough size of the editing copy: ~0.3 bits per pixel per frame at our settings, plus audio. */
function proxyEstimate(info) {
  const k = Math.min(1, 1920 / Math.max(1, info.width, info.height));
  const fps = Math.min(60, info.fps || 30);
  return (info.duration || 0) * ((info.width * k) * (info.height * k) * fps * 0.3 / 8 + 24000);
}
function diskFullError(need, free) {
  return new Error(`Not enough disk space. This video needs about ${gb(need)} for its editing copy, and your Mac has ${gb(free)} free. Free up some space, then click Retry.`);
}
/** Turn ffmpeg's log into one readable line. */
function ffmpegError(err, what) {
  if (/No space left on device/i.test(err)) return new Error(`Your Mac ran out of disk space while ${what}. Free up some space, then click Retry.`);
  const line = String(err).split("\n").map((l) => l.trim()).filter((l) => l && !/^(frame|fps|stream_|bitrate|total_size|out_time|dup_|drop_|speed|progress|video:|\[libx264|\[aac)/.test(l)).pop();
  return new Error(`Couldn't ${what}${line ? ": " + line : ""}`);
}
/** Remove half-written files left by an interrupted conversion. */
async function cleanPartials() {
  try { for (const f of await fsp.readdir(cacheDir())) if (f.endsWith(".part.mp4")) await fsp.unlink(path.join(cacheDir(), f)).catch(() => {}); } catch {}
}

// Edit-friendly proxy: H.264, short GOP (fast, exact seeking), max 1920 on the long side, AAC audio.
// The same file imported twice at once shares one conversion (they'd otherwise write the same file).
const proxyJobs = new Map();
async function makeProxy(id, file, info, small = false) {
  const key = (await cacheKey(file)) + (small ? "s" : "");
  if (proxyJobs.has(key)) return proxyJobs.get(key);
  const job = makeProxyOnce(id, file, info, small).finally(() => proxyJobs.delete(key));
  proxyJobs.set(key, job); return job;
}
async function makeProxyOnce(id, file, info, small) {
  await fsp.mkdir(cacheDir(), { recursive: true });
  // low-memory mode: 1280 on the long side (a 1080p frame decodes into about half the memory)
  const out = path.join(cacheDir(), (await cacheKey(file)) + (small ? ".proxy-s.mp4" : ".proxy.mp4"));
  const LONG = small ? 1280 : 1920;
  if (fs.existsSync(out)) return out;
  const tmp = out + ".part.mp4";
  const need = proxyEstimate(info), free = await freeBytes(cacheDir());
  if (free < need + 300e6) throw diskFullError(need + 300e6, free);
  const args = ["-y", "-i", file, "-map", "0:v:0", "-map", "0:a:0?",
    "-vf", `scale=w='min(${LONG},iw)':h='min(${LONG},ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p`,
    "-fpsmax", "60", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-g", "8", "-keyint_min", "8", "-bf", "0",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-progress", "pipe:2", "-nostats", tmp];
  try {
    await run(FFMPEG, args, (s) => {
      const m = /out_time_ms=(\d+)/.exec(s);
      if (m && info.duration > 0 && win) win.webContents.send("media:progress", { id, p: Math.min(1, parseInt(m[1], 10) / 1e6 / info.duration) });
    });
  } catch (err) {
    await fsp.unlink(tmp).catch(() => {});
    throw ffmpegError(err && err.message, "preparing this video");
  }
  await fsp.rename(tmp, out);
  return out;
}

// Filmstrip sprite: N tiles in a single row, each tileH tall.
async function makeThumbs(file, duration, aspect) {
  await fsp.mkdir(cacheDir(), { recursive: true });
  const count = Math.max(1, Math.min(60, Math.ceil(duration / 0.75)));
  const interval = Math.max(0.05, duration / count);
  const tileH = 96, tileW = Math.max(2, Math.round((tileH * aspect) / 2) * 2);
  const out = path.join(cacheDir(), (await cacheKey(file)) + `.thumbs${count}.jpg`);
  if (!fs.existsSync(out)) {
    try { await run(FFMPEG, ["-y", "-i", file, "-vf", `fps=1/${interval},scale=${tileW}:${tileH},tile=${count}x1`, "-frames:v", "1", "-q:v", "4", out]); }
    catch (err) { await fsp.unlink(out).catch(() => {}); throw ffmpegError(err && err.message, "making the timeline thumbnails"); }
  }
  return { sprite: out, count, interval, tileW, tileH };
}

// ---------- export
let exp = null; // { proc, tmp, opts, err, closed, audio: { proc, tmp, done } }
/** Quality for Apple's hardware encoder (-q:v 1..100) from the x264-style CRF the dialog uses. */
const hwQ = (crf) => Math.max(30, Math.min(90, Math.round(102 - 2 * (crf ?? 18))));
function videoArgs(opts) {
  const hw = opts.speedPreset === "hw";
  const tags = ["-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"];
  // (ProRes stays in software: most Macs have no ProRes hardware encoder)
  if (opts.codec === "prores") return ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le", ...tags];
  const hwE = hw && opts.codec === "hevc" && PLAT.hwArgs("hevc", hwQ((opts.crf ?? 18) + 2));
  if (opts.codec === "hevc") return hwE
    ? [...hwE, "-pix_fmt", "yuv420p", "-tag:v", "hvc1", ...tags]
    : ["-c:v", "libx265", "-preset", opts.speedPreset || "medium", "-crf", String((opts.crf ?? 18) + 2), "-pix_fmt", "yuv420p", "-tag:v", "hvc1", ...tags];
  const hwH = hw && PLAT.hwArgs("h264", hwQ(opts.crf));
  if (hw && !hwH) return ["-c:v", "libx264", "-preset", "veryfast", "-crf", String(opts.crf ?? 18), "-pix_fmt", "yuv420p", ...tags]; // no video chip encoder: quickest software setting
  return hwH
    ? [...hwH, "-pix_fmt", "yuv420p", "-profile:v", "high", ...tags]
    : ["-c:v", "libx264", "-preset", opts.speedPreset || "medium", "-crf", String(opts.crf ?? 18), "-pix_fmt", "yuv420p", ...tags];
}
/** ffmpeg arguments that mix the export's sound (each segment trimmed, sped, faded and delayed into place) into `out`. */
function audioMixArgs(audio, duration, out, codec) {
  const files = [...new Set(audio.map((a) => a.file))];
  const args = ["-nostdin", "-y"];
  files.forEach((f) => args.push("-i", f));
  const parts = [];
  // each input is decoded once and split, so several clips can reuse the same file without stalling the graph
  const uses = files.map((f) => audio.filter((a) => a.file === f).length);
  const next = files.map(() => 0);
  files.forEach((f, fi) => {
    if (uses[fi] > 1) parts.push(`[${fi}:a]asplit=${uses[fi]}${Array.from({ length: uses[fi] }, (_, k) => `[s${fi}_${k}]`).join("")}`);
  });
  audio.forEach((a, i) => {
    const fi = files.indexOf(a.file);
    const src = uses[fi] > 1 ? `[s${fi}_${next[fi]++}]` : `[${fi}:a]`;
    const chain = [`atrim=start=${a.srcStart.toFixed(4)}:end=${a.srcEnd.toFixed(4)}`, "asetpts=PTS-STARTPTS", "aresample=48000", "aformat=channel_layouts=stereo"];
    // pitch follows speed (like a record), the same as the preview plays it
    const sp = a.speed || 1;
    if (Math.abs(sp - 1) > 1e-3) chain.push(`asetrate=${Math.round(48000 * sp)}`, "aresample=48000");
    chain.push(`volume=${(a.volume ?? 1).toFixed(3)}`);
    if (a.fadeIn > 0) chain.push(`afade=t=in:st=0:d=${a.fadeIn}`);
    if (a.fadeOut > 0) chain.push(`afade=t=out:st=${Math.max(0, a.duration - a.fadeOut).toFixed(3)}:d=${a.fadeOut}`);
    const ms = Math.max(0, Math.round(a.start * 1000));
    chain.push(`adelay=${ms}|${ms}`);
    parts.push(`${src}${chain.join(",")}[a${i}]`);
  });
  const D = duration.toFixed(3);
  const mix = audio.map((_, i) => `[a${i}]`).join("") + `amix=inputs=${audio.length}:normalize=0:duration=longest,alimiter=limit=0.97,apad=whole_dur=${D},atrim=0:${D}[aout]`;
  args.push("-filter_complex", parts.join(";") + ";" + mix, "-map", "[aout]", ...(codec === "prores" ? ["-c:a", "pcm_s16le"] : ["-c:a", "aac", "-b:a", "256k"]), "-t", D, out);
  return args;
}
function startExport(opts) {
  const tmp = path.join(app.getPath("temp"), `cutlyn-${Date.now()}.video.${opts.container === "mov" ? "mov" : "mp4"}`);
  const yuv = opts.pixfmt === "yuv420p";
  const input = yuv
    ? ["-f", "rawvideo", "-pix_fmt", "yuv420p", "-color_range", "tv", "-colorspace", "bt709", "-s", `${opts.width}x${opts.height}`, "-r", String(opts.fps), "-i", "-"]
    : ["-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${opts.width}x${opts.height}`, "-r", String(opts.fps), "-i", "-", "-vf", "vflip,scale=out_color_matrix=bt709:out_range=tv"];
  const args = ["-y", ...input, ...videoArgs(opts), "-r", String(opts.fps), tmp];
  const proc = spawn(FFMPEG, args, { stdio: ["pipe", "ignore", "pipe"] });
  let err = "";
  proc.stderr.on("data", (d) => { err = (err + d).slice(-3000); });
  proc.stdin.on("error", () => {}); // a crashed encoder is reported when the export ends
  exp = { proc, tmp, opts, err: () => err, closed: new Promise((res) => proc.on("close", res)) };
  // the sound is mixed at the same time as the frames are drawn, so it's ready when they are
  if (opts.audio && opts.audio.length) {
    const atmp = tmp.replace(/\.video\.\w+$/, opts.codec === "prores" ? ".audio.wav" : ".audio.m4a");
    const aproc = spawn(FFMPEG, audioMixArgs(opts.audio, opts.duration, atmp, opts.codec), { stdio: ["ignore", "ignore", "pipe"] });
    let aerr = ""; aproc.stderr.on("data", (d) => { aerr = (aerr + d).slice(-3000); });
    exp.audio = { proc: aproc, tmp: atmp, err: () => aerr, closed: new Promise((res) => { aproc.on("close", res); aproc.on("error", () => res(-1)); }) };
  }
}
function writeFrame(buf) {
  return new Promise((resolve, reject) => {
    if (!exp) return reject(new Error("no export running"));
    const b = Buffer.from(buf.buffer, buf.byteOffset, buf.byteLength); // no copy
    const ok = exp.proc.stdin.write(b);
    if (ok) resolve(true); else exp.proc.stdin.once("drain", () => resolve(true));
  });
}
// sound of clips with audio effects, rendered by the app for one export (deleted when the export ends)
let fxTemps = [];
const dropFxTemps = async () => { const l = fxTemps; fxTemps = []; for (const f of l) await fsp.unlink(f).catch(() => {}); };
async function finishExport() {
  const e = exp; if (!e) throw new Error("no export");
  e.proc.stdin.end();
  const code = await e.closed;
  const cleanup = async () => { await fsp.unlink(e.tmp).catch(() => {}); if (e.audio) await fsp.unlink(e.audio.tmp).catch(() => {}); await dropFxTemps(); exp = null; };
  if (code !== 0) { if (e.audio) e.audio.proc.kill("SIGKILL"); await cleanup(); throw ffmpegError(e.err(), "encoding the video"); }
  const { out, duration } = e.opts;
  if (!e.audio) { await fsp.copyFile(e.tmp, out); await cleanup(); return out; }
  const acode = await e.audio.closed;
  if (acode !== 0) { const msg = e.audio.err(); await cleanup(); throw ffmpegError(msg, "adding the sound"); }
  const D = duration.toFixed(3);
  const args = ["-nostdin", "-y", "-i", e.tmp, "-i", e.audio.tmp, "-map", "0:v", "-map", "1:a", "-c", "copy", "-t", D, "-movflags", "+faststart", out];
  try { await run(FFMPEG, args, null, Math.max(120000, duration * 5000)); }
  catch (err) { await cleanup(); throw ffmpegError(err && err.message, "adding the sound"); }
  await cleanup();
  return out;
}

// ---------- IPC
// ---- error log: userData/logs/errors.log (kept under ~1 MB), for finding out what went wrong after the fact
function logError(msg) {
  try {
    const dir = path.join(app.getPath("userData"), "logs"); fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, "errors.log");
    try { if (fs.statSync(f).size > 1e6) fs.renameSync(f, f + ".old"); } catch {}
    fs.appendFileSync(f, `[${new Date().toISOString()}] ${msg}\n`);
  } catch {}
  if (process.env.CUTLYN_SELFTEST) console.error("LOGGED", msg.split("\n")[0]);
}
process.on("uncaughtException", (e) => logError("main: " + (e && e.stack || e)));
process.on("unhandledRejection", (e) => logError("main (promise): " + (e && e.stack || e)));

function registerIpc() {
  ipcMain.on("log:error", (_e, msg) => logError(msg));
  ipcMain.on("menu:popup", (_e, at) => { const m = Menu.getApplicationMenu(); if (m && win) m.popup({ window: win, x: Math.round(at?.x ?? 12), y: Math.round(at?.y ?? 48) }); });
  ipcMain.handle("dialog:importMedia", async () => {
    const r = await dialog.showOpenDialog(win, {
      properties: ["openFile", "multiSelections"],
      filters: [{ name: "Media", extensions: ["mp4", "mov", "m4v", "webm", "mkv", "avi", "mp3", "wav", "m4a", "aac", "ogg", "flac", "png", "jpg", "jpeg", "webp", "gif"] }],
    });
    return r.canceled ? [] : r.filePaths;
  });
  ipcMain.handle("media:probe", (_e, file) => probe(file));
  ipcMain.handle("media:proxy", (_e, { id, file, info, small }) => makeProxy(id, file, info, !!small));
  // Lighter sound for the preview: mono or stereo at a lower rate, as raw 32-bit floats in the cache
  // (a whole movie's sound at full quality can take gigabytes; export always reads the original file).
  // start/duration: just that part, for effects that must be rendered at full quality.
  ipcMain.handle("media:pcm", async (_e, { file, rate = 22050, channels = 1, start = 0, duration = 0 }) => {
    await fsp.mkdir(cacheDir(), { recursive: true });
    const part = duration > 0 ? `.${start.toFixed(3)}+${duration.toFixed(3)}` : "";
    const out = path.join(cacheDir(), `${await cacheKey(file)}.${rate}c${channels}${part}.f32`);
    if (!fs.existsSync(out)) {
      const tmp = out + ".part";
      await run(FFMPEG, ["-y", "-v", "error", ...(start > 0 ? ["-ss", String(start)] : []), "-i", file, ...(duration > 0 ? ["-t", String(duration)] : []),
        "-map", "0:a:0", "-vn", "-ac", String(channels), "-ar", String(rate), "-f", "f32le", tmp]);
      await fsp.rename(tmp, out);
    }
    return out;
  });
  ipcMain.handle("media:thumbs", (_e, { file, duration, aspect }) => makeThumbs(file, duration, aspect));
  ipcMain.handle("media:exists", (_e, file) => fs.existsSync(file));

  // ---------- project library (auto-saved projects live in userData/Projects)
  const projDir = () => path.join(app.getPath("userData"), "Projects");
  const projFile = (id) => path.join(projDir(), id.replace(/[^a-zA-Z0-9_-]/g, "") + ".cutlyn");
  const thumbFile = (id) => path.join(projDir(), id.replace(/[^a-zA-Z0-9_-]/g, "") + ".jpg");
  const writeAtomic = async (f, data) => { const tmp = f + ".tmp"; await fsp.writeFile(tmp, data); await fsp.rename(tmp, f); };
  ipcMain.handle("lib:list", async () => {
    await fsp.mkdir(projDir(), { recursive: true });
    const out = [];
    for (const f of await fsp.readdir(projDir())) {
      if (!f.endsWith(".cutlyn")) continue;
      const file = path.join(projDir(), f);
      try {
        const st = await fsp.stat(file); const j = JSON.parse(await fsp.readFile(file, "utf8")); const id = f.replace(/\.cutlyn$/, "");
        const duration = (j.clips || []).reduce((m, c) => Math.max(m, c.start + c.duration), 0);
        const th = thumbFile(id); const thumb = fs.existsSync(th) ? th : null;
        out.push({ id, file, name: j.name || "Untitled", width: j.width, height: j.height, fps: j.fps, duration, clips: (j.clips || []).length, media: (j.media || []).length,
          updatedAt: j.updatedAt || st.mtimeMs, createdAt: j.createdAt || st.birthtimeMs, thumb, thumbV: thumb ? fs.statSync(th).mtimeMs : 0 });
      } catch {}
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  });
  // ---- autosave versions: a copy of the project every few minutes while you edit, kept in Projects/versions/<id>/
  const verDir = (id) => path.join(projDir(), "versions", id.replace(/[^a-zA-Z0-9_-]/g, ""));
  const VERSION_EVERY = 3 * 60 * 1000, KEEP_VERSIONS = 40;
  async function writeVersion(id, json, force = false, label = "") {
    const dir = verDir(id); await fsp.mkdir(dir, { recursive: true });
    const files = (await fsp.readdir(dir)).filter((f) => f.endsWith(".cutlyn")).sort();
    const last = files[files.length - 1]; const lastT = last ? parseInt(last, 10) : 0;
    if (!force && Date.now() - lastT < VERSION_EVERY) return null;
    if (last) { try { if ((await fsp.readFile(path.join(dir, last), "utf8")).replace(/"updatedAt":\d+,?/, "") === json.replace(/"updatedAt":\d+,?/, "")) return null; } catch {} }
    const name = `${Date.now()}${label ? "-" + label.replace(/[^a-z0-9]+/gi, "_").slice(0, 30) : ""}.cutlyn`;
    await writeAtomic(path.join(dir, name), json);
    for (const f of files.slice(0, Math.max(0, files.length + 1 - KEEP_VERSIONS))) await fsp.unlink(path.join(dir, f)).catch(() => {});
    return name;
  }
  ipcMain.handle("lib:save", async (_e, { id, json, thumb }) => {
    await fsp.mkdir(projDir(), { recursive: true });
    await writeAtomic(projFile(id), json);
    if (thumb && thumb.startsWith("data:image/")) await writeAtomic(thumbFile(id), Buffer.from(thumb.split(",")[1], "base64"));
    writeVersion(id, json).catch(() => {});
    return projFile(id);
  });
  ipcMain.handle("lib:snapshot", async (_e, { id, json, label }) => writeVersion(id, json, true, label || ""));
  ipcMain.handle("lib:versions", async (_e, id) => {
    const dir = verDir(id); if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const f of (await fsp.readdir(dir)).filter((x) => x.endsWith(".cutlyn")).sort().reverse()) {
      try {
        const j = JSON.parse(await fsp.readFile(path.join(dir, f), "utf8"));
        const duration = (j.clips || []).reduce((m, c) => Math.max(m, c.start + c.duration), 0);
        const label = (f.match(/^\d+-(.+)\.cutlyn$/) || [])[1] || "";
        out.push({ file: f, time: parseInt(f, 10), label: label.replace(/_/g, " "), name: j.name, clips: (j.clips || []).length, duration });
      } catch {}
    }
    return out;
  });
  ipcMain.handle("lib:loadVersion", async (_e, { id, file }) => fsp.readFile(path.join(verDir(id), path.basename(file)), "utf8"));
  ipcMain.handle("lib:load", async (_e, id) => fsp.readFile(projFile(id), "utf8"));
  ipcMain.handle("lib:trash", async (_e, id) => {
    for (const f of [projFile(id), thumbFile(id), verDir(id)]) if (fs.existsSync(f)) await shell.trashItem(f);
    return true;
  });
  ipcMain.handle("lib:duplicate", async (_e, { id, newId }) => {
    const j = JSON.parse(await fsp.readFile(projFile(id), "utf8"));
    j.id = newId; j.name = (j.name || "Untitled") + " copy"; j.createdAt = j.updatedAt = Date.now();
    await writeAtomic(projFile(newId), JSON.stringify(j));
    if (fs.existsSync(thumbFile(id))) await fsp.copyFile(thumbFile(id), thumbFile(newId));
    return true;
  });
  ipcMain.handle("lib:rename", async (_e, { id, name }) => {
    const j = JSON.parse(await fsp.readFile(projFile(id), "utf8")); j.name = name; j.updatedAt = Date.now();
    await writeAtomic(projFile(id), JSON.stringify(j)); return true;
  });
  ipcMain.handle("lib:reveal", (_e, id) => shell.showItemInFolder(projFile(id)));
  ipcMain.handle("app:closeNow", () => { allowClose = true; if (win) win.close(); });
  ipcMain.handle("project:save", async (_e, { json, filePath, name }) => {
    let target = filePath;
    if (!target) {
      const r = await dialog.showSaveDialog(win, { defaultPath: (name || "Untitled") + ".cutlyn", filters: [{ name: "Cutlyn Project", extensions: ["cutlyn"] }] });
      if (r.canceled) return null;
      target = r.filePath;
    }
    await fsp.writeFile(target, json, "utf8");
    return target;
  });
  ipcMain.handle("project:open", async () => {
    const r = await dialog.showOpenDialog(win, { properties: ["openFile"], filters: [{ name: "Cutlyn Project", extensions: ["cutlyn", "cutwave"] }] });
    if (r.canceled) return null;
    return { filePath: r.filePaths[0], json: await fsp.readFile(r.filePaths[0], "utf8") };
  });
  ipcMain.handle("pack:import", async () => {
    const r = await dialog.showOpenDialog(win, { properties: ["openFile", "multiSelections"], filters: [{ name: "Cutlyn Preset Pack", extensions: ["json", "cwpack"] }] });
    if (r.canceled) return [];
    return Promise.all(r.filePaths.map((f) => fsp.readFile(f, "utf8")));
  });
  // ---- Alight Motion presets (.xml, or a .zip / project package holding them)
  const AM_EXT = ["xml", "alight", "zip", "amproj", "amp", "amz"];
  async function readAlight(file) {
    const st = await fsp.stat(file).catch(() => null);
    if (!st || !st.isFile() || st.size > 200 * 1024 * 1024) return [];
    const fd = await fsp.open(file, "r"); const head = Buffer.alloc(4); await fd.read(head, 0, 4, 0); await fd.close();
    const base = path.basename(file);
    if (head[0] === 0x50 && head[1] === 0x4b) { // zip
      const entries = (await require("./zip.cjs").readZip(file)).filter((e) => /\.(xml|alight)$/i.test(e.name) && !e.name.startsWith("__MACOSX") && !e.name.includes(".."));
      const out = [];
      for (const e of entries.slice(0, 50)) { const t = e.read().toString("utf8"); if (t.includes("<scene")) out.push({ name: path.basename(e.name), from: base, text: t }); }
      return out;
    }
    if (st.size > 32 * 1024 * 1024) return [];
    const text = await fsp.readFile(file, "utf8");
    return text.includes("<scene") ? [{ name: base, from: base, text }] : [{ name: base, from: base, text: "", error: "not-alight" }];
  }
  ipcMain.handle("am:import", async () => {
    const r = await dialog.showOpenDialog(win, { title: "Import Alight Motion presets", properties: ["openFile", "multiSelections"], filters: [{ name: "Alight Motion preset", extensions: AM_EXT }, { name: "All files", extensions: ["*"] }] });
    if (r.canceled) return [];
    return (await Promise.all(r.filePaths.map(readAlight))).flat();
  });
  ipcMain.handle("am:readPaths", async (_e, paths) => (await Promise.all((paths || []).slice(0, 100).map(readAlight))).flat());
  ipcMain.handle("am:export", async (_e, { xml, name }) => {
    const r = await dialog.showSaveDialog(win, { title: "Export for Alight Motion", defaultPath: (name || "Cutlyn motion").replace(/[\\/:*?"<>|]/g, "-") + ".xml", filters: [{ name: "Alight Motion preset", extensions: ["xml"] }] });
    if (r.canceled) return null;
    await fsp.writeFile(r.filePath, xml, "utf8");
    return r.filePath;
  });

  ipcMain.handle("pack:export", async (_e, { json, name }) => {
    const r = await dialog.showSaveDialog(win, { defaultPath: (name || "My Pack") + ".cwpack", filters: [{ name: "Cutlyn Preset Pack", extensions: ["cwpack", "json"] }] });
    if (r.canceled) return null;
    await fsp.writeFile(r.filePath, json, "utf8");
    return r.filePath;
  });

  // Where the save window starts: the last folder used, else Movies, else Downloads / Desktop / home.
  // app.getPath("movies") throws on some Macs, so every lookup is guarded.
  const lastDirFile = () => path.join(app.getPath("userData"), "last-export-dir.txt");
  const exportDir = () => {
    try { const d = fs.readFileSync(lastDirFile(), "utf8").trim(); if (d && fs.existsSync(d)) return d; } catch {}
    for (const k of ["movies", "videos", "downloads", "desktop", "home"]) {
      try { const d = app.getPath(k); if (d && fs.existsSync(d)) return d; } catch {}
    }
    const home = require("os").homedir(); const mv = path.join(home, "Movies");
    return fs.existsSync(mv) ? mv : home;
  };
  ipcMain.handle("export:chooseFile", async (_e, { name, container }) => {
    const ext = container === "mov" ? "mov" : "mp4";
    const safe = String(name || "Cutlyn Export").replace(/[\\/:*?"<>|]+/g, "-").trim() || "Cutlyn Export";
    if (win && !win.isDestroyed()) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(exportDir(), `${safe}.${ext}`), filters: [{ name: "Video", extensions: [ext] }] });
    if (r.canceled || !r.filePath) return null;
    fsp.writeFile(lastDirFile(), path.dirname(r.filePath)).catch(() => {});
    return r.filePath;
  });
  ipcMain.handle("still:save", async (_e, { name, png }) => {
    const safe = String(name || "Cutlyn frame").replace(/[\\/:*?"<>|]+/g, "-").trim() || "Cutlyn frame";
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(exportDir(), `${safe}.png`), filters: [{ name: "PNG image", extensions: ["png"] }] });
    if (r.canceled || !r.filePath) return null;
    await fsp.writeFile(r.filePath, Buffer.from(png));
    fsp.writeFile(lastDirFile(), path.dirname(r.filePath)).catch(() => {});
    return r.filePath;
  });
  ipcMain.handle("export:begin", async (_e, opts) => {
    // a rough size of the finished file (≈ 0.25 bits per pixel per frame) plus room for the temporary copy
    const need = Math.max(300e6, (opts.duration || 0) * opts.width * opts.height * (opts.fps || 30) * 0.25 / 8 * 2);
    const free = Math.min(await freeBytes(app.getPath("temp")), opts.out ? await freeBytes(path.dirname(opts.out)) : Infinity);
    if (free < need) throw new Error(`Not enough disk space to export. This video needs about ${gb(need)} and your Mac has ${gb(free)} free. Free up some space and try again.`);
    startExport(opts); return true;
  });
  ipcMain.handle("export:fxAudio", async (_e, bytes) => {
    const f = path.join(app.getPath("temp"), `cutlyn-fx-${Date.now()}-${fxTemps.length}.wav`);
    await fsp.writeFile(f, Buffer.from(bytes)); fxTemps.push(f); return f;
  });
  ipcMain.handle("export:frame", (_e, buf) => writeFrame(buf));
  ipcMain.handle("export:end", () => finishExport());
  ipcMain.handle("export:cancel", async () => {
    if (exp) {
      try { exp.proc.stdin.destroy(); exp.proc.kill("SIGKILL"); } catch {}
      if (exp.audio) { try { exp.audio.proc.kill("SIGKILL"); } catch {} await exp.audio.closed; await fsp.unlink(exp.audio.tmp).catch(() => {}); }
      await fsp.unlink(exp.tmp).catch(() => {}); exp = null;
    }
    await dropFxTemps();
    return true;
  });
  ipcMain.handle("shell:reveal", (_e, f) => shell.showItemInFolder(f));
  // web links the app itself offers (getting an API key, the download page); nothing else opens
  ipcMain.on("app:systemSync", (e) => {
    const fake = process.env.CUTLYN_SELFTEST && +process.env.CUTLYN_FAKE_MEM_GB;
    e.returnValue = { totalMem: fake ? fake * 2 ** 30 : require("os").totalmem(), arch: process.arch };
  });
  ipcMain.handle("shell:openUrl", (_e, u) => { if (/^https:\/\/(console\.anthropic\.com|docs\.anthropic\.com|github\.com\/[\w.-]+\/cutlyn|[\w-]+\.github\.io\/cutlyn|cutlyn\.app)(\/|$)/.test(String(u))) shell.openExternal(String(u)); });
  // Is there a newer Cutlyn on GitHub? Checked once per start; quietly gives up when offline.
  ipcMain.handle("app:update", async () => {
    try {
      const repo = String((process.env.CUTLYN_SELFTEST && process.env.CUTLYN_UPDATE_REPO) || require("../package.json").repository?.url || "").replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
      if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || repo.startsWith("OWNER/")) return null;
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(8000) });
      if (!r.ok) return null;
      const j = await r.json(); const latest = String(j.tag_name || "").replace(/^v/, "");
      const num = (v) => v.split(".").map((x) => parseInt(x, 10) || 0); const a = num(latest), b = num(app.getVersion());
      for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0) ? { version: latest, url: `https://github.com/${repo}/releases/latest`, current: app.getVersion() } : null;
      return null;
    } catch { return null; }
  });
  // custom fonts (imported files + Google Fonts) → userData/fonts
  require("./fonts.cjs").registerFontIpc({ ipcMain, dialog, app, getWin: () => win });
  require("./ai.cjs").registerAiIpc({ ipcMain, app, safeStorage });
  require("./separate.cjs").registerSeparateIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./captions.cjs").registerCaptionIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG });
  require("./slowmo.cjs").registerSlowmoIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./stabilize.cjs").registerStabilizeIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./shots.cjs").registerShotsIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./reverse.cjs").registerReverseIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./sfx.cjs").registerSfxIpc({ ipcMain, app });
  require("./luts.cjs").registerLutIpc({ ipcMain, app, dialog, getWin: () => win });
  require("./tracking.cjs").registerTrackingIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG });
  require("./ytdl.cjs").registerLinkIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, ffprobe: FFPROBE });
  require("./cutout.cjs").registerCutoutIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./upscale.cjs").registerUpscaleIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
  require("./faces.cjs").registerFacesIpc({ ipcMain, app, getWin: () => win, ffmpeg: FFMPEG, cacheDir });
}

let winShortcuts = [];
/** "Shift+CmdOrCtrl+H" → { ctrl, shift, alt, key } as Windows sees it. */
function parseAcc(a) {
  const parts = a.split("+"); const key = parts.pop().toLowerCase();
  const has = (k) => parts.some((p) => p.toLowerCase() === k);
  return { ctrl: has("cmdorctrl") || has("ctrl") || has("commandorcontrol"), shift: has("shift"), alt: has("alt") || has("option"), key };
}
function buildMenu() {
  const send = (cmd) => () => win && win.webContents.send("menu", cmd);
  const tpl = [
    ...(IS_WIN ? [] : [{ role: "appMenu" }]),
    { label: "File", submenu: [
      { label: "All Projects", accelerator: "Shift+CmdOrCtrl+H", click: send("home") },
      { label: "New Project", accelerator: "CmdOrCtrl+N", click: send("new") },
      { label: "Open Project File…", accelerator: "CmdOrCtrl+O", click: send("open") },
      { label: "Save Project", accelerator: "CmdOrCtrl+S", click: send("save") },
      { label: "Export Project File…", accelerator: "Shift+CmdOrCtrl+S", click: send("saveAs") },
      { type: "separator" },
      { label: "Import Media…", accelerator: "CmdOrCtrl+I", click: send("import") },
      { label: "Import from Link…", accelerator: "CmdOrCtrl+L", click: send("importLink") },
      { label: "Import Preset Pack…", click: send("importPack") },
      { label: "Import Alight Motion Preset…", click: send("importAlight") },
      { type: "separator" },
      { label: "Export Video…", accelerator: "CmdOrCtrl+E", click: send("export") },
      { label: "Save Frame as PNG…", accelerator: "Shift+CmdOrCtrl+E", click: send("exportFrame") },
      { type: "separator" },
      { label: "Version History…", click: send("versions") },
      ...(IS_WIN ? [{ type: "separator" }, { role: "quit", label: "Exit" }] : []),
    ] },
    { label: "Edit", submenu: [
      { label: "Undo", accelerator: "CmdOrCtrl+Z", click: send("undo") },
      { label: "Redo", accelerator: "Shift+CmdOrCtrl+Z", click: send("redo") },
      { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
      { type: "separator" },
      { label: "Copy Effects", accelerator: "Alt+CmdOrCtrl+C", click: send("copyEffects") },
      { label: "Paste Effects", accelerator: "Alt+CmdOrCtrl+V", click: send("pasteEffects") },
      { label: "Separate Voice from Music", accelerator: "Alt+CmdOrCtrl+S", click: send("separateVoice") },
      // ⌥⌘T, not ⌥⌘C: Copy Effects already uses that one
      { label: "Auto Captions…", accelerator: "Alt+CmdOrCtrl+T", click: send("captions") },
      { label: "Recreate an Edit…", accelerator: "Alt+CmdOrCtrl+R", click: send("recreate") },
      { label: "Find a Character…", accelerator: "Alt+CmdOrCtrl+F", click: send("characters") },
      { label: "Find a Shot…", accelerator: "Alt+CmdOrCtrl+D", click: send("shots") },
      { label: "Put Text Behind Subject", accelerator: "Alt+CmdOrCtrl+B", click: send("textBehind") },
      { type: "separator" },
      { label: "AI Assistant", accelerator: "CmdOrCtrl+K", click: send("assistant") },
    ] },
    { label: "View", submenu: [{ role: "togglefullscreen" }, { role: "toggleDevTools" }, { role: "resetZoom" }] },
    ...(IS_WIN ? [] : [{ role: "windowMenu" }]),
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(tpl));
  // Windows: the menu bar is hidden under Cutlyn's own title bar, so its shortcuts are matched here instead
  // (and the ☰ button shows the menu as a popup).
  winShortcuts = [];
  const walk = (items) => { for (const it of items) { if (it.submenu) walk(it.submenu); else if (it.accelerator && it.click) winShortcuts.push({ acc: parseAcc(it.accelerator), click: it.click }); } };
  walk(tpl);
}

function createWindow() {
  win = new BrowserWindow({
    width: 1560, height: 960, minWidth: 1180, minHeight: 720,
    backgroundColor: "#0a0b0f",
    ...(IS_WIN
      ? { titleBarStyle: "hidden", titleBarOverlay: { color: "#0f1116", symbolColor: "#e8e8ee", height: 51 }, icon: path.join(__dirname, "..", "build", "icon.png") }
      : { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 16, y: 18 } }),
    show: false,
    webPreferences: { preload: path.join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  win.once("ready-to-show", () => win.show());
  if (IS_WIN) win.webContents.on("before-input-event", (e, inp) => {
    if (inp.type !== "keyDown" || !(inp.control || inp.alt)) return;
    const key = String(inp.key || "").toLowerCase();
    const hit = winShortcuts.find((s) => s.acc.key === key && s.acc.ctrl === !!inp.control && s.acc.shift === !!inp.shift && s.acc.alt === !!inp.alt);
    if (hit) { e.preventDefault(); hit.click(); }
  });
  win.on("close", (e) => {
    if (allowClose || process.env.CUTLYN_SELFTEST) return;
    e.preventDefault(); win.webContents.send("menu", "flushClose");
    setTimeout(() => { allowClose = true; if (win && !win.isDestroyed()) win.close(); }, 4000);
  });
  win.on("closed", () => { win = null; allowClose = false; });
  // the editor page crashed or ran out of memory: log it and bring it back (the project is autosaved a second after every change)
  let lastGone = 0;
  win.webContents.on("render-process-gone", async (_e, d) => {
    logError(`editor stopped: ${d.reason} (exit ${d.exitCode})`);
    if (d.reason === "clean-exit" || !win || win.isDestroyed() || process.env.CUTLYN_SELFTEST) return;
    const again = Date.now() - lastGone < 60000; lastGone = Date.now();
    const r = await dialog.showMessageBox(win, { type: "warning", buttons: ["Reopen", "Quit"], defaultId: 0, message: "Cutlyn's editor stopped unexpectedly", detail: (d.reason === "oom" ? "It ran out of memory. " : "") + "Your project was saved a moment before. Reopen to keep editing." + (again ? " (This happened twice in a minute: try closing other apps, or lower the preview quality.)" : "") });
    if (r.response === 0 && win && !win.isDestroyed()) win.reload(); else app.quit();
  });
  win.webContents.on("unresponsive", () => logError("editor not responding"));
  if (process.env.CUTLYN_DEV_URL) win.loadURL(process.env.CUTLYN_DEV_URL);
  else win.loadFile(path.join(__dirname, "..", "dist", "index.html"));
  if (process.env.CUTLYN_SELFTEST) {
    win.webContents.on("console-message", (e) => console.log("[renderer]", e.level || "", e.message));
    win.webContents.once("did-finish-load", () => require(process.env.CUTLYN_SELFTEST)(win, app).catch((err) => { console.error("SELFTEST FAIL", err); app.exit(1); }));
  }
  win.on("closed", () => (win = null));
}

app.whenReady().then(() => {
  protocol.handle("media", handleMedia);
  registerIpc();
  cleanPartials();
  buildMenu();
  createWindow();
  app.on("activate", () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on("window-all-closed", () => app.quit());
