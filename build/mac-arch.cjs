// Mac builds come in two kinds: Apple silicon (arm64) and Intel (x64). node_modules holds the tools for the Mac this was
// installed on, so after packing, each build keeps only its own kind's tools:
//   ffmpeg        ffmpeg-static only has the installing Mac's one; Intel builds get vendor-mac-x64/ffmpeg (npm run tools)
//   ffprobe       ffprobe-static has both; the other kind is removed
//   AI runtime    onnxruntime-node 1.31 is Apple-silicon only on Mac; Intel builds use onnxruntime-node-x64 (1.23,
//                 the last version with Intel Mac support). See ortPath in electron/separate.cjs and cutout.cjs.
const fs = require("fs"), path = require("path");
const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
exports.default = async (ctx) => {
  if (ctx.electronPlatformName !== "darwin") return;
  const arch = { 1: "x64", 3: "arm64" }[ctx.arch] || String(ctx.arch);
  const res = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`, "Contents", "Resources");
  const nm = path.join(res, "app.asar.unpacked", "node_modules");
  const other = arch === "x64" ? "arm64" : "x64";
  rm(path.join(nm, "ffprobe-static", "bin", "darwin", other));
  for (const pkg of ["onnxruntime-node", "onnxruntime-node-x64"]) for (const d of fs.existsSync(path.join(nm, pkg, "bin")) ? fs.readdirSync(path.join(nm, pkg, "bin")) : []) rm(path.join(nm, pkg, "bin", d, "darwin", other));
  if (arch === "x64") {
    const src = path.join(__dirname, "..", "vendor-mac-x64", "ffmpeg");
    if (!fs.existsSync(src)) throw new Error("Intel ffmpeg missing: run `npm run tools` first");
    fs.copyFileSync(src, path.join(nm, "ffmpeg-static", "ffmpeg")); fs.chmodSync(path.join(nm, "ffmpeg-static", "ffmpeg"), 0o755);
    rm(path.join(nm, "onnxruntime-node", "bin"));
    // electron-builder leaves out packages installed under another name, so copy the Intel runtime in (its JS, its
    // own onnxruntime-common, and only the Intel Mac binaries); it's loaded by path (ortPath in electron/platform.cjs)
    const from = path.join(__dirname, "..", "node_modules", "onnxruntime-node-x64"), to = path.join(nm, "onnxruntime-node-x64");
    rm(to);
    fs.cpSync(from, to, { recursive: true, filter: (p) => !/[\\/]bin[\\/]napi-v\d+[\\/](linux|win32)([\\/]|$)/.test(p) && !/[\\/]bin[\\/]napi-v\d+[\\/]darwin[\\/]arm64([\\/]|$)/.test(p) && !/[\\/]script([\\/]|$)/.test(p) });
  } else {
    rm(path.join(nm, "onnxruntime-node-x64"));
  }
  console.log(`  • kept ${arch} tools only`);
};
