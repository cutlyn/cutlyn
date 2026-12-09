// Import from link: downloads a video (YouTube and the other sites yt-dlp supports) with the bundled yt-dlp.
// yt-dlp needs a JavaScript runtime for YouTube: Cutlyn's own executable runs as Node for it (ELECTRON_RUN_AS_NODE).
// Files go to ~/Movies/Cutlyn Downloads (they're sources of your edits, so they live somewhere you can see).
const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");

// How good a downloaded video really is: resolution, frame rate and how many bits each pixel gets (low = blocky,
// smeared re-uploads). With crop, also a full-resolution 640×640 piece of a middle frame to judge sharpness by eye.
const run = (cmd, args) => new Promise((res, rej) => { const p = spawn(cmd, args); const out = []; p.stdout.on("data", (d) => out.push(d)); p.on("error", rej); p.on("close", (c) => (c === 0 ? res(Buffer.concat(out)) : rej(new Error("probe failed")))); });
/** Resolution class by the short side, but a wide film (2560x1072, 2.39:1) counts by its width: 1440p. */
const classP = (w, h) => Math.max(Math.min(w, h), Math.round((Math.max(w, h) * 9) / 16 / 8) * 8);
async function probeQuality(ffmpeg, ffprobe, file, crop) {
  const j = JSON.parse(String(await run(ffprobe, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height,codec_name,avg_frame_rate,bit_rate:format=bit_rate,duration", "-of", "json", file])));
  const v = (j.streams || [])[0]; if (!v) return {};
  const [a, b] = String(v.avg_frame_rate || "30/1").split("/").map(Number); const fps = b ? a / b : 30;
  const dur = +j.format?.duration || 0; const mbps = (+v.bit_rate || +j.format?.bit_rate || 0) / 1e6;
  const eff = /av1/.test(v.codec_name) ? 0.5 : /vp9|hevc|h265/.test(v.codec_name) ? 0.65 : 1; // bits a codec needs vs H.264
  const bpp = mbps ? (mbps * 1e6) / (v.width * v.height * Math.max(1, Math.min(60, fps))) / eff : 0;
  const p = classP(v.width, v.height);
  const issues = [];
  if (p < 720) issues.push(`only ${p}p`); else if (p < 1080) issues.push(`${p}p, not full HD`);
  if (bpp && bpp < 0.012) issues.push("very low bitrate (blocky, smeared detail)"); else if (bpp && bpp < 0.02) issues.push("low bitrate");
  const verdict = p < 720 || (bpp && bpp < 0.012) ? "poor" : p < 1080 || (bpp && bpp < 0.02) ? "ok" : "good";
  const q = { quality: { verdict, resolution: `${v.width}x${v.height}`, p, fps: Math.round(fps * 100) / 100, codec: v.codec_name, mbps: Math.round(mbps * 10) / 10, bits_per_pixel: Math.round(bpp * 1000) / 1000, issues } };
  if (crop && dur) {
    const w = Math.min(640, v.width), h = Math.min(640, v.height);
    try { const jpg = await run(ffmpeg, ["-v", "error", "-ss", String(dur * 0.45), "-i", file, "-frames:v", "1", "-vf", `crop=${w}:${h}`, "-q:v", "3", "-f", "image2pipe", "-vcodec", "mjpeg", "-"]); q.crop = jpg.toString("base64"); } catch {}
  }
  return q;
}

function registerLinkIpc({ ipcMain, app, getWin, ffmpeg, ffprobe }) {
  const jobs = new Map();
  const PLAT = require("./platform.cjs");
  const bin = () => PLAT.YTDLP;
  const outDir = () => (process.env.CUTLYN_SELFTEST ? path.join(app.getPath("userData"), "downloads") : (PLAT.IS_WIN ? path.join(app.getPath("videos"), "Cutlyn Downloads") : path.join(os.homedir(), "Movies", "Cutlyn Downloads")));
  // yt-dlp wants ffmpeg and ffprobe side by side in one folder
  const toolsDir = () => {
    if (PLAT.IS_WIN) return path.dirname(ffmpeg); // ffmpeg.exe and ffprobe.exe already sit side by side
    const d = path.join(app.getPath("userData"), "tools"); fs.mkdirSync(d, { recursive: true });
    for (const [name, target] of [["ffmpeg", ffmpeg], ["ffprobe", ffprobe]]) {
      const l = path.join(d, name);
      try { if (fs.readlinkSync(l) === target) continue; fs.unlinkSync(l); } catch {}
      try { fs.symlinkSync(target, l); } catch {}
    }
    return d;
  };
  const env = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: "1", PYTHONIOENCODING: "utf-8" });
  // --encoding utf-8: on Windows yt-dlp otherwise prints in the old console code page and drops characters such as
  // "：" and "｜" (which it puts in file names in place of : and |), so the printed file path didn't match the real file.
  const ENC = ["--encoding", "utf-8"];
  const base = () => ["--no-playlist", "--no-colors", ...ENC, "--js-runtimes", `node:${process.execPath}`, "--ffmpeg-location", toolsDir()];

  const cleanError = (text) => {
    const lines = text.split("\n").filter((l) => /ERROR/.test(l));
    const e = (lines.pop() || text.trim().split("\n").pop() || "").replace(/^ERROR:\s*(\[[^\]]+\]\s*[\w-]+:\s*)?/, "");
    if (/Unsupported URL|is not a valid URL|HTTP Error 4\d\d|No video formats|no suitable/i.test(e)) return "That link isn't a video Cutlyn can download";
    if (/Private video|members-only|Sign in to confirm your age|age-restricted/i.test(e)) return "That video is private or age-restricted, so it can't be downloaded";
    if (/Video unavailable|has been removed|not available/i.test(e)) return "That video isn't available";
    if (/Sign in to confirm you.re not a bot/i.test(e)) return "YouTube is asking for a sign-in check right now. Try again in a little while";
    if (/Unable to download|getaddrinfo|timed out|Connection|network/i.test(e)) return "Couldn't reach the site. Check your internet connection";
    if (/No space left|ENOSPC/i.test(e)) return PLAT.diskFull().replace(/\.$/, "");
    if (/Requested format is not available/i.test(e)) return "That video has no download in the format you picked";
    return e.slice(0, 220) || "The download failed";
  };

  const runCapture = (args, jobId) => new Promise((resolve, reject) => {
    const p = spawn(bin(), args, { env: env() }); if (jobId) jobs.set(jobId, p);
    let out = "", err = "";
    p.stdout.setEncoding("utf8"); p.stderr.setEncoding("utf8"); // never split a character across two chunks
    p.stdout.on("data", (d) => (out += d)); p.stderr.on("data", (d) => (err = (err + d).slice(-8000)));
    p.on("error", (e) => reject(new Error("The downloader couldn't start: " + e.message)));
    p.on("close", (code) => { if (jobId) jobs.delete(jobId); p.killedByUser ? reject(new Error("cancelled")) : code === 0 ? resolve(out) : reject(new Error(cleanError(err))); });
  });

  ipcMain.handle("link:info", async (_e, { url, jobId }) => {
    const out = await runCapture([...base(), "-J", "--skip-download", url], jobId);
    const j = JSON.parse(out);
    const heights = [...new Set((j.formats || []).filter((f) => f.vcodec && f.vcodec !== "none" && f.height).map((f) => f.height))].sort((a, b) => a - b);
    return { title: j.title || "video", duration: j.duration || 0, thumbnail: j.thumbnail || "", uploader: j.uploader || j.channel || "", site: j.extractor_key || "", heights, isLive: !!j.is_live };
  });

  // Search YouTube without downloading anything: titles, lengths, channels and links of the top results (for the AI assistant).
  ipcMain.handle("link:search", async (_e, { query, count = 8, jobId, details = false }) => {
    const n = Math.max(1, Math.min(20, count | 0 || 8));
    const out = await runCapture(["--no-colors", ...ENC, "--flat-playlist", "-J", `ytsearch${n}:${String(query).replace(/\s+/g, " ").trim()}`], jobId);
    const j = JSON.parse(out);
    const list = (j.entries || []).filter((e) => e && e.id).map((e) => ({
      id: e.id, title: e.title || "", url: e.url && /^https?:/.test(e.url) ? e.url : `https://www.youtube.com/watch?v=${e.id}`,
      duration: e.duration || 0, channel: e.channel || e.uploader || "", views: e.view_count || 0,
      thumbnail: `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg`,
    }));
    if (details) {
      // the real quality of each result (its formats), 4 at a time; a result that takes too long just has no details
      let next = 0;
      const one = async () => { for (let i; (i = next++) < list.length;) { const r = list[i]; try { r.quality = await Promise.race([formatInfo(r.url), new Promise((_, rej) => setTimeout(() => rej(new Error("slow")), 25000))]); } catch { r.quality = null; } } };
      await Promise.all([one(), one(), one(), one()]);
    }
    return list;
  });
  // best picture a video offers: short side (1080 = 1080p, also for vertical videos), frame rate, bitrate, HDR, verified channel
  const formatInfo = async (url) => {
    const j = JSON.parse(await runCapture([...base(), "-J", "--skip-download", url]));
    const vf = (j.formats || []).filter((f) => f.vcodec && f.vcodec !== "none" && f.width && f.height);
    if (!vf.length) return { p: 0 };
    const p = Math.max(...vf.map((f) => classP(f.width, f.height)));
    const top = vf.filter((f) => classP(f.width, f.height) === p);
    return { p, fps: Math.max(...top.map((f) => f.fps || 0)), mbps: Math.round(Math.max(...top.map((f) => f.tbr || f.vbr || 0)) / 100) / 10, vertical: top[0].height > top[0].width,
      hdrOnly: top.every((f) => f.dynamic_range && f.dynamic_range !== "SDR"), verified: !!j.channel_is_verified, likes: j.like_count || 0, uploaded: j.upload_date || "", description: String(j.description || "").slice(0, 300) };
  };
  // Small preview images for search results, fetched here so the page can draw them without cross-origin limits.
  ipcMain.handle("link:thumbs", async (_e, urls) => Promise.all((urls || []).slice(0, 20).map(async (u) => {
    try {
      if (!/^https:\/\/i\.ytimg\.com\//.test(u)) return null;
      const r = await fetch(u, { signal: AbortSignal.timeout(8000) }); if (!r.ok) return null;
      return Buffer.from(await r.arrayBuffer()).toString("base64");
    } catch { return null; }
  })));

  ipcMain.handle("link:download", async (_e, { url, jobId, mode = "both", maxHeight = 1080, section, check }) => {
    const dir = outDir(); fs.mkdirSync(dir, { recursive: true });
    const H = Math.max(144, Math.min(4320, maxHeight | 0 || 1080));
    const sort = ["-S", `res:${H},fps,vcodec:vp9,tbr,acodec:m4a,proto:https`];
    const fmt = mode === "audio" ? ["-f", "ba/b", "-x", "--audio-format", "m4a", "-S", "acodec:m4a,proto:https"]
      : mode === "video" ? ["-f", "bv*[dynamic_range=SDR]/bv*/b", ...sort, "--remux-video", "mp4"]
      : ["-f", "bv*[dynamic_range=SDR]+ba/bv*+ba/b", ...sort, "--merge-output-format", "mp4"];
    const name = mode === "audio" ? "%(title).70B [%(id)s] audio.%(ext)s" : mode === "video" ? "%(title).70B [%(id)s] video.%(ext)s" : "%(title).70B [%(id)s].%(ext)s";
    // only part of the video (seconds into it): saves time and disk for long uploads like scene packs
    const sec = section && Number.isFinite(+section.start) && Number.isFinite(+section.end) && +section.end > +section.start
      ? [Math.max(0, +section.start), +section.end].map((x) => Math.round(x * 10) / 10) : null;
    const secArgs = sec ? ["--download-sections", `*${sec[0]}-${sec[1]}`] : [];
    const outName = sec ? name.replace(/(\.%\(ext\)s)$/, ` ${sec[0]}-${sec[1]}s$1`) : name;
    const args = [...base(), ...fmt, ...secArgs, "-P", dir, "-o", outName, "--newline", "--progress",
      "--progress-template", "download:CWP %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(info.vcodec)s",
      "--print", "after_move:CWF %(filepath)s", "--no-mtime", url];
    return new Promise((resolve, reject) => {
      const p = spawn(bin(), args, { env: env() }); jobs.set(jobId, p);
      let err = "", file = "", buf = "", stream = 0, lastKind = "";
      const send = (o) => getWin()?.webContents.send("link:progress", { jobId, ...o });
      send({ p: 0, phase: "starting" });
      p.stdout.setEncoding("utf8"); p.stderr.setEncoding("utf8");
      p.stdout.on("data", (d) => {
        buf += d; let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          let m;
          if ((m = /^CWP (\S+) (\S+) (\S+) (\S+) (\S+)/.exec(line))) {
            const kind = m[5] === "none" || m[5] === "NA" ? "audio" : "video";
            if (lastKind && kind !== lastKind) stream++; lastKind = kind;
            const total = +m[2] || +m[3] || 0, got = +m[1] || 0;
            const frac = total ? Math.min(1, got / total) : 0;
            // video+audio downloads come as two streams: the picture is most of the bytes
            const p2 = mode === "both" ? (stream === 0 ? frac * 0.85 : 0.85 + frac * 0.1) : frac * 0.95;
            send({ p: p2, phase: kind === "audio" && mode !== "audio" ? "audio" : "downloading", speed: +m[4] || 0, total });
          } else if ((m = /^CWF (.+)$/.exec(line))) file = m[1];
          else if (/\[Merger\]|\[VideoRemuxer\]|\[ExtractAudio\]/.test(line)) send({ p: 0.96, phase: "finishing" });
        }
      });
      p.stderr.on("data", (d) => { err = (err + d).slice(-8000); if (/\[Merger\]|\[ExtractAudio\]/.test(String(d))) send({ p: 0.96, phase: "finishing" }); });
      p.on("error", (e) => { jobs.delete(jobId); reject(new Error("The downloader couldn't start: " + e.message)); });
      p.on("close", (code) => {
        jobs.delete(jobId);
        if (p.killedByUser) return reject(new Error("cancelled"));
        if (code !== 0 || !file || !fs.existsSync(file)) return reject(new Error(code === 0 ? "The download finished but the file is missing" : cleanError(err)));
        send({ p: 1, phase: "done" });
        if (mode === "audio") return resolve({ file });
        quality(file, !!check).then((q) => resolve({ file, ...q }), () => resolve({ file }));
      });
    });
  });

  const quality = (file, crop) => probeQuality(ffmpeg, ffprobe, file, crop);

  ipcMain.handle("link:cancel", (_e, jobId) => { const p = jobs.get(jobId); if (!p) return false; p.killedByUser = true; p.kill(); return true; });
  ipcMain.handle("link:folder", () => outDir());
  app.on("before-quit", () => { for (const p of jobs.values()) { p.killedByUser = true; p.kill(); } });
}

module.exports = { registerLinkIpc, probeQuality };
