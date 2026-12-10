// Motion tracking jobs: one Electron utility process per job (see tracker.cjs).
const { utilityProcess } = require("electron");
const path = require("path");
const fs = require("fs");

function registerTrackingIpc({ ipcMain, app, getWin, ffmpeg }) {
  const jobs = new Map();
  ipcMain.handle("trk:run", async (_e, { jobId, file, start = 0, duration, fps = 30, width, height, at, px, py, bw = 0, bh = 0, forwardOnly = false }) => {
    if (!fs.existsSync(file)) throw new Error("The original video file can't be found");
    if (!(duration > 0)) throw new Error("That clip is too short to track");
    if (duration > 120) throw new Error("Tracking works on clips up to 2 minutes. Split the clip first");
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(path.join(__dirname, "tracker.cjs"), [], { serviceName: "Cutlyn Motion Tracking", stdio: "pipe" });
      let errText = "", settled = false;
      child.stderr?.on("data", (d) => { errText = (errText + d).slice(-4000); });
      jobs.set(jobId, child);
      const finish = (fn, v) => { if (settled) return; settled = true; jobs.delete(jobId); fn(v); };
      child.on("message", (m) => {
        if (m.type === "progress") getWin()?.webContents.send("trk:progress", { jobId, p: m.p, phase: m.phase });
        else if (m.type === "done") finish(resolve, { fps: m.fps, pts: m.pts });
        else if (m.type === "error") finish(reject, new Error(m.message));
      });
      child.on("exit", (code) => finish(reject, new Error(child.killedByUser ? "cancelled" : `Tracking stopped unexpectedly (code ${code})${errText.trim() ? ": " + errText.trim().split("\n").pop().slice(0, 200) : ""}`)));
      child.postMessage({ file, start, duration, fps, width, height, at, px, py, bw, bh, forwardOnly, ffmpeg });
    });
  });
  ipcMain.handle("trk:cancel", (_e, jobId) => { const c = jobs.get(jobId); if (!c) return false; c.killedByUser = true; c.kill(); return true; });
  app.on("before-quit", () => { for (const c of jobs.values()) { c.killedByUser = true; c.kill(); } });
}
module.exports = { registerTrackingIpc };
