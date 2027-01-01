# DrumStem

Put a drum-less version of a song under your drum video. Drop in an MP4/MOV and the song (MP3, AAC, FLAC), set the levels, and export an MP4. Everything runs in your browser; your files are never uploaded.

**[Open DrumStem](https://dev-gu.github.io/DrumStem/)** in desktop Chrome, Edge or Firefox.

**To keep a copy:** download `DrumStem.html` and open it in desktop Chrome, Edge or Firefox. The first run needs internet to fetch the media engine (ffmpeg, 32 MB) and the AI runtime (15 to 29 MB).

## How it works

1. **Extract.** ffmpeg.wasm decodes the video's sound on the file's own clock, so clips whose sound starts late or has gaps stay in step with the picture.
2. **Separate.** Two MDX-Net models split the drums from the song, on the graphics card (WebGPU) or on the processor as a fallback. "Basic" is the older method without AI.
3. **Align.** The hits in the video are compared with the song's drums at every possible position, plus the rest of the music when the video contains it. The best position is then refined to a few milliseconds and corrected for clock drift.
4. **Export.** The picture is copied untouched. The new soundtrack goes through a limiter only where it would clip.

If a song repeats a section exactly and the video only contains drums, several positions fit equally well. The page then shows the other matches as buttons.

## Code

| Path | What it is |
|---|---|
| `index.html` | The built web page, which loads `models/` when needed. Do not edit by hand. |
| `DrumStem.html` | The same page as one file with the models inside. Do not edit by hand. |
| `src/index.html`, `style.css`, `app.js` | Page, state, preview and export |
| `src/dsp-worker.js` | Alignment, drum removal strength, basic separation |
| `src/neural-worker.js` | Runs the AI models |
| `src/ffmpeg-worker.js`, `fft.js`, `mix.js` | Media engine wrapper, FFT, resampler and limiter |
| `models/`, `vendor/` | Model weights (stored as 16-bit) and ONNX Runtime Web 1.31.1 |

```
node build.js      # writes DrumStem.html and index.html
node test/run.js   # quick checks for the signal code
```

Neither needs any packages installed.

## Credits

- Drum models: `kuielab_a_drums` and `kuielab_b_drums` from [KUIELab-MDX-Net](https://github.com/kuielab/mdx-net) (code under MIT, see `models/LICENSE-mdx-net`), as distributed for Ultimate Vocal Remover. The authors do not state a separate licence for the weights, and no licence is granted here. Check with them before reusing or selling anything that includes them.
- [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) (MIT) and [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm).
