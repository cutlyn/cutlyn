// Voice separation jobs: one Electron utility process per job (see separator.cjs), results cached in media-cache/separated.
const { utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const MODEL = "Kim_Vocal_2.onnx";

function registerSeparateIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map(); // jobId -> utility process
  const modelPath = () => (app.isPackaged ? path.join(process.resourcesPath, "models", MODEL) : path.join(__dirname, "..", "models", MODEL));

  ipcMain.handle("sep:run", async (_e, { jobId, file, start = 0, duration = 0 }) => {
    if (!fs.existsSync(modelPath())) throw new Error("The voice separation model is missing from this copy of Cutlyn. Reinstall Cutlyn to get it back.");
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original sound file can't be found"); }
    const dir = path.join(cacheDir(), "separated"); fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), MODEL].join("|")).digest("hex").slice(0, 16);
    const base = path.basename(file).replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "").trim().slice(0, 40) || "sound";
    const voiceOut = path.join(dir, `${base} ${key} voice.m4a`), musicOut = path.join(dir, `${base} ${key} music.m4a`);
    if (fs.existsSync(voiceOut) && fs.existsSync(musicOut)) return { voice: voiceOut, music: musicOut, cached: true };

    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, "separator.cjs"), [], { serviceName: "Cutlyn Voice Separation", stdio: "pipe" });
      let errText = "";
      child.stderr?.on("data", (d) => { errText = (errText + d).slice(-4000); if (process.env.CUTLYN_SELFTEST) process.stderr.write("[sep] " + d); });
      child.stdout?.on("data", (d) => { if (process.env.CUTLYN_SELFTEST) process.stdout.write("[sep] " + d); });
      jobs.set(jobId, child);
      let settled = false;
      const finish = (fn, v) => { if (settled) return; settled = true; jobs.delete(jobId); fn(v); };
      child.on("message", (m) => {
        if (m.type === "progress") getWin()?.webContents.send("sep:progress", { jobId, p: m.p, phase: m.phase });
        else if (m.type === "done") finish(resolve, { voice: m.voice, music: m.music });
        else if (m.type === "error") finish(reject, new Error(/ENOSPC|no space/i.test(m.message) ? "Your Mac is out of disk space. Free some space and try again." : m.message));
      });
      child.on("exit", (code) => finish(reject, new Error(child.killedByUser ? "cancelled" : `Voice separation stopped unexpectedly (code ${code})${errText.trim() ? ": " + errText.trim().split("\n").filter(Boolean).pop().slice(0, 200) : ". Your Mac may be low on memory."}`)));
      child.postMessage({ file, start, duration, voiceOut, musicOut, modelPath: modelPath(), ffmpeg, ortPath: require("./platform.cjs").ortPath() });
    });
  });

  ipcMain.handle("sep:cancel", (_e, jobId) => {
    const c = jobs.get(jobId); if (!c) return false;
    c.killedByUser = true; c.kill(); return true;
  });

  app.on("before-quit", () => { for (const c of jobs.values()) { c.killedByUser = true; c.kill(); } });
}

module.exports = { registerSeparateIpc };
