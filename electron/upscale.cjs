// AI upscaling jobs: one Electron utility process per job (see upscaler.cjs), results cached in media-cache/upscale.
const { utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const MODEL = "realesr-general-x4v3.onnx";

function registerUpscaleIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map();
  const modelPath = () => (app.isPackaged ? path.join(process.resourcesPath, "models", MODEL) : path.join(__dirname, "..", "models", MODEL));

  ipcMain.handle("up:run", async (_e, { jobId, file, start = 0, duration, fps = 30, width, height, target = 1080 }) => {
    if (!fs.existsSync(modelPath())) throw new Error("The upscaling model is missing from this copy of Cutlyn. Reinstall Cutlyn to get it back.");
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    if (!(duration > 0)) throw new Error("That clip is too short to upscale");
    if (!(width > 0 && height > 0)) throw new Error("Couldn't read the video's size");
    const { sizes } = require("./upscaler.cjs");
    const sz = sizes(width, height, target);
    const f = Math.max(1, Math.min(60, Math.round(fps * 1000) / 1000));
    const dir = path.join(cacheDir(), "upscale"); fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), f, sz.inW, sz.inH, sz.outW, sz.outH, MODEL].join("|")).digest("hex").slice(0, 16);
    const base = path.basename(file).replace(/\.[^.]+$/, "").replace(/[^\w\- ]+/g, "").trim().slice(0, 40) || "video";
    const out = path.join(dir, `${base} ${key}.sharp.mp4`);
    if (fs.existsSync(out)) return { file: out, start, cached: true, ...sz };
    const part = out + ".part.mp4";

    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, "upscaler.cjs"), [], { serviceName: "Cutlyn AI Upscale", stdio: "pipe" });
      let errText = "";
      child.stderr?.on("data", (d) => { errText = (errText + d).slice(-4000); if (process.env.CUTLYN_SELFTEST) process.stderr.write("[up] " + d); });
      child.stdout?.on("data", (d) => { if (process.env.CUTLYN_SELFTEST) process.stdout.write("[up] " + d); });
      jobs.set(jobId, child);
      let settled = false;
      const finish = (fn, v) => { if (settled) return; settled = true; jobs.delete(jobId); fn(v); };
      child.on("message", (m) => {
        if (m.type === "progress") getWin()?.webContents.send("up:progress", { jobId, p: m.p, phase: m.phase, eta: m.eta });
        else if (m.type === "done") { try { fs.renameSync(part, out); } catch (e) { return finish(reject, e); } finish(resolve, { file: out, start, device: m.device, ...sz }); }
        else if (m.type === "error") finish(reject, new Error(/ENOSPC|no space/i.test(m.message) ? "Your computer is out of disk space. Free some space and try again." : m.message));
      });
      child.on("exit", (code) => {
        if (!settled) try { fs.unlinkSync(part); } catch {}
        finish(reject, new Error(child.killedByUser ? "cancelled" : `Upscaling stopped unexpectedly (code ${code})${errText.trim() ? ": " + errText.trim().split("\n").filter(Boolean).pop().slice(0, 200) : ". Your computer may be low on memory."}`));
      });
      child.postMessage({ file, start, duration, fps: f, ...sz, out: part, modelPath: modelPath(), ffmpeg, ortPath: require("./platform.cjs").ortPath() });
    });
  });

  ipcMain.handle("up:cancel", (_e, jobId) => {
    const c = jobs.get(jobId); if (!c) return false;
    c.killedByUser = true; c.kill(); return true;
  });

  app.on("before-quit", () => { for (const c of jobs.values()) { c.killedByUser = true; c.kill(); } });
}

module.exports = { registerUpscaleIpc };
