# Cutlyn — handoff

Cutlyn (renamed from **Cutwave** on 2026-12-09) is the user's own free desktop video editor for TikTok-style fan edits:
beat sync, lyric cuts, music-reactive effects, colour match, captions, voice separation, link import, an optional AI
assistant. It's released **free and open source on GitHub**, with an animated website on GitHub Pages. The user promotes
it on their TikTok. The user isn't a programmer: explain things in plain words and keep the app's wording friendly.

It was built on the user's Mac (Apple silicon). Work now continues on their **Windows 11 x64 PC** too.
**The GitHub repo is the single source of truth.** Both computers pull before working and push when done.
The old `Cutlyn-PC-source.zip` / `Cutwave-PC-source.zip` copy is out of date: don't work in it, clone the repo instead.

## First time on a computer
1. `git clone https://github.com/cutlyn/cutlyn` (website: https://cutlyn.github.io/cutlyn).
2. `npm install` (Node 22 or newer).
3. `npm run tools`: downloads ffmpeg, yt-dlp, Whisper, the VC++ runtime and the two AI models (they're too big for
   git) into `vendor-win/`, `models/` and `bin/`. Every file is checked against a pinned SHA-256.
   On a Mac, `npm run tools -- win` also fetches the Windows tools (needed to build the Windows installer there).
4. `npm run start` opens the app (it builds first). `npm run typecheck` checks the code.

## Releasing a new version (free, via GitHub Releases)
1. Bump `"version"` in `package.json` (e.g. 1.0.1). The app's update notice compares against this.
2. Build: on the PC `npm run dist:win` → `release-win/Cutlyn-Setup-x64.exe`; on the Mac `npm run dist`
   → `release-next/Cutlyn-mac-arm64.dmg`, and `npm run dist:intel` → `release-intel/Cutlyn-mac-x64.dmg` for Intel Macs
   (Mac builds need the Mac; Windows builds can be made on either). Release all three files.
3. `gh release create v1.0.1 <files> --title "Cutlyn 1.0.1" --notes "..."`. Keep the file names exactly as above:
   the website's download buttons point at `releases/latest/download/<that name>`.
4. The app checks GitHub's latest release on start and shows "A new version is available" with a download button.
   (Real auto-install needs paid code signing, so it's a notice, not an installer.)
5. Installers are unsigned: Windows shows SmartScreen ("More info → Run anyway"), Mac needs "Open Anyway" once.
   The website explains both.

## Website
`docs/` is the site (GitHub Pages serves the `docs` folder of `main`). One file, `docs/index.html`, no build step.
The user asked for it to be "cool with animations": the hero is a live mock of the editor cutting on a 128 BPM beat,
cards animate, sections reveal on scroll, the download section detects the visitor's OS. Respect
`prefers-reduced-motion`. **Never put copyrighted movie/TV frames or real actors on the site** (the user's own
projects use Marvel footage); use the code-drawn mock or neutral screenshots.

## Stack
- Electron 45 (main process `electron/*.cjs`), Vite + React 19 + zustand renderer in `src/`.
- WebGL2 compositor `src/engine/compositor.ts` (`evalClip` → effects); effects in `src/presets/effects.ts`.
- Export: `src/engine/exporter.ts` renders frames and pipes them to ffmpeg in the main process.
- AI assistant `src/ai/` + `electron/ai.cjs`: optional; each user pastes their own Anthropic key (stored encrypted
  with Electron safeStorage). Never type, read out or handle a key yourself.
- Music: `src/engine/beats.ts`, `react.ts` (bands for music effects), `lyrics.ts` (lyric cuts), `colormatch.ts`.
- Voice separation `electron/separator.cjs`, subject cutout `electron/matter.cjs` (ONNX models in `models/`).
- `electron/migrate.cjs`: on first start, copies the old Cutwave data folder into Cutlyn's (projects renamed
  `.cutwave` → `.cutlyn`, saved paths rewritten). Old `.cutwave` files and `cutwave-pack` packs still open.

## Platform layer (read first for Windows problems)
- `electron/platform.cjs`: every tool path + hardware encoder pick (NVENC → Quick Sync → AMF → libx264).
  Windows tools come from `vendor-win/win/` while developing and `resources/` when installed.
- `electron/hide.cjs`: hides console windows for every spawn on Windows; must stay the first require in each process file.
- `electron/zip.cjs`: pure-JS zip reader (no `unzip` needed). Per-entry unpack limit is 64 MB by default (safety for
  preset imports); `scripts/fetch-tools.cjs` raises it.
- `electron/captions.cjs`: Apple speech on Mac (`native/cwspeech.swift`, built with `npm run speech`), whisper.cpp on Windows.
- `src/platform.ts`: on Windows rewrites Mac wording (⌘ → Ctrl+, Finder → File Explorer, Trash → Recycle Bin) and
  swaps Mac fonts for Windows ones. Title bar uses `titleBarOverlay`; shortcuts are handled in `before-input-event`
  in `main.cjs`; the ☰ button opens the menu.
- electron-builder gotcha: a platform's `files` list REPLACES the top-level one, so `win.files`/`mac.files` repeat
  the base includes. If an installer suddenly balloons in size, that's why.

## Recently fixed (2026-12-09)
**Link import (video downloader) failed on Windows. Fixed and shipped.**
The video downloaded, but yt-dlp printed the saved path in the old Windows console code page, dropping the "：" and "｜"
it puts in file names in place of : and |. The printed path then didn't match the real file ("file is missing").
Fix: `--encoding utf-8` on every yt-dlp call in `electron/ytdl.cjs`, and stdout read as UTF-8.
The same commit gives Auto Captions its own shortcut (⌥⌘T / Ctrl+Alt+T; ⌥⌘C is Copy Effects), makes Ctrl+click add to
the timeline selection on Windows, and stops a `\` in an export name from picking a different folder.
Shipped: at the user's request the version stayed 1.0.0. `Cutlyn-Setup-x64.exe` on the v1.0.0 release was replaced
with a build of commit caa7fe1 (so installed copies get no update notice). The `v1.0.0` tag and the Mac `.dmg` were left
as they were; the next Mac build picks up the captions shortcut change.
Building on Windows: `win.files` must exclude `node_modules/ffmpeg-static/ffmpeg.exe` (added), or the installer grows ~22 MB.

## Older Macs and 4 GB computers (added 2026-12-10, on the `next` branch until released)
- **Intel Macs**: `npm run dist:intel`. `build/mac-arch.cjs` (afterPack) keeps only the right kind's tools: the Intel ffmpeg
  from `vendor-mac-x64/` (fetched by `npm run tools` on a Mac, pinned SHA-256), and ONNX Runtime **1.23** installed as
  `onnxruntime-node-x64` (1.31 has no Intel Mac binary). electron-builder skips aliased packages, so the hook copies it
  into `app.asar.unpacked` and `ortPath()` in `electron/platform.cjs` loads it by path. 1.23 crashes while shutting
  down, so the Intel AI helpers end with SIGKILL after sending their result.
  Intel VideoToolbox (and Intel builds under Rosetta) rejects `-q:v`, so `hwEncoder()` test-encodes with it first and falls
  back to x264 (`platform.cjs`); without that, stabilise, reverse, smooth slow-mo and "Fastest" export failed on Intel. Test Intel builds on an Apple-silicon Mac
  with `arch -x86_64 release-intel/mac/Cutlyn.app/Contents/MacOS/Cutlyn` (Rosetta).
- Minimum is **macOS 12 Monterey** (Electron 45's floor): roughly 2015-and-newer Macs. The speech helper is universal
  and built for macOS 12 (`npm run speech`); punctuation in captions needs macOS 13.
- **Low-memory mode** (`src/engine/lowmem.ts`): on by itself at 6 GB or less, switch on the home screen. Lighter edit
  copies (`.proxy-s.mp4`, 1280), mono 22 kHz preview sound made by ffmpeg (`media:pcm`; export still uses the originals,
  and effect clips are rendered from a full-quality decode of just their part), only timeline files' sound is decoded,
  preview starts at Half. In every mode, only a few video players stay loaded (`trim` in `engine/player.ts`) and files
  over 20 minutes get the lighter preview sound. Fake a small machine in tests with `CUTLYN_FAKE_MEM_GB=4`.

## AI upscale and character finder (added 2026-12-10, on the `next` branch until released)
- **AI upscale** (`src/ui/Upscale.tsx`, `electron/upscale.cjs` + `upscaler.cjs`): Real-ESRGAN general-x4v3 redraws a
  clip's used range at 4× (input short side capped at 540, result resized to 1080p), swaps the clip onto the
  `.sharp.mp4` copy (`clip.sharp` remembers the original; "Off" restores it). Shown only for clips under 1000p.
  The model ships as ONNX converted from the official `.pth` by `scripts/convert-upscaler.cjs` (pure JS, pinned hashes,
  run by `npm run tools`). Runs on WebGPU when available, else CPU: ~6 µs per input pixel on an M-series graphics
  chip, so 360p takes ~1.4 s a frame (a 1 s clip ≈ 40 s). Intel Macs (ORT 1.23) fall back to the processor.
- **Character finder** (`src/ui/Characters.tsx`, `src/engine/faces.ts`, `electron/faces.cjs` + `facer.cjs`, ⌥⌘F,
  also "Find more shots of this person" in a video clip's Cut out section): YuNet finds faces every 0.5 s, SFace gives
  each a 128-number fingerprint, faces with cosine ≥ 0.4 are one person. Scans are cached in `media-cache/faces`.
  A 1-minute 1080p trailer scans in ~5 s.

## Green screen, auto-ducking, streamed assistant (added 2026-12-10, released in 1.1.0)
- **Green screen**: the "Green Screen" effect (`chromaKey`) keys in the LAYER shader (`chroma()` in `shaders.ts`, CbCr distance,
  softness, spill removal); uniforms set from `Fx.key*` in `compositor.ts`.
- **Auto-ducking** (`src/engine/ducking.ts`): project setting `duck {on, amount}`; voice spans from a 40 ms RMS envelope of
  voice clips (`roleOf`: video = voice, separated vocals = voice, other audio = music; `clip.audioRole` overrides). Preview
  dips via an extra GainNode in `player.ts`; export renders ducked music through `renderClipFx`.
- **Assistant** streams (`client.beta.messages.stream` in `electron/ai.cjs`, `ai:delta` events → `live` state in
  `src/ai/assistant.ts`), tools have `eager_input_streaming`, inputs are checked before running. New tools `upscale_clip`
  and `find_character` (returns a numbered faces image). Test without a key against a local fake API via `ANTHROPIC_BASE_URL`.
- Website: "Just added" section with code-drawn demos, update timeline (the `ROADMAP` list in its script, kept in step with `ROADMAP.md`), FAQ.

## 1.2 Motion (released 2026-12-11 as 1.2.0)
- **Effect keyframes** (`src/engine/keys.ts`): any numeric effect setting can be keyed (`EffectInst.keys`, prop ids
  `fx:<uid>:<param>`), shown in the graph editor; splits carry the animation over (`splitKeys`).
- **Motion blur**: `Project.mblur` / `Clip.mblur` (0-3, 1 = 180° shutter) scale the compositor's sample count and shutter.
- **Groups** (`clipTools.ts` `groupClips`/`ungroup`, ⌘G / ⇧⌘G): a `kind: "group"` clip on its own track; members carry
  `groupId` and are drawn into the group's buffer, which then draws like any layer (its transform, effects, mask…).
- **Stabiliser** (`src/ui/Stabilize.tsx`, `electron/stabilize.cjs`): ffmpeg vidstab two-pass on the used range ± 1 s, cached in
  `media-cache/stabilize`; swaps the clip onto the `.steady.mp4` (`clip.stable`, `Media.steadyOf`), "Off" restores it.
- **Find a shot** (`src/ui/Shots.tsx`, `src/engine/shots.ts`, `electron/shots.cjs` + `clipper.cjs`, ⌥⌘D): CLIP ViT-B/32
  (8-bit ONNX, `models/clip-*.onnx` + `clip-tokenizer.json`, pure-JS tokenizer) embeds a frame a second, cached in
  `media-cache/shots`; searches rank frames by cosine and join neighbours into moments. ~2 s per minute of video.
- **Fade handles** (`Fades` in `Timeline.tsx`): knobs on a clip's top corners drag `fadeIn`/`fadeOut` to any length (they stop where
  the other fade starts; double-click removes one); the fade is drawn on the clip and audio waveforms are scaled by `fadeEnv`.
  Inspector fade sliders go up to the clip length.
- Assistant: `find_shot`, `stabilize_clip`, `group_clips`/`ungroup`, `set_keyframes` with `effect:<n>:<setting>`, `motion_blur`.

## Testing
- Self-tests: `CUTLYN_SELFTEST=<path to a test module>` (exports `async (win, app) => {}`) and
  `CUTLYN_USERDATA=<a scratch folder>`, then `npx electron .`. See the top and bottom of `electron/main.cjs`.
  `CUTLYN_MIGRATE_FROM=<folder>` tests the Cutwave migration against a copy (migration never runs on real data in tests).
- Expose things for tests through `window.__cw` (`src/main.tsx`).

## Rules the user set (keep them)
- **Never play audio audibly.** Every automated test window calls `win.webContents.setAudioMuted(true)` first.
- Never write tests into the real user data (`%APPDATA%\Cutlyn`, `~/Library/Application Support/Cutlyn` or the old
  `Cutwave` folders). Reading is fine.
- Ask before deleting the user's files, before downloading new tools/models, and before publishing anything new
  (releases, website changes) that the user hasn't asked for.
- Downloaded clips must be real, high-res, high-bitrate footage (the quality check in `ytdl.cjs` exists for this).
- Don't overwrite an installed Cutlyn while it's running.
- The user is often on Remote Control from their phone: end messages with the question and its choices written out.

## Plan
The plan to 2.0 is in `ROADMAP.md` (goal: beat Alight Motion and CapCut, add After Effects tools, plus AI and stability in
every update). 1.2 Motion shipped 2026-12-11; next is 1.3: Draw and animate. When a version ships, mark it released in both `ROADMAP.md` and the website timeline.

## Older ideas (not in the plan yet)
Copy an edit's style from a TikTok link (recommended next), drop finder with auto build-up, song structure map,
motion-matched cuts, a deeper keyframe/graph editor, more effects and transitions, loop maker, hook checker,
shot search by description, stabilisation, Microsoft Store version.
