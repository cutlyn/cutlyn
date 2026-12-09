// Reverse: makes a backwards copy of part of a video (picture and sound), for clips that play in reverse.
// ffmpeg's reverse filter holds every frame in memory, so the part is reversed in short chunks
// (each chunk reversed on its own, two at a time), then the chunks are joined last-to-first. Cached in media-cache/reverse.
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const fsp = fs.promises;
const crypto = require("crypto");

const CHUNK = 2; // seconds per chunk

function registerReverseIpc({ ipcMain, app, getWin, ffmpeg, cacheDir }) {
  const jobs = new Map(); // jobId -> { procs: Set, cancelled }

  const run = (job, args, onTime) => new Promise((resolve, reject) => {
    if (job.cancelled) return reject(new Error("cancelled"));
    const p = spawn(ffmpeg, args, { stdio: ["ignore", "ignore", "pipe"] });
    job.procs.add(p);
    let err = "";
    p.stderr.on("data", (d) => {
      const s = String(d); err = (err + s).slice(-3000);
      const m = /out_time_ms=(\d+)/.exec(s); if (m && onTime) onTime(parseInt(m[1], 10) / 1e6);
    });
    p.on("error", (e) => { job.procs.delete(p); reject(e); });
    p.on("close", (code) => {
      job.procs.delete(p);
      if (job.cancelled) return reject(new Error("cancelled"));
      if (code !== 0) {
        if (/No space left/i.test(err)) return reject(new Error("Your Mac ran out of disk space. Free some space and try again."));
        const line = err.split("\n").map((l) => l.trim()).filter((l) => l && !/^(frame|fps|stream_|bitrate|total_size|out_time|dup_|drop_|speed|progress)/.test(l)).pop();
        return reject(new Error("Couldn't reverse the video" + (line ? ": " + line : "")));
      }
      resolve();
    });
  });

  ipcMain.handle("reverse:run", async (_e, { jobId, file, start = 0, duration, hasAudio = true }) => {
    let st; try { st = fs.statSync(file); } catch { throw new Error("The original video file can't be found"); }
    duration = Math.max(0.1, duration);
    const dir = path.join(cacheDir(), "reverse"); await fsp.mkdir(dir, { recursive: true });
    const key = crypto.createHash("sha1").update([file, st.size, st.mtimeMs, start.toFixed(3), duration.toFixed(3), 1].join("|")).digest("hex").slice(0, 16);
    const out = path.join(dir, `${key}.reversed.mp4`);
    if (fs.existsSync(out)) return { file: out, cached: true };
    const work = path.join(dir, `${key}.parts`); await fsp.rm(work, { recursive: true, force: true }); await fsp.mkdir(work, { recursive: true });
    const job = { procs: new Set(), cancelled: false }; jobs.set(jobId, job);
    const n = Math.max(1, Math.ceil(duration / CHUNK - 1e-6));
    const done = new Array(n).fill(0);
    const report = () => getWin()?.webContents.send("reverse:progress", { jobId, p: Math.min(0.97, done.reduce((a, b) => a + b, 0) / duration) });
    try {
      const parts = [];
      const one = async (i) => {
        const s = start + i * CHUNK, d = Math.min(CHUNK, start + duration - s);
        const f = path.join(work, `${String(i).padStart(4, "0")}.mp4`); parts[i] = f;
        // full resolution, high quality (it's footage the user will see); same frame rate and colour as the original
        await run(job, ["-nostdin", "-y", "-ss", s.toFixed(3), "-t", d.toFixed(3), "-i", file, "-map", "0:v:0", ...(hasAudio ? ["-map", "0:a:0?"] : []),
          "-vf", "reverse,format=yuv420p", ...(hasAudio ? ["-af", "areverse"] : []),
          ...require("./platform.cjs").fastH264(80), "-g", "15",
          ...(hasAudio ? ["-c:a", "aac", "-b:a", "256k", "-ar", "48000"] : []), "-progress", "pipe:2", "-nostats", f],
          (t) => { done[i] = Math.min(d, t); report(); });
        done[i] = d; report();
      };
      let next = 0;
      await Promise.all([0, 1].map(async () => { while (next < n) { const i = next++; await one(i); } }));
      const list = path.join(work, "list.txt");
      await fsp.writeFile(list, parts.slice().reverse().map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n"));
      const tmp = out + ".part.mp4";
      await run(job, ["-nostdin", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", tmp]);
      await fsp.rename(tmp, out);
      return { file: out };
    } finally {
      jobs.delete(jobId);
      await fsp.rm(work, { recursive: true, force: true }).catch(() => {});
      await fsp.unlink(out + ".part.mp4").catch(() => {});
    }
  });

  ipcMain.handle("reverse:cancel", (_e, jobId) => {
    const job = jobs.get(jobId); if (!job) return false;
    job.cancelled = true; for (const p of job.procs) p.kill("SIGKILL"); return true;
  });
  app.on("before-quit", () => { for (const job of jobs.values()) { job.cancelled = true; for (const p of job.procs) p.kill("SIGKILL"); } });
}

module.exports = { registerReverseIpc };
