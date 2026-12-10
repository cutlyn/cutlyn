# Cutlyn

**Free desktop video editor for edits that hit on every beat.** Made for fan edits: drop in your clips and a song,
and Cutlyn finds the beats, cuts to the lyrics and makes your effects move with the music.

**[Download for Mac or Windows →](https://cutlyn.github.io/cutlyn)** · No watermark · No subscription · No account

## What it does
- **Beat sync:** finds every beat and cuts your clips on them (every beat, every other beat, or just the big hits).
- **Lyric cuts:** cuts where the singer starts each line or word.
- **Music-reactive effects:** zoom, shake, glow, RGB split, blur and more that follow the bass, kicks, vocals or hats.
- **Colour match:** makes clips from different sources look like one film.
- **Voice & music split, auto captions, subject cutout, motion tracking, speed ramps, smooth slow-mo, LUTs, masks, keyframes.**
- **Import from a link**, and **Alight Motion preset import**.
- **AI assistant (optional):** edit by asking in plain words, using your own Anthropic API key.
  Everything else works without it.

Everything runs on your own computer; your clips are never uploaded.

## Installing
- **Mac** (macOS 12+; `Cutlyn-mac-arm64.dmg` for Apple silicon, `Cutlyn-mac-x64.dmg` for Intel): open the `.dmg`, drag Cutlyn to Applications. The first time, go to
  System Settings → Privacy & Security and click **Open Anyway** (the app isn't signed with a paid Apple certificate).
- **Windows** (10/11, 64-bit): run the installer. If SmartScreen appears, click **More info → Run anyway**.

Cutlyn was previously called Cutwave; it brings your Cutwave projects over automatically.

## Building from source
```
npm install
npm run tools      # downloads ffmpeg, yt-dlp, Whisper and the AI models (checksum-verified)
npm run start      # build and open the app
npm run dist       # Mac installer   → release-next/
npm run dist:win   # Windows installer → release-win/
```
Node 22 or newer. See `CLAUDE.md` for how the code is laid out.

## Licence
Cutlyn is free software under the [GNU GPL v3](LICENSE). It bundles third-party tools under their own licences:
see [THIRD_PARTY.md](THIRD_PARTY.md).
