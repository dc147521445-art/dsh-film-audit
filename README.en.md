# dsh-film-audit

[![npm version](https://img.shields.io/npm/v/dsh-film-audit.svg)](https://www.npmjs.com/package/dsh-film-audit)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![dsh plugin](https://img.shields.io/badge/dsh-plugin-1f6feb)](https://dshopen.org/)

**Film QC for DeepSeek Harness — measure AI-generated videos with ffprobe/ffmpeg and get a PASS/WARN/FAIL review report.**

## Why

AI-generated videos often miss delivery specs in ways your eyes skip: 0.4 s too long, one extra cut
in a "one-take" shot, 720p instead of 1080p, an audio track when silence was requested, black head/tail
frames. `dsh-film-audit` measures what can be measured — zero npm dependencies, local files only.

## What it measures

| Check | Method |
|---|---|
| duration / resolution / fps / codec / bitrate / frames | `ffprobe` container header |
| audio tracks + loudness (mean / peak dB) | `ffprobe` + `volumedetect` |
| scene cuts (count + timestamps) | `ffmpeg select=gt(scene, 0.3)` (configurable) |
| letterbox bars (top / bottom px) | rows with mean luma < 4, median over 5 frames |
| brightness curve every 0.5 s | mean gray per frame; pure-black head/tail/segments |
| subtitle band intervals (rough) | bright pixels (> 200) in the bottom third, 2 fps |
| visual content / typos in burned-in text | `film_frames` + model `read_image` |

## Install

Requires `ffmpeg` and `ffprobe` on PATH, Node ≥ 20.

```bash
dsh plugin --profile web add dsh-film-audit
```

## Tools

- **`film_probe`** `{ "input": "/path/video.mp4" }` — container metadata + audio loudness, no frame decoding.
  Returns `text` + `info`.
- **`film_audit`** `{ "input": "...", "spec": { ... }, "sceneThreshold": 0.3 }` — full audit.
  Returns Markdown `text` + structured `report` (`probe`, `cuts`, `brightness`, `letterbox`,
  `subtitles`, `checks[]`, `verdict`, `conclusion`).
  `spec` fields (all optional): `duration`, `duration_tol` (default 0.2), `width`, `height`, `fps`,
  `cuts` (expected count; 0 = one take), `silent` (true = must have no audio),
  `letterbox` (`[top, bottom]` or `[top, contentHeight, bottom]` px).
  Verdict: `PASS` / `WARN` / `FAIL` / `INFO` (no spec → measure only).
- **`film_frames`** `{ "input": "...", "times": [0.5, 4.0], "maxWidth": 1280 }` — extract PNG frames to a
  temp dir and return `files[]` (`time`, `path`, `width`, `height`) for `read_image`.

## Limitations

- No OCR: subtitle band is a rough bright-pixel check; read actual text via `film_frames` + `read_image`.
- Soft transitions / in-shot drift are not cuts (ffmpeg scene score often < 0.1); lower `sceneThreshold` to catch more, with more false positives.
- A black title card with centered white text looks like huge letterbox bars (row-mean rule); the report also gives content height — verify with frames.
- Subtitle band only scans the bottom third; subtitles placed elsewhere may be missed.
- Local files only; `film_audit` fully decodes video/audio once — fine for short clips.

## Test

```bash
npm test
```

## License

MIT © 2026 dsh-film-audit contributors
