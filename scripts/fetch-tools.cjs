// Downloads the big tools and AI models Cutlyn ships with. They're too large for git (GitHub refuses files over
// 100 MB), so a fresh copy of the code gets them with `npm run tools`. Every download is checked against a known
// SHA-256 before it's used. Already-downloaded files are skipped.
//
//   npm run tools            tools for this computer (Mac or Windows) + the AI models
//   npm run tools -- win     the Windows tools too (to build the Windows installer from a Mac)
//   (on a Mac, the Intel-Mac ffmpeg is fetched too, for `npm run dist:intel`)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { readZip } = require("../electron/zip.cjs");

const ROOT = path.join(__dirname, "..");
const CACHE = path.join(ROOT, "vendor-win", "dl");
const want = new Set(process.argv.slice(2));
if (process.platform === "win32") want.add("win");
if (process.platform === "darwin") want.add("mac");

const sha = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

async function download(url, file, hash) {
  if (fs.existsSync(file) && (!hash || sha(file) === hash)) return file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  process.stdout.write(`Downloading ${path.basename(file)} … `);
  const r = await fetch(url, { redirect: "follow" });
  if (!r.ok) throw new Error(`${url} → HTTP ${r.status}`);
  const buf = Buffer.from(await r.arrayBuffer());
  const got = crypto.createHash("sha256").update(buf).digest("hex");
  if (hash && got !== hash) throw new Error(`${path.basename(file)}: checksum mismatch (got ${got}). Not using it.`);
  fs.writeFileSync(file, buf); console.log(`${(buf.length / 1e6).toFixed(0)} MB, ${hash ? "checksum OK" : "no pinned checksum"}`);
  return file;
}

async function unzipTo(zip, pick, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const e of await readZip(zip, 400 * 1024 * 1024, 400 * 1024 * 1024)) {
    const out = pick(e.name); if (!out) continue;
    const data = e.read(); if (data.length !== e.size) throw new Error(`couldn't unpack ${e.name} from ${path.basename(zip)}`);
    const to = path.join(dest, out); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.writeFileSync(to, data);
  }
}

const CLIP = "https://huggingface.co/Xenova/clip-vit-base-patch32/resolve/6b7c523703ae26e39be4b03774966f8571c7f523";
const MODELS = [
  { file: "models/Kim_Vocal_2.onnx", url: "https://github.com/TRvlvr/model_repo/releases/download/all_public_uvr_models/Kim_Vocal_2.onnx",
    hash: "ce74ef3b6a6024ce44211a07be9cf8bc6d87728cc852a68ab34eb8e58cde9c8b" },
  { file: "models/rvm_mobilenetv3_fp32.onnx", url: "https://github.com/PeterL1n/RobustVideoMatting/releases/download/v1.0.0/rvm_mobilenetv3_fp32.onnx",
    hash: "88d4531297118f595bf2fd60f6f566aec2e559393802d1f436c380f0cbbd2828" },
  // character finder: YuNet finds faces (MIT), SFace tells them apart (Apache-2.0), both from OpenCV Zoo
  { file: "models/face_detection_yunet_2023mar.onnx", url: "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx",
    hash: "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4" },
  { file: "models/face_recognition_sface_2021dec.onnx", url: "https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx",
    hash: "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79" },
  // shot search: OpenAI CLIP ViT-B/32 (MIT), the 8-bit ONNX export by Xenova, pinned to one revision
  { file: "models/clip-vision-q8.onnx", url: `${CLIP}/onnx/vision_model_quantized.onnx`, hash: "583fd1110a514667812fee7d684952aaf82a99b959760c8d7dca7e0ab9839299" },
  { file: "models/clip-text-q8.onnx", url: `${CLIP}/onnx/text_model_quantized.onnx`, hash: "73baab855d406190da9faa498cfedf65f15cf309f4cc7385b7b032e6d08e5c3a" },
  { file: "models/clip-tokenizer.json", url: `${CLIP}/tokenizer.json`, hash: "f7f3b7af117d467b58374797691a6438d3e6b9e9cef800dfd5dced7f697a90cd" },
];

// AI upscaling: the official Real-ESRGAN weights (BSD-3), turned into ONNX here (no Python needed)
async function upscaler() {
  const out = path.join(ROOT, "models", "realesr-general-x4v3.onnx"), want = "78f7700ca7c665c3f55988f5e133d058d92790ee73833a6f19493c57ed5ac39e";
  if (fs.existsSync(out) && sha(out) === want) return;
  const pth = await download("https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth", path.join(CACHE, "realesr-general-x4v3.pth"),
    "8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292");
  await require("./convert-upscaler.cjs").convert(pth, out);
  if (sha(out) !== want) { fs.unlinkSync(out); throw new Error("realesr-general-x4v3.onnx: converted model doesn't match. Not using it."); }
  console.log("Upscaling model ready.");
}

