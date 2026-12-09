// LUT library: imported .cube files are copied to <userData>/LUTs/<id>.cube so projects keep working
// even if the original file moves. A project only stores the LUT's id.
const path = require("path");
const fs = require("fs");
const fsp = require("fs/promises");
const crypto = require("crypto");

function registerLutIpc({ ipcMain, app, dialog, getWin }) {
  const dir = () => { const d = path.join(app.getPath("userData"), "LUTs"); fs.mkdirSync(d, { recursive: true }); return d; };
  const nameOf = (text, file) => { const m = /^\s*TITLE\s+"([^"]*)"/im.exec(text); return (m && m[1].trim()) || path.basename(file).replace(/\.cube$/i, ""); };
  const list = async () => {
    const out = [];
    for (const f of await fsp.readdir(dir())) {
      if (!/\.cube$/i.test(f)) continue;
      const id = f.replace(/\.cube$/i, "");
      let name = id; try { name = JSON.parse(await fsp.readFile(path.join(dir(), id + ".json"), "utf8")).name || id; } catch {}
      out.push({ id, name });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  };
  const importFiles = async (files) => {
    const added = [];
    for (const file of files) {
      const text = await fsp.readFile(file, "utf8");
      if (!/LUT_3D_SIZE/i.test(text)) throw new Error(`${path.basename(file)} isn't a 3D .cube LUT`);
      const id = "lut_" + crypto.createHash("sha1").update(text).digest("hex").slice(0, 12);
      const name = nameOf(text, file);
      await fsp.writeFile(path.join(dir(), id + ".cube"), text);
      await fsp.writeFile(path.join(dir(), id + ".json"), JSON.stringify({ name, from: path.basename(file) }));
      added.push({ id, name });
    }
    return added;
  };
  ipcMain.handle("lut:list", list);
  ipcMain.handle("lut:read", async (_e, id) => {
    const f = path.join(dir(), path.basename(String(id)) + ".cube");
    const text = await fsp.readFile(f, "utf8").catch(() => { throw new Error("That LUT isn't in your LUT library any more"); });
    let name = id; try { name = JSON.parse(await fsp.readFile(f.replace(/\.cube$/, ".json"), "utf8")).name || id; } catch {}
    return { text, name };
  });
  ipcMain.handle("lut:import", async (_e, files) => {
    if (!files) {
      const r = await dialog.showOpenDialog(getWin(), { title: "Import LUTs", properties: ["openFile", "multiSelections"], filters: [{ name: "3D LUT", extensions: ["cube"] }] });
      if (r.canceled) return [];
      files = r.filePaths;
    }
    return importFiles(files);
  });
  ipcMain.handle("lut:remove", async (_e, id) => {
    for (const ext of [".cube", ".json"]) await fsp.rm(path.join(dir(), path.basename(String(id)) + ext), { force: true });
    return true;
  });
}
module.exports = { registerLutIpc };
