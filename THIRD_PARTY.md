# Third-party software in Cutlyn

Cutlyn's installers include these programs and models, unchanged, each under its own licence.
`npm run tools` downloads them from the sources below.

| Component | Used for | Licence | Source |
|---|---|---|---|
| FFmpeg (Windows: gyan.dev 9.1 essentials build; Mac: ffmpeg-static) | decoding, encoding, export | GPL v3 (with x264/x265) | https://ffmpeg.org · https://www.gyan.dev/ffmpeg/builds/ · https://github.com/eugeneware/ffmpeg-static |
| yt-dlp | import from a link | Unlicense | https://github.com/yt-dlp/yt-dlp |
| whisper.cpp + ggml base model (Windows captions) | speech to text | MIT | https://github.com/ggml-org/whisper.cpp |
| Robust Video Matting (rvm_mobilenetv3) | subject cutout | GPL v3 | https://github.com/PeterL1n/RobustVideoMatting |
| Real-ESRGAN (realesr-general-x4v3, converted to ONNX by `scripts/convert-upscaler.cjs`) | AI upscale | BSD 3-Clause | https://github.com/xinntao/Real-ESRGAN |
| YuNet (face_detection_yunet_2023mar) | character finder: finding faces | MIT | https://github.com/opencv/opencv_zoo |
| SFace (face_recognition_sface_2021dec) | character finder: telling people apart | Apache 2.0 | https://github.com/opencv/opencv_zoo |
| CLIP ViT-B/32 (OpenAI; 8-bit ONNX export by Xenova) | find a shot: matching words to frames | MIT | https://github.com/openai/CLIP · https://huggingface.co/Xenova/clip-vit-base-patch32 |
| Kim_Vocal_2 (MDX-Net, from Ultimate Vocal Remover) | voice/music separation | see UVR model repo | https://github.com/TRvlvr/model_repo |
| ONNX Runtime | runs the AI models | MIT | https://github.com/microsoft/onnxruntime |
| Microsoft Visual C++ Redistributable (Windows) | runtime for the tools | Microsoft licence terms | https://aka.ms/vs/17/release/vc_redist.x64.exe |
| Electron, React, zustand, lucide | the app itself | MIT / ISC | npm |

The FFmpeg source code for the bundled builds is available from the links above.