async function win() {
  const W = path.join(ROOT, "vendor-win", "win");
  const ff = await download("https://www.gyan.dev/ffmpeg/builds/packages/ffmpeg-9.1-essentials_build.zip", path.join(CACHE, "ffmpeg.zip"),
    "b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd");
  if (!fs.existsSync(path.join(W, "bin", "ffmpeg.exe"))) await unzipTo(ff, (n) => {
    const m = n.match(/\/bin\/(ffmpeg|ffprobe)\.exe$/); if (m) return `bin/${m[1]}.exe`;
    return /^[^/]+\/LICENSE$/.test(n) ? "bin/ffmpeg-LICENSE.txt" : null;
  }, W);
  await download("https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp.exe", path.join(W, "bin", "yt-dlp.exe"),
    "ac8abef21e2c2a6a341cff7969b05497aad40390b22beb5ab1bd1cdcf8792df5");
  // Microsoft's own link always serves the newest runtime, so its checksum can't be pinned (it's Microsoft-signed)
  await download("https://aka.ms/vs/17/release/vc_redist.x64.exe", path.join(W, "bin", "vc_redist.x64.exe"));
  const wz = await download("https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip", path.join(CACHE, "whisper-bin-x64.zip"),
    "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b");
  if (!fs.existsSync(path.join(W, "whisper", "whisper-cli.exe"))) await unzipTo(wz, (n) => {
    const m = n.match(/^Release\/(whisper-cli\.exe|whisper\.dll|ggml[\w-]*\.dll)$/); return m ? `whisper/${m[1]}` : null;
  }, W);
  await download("https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin", path.join(W, "models", "ggml-base.bin"),
    "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe");
}

async function mac() {
  const D = path.join(ROOT, "bin", "yt-dlp-mac");
  if (fs.existsSync(path.join(D, "yt-dlp_macos"))) return;
  const tag = "2026.11.23";
  const sums = await (await fetch(`https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/SHA2-256SUMS`)).text();
  const hash = (sums.split("\n").find((l) => / yt-dlp_macos\.zip$/.test(l.trim())) || "").split(/\s+/)[0];
  if (!hash) throw new Error("couldn't read yt-dlp's checksums");
  const z = await download(`https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/yt-dlp_macos.zip`, path.join(CACHE, "yt-dlp_macos.zip"), hash);
  await unzipTo(z, (n) => (n.endsWith("/") ? null : n), D);
  fs.chmodSync(path.join(D, "yt-dlp_macos"), 0o755);
}

/** ffmpeg + ffprobe for Intel Macs (ffmpeg-static only installs the one for the Mac it runs on). */
async function macIntel() {
  const D = path.join(ROOT, "vendor-mac-x64");
  const tag = "b6.1.1", base = `https://github.com/eugeneware/ffmpeg-static/releases/download/${tag}/`;
  const items = [
    { name: "ffmpeg", gz: "929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106", raw: "ebdddc936f61e14049a2d4b549a412b8a40deeff6540e58a9f2a2da9e6b18894" },
  ];
  for (const it of items) {
    const out = path.join(D, it.name);
    if (fs.existsSync(out) && sha(out) === it.raw) continue;
    const gz = await download(base + `${it.name}-darwin-x64.gz`, path.join(CACHE, `${it.name}-darwin-x64.gz`), it.gz);
    const data = require("zlib").gunzipSync(fs.readFileSync(gz));
    if (crypto.createHash("sha256").update(data).digest("hex") !== it.raw) throw new Error(`${it.name}-darwin-x64: unpacked checksum mismatch`);
    fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(out, data); fs.chmodSync(out, 0o755);
  }
  const lic = await download(base + "darwin-x64.LICENSE", path.join(CACHE, "ffmpeg-darwin-x64.LICENSE"), "2e1d16c72fd74e12063776371da757322f8b77589386532f4fd8634bde7de1af");
  fs.copyFileSync(lic, path.join(D, "ffmpeg.LICENSE"));
}

(async () => {
  for (const m of MODELS) await download(m.url, path.join(ROOT, m.file), m.hash);
  await upscaler();
  if (want.has("win")) await win();
  if (want.has("mac")) { await mac(); await macIntel(); }
  console.log("All tools are in place.");
})().catch((e) => { console.error("\n" + e.message); process.exit(1); });
