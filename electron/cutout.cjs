// Subject cutout jobs: one Electron utility process per job (see matter.cjs), results cached in media-cache/cutout.
const { utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const MODEL = "rvm_mobilenetv3_fp32.onnx";

function registerCutoutIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map();
  const modelPath = () => (app.isPackaged ? path.join(process.resourcesPath, "models", MODEL) : path.join(__dirname, "..", "models", MODEL));

  ipcMain.handle("cut:run", async (_e, { jobId, file, start = 0, duration, fps = 30, width, height }) => {
    if (!fs.existsSync(modelPath())) throw new Error("The cutout model is missing from this copy of Cutlyn. Reinstall Cutlyn to get it back.");
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    if (!(duration > 0)) throw new Error("That clip is too short to cut out");
    // the result is as sharp as the editor's own copies (long side up to 1920)
    const k = Math.min(1, 1920 / Math.max(width || 1920, height || 1080));
    const outW = Math.max(2, Math.round(((width || 1920) * k) / 2) * 2), outH = Math.max(2, Math.round(((height || 1080) * k) / 2) * 2);
    const f = Math.max(1, Math.min(60, Math.round(fps * 1000) / 1000));
    const dir = path.join(cacheDir(), "cutout"); fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), f, outW, outH, MODEL].join("|")).digest("hex").slice(0, 16);
    const base = path.basename(file).replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "").trim().slice(0, 40) || "video";
    const out = path.join(dir, `${base} ${key}.cutout.webm`);
    if (fs.existsSync(out)) return { file: out, start, cached: true };

    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, "matter.cjs"), [], { serviceName: "Cutlyn Subject Cutout", stdio: "pipe" });
      let errText = "";
      child.stderr?.on("data", (d) => { errText = (errText + d).slice(-4000); if (process.env.CUTLYN_SELFTEST) process.stderr.write("[cut] " + d); });
      child.stdout?.on("data", (d) => { if (process.env.CUTLYN_SELFTEST) process.stdout.write("[cut] " + d); });
      jobs.set(jobId, child);
      let settled = false;
      const finish = (fn, v) => { if (settled) return; settled = true; jobs.delete(jobId); fn(v); };
      child.on("message", (m) => {
        if (m.type === "progress") getWin()?.webContents.send("cut:progress", { jobId, p: m.p, phase: m.phase });
        else if (m.type === "done") finish(resolve, { file: m.out, start });
        else if (m.type === "error") finish(reject, new Error(/ENOSPC|no space/i.test(m.message) ? "Your Mac is out of disk space. Free some space and try again." : m.message));
      });
      child.on("exit", (code) => {
        for (const x of [out + ".part.webm", out + ".matte.mp4"]) { if (!settled) try { fs.unlinkSync(x); } catch {} }
        finish(reject, new Error(child.killedByUser ? "cancelled" : `Cutting out stopped unexpectedly (code ${code})${errText.trim() ? ": " + errText.trim().split("\n").filter(Boolean).pop().slice(0, 200) : ". Your Mac may be low on memory."}`));
      });
      child.postMessage({ file, start, duration, fps: f, outW, outH, out, modelPath: modelPath(), ffmpeg, ortPath: require("./platform.cjs").ortPath() });
    });
  });

  ipcMain.handle("cut:cancel", (_e, jobId) => {
    const c = jobs.get(jobId); if (!c) return false;
    c.killedByUser = true; c.kill(); return true;
  });

  app.on("before-quit", () => { for (const c of jobs.values()) { c.killedByUser = true; c.kill(); } });
}

module.exports = { registerCutoutIpc };
