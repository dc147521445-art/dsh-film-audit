/**
 * measure/index.js — 公开的纯函数 / 测量层入口（供测试与第三方复用）。
 */

export { runCommand, runFfmpeg, runFfprobe, assertReadableFile, stderrTail, missingBinaryMessage } from './run.js';
export { parseRate, parseVolumeDetect, normalizeProbe, probeContainer, probeVideo } from './probe.js';
export { DEFAULT_SCENE_THRESHOLD, clampSceneThreshold, parseSceneTimes, detectCuts } from './scene.js';
export { meanLumaFramesFromRaw, buildCurve, analyzeBrightness, brightnessCurve } from './luma.js';
export { blackBarsFromGray, median, sampleTimes, detectLetterbox } from './letterbox.js';
export { brightPixelRatiosFromRaw, analyzeSubtitleBand, subtitleBand } from './subtitle-band.js';
export { normalizeSpec, judgeSpec, DEFAULT_DURATION_TOL } from './spec.js';
export { renderAuditMarkdown, formatProbeText, formatFramesText, sparkline, formatBytes } from './report.js';
export { runAudit } from './audit.js';
