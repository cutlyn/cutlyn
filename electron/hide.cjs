// On Windows, starting a command-line tool (ffmpeg, yt-dlp, whisper) from a desktop app flashes a console window.
// Make every spawn(cmd, args[, opts]) hide it by default. Required first by the main process and each worker process.
const cp = require("child_process");
if (process.platform === "win32" && !cp.__cwHidden) {
  for (const name of ["spawn", "execFile", "spawnSync", "execFileSync"]) {
    const orig = cp[name];
    cp[name] = function (cmd, args, opts, ...rest) {
      if (!Array.isArray(args) || typeof opts === "function") return orig.call(this, cmd, args, opts, ...rest);
      return orig.call(this, cmd, args, { windowsHide: true, ...(opts || {}) }, ...rest);
    };
  }
  cp.__cwHidden = true;
}
