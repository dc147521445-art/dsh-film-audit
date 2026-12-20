# Changelog

All notable changes to `dsh-film-audit` are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
this project adheres to [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-20

First public release (MVP, host-side tools only, zero npm dependencies).

### Added

- DSH plugin entry (`src/index.js`): `name = 'dsh-film-audit'`, `inject = ['tools']`,
  `apply(ctx)` registers three tools; `defineTool` is loaded from
  `@deepseek-ai/dsh-tools` with a built-in schema-compat fallback (never throws at load).
- `film_probe` — container metadata via `ffprobe` (duration, width/height, fps, codec,
  pix_fmt, bitrate, frame count, audio tracks, rotation) plus `volumedetect` mean/peak dB.
- `film_audit` — the main tool: duration/resolution/fps checks, scene-cut detection
  (`ffmpeg scene > 0.3`, configurable), letterbox black bars (row mean < 4),
  0.5 s brightness curve with pure-black head/tail/segment detection, rough subtitle-band
  intervals (bright pixels in the bottom third), audio presence/loudness; optional `spec`
  gives per-check PASS/WARN/FAIL verdicts. Returns a Markdown report + structured JSON.
- `film_frames` — extract frames at given timestamps into a temp directory and return
  their paths for `read_image`.
- Pure measurement modules under `src/measure/` (parse scene times, brightness curve,
  letterbox, subtitle band, spec judging, report rendering) — unit-tested with `node --test`.
- Tests: pure-function unit tests + real pipeline runs on sample videos (`G01` / `G02`).
- Docs: `README.md` (zh), `README.en.md`, `docs/发布清单.md` (npm publish + dshopen issue).
