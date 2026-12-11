import { installPlatformText } from "./platform";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import "./styles.css";
import { useStore } from "./state/store";
import { player } from "./engine/player";
import { importPaths, loadAudio } from "./engine/media";
import { autoSync, transitionsOnCuts, cutAtBeats } from "./engine/beatsync";
import { runExport } from "./engine/exporter";
import { addTextClip, applyItem, addCameraClip } from "./ui/actions";
import * as library from "./state/library";
import { TEMPLATES, applyTemplate } from "./presets/templates";
import { trackPoint, startPicking, useTracking } from "./ui/Tracking";
import { openGraph } from "./ui/GraphEditor";

// handle for automated self-tests / debugging from devtools
import { installAlight, applyMotion } from "./ui/actions";
import { convertAlight, clipToAlightXml } from "./presets/alight";
import { usePacks, allMotions } from "./state/packs";
import { evalClip, propAt } from "./engine/compositor";
import { timelineBeats } from "./engine/time";
import * as timing from "./engine/time";
import * as audiofx from "./engine/audiofx";
(window as any).__cw = { useStore, player, importPaths, autoSync, transitionsOnCuts, cutAtBeats, runExport, addTextClip, addCameraClip, applyItem, library, TEMPLATES, applyTemplate, alight: { installAlight, convertAlight, clipToAlightXml, applyMotion, usePacks, allMotions, evalClip, propAt, timelineBeats }, timing, audiofx, loadAudioForTest: loadAudio, tracking: { trackPoint, startPicking, useTracking }, graph: { openGraph } };

import * as fonts from "./engine/fonts";
(window as any).__cw.fonts = fonts;

// custom fonts load before the first render, so text never flashes in the fallback font
Promise.race([fonts.loadInstalledFonts().catch(() => {}), new Promise((r) => setTimeout(r, 4000))])
  .finally(() => { fonts.watchFonts(); createRoot(document.getElementById("root")!).render(<App />); installPlatformText(); });

import * as clipTools from "./ui/clipTools";
import * as aiTools from "./ai/tools";
import * as recreate from "./ui/Recreate";
import * as recreateEngine from "./ai/recreate";
import * as search from "./ai/search";
import * as effects from "./presets/effects";
import { TEXT_PRESETS as textPresets } from "./presets/text";
import * as assistant from "./ai/assistant";
import * as keys from "./engine/keys";
import * as stabilize from "./ui/Stabilize";
import * as shots from "./ui/Shots";
import * as versions from "./ui/Versions";
import * as separate from "./ui/Separate";
import * as cutout from "./ui/Cutout";
import * as linkImport from "./ui/LinkImport";
import * as tracking from "./ui/Tracking";
import { renderStill, exportStill } from "./engine/exporter";
import * as slowmo from "./ui/SlowMo";
import * as captions from "./ui/Captions";
Object.assign((window as any).__cw, { keys, stabilize, shots, effects, textPresets, recreate, recreateEngine, search, slowmo, captions, clipTools, aiTools, assistant, versions, separate, cutout, linkImport, tracking, renderStill, exportStill });

// anything that goes wrong outside a panel still ends up in the error log (at most 20 a minute)
import { logError } from "./ui/ErrorBoundary";
import { repairProject } from "./state/repair";
(window as any).__cw.repairProject = repairProject;
{
  let n = 0; setInterval(() => (n = 0), 60000);
  const log = (where: string, e: unknown) => { if (n++ < 20) logError(where, e); };
  window.addEventListener("error", (e) => log("page", e.error || e.message));
  window.addEventListener("unhandledrejection", (e) => log("page (promise)", e.reason));
}
import * as react from "./engine/react";
import * as colormatch from "./engine/colormatch";
import * as lyrics from "./engine/lyrics";
Object.assign((window as any).__cw, { react, colormatch, lyrics });
import * as upscale from "./ui/Upscale";
import * as characters from "./ui/Characters";
Object.assign((window as any).__cw, { upscale, characters });
import * as ducking from "./engine/ducking";
Object.assign((window as any).__cw, { ducking });
