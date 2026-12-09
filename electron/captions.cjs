// Auto captions: cuts the sound into ~55 s pieces (16 kHz mono) and runs the cwspeech helper (macOS on-device speech
// recognition, native/cwspeech.swift) on each. Returns every word with its start/length in seconds from `start`.
// On Windows the pieces go to Whisper instead (whisper.cpp's whisper-cli.exe with the multilingual "base" model,
// bundled, offline), one word per segment.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
const os = require("os");

const CHUNK = 55, STEP = 52; // pieces overlap by 3 s so a word on a boundary isn't cut in half

const MESSAGES = {
  notAllowed: "Cutlyn isn't allowed to use speech recognition. Turn it on in System Settings → Privacy & Security → Speech Recognition, then try again.",
  noOnDeviceModel: "Your Mac doesn't have the speech model for this language yet. Turn on Dictation in System Settings → Keyboard (it downloads the model), then try again.",
  unsupportedLanguage: "macOS can't recognise speech in that language.",
  unavailable: "Speech recognition isn't available right now. Try again in a moment.",
  timeout: "Speech recognition took too long and was stopped.",
};

const PLAT = require("./platform.cjs");

/** Whisper's JSON (one segment per word) → [{ w, t, d }] in seconds. */
function whisperWords(j) {
  const out = [];
  for (const s of j.transcription || []) {
    const w = String(s.text || "").trim();
    if (!w || /^[\[(].*[\])]$/.test(w) || /^[♪♫*]+$/.test(w)) continue; // [MUSIC], (laughs), ♪
    const a = (s.offsets?.from ?? 0) / 1000, b = (s.offsets?.to ?? 0) / 1000;
    if (/^[.,!?;:'"…-]+$/.test(w) && out.length) { out[out.length - 1].w += w; continue; } // stray punctuation joins the word before it
    out.push({ w, t: a, d: Math.max(0.05, b - a) });
  }
  return out;
}

function registerCaptionIpc({ ipcMain, app, getWin, ffmpeg }) {
  const helper = () => (app.isPackaged ? path.join(process.resourcesPath, "bin", "cwspeech") : path.join(__dirname, "..", "build", "bin", "cwspeech"));
  const jobs = new Map(); // jobId -> { procs: Set, cancelled }

  const whisperOk = () => fs.existsSync(PLAT.WHISPER) && fs.existsSync(PLAT.WHISPER_MODEL);
  const runWhisper = (job, wav, locale) => new Promise((resolve, reject) => {
    const lang = String(locale || "auto").split(/[-_]/)[0].toLowerCase() || "auto";
    const prefix = wav.replace(/\.wav$/i, "");
    const threads = String(Math.max(2, Math.min(8, os.cpus().length - 1)));
    const p = spawn(PLAT.WHISPER, ["-m", PLAT.WHISPER_MODEL, "-f", wav, "-l", lang, "-ml", "1", "-sow", "-oj", "-of", prefix, "-t", threads, "-np"], { stdio: ["ignore", "ignore", "pipe"], cwd: path.dirname(PLAT.WHISPER) });
    job.procs.add(p); let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    p.on("error", (e) => { job.procs.delete(p); reject(new Error("Whisper couldn't start: " + e.message + (/ENOENT|UNKNOWN|-4058/.test(String(e.code || e.message)) ? ". If this keeps happening, reinstall Cutlyn (it adds the Microsoft Visual C++ runtime Whisper needs)." : ""))); });
    p.on("close", async (code) => {
      job.procs.delete(p);
      if (job.cancelled) return reject(new Error("cancelled"));
      try { const j = JSON.parse(await fsp.readFile(prefix + ".json", "utf8")); resolve({ words: whisperWords(j), onDevice: true }); }
      catch { reject(new Error(`Speech recognition stopped unexpectedly${code ? ` (code ${code})` : ""}${err.trim() ? ": " + err.trim().split("\n").pop().slice(0, 200) : ""}${code === 3221225781 || code === -1073741515 ? ". The Microsoft Visual C++ runtime is missing: reinstall Cutlyn to add it." : ""}`)); }
    });
  });
  const runHelper = (job, args) => new Promise((resolve, reject) => {
    const p = spawn(helper(), args, { stdio: ["ignore", "pipe", "pipe"] });
    job.procs.add(p);
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    p.on("error", (e) => { job.procs.delete(p); reject(e); });
    p.on("close", (code) => {
      job.procs.delete(p);
      if (job.cancelled) return reject(new Error("cancelled"));
      const line = out.trim().split("\n").pop();
      try { resolve(JSON.parse(line)); }
      catch { reject(new Error(`Speech recognition stopped unexpectedly${code ? ` (code ${code})` : ""}${err.trim() ? ": " + err.trim().split("\n").pop().slice(0, 200) : ""}`)); }
    });
  });
  const runFfmpeg = (job, args) => new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
    job.procs.add(p); let err = "";
    p.stderr.on("data", (d) => (err = (err + d).slice(-2000)));
    p.on("error", reject);
    p.on("close", (code) => { job.procs.delete(p); if (job.cancelled) reject(new Error("cancelled")); else if (code) reject(new Error("Couldn't read the sound: " + err.trim().split("\n").pop())); else resolve(); });
  });

  ipcMain.handle("cap:status", async (_e, locale) => {
    if (PLAT.IS_WIN) return whisperOk() ? { auth: "authorized", onDevice: true, supported: true, engine: "whisper" } : { auth: "missing", onDevice: false, supported: false };
    if (!fs.existsSync(helper())) return { auth: "missing", onDevice: false, supported: false };
    return runHelper({ procs: new Set() }, ["--status", locale || "en-US"]);
  });

  ipcMain.handle("cap:run", async (_e, { jobId, file, start = 0, duration, locale = "en-US" }) => {
    if (PLAT.IS_WIN ? !whisperOk() : !fs.existsSync(helper())) throw new Error("The captions helper is missing from this copy of Cutlyn. Reinstall Cutlyn to get it back.");
    if (!fs.existsSync(file)) throw new Error("The sound file can't be found");
    const job = { procs: new Set(), cancelled: false }; jobs.set(jobId, job);
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "cutlyn-cap-"));
    const send = (p, phase) => getWin()?.webContents.send("cap:progress", { jobId, p, phase });
    try {
      const n = Math.max(1, Math.ceil(Math.max(0, duration - (CHUNK - STEP)) / STEP));
      const words = [];
      let onDevice = true;
      for (let k = 0; k < n; k++) {
        const a = k * STEP, len = Math.min(CHUNK, duration - a);
        if (len <= 0.05) break;
        send(k / n, "listening");
        const wav = path.join(dir, `c${k}.wav`);
        await runFfmpeg(job, ["-nostdin", "-y", "-ss", (start + a).toFixed(3), "-t", len.toFixed(3), "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav]);
        const r = PLAT.IS_WIN ? await runWhisper(job, wav, locale) : await runHelper(job, [wav, locale]);
        if (r.error) throw new Error(MESSAGES[r.error] || `Speech recognition failed: ${r.error}`);
        if (r.onDevice === false) onDevice = false;
        // keep this piece's words that fall in its own part of the overlap
        const lo = k === 0 ? -Infinity : a + (CHUNK - STEP) / 2, hi = k === n - 1 ? Infinity : a + STEP + (CHUNK - STEP) / 2;
        for (const w of r.words || []) { const t = a + w.t; if (t >= lo && t < hi) words.push({ w: w.w, t, d: w.d, c: w.c }); }
      }
      send(1, "done");
      return { words, onDevice };
    } finally {
      jobs.delete(jobId);
      fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  });

  ipcMain.handle("cap:cancel", (_e, jobId) => {
    const j = jobs.get(jobId); if (!j) return false;
    j.cancelled = true; for (const p of j.procs) p.kill("SIGKILL"); return true;
  });
  app.on("before-quit", () => { for (const j of jobs.values()) { j.cancelled = true; for (const p of j.procs) p.kill("SIGKILL"); } });
}

module.exports = { registerCaptionIpc };
