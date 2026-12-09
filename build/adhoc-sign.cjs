// Mac builds have no paid Apple certificate, so electron-builder leaves the app's signature broken after it edits the
// bundle. A broken signature makes downloaded copies say "Cutlyn is damaged". Ad-hoc signing the finished app (free,
// no certificate) fixes that: people then get the normal "Open Anyway" prompt the first time instead.
const { execFileSync } = require("child_process");
const path = require("path");
exports.default = async (ctx) => {
  if (ctx.electronPlatformName !== "darwin") return;
  const app = path.join(ctx.appOutDir, `${ctx.packager.appInfo.productFilename}.app`);
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], { stdio: "inherit" });
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], { stdio: "inherit" });
  console.log("  • ad-hoc signed", path.basename(app));
};
