// Character finder jobs: one Electron utility process per video file (see facer.cjs); results cached in media-cache/faces.
const { utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const DET = "face_detection_yunet_2023mar.onnx", REC = "face_recognition_sface_2021dec.onnx";

function registerFacesIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map();
  const model = (f) => (app.isPackaged ? path.join(process.resourcesPath, "models", f) : path.join(__dirname, "..", "models", f));

  ipcMain.handle("face:scan", async (_e, { jobId, file, start = 0, duration, step = 0.5, width, height }) => {
    if (![DET, REC].every((f) => fs.existsSync(model(f)))) throw new Error("The character finder's AI models are missing from this copy of Cutlyn. Reinstall Cutlyn to get them back.");
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    if (!(duration > 0) || !(width > 0)) throw new Error("Couldn't read that video");
    const dir = path.join(cacheDir(), "faces"); fs.mkdirSync(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), step, DET, REC, 1].join("|")).digest("hex").slice(0, 16);
    const out = path.join(dir, key + ".json");
    try { return JSON.parse(fs.readFileSync(out, "utf8")); } catch {}

    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, "facer.cjs"), [], { serviceName: "Cutlyn Character Finder", stdio: "pipe" });
      let errText = "";
      child.stderr?.on("data", (d) => { errText = (errText + d).slice(-4000); if (process.env.CUTLYN_SELFTEST) process.stderr.write("[face] " + d); });
      child.stdout?.on("data", (d) => { if (process.env.CUTLYN_SELFTEST) process.stdout.write("[face] " + d); });
      jobs.set(jobId, child);
      let settled = false;
      const finish = (fn, v) => { if (settled) return; settled = true; jobs.delete(jobId); fn(v); };
      child.on("message", (m) => {
        if (m.type === "progress") getWin()?.webContents.send("face:progress", { jobId, p: m.p, n: m.n });
        else if (m.type === "done") { try { fs.writeFileSync(out, JSON.stringify(m.result)); } catch {} finish(resolve, m.result); }
        else if (m.type === "error") finish(reject, new Error(m.message));
      });
      child.on("exit", (code) => finish(reject, new Error(child.killedByUser ? "cancelled" : `Finding faces stopped unexpectedly (code ${code})${errText.trim() ? ": " + errText.trim().split("\n").filter(Boolean).pop().slice(0, 200) : ""}`)));
      child.postMessage({ file, start, duration, step, width, height, detModel: model(DET), recModel: model(REC), ffmpeg, ortPath: require("./platform.cjs").ortPath() });
    });
  });

  ipcMain.handle("face:cancel", (_e, jobId) => {
    const c = jobs.get(jobId); if (!c) return false;
    c.killedByUser = true; c.kill(); return true;
  });

  app.on("before-quit", () => { for (const c of jobs.values()) { c.killedByUser = true; c.kill(); } });
}

module.exports = { registerFacesIpc };
