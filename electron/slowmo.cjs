// Smooth slow motion: makes in-between frames for part of a video, so slowed-down footage plays smoothly instead of stuttering.
// "flow" = motion-compensated interpolation (ffmpeg minterpolate: estimates movement and draws new frames; best, slower),
// "blend" = cross-fades neighbouring frames (fast, softer). Results are cached in media-cache/slowmo.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
const crypto = require("crypto");

function registerSlowmoIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map(); // jobId -> child process

  ipcMain.handle("slowmo:run", async (_e, { jobId, file, start = 0, duration, fps, mode = "flow" }) => {
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    fps = Math.max(24, Math.min(240, Math.round(fps)));
    duration = Math.max(0.1, duration);
    const dir = path.join(cacheDir(), "slowmo"); await fsp.mkdir(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), fps, mode, 2].join("|")).digest("hex").slice(0, 16);
    const out = path.join(dir, `${key}.smooth.mp4`);
    if (fs.existsSync(out)) return { file: out, cached: true };
    const tmp = out + ".part.mp4";
    const interp = mode === "blend"
      ? `framerate=fps=${fps}:interp_start=0:interp_end=255:scene=100`
      : `minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1:scd=fdiff:scd_threshold=8`;
    const args = ["-nostdin", "-y", "-ss", start.toFixed(3), "-t", duration.toFixed(3), "-i", file, "-map", "0:v:0", "-map", "0:a:0?",
      "-vf", `scale=w='min(1920,iw)':h='min(1920,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,${interp},format=yuv420p`,
      ...require("./platform.cjs").fastH264(72), "-g", "16",
      "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-movflags", "+faststart", "-progress", "pipe:2", "-nostats", tmp];
    return new Promise((resolve, reject) => {
      const p = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
      jobs.set(jobId, p);
      let err = "";
      p.stderr.on("data", (d) => {
        const s = String(d); err = (err + s).slice(-3000);
        const m = /out_time_ms=(\d+)/.exec(s);
        if (m) getWin()?.webContents.send("slowmo:progress", { jobId, p: Math.min(1, parseInt(m[1], 10) / 1e6 / duration) });
      });
      p.on("error", (e) => { jobs.delete(jobId); reject(e); });
      p.on("close", async (code) => {
        jobs.delete(jobId);
        if (p.killedByUser) { await fsp.unlink(tmp).catch(() => {}); return reject(new Error("cancelled")); }
        if (code !== 0) {
          await fsp.unlink(tmp).catch(() => {});
          if (/No space left/i.test(err)) return reject(new Error("Your Mac ran out of disk space. Free some space and try again."));
          const line = err.split("\n").map((l) => l.trim()).filter((l) => l && !/^(frame|fps|stream_|bitrate|total_size|out_time|dup_|drop_|speed|progress)/.test(l)).pop();
          return reject(new Error("Couldn't make the smooth slow motion" + (line ? ": " + line : "")));
        }
        await fsp.rename(tmp, out); resolve({ file: out });
      });
    });
  });

  ipcMain.handle("slowmo:cancel", (_e, jobId) => {
    const p = jobs.get(jobId); if (!p) return false;
    p.killedByUser = true; p.kill("SIGKILL"); return true;
  });
  app.on("before-quit", () => { for (const p of jobs.values()) { p.killedByUser = true; p.kill("SIGKILL"); } });
}

module.exports = { registerSlowmoIpc };
