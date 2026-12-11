// Stabiliser: steadies shaky footage (like After Effects' Warp Stabilizer) with ffmpeg's two-pass vidstab:
// pass 1 measures how each frame shakes, pass 2 moves every frame to cancel the shake, smoothing the camera's path,
// and zooms in just enough to hide the moving edges. Only the part of the video the clip uses (plus a little either side)
// is processed. Results are cached in media-cache/stabilize.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
const crypto = require("crypto");

/** How much to smooth the camera path: frames looked at either side (vidstab "smoothing"); 0 = hold the camera still. */
const STRENGTH = { light: 8, medium: 20, strong: 45, tripod: 0 };
const SIZE = "scale=w='min(3840,iw)':h='min(3840,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2";

function registerStabilizeIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map(); // jobId -> { p: child process, cancelled }

  const run = (job, args, cwd, onTime) => new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, args, { cwd, stdio: ["ignore", "ignore", "pipe"] });
    job.p = p; let err = "";
    p.stderr.on("data", (d) => {
      const s = String(d); err = (err + s).slice(-3000);
      const m = /out_time_ms=(\d+)/.exec(s); if (m) onTime(parseInt(m[1], 10) / 1e6);
    });
    p.on("error", reject);
    p.on("close", (code) => {
      if (job.cancelled) return reject(new Error("cancelled"));
      if (code === 0) return resolve();
      if (/No space left/i.test(err)) return reject(new Error("Your computer ran out of disk space. Free some space and try again."));
      const line = err.split("\n").map((l) => l.trim()).filter((l) => l && !/^(frame|fps|stream_|bitrate|total_size|out_time|dup_|drop_|speed|progress)/.test(l)).pop();
      reject(new Error("Couldn't steady the clip" + (line ? ": " + line : "")));
    });
  });

  ipcMain.handle("stab:run", async (_e, { jobId, file, start = 0, duration, strength = "medium" }) => {
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    duration = Math.max(0.2, duration);
    const smooth = STRENGTH[strength] ?? STRENGTH.medium;
    const dir = path.join(cacheDir(), "stabilize"); await fsp.mkdir(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), strength, 1].join("|")).digest("hex").slice(0, 16);
    const out = path.join(dir, `${key}.steady.mp4`);
    if (fs.existsSync(out)) return { file: out, cached: true };
    const job = { p: null, cancelled: false }; jobs.set(jobId, job);
    // the motion file is named relative to `dir` (cwd), so no drive letters or spaces end up inside the filter text
    const trf = `${key}.trf`, tmp = out + ".part.mp4";
    const send = (p) => getWin()?.webContents.send("stab:progress", { jobId, p: Math.max(0, Math.min(1, p)) });
    const input = ["-nostdin", "-y", "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", file];
    try {
      // pass 1: measure the shake (at the same size pass 2 works at: the moves it records are in pixels)
      await run(job, [...input, "-map", "0:v:0", "-vf", `${SIZE},vidstabdetect=shakiness=8:accuracy=15:stepsize=6:mincontrast=0.2${smooth === 0 ? ":tripod=1" : ""}:result=${trf}`,
        "-f", "null", "-progress", "pipe:2", "-nostats", "-"], dir, (t) => send(0.4 * t / duration));
      // pass 2: move each frame to cancel it, zoom just enough to hide the edges, sharpen back the slight softening
      const tf = `vidstabtransform=input=${trf}:smoothing=${smooth}${smooth === 0 ? ":tripod=1" : ""}:optzoom=1:zoomspeed=0.2:interpol=bicubic:crop=black,unsharp=5:5:0.5:3:3:0.2`;
      await run(job, [...input, "-map", "0:v:0", "-map", "0:a:0?",
        "-vf", `${SIZE},${tf},format=yuv420p`,
        ...require("./platform.cjs").fastH264(80), "-g", "30",
        "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-progress", "pipe:2", "-nostats", tmp], dir, (t) => send(0.4 + 0.6 * t / duration));
      await fsp.rename(tmp, out);
      send(1);
      return { file: out };
    } catch (e) {
      await fsp.unlink(tmp).catch(() => {});
      throw e;
    } finally {
      jobs.delete(jobId);
      await fsp.unlink(path.join(dir, trf)).catch(() => {});
    }
  });

  ipcMain.handle("stab:cancel", (_e, jobId) => {
    const j = jobs.get(jobId); if (!j) return false;
    j.cancelled = true; j.p?.kill("SIGKILL"); return true;
  });
  app.on("before-quit", () => { for (const j of jobs.values()) { j.cancelled = true; j.p?.kill("SIGKILL"); } });
}

module.exports = { registerStabilizeIpc, STRENGTH };
