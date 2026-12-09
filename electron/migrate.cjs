// Cutlyn used to be called Cutwave. On the first start after the rename, bring the old app's projects, versions,
// fonts, sounds, LUTs, settings and cached media along: copied (on a Mac the copy is an instant APFS clone that takes
// no extra space), never moved, so the old folder stays as it was. Project files are renamed .cutwave → .cutlyn and
// paths inside them that pointed into the old folder are pointed at the new one.
const fs = require("fs");
const path = require("path");

const MARK = ".from-cutwave";
// Chromium's own caches and lock files: rebuilt by itself, and copying them can confuse it
const SKIP = new Set(["Cache", "Code Cache", "GPUCache", "DawnGraphiteCache", "DawnWebGPUCache", "GraphiteDawnCache", "Crashpad",
  "SingletonLock", "SingletonCookie", "SingletonSocket", "lockfile", "tools", "logs"]);
const TEXT = /\.(cutlyn|cutwave|json|txt)$/i;

function walk(dir, fn) {
  let list; try { list = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of list) { const p = path.join(dir, e.name); if (e.isDirectory()) walk(p, fn); else if (e.isFile()) fn(p); }
}

/** Returns what happened: "done", "nothing" (no old data), "already" (ran before) or "has-data" (new folder in use). */
function migrateFromCutwave(oldDir, newDir) {
  if (!oldDir || !newDir || path.resolve(oldDir) === path.resolve(newDir)) return "nothing";
  if (fs.existsSync(path.join(newDir, MARK))) return "already";
  if (!fs.existsSync(path.join(oldDir, "Projects")) && !fs.existsSync(path.join(oldDir, "media-cache"))) return "nothing";
  fs.mkdirSync(newDir, { recursive: true });
  const projects = path.join(newDir, "Projects");
  if (fs.existsSync(projects) && fs.readdirSync(projects).some((f) => /\.cutlyn$/.test(f))) {
    fs.writeFileSync(path.join(newDir, MARK), "skipped: Cutlyn already had projects\n"); return "has-data";
  }
  for (const e of fs.readdirSync(oldDir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const from = path.join(oldDir, e.name), to = path.join(newDir, e.name);
    try {
      fs.cpSync(from, to, { recursive: true, force: false, errorOnExist: false, mode: fs.constants.COPYFILE_FICLONE,
        filter: (src) => { try { return !fs.lstatSync(src).isSymbolicLink(); } catch { return false; } } });
    } catch (err) { console.error("migrate: couldn't copy", e.name, err.message); }
  }
  // point saved paths at the new folder (as they're written in JSON: on Windows the backslashes are doubled)
  const o = oldDir.replace(/[\\/]+$/, "") + path.sep, n = newDir.replace(/[\\/]+$/, "") + path.sep;
  const swaps = [[o, n], [JSON.stringify(o).slice(1, -1), JSON.stringify(n).slice(1, -1)]]
    .filter(([a, b], i, all) => a !== b && all.findIndex(([x]) => x === a) === i);
  walk(newDir, (file) => {
    if (!TEXT.test(file) || file.includes(path.sep + "Local Storage" + path.sep)) return;
    let target = file;
    if (/\.cutwave$/i.test(file)) { target = file.replace(/\.cutwave$/i, ".cutlyn"); if (!fs.existsSync(target)) fs.renameSync(file, target); else return; }
    try {
      if (fs.statSync(target).size > 64 * 1024 * 1024) return;
      const s = fs.readFileSync(target, "utf8"); let t = s;
      for (const [a, b] of swaps) t = t.split(a).join(b);
      if (t !== s) fs.writeFileSync(target, t);
    } catch (err) { console.error("migrate: couldn't update", target, err.message); }
  });
  fs.writeFileSync(path.join(newDir, MARK), `copied from ${oldDir} on ${new Date().toISOString()}\n`);
  return "done";
}

module.exports = { migrateFromCutwave };
