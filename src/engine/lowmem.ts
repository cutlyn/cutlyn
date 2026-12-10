// Low-memory mode, for Macs and PCs with little memory (4 GB). On by itself when the computer has 6 GB or less;
// the user can switch it on or off on the home screen. It keeps fewer videos loaded at once, makes lighter edit copies
// (1280 instead of 1920), keeps lighter sound for the preview (export still uses the original files at full quality)
// and starts the preview at half resolution.
const KEY = "cw.lowMem";
export type LowMemPref = "auto" | "on" | "off";
const sys = () => (window as any).cw?.system as { totalMem: number; arch: string } | undefined;
export const totalMemGB = () => (sys()?.totalMem || 0) / 2 ** 30;
/** true when this computer counts as low on memory (6 GB or less) */
export const smallMachine = () => totalMemGB() > 0 && totalMemGB() <= 6.5;
export const lowMemPref = (): LowMemPref => { const v = localStorage.getItem(KEY); return v === "on" || v === "off" ? v : "auto"; };
export const setLowMemPref = (v: LowMemPref) => { if (v === "auto") localStorage.removeItem(KEY); else localStorage.setItem(KEY, v); };
export const isLowMem = () => { const p = lowMemPref(); return p === "on" || (p === "auto" && smallMachine()); };

/** How many video clips keep a loaded player besides the ones on screen (others are reloaded when needed). */
export const extraVideos = () => (isLowMem() ? 3 : 12);
