# Third-party software in Cutlyn

Cutlyn's installers include these programs and models, unchanged, each under its own licence.
`npm run tools` downloads them from the sources below.

| Component | Used for | Licence | Source |
|---|---|---|---|
| FFmpeg (Windows: gyan.dev 9.1 essentials build; Mac: ffmpeg-static) | decoding, encoding, export | GPL v3 (with x264/x265) | https://ffmpeg.org · https://www.gyan.dev/ffmpeg/builds/ · https://github.com/eugeneware/ffmpeg-static |
| yt-dlp | import from a link | Unlicense | https://github.com/yt-dlp/yt-dlp |
| whisper.cpp + ggml base model (Windows captions) | speech to text | MIT | https://github.com/ggml-org/whisper.cpp |
| Robust Video Matting (rvm_mobilenetv3) | subject cutout | GPL v3 | https://github.com/PeterL1n/RobustVideoMatting |
| Kim_Vocal_2 (MDX-Net, from Ultimate Vocal Remover) | voice/music separation | see UVR model repo | https://github.com/TRvlvr/model_repo |
| ONNX Runtime | runs the AI models | MIT | https://github.com/microsoft/onnxruntime |
| Microsoft Visual C++ Redistributable (Windows) | runtime for the tools | Microsoft licence terms | https://aka.ms/vs/17/release/vc_redist.x64.exe |
| Electron, React, zustand, lucide | the app itself | MIT / ISC | npm |

The FFmpeg source code for the bundled builds is available from the links above.
