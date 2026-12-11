// Where Cutlyn's bundled tools live on each system, and which video chip encoder to use for fast exports.
// Mac: ffmpeg/ffprobe from npm packages, yt-dlp-mac, Apple's VideoToolbox.
// Windows: ffmpeg.exe / ffprobe.exe / yt-dlp.exe / whisper-cli.exe shipped in resources (vendor-win/ while developing),
// and NVIDIA (NVENC), Intel (Quick Sync) or AMD (AMF) for fast exports, whichever this PC has.
const path = require("path");
const fs = require("fs");
const { spawnSync } = require("child_process");

const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const unpacked = (p) => p.replace("app.asar" + path.sep, "app.asar.unpacked" + path.sep);
const isPackaged = () => { try { const e = require("electron"); if (e && e.app) return e.app.isPackaged; } catch {} return false; };
/** A file shipped for Windows: resources/<rel> in the installed app, vendor-win/win/<rel> while developing. */
const winRes = (rel) => (isPackaged() ? path.join(process.resourcesPath, rel) : path.join(__dirname, "..", "vendor-win", "win", rel));

const FFMPEG = IS_WIN ? winRes("bin/ffmpeg.exe") : unpacked(require("ffmpeg-static"));
const FFPROBE = IS_WIN ? winRes("bin/ffprobe.exe") : unpacked(require("ffprobe-static").path);
const YTDLP = IS_WIN ? winRes("bin/yt-dlp.exe")
  : isPackaged() ? path.join(process.resourcesPath, "yt-dlp-mac", "yt-dlp_macos") : path.join(__dirname, "..", "bin", "yt-dlp-mac", "yt-dlp_macos");
const WHISPER = winRes("whisper/whisper-cli.exe");
const WHISPER_MODEL = winRes("models/ggml-base.bin");
/** What this computer is called in messages. */
const MACHINE = IS_WIN ? "PC" : "Mac";

// ---------------------------------------------------------------- hardware encoder
let hw = null;
/** The fastest working H.264/HEVC hardware encoder: tried once with a tiny test encode, then remembered. */
function hwEncoder() {
  if (hw) return hw;
  const tryEnc = (enc, extra = []) => {
    try {
      const r = spawnSync(FFMPEG, ["-hide_banner", "-v", "error", "-f", "lavfi", "-i", "color=black:s=320x240:d=0.2", "-c:v", enc, ...extra, "-f", "null", "-"], { timeout: 15000, windowsHide: true });
      return r.status === 0;
    } catch { return false; }
  };
  // Apple silicon's video chip takes a quality setting (-q:v); Intel Macs' (and Intel apps under Rosetta) don't, so there
  // the chip is only used if a tiny test encode with it works, otherwise x264 does the work
  if (IS_MAC && process.arch !== "x64") return (hw = { kind: "videotoolbox", h264: "h264_videotoolbox", hevc: "hevc_videotoolbox" });
  if (IS_MAC) {
    const q = ["-allow_sw", "1", "-q:v", "60"];
    return (hw = tryEnc("h264_videotoolbox", q) ? { kind: "videotoolbox", h264: "h264_videotoolbox", hevc: tryEnc("hevc_videotoolbox", q) ? "hevc_videotoolbox" : null } : { kind: "none", h264: null, hevc: null });
  }
  for (const [kind, h264, hevc] of [["nvenc", "h264_nvenc", "hevc_nvenc"], ["qsv", "h264_qsv", "hevc_qsv"], ["amf", "h264_amf", "hevc_amf"]]) {
    if (tryEnc(h264)) return (hw = { kind, h264, hevc: tryEnc(hevc) ? hevc : null });
  }
  return (hw = { kind: "none", h264: null, hevc: null });
}

/**
 * ffmpeg video-encoder arguments for a hardware encode (or null if this computer has none for `codec`).
 * q: 0..100 quality (higher = better), as Apple's encoder takes it; converted for the others.
 */
function hwArgs(codec, q) {
  const e = hwEncoder(); const enc = codec === "hevc" ? e.hevc : e.h264; if (!enc) return null;
  const cq = Math.round(51 - (q / 100) * 33); // q 30..90 → about 41..21 (lower = better on NVENC/QSV/AMF)
  if (e.kind === "videotoolbox") return ["-c:v", enc, "-allow_sw", "1", "-q:v", String(q)];
  if (e.kind === "nvenc") return ["-c:v", enc, "-preset", "p5", "-rc", "vbr", "-cq", String(cq), "-b:v", "0"];
  if (e.kind === "qsv") return ["-c:v", enc, "-preset", "medium", "-global_quality", String(cq)];
  return ["-c:v", enc, "-quality", "quality", "-rc", "cqp", "-qp_i", String(cq), "-qp_p", String(cq + 2), "-qp_b", String(cq + 4)];
}
/** Quick, decent intermediate encode (reversed / smooth slow-mo copies): the video chip if possible, else x264 ultrafast. */
function fastH264(q = 76) {
  return hwArgs("h264", q) || ["-c:v", "libx264", "-preset", "veryfast", "-crf", String(Math.round(51 - (q / 100) * 35))];
}

const diskFull = (what = "") => `Your ${MACHINE} ${what || "is out of disk space"}. Free some space and try again.`;

/**
 * What the AI helpers (voice separation, cutout) require for ONNX Runtime. Intel Macs use 1.23 (the last version with
 * Intel Mac support), which the packaged app carries unpacked (build/mac-arch.cjs copies it in), so it's loaded by path.
 */
function ortPath() {
  if (process.platform !== "darwin" || process.arch !== "x64") return "onnxruntime-node";
  const packed = path.join(process.resourcesPath || "", "app.asar.unpacked", "node_modules", "onnxruntime-node-x64");
  return require("fs").existsSync(packed) ? packed : "onnxruntime-node-x64";
}

module.exports = { ortPath, IS_WIN, IS_MAC, FFMPEG, FFPROBE, YTDLP, WHISPER, WHISPER_MODEL, MACHINE, hwEncoder, hwArgs, fastH264, unpacked, diskFull, winRes };
