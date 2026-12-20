/**
 * measure/subtitle-band.js — 字幕带粗检。
 *
 * 做法：裁出画面下 1/3，按 2 fps 取帧缩到 160 宽，统计「高亮像素」（灰度 > 200）
 * 占比；占比 ≥ 阈值就算这一桶「有字幕」，相邻桶合并成区间。
 *
 * 这是**粗检**：只回答「这一秒下 1/3 有没有一大片亮字」，不认字、不认位置微调；
 * 字幕具体写了什么 / 有没有错别字，要 film_frames 抽帧后用模型看图。
 */

import { runFfmpeg } from './run.js';

export const DEFAULT_SUBTITLE_STEP = 0.5;
export const DEFAULT_SUBTITLE_WIDTH = 160;
export const DEFAULT_BRIGHT_THRESHOLD = 200;
export const DEFAULT_RATIO_THRESHOLD = 0.001;
export const DEFAULT_GAP_MERGE_SECONDS = 1.0;
export const DEFAULT_MIN_DURATION_SECONDS = 0.5;

function round(value, digits = 4) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/**
 * rawvideo 灰度帧序列 → 每帧高亮像素占比（0..1）。
 * @param {Buffer|Uint8Array} buffer
 * @param {number} frameWidth
 * @param {number} frameHeight
 * @param {{brightThreshold?: number}} [options]
 * @returns {number[]}
 */
export function brightPixelRatiosFromRaw(buffer, frameWidth, frameHeight, options = {}) {
  if (!Number.isInteger(frameWidth) || frameWidth <= 0 || !Number.isInteger(frameHeight) || frameHeight <= 0) {
    throw new Error('brightPixelRatiosFromRaw: frameWidth/frameHeight 必须是正整数');
  }
  const brightThreshold = Number.isFinite(options.brightThreshold) ? options.brightThreshold : DEFAULT_BRIGHT_THRESHOLD;
  const frameSize = frameWidth * frameHeight;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const ratios = [];
  for (let offset = 0; offset + frameSize <= buf.length; offset += frameSize) {
    let bright = 0;
    for (let i = offset; i < offset + frameSize; i++) {
      if (buf[i] > brightThreshold) bright++;
    }
    ratios.push(bright / frameSize);
  }
  return ratios;
}

/**
 * 占比序列 → 字幕出现区间（纯函数）。
 * @param {number[]} ratios
 * @param {{step?: number, ratioThreshold?: number, gapMergeSeconds?: number, minDurationSeconds?: number}} [options]
 * @returns {{step: number, ratioThreshold: number, intervals: {start:number,end:number,duration:number}[], maxRatio: number|null}}
 */
export function analyzeSubtitleBand(ratios, options = {}) {
  const step = Number.isFinite(options.step) && options.step > 0 ? options.step : DEFAULT_SUBTITLE_STEP;
  const ratioThreshold = Number.isFinite(options.ratioThreshold) ? options.ratioThreshold : DEFAULT_RATIO_THRESHOLD;
  const gapMergeSeconds = Number.isFinite(options.gapMergeSeconds) ? options.gapMergeSeconds : DEFAULT_GAP_MERGE_SECONDS;
  const minDurationSeconds = Number.isFinite(options.minDurationSeconds) ? options.minDurationSeconds : DEFAULT_MIN_DURATION_SECONDS;
  const list = Array.isArray(ratios) ? ratios : [];

  const present = list.map((r) => Number.isFinite(r) && r >= ratioThreshold);

  // 1) 连续「有字幕」桶 → runs（end 为开区间下标）
  const runs = [];
  let start = -1;
  for (let i = 0; i <= present.length; i++) {
    const on = i < present.length && present[i];
    if (on && start < 0) start = i;
    if (!on && start >= 0) {
      runs.push({ start, end: i });
      start = -1;
    }
  }

  // 2) 间隔 ≤ gapMergeSeconds 的相邻段合并
  const merged = [];
  for (const run of runs) {
    const last = merged[merged.length - 1];
    if (last && (run.start - last.end) * step <= gapMergeSeconds + 1e-9) {
      last.end = run.end;
    } else {
      merged.push({ ...run });
    }
  }

  // 3) 过滤太短段，输出秒
  const intervals = merged
    .map((run) => ({
      start: round(run.start * step, 3),
      end: round(run.end * step, 3),
      duration: round((run.end - run.start) * step, 3),
    }))
    .filter((item) => item.duration >= minDurationSeconds - 1e-9);

  let maxRatio = null;
  for (const r of list) {
    if (Number.isFinite(r) && (maxRatio === null || r > maxRatio)) maxRatio = r;
  }

  return {
    step,
    ratioThreshold,
    intervals,
    maxRatio: maxRatio === null ? null : round(maxRatio, 5),
  };
}

/**
 * 字幕带粗检（下 1/3 区域高亮像素按 0.5s 统计）。
 * @param {string} filePath
 * @param {{width: number, height: number, fps?: number, cropFraction?: number, sampleWidth?: number, brightThreshold?: number, ratioThreshold?: number, timeoutMs?: number}} options
 * @returns {Promise<object>}
 */
export async function subtitleBand(filePath, options = {}) {
  const srcWidth = options.width;
  const srcHeight = options.height;
  if (!Number.isInteger(srcWidth) || srcWidth <= 0 || !Number.isInteger(srcHeight) || srcHeight <= 0) {
    throw new Error('subtitleBand: 需要正整数 width/height');
  }
  const fps = Number.isFinite(options.fps) && options.fps > 0 ? options.fps : 1 / DEFAULT_SUBTITLE_STEP;
  const cropFraction = Number.isFinite(options.cropFraction) && options.cropFraction > 0 && options.cropFraction <= 1
    ? options.cropFraction
    : 1 / 3;
  const sampleWidth = Number.isInteger(options.sampleWidth) && options.sampleWidth > 0
    ? options.sampleWidth
    : DEFAULT_SUBTITLE_WIDTH;

  // 裁切高度取偶数（yuv420p 友好），缩放输出高度也显式算好，方便 JS 切帧
  const cropHeight = Math.max(2, Math.floor((srcHeight * cropFraction) / 2) * 2);
  const scaledHeight = Math.max(2, Math.round((cropHeight * sampleWidth) / srcWidth / 2) * 2);
  const filter = `fps=${fps},crop=iw:${cropHeight}:0:${srcHeight - cropHeight},scale=${sampleWidth}:${scaledHeight}`;

  const result = await runFfmpeg(
    ['-hide_banner', '-v', 'error', '-i', filePath, '-an', '-sn', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'gray', '-'],
    { binary: true, timeoutMs: options.timeoutMs ?? 180_000 },
  );
  const ratios = brightPixelRatiosFromRaw(result.stdout, sampleWidth, scaledHeight, {
    brightThreshold: options.brightThreshold ?? DEFAULT_BRIGHT_THRESHOLD,
  });
  const step = 1 / fps;
  const analysis = analyzeSubtitleBand(ratios, {
    step,
    ratioThreshold: options.ratioThreshold,
  });
  return {
    ...analysis,
    cropRegion: { y: srcHeight - cropHeight, height: cropHeight, fraction: cropFraction },
    sampleWidth,
    frameCount: ratios.length,
    ratios: ratios.map((r) => round(r, 5)),
  };
}
