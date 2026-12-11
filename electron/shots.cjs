// Shot search jobs (see clipper.cjs): frames of each video are turned into CLIP numbers once, in a utility process, and
// cached in media-cache/shots; searches turn words into numbers (remembered while the app is open).
const { utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const VISION = "clip-vision-q8.onnx", TEXT = "clip-text-q8.onnx", TOK = "clip-tokenizer.json";

function registerShotsIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map(), textCache = new Map();
  const model = (f) => (app.isPackaged ? path.join(process.resourcesPath, "models", f) : path.join(__dirname, "..", "models", f));
  const missing = () => ![VISION, TEXT, TOK].every((f) => fs.existsSync(model(f)));
  const MISSING = "Shot search's AI model is missing from this copy of Cutlyn. Reinstall Cutlyn to get it back.";

  const fork = (jobId, msg, onProgress) => new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(__dirname, "clipper.cjs"), [], { serviceName: "Cutlyn Shot Search", stdio: "pipe" });
    let errText = "", settled = false;
    child.stderr?.on("data", (d) => { errText = (errText + d).slice(-4000); if (process.env.CUTLYN_SELFTEST) process.stderr.write("[shots] " + d); });
    child.stdout?.on("data", (d) => { if (process.env.CUTLYN_SELFTEST) process.stdout.write("[shots] " + d); });
    if (jobId) jobs.set(jobId, child);
    const finish = (fn, v) => { if (settled) return; settled = true; if (jobId) jobs.delete(jobId); fn(v); };
    child.on("message", (m) => {
      if (m.type === "progress") onProgress?.(m.p);
      else if (m.type === "done") finish(resolve, m.result);
      else if (m.type === "error") finish(reject, new Error(m.message));
    });
    child.on("exit", (code) => finish(reject, new Error(child.killedByUser ? "cancelled" : `Shot search stopped unexpectedly (code ${code})${errText.trim() ? ": " + errText.trim().split("\n").filter(Boolean).pop().slice(0, 200) : ""}`)));
    child.postMessage({ ...msg, ffmpeg, ortPath: require("./platform.cjs").ortPath(), visionModel: model(VISION), textModel: model(TEXT), tokenizer: model(TOK) });
  });

  ipcMain.handle("shot:scan", async (_e, { jobId, file, start = 0, duration, step = 1 }) => {
    if (missing()) throw new Error(MISSING);
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    if (!(duration > 0)) throw new Error("Couldn't read that video");
    const dir = path.join(cacheDir(), "shots"); fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), step, VISION, 1].join("|")).digest("hex").slice(0, 16);
    const out = path.join(dir, key + ".json");
    try { return JSON.parse(fs.readFileSync(out, "utf8")); } catch {}
    const r = await fork(jobId, { kind: "scan", file, start, duration, step }, (p) => getWin()?.webContents.send("shot:progress", { jobId, p }));
    try { fs.writeFileSync(out, JSON.stringify(r)); } catch {}
    return r;
  });

  /** words → numbers, one list per text (unit length) */
  ipcMain.handle("shot:text", async (_e, texts) => {
    if (missing()) throw new Error(MISSING);
    const need = [...new Set(texts.filter((t) => !textCache.has(t)))];
    if (need.length) {
      const em = await fork(null, { kind: "text", texts: need });
      need.forEach((t, i) => textCache.set(t, em[i]));
      if (textCache.size > 500) textCache.delete(textCache.keys().next().value);
    }
    return texts.map((t) => textCache.get(t));
  });

  ipcMain.handle("shot:cancel", (_e, jobId) => {
    const c = jobs.get(jobId); if (!c) return false;
    c.killedByUser = true; c.kill(); return true;
  });
  app.on("before-quit", () => { for (const c of jobs.values()) { c.killedByUser = true; c.kill(); } });
}

module.exports = { registerShotsIpc };
