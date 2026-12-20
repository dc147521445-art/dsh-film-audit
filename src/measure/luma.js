/**
 * measure/luma.js — 亮度曲线：每 0.5s 一帧的整帧平均亮度（0-255）。
 *
 * 取帧方式：ffmpeg `fps=2,scale=64:36` 输出灰度 rawvideo，JS 里对每帧求均值。
 * 纯函数部分（meanLumaFramesFromRaw / buildCurve / analyzeBrightness）不碰子进程，可单测。
 */

import { runFfmpeg } from './run.js';

export const DEFAULT_LUMA_FPS = 2;
export const DEFAULT_LUMA_WIDTH = 64;
export const DEFAULT_LUMA_HEIGHT = 36;
export const DEFAULT_BLACK_THRESHOLD = 4;
export const DEFAULT_MIN_BLACK_SECONDS = 0.5;

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * 从 rawvideo（gray, 8bit）Buffer 里算出每帧平均亮度。
 * 不足一帧的尾巴会被丢弃。
 * @param {Buffer|Uint8Array} buffer
 * @param {number} width
 * @param {number} height
 * @returns {number[]}
 */
export function meanLumaFramesFromRaw(buffer, width, height) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('meanLumaFramesFromRaw: width/height 必须是正整数');
  }
  const frameSize = width * height;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const means = [];
  for (let offset = 0; offset + frameSize <= buf.length; offset += frameSize) {
    let sum = 0;
    for (let i = offset; i < offset + frameSize; i++) sum += buf[i];
    means.push(round2(sum / frameSize));
  }
  return means;
}

/**
 * 把每帧平均亮度数组变成带时间戳的曲线点（t 为桶起点，单位秒）。
 * @param {number[]} means
 * @param {number} [step]
 * @returns {{t: number, mean: number}[]}
 */
export function buildCurve(means, step = 1 / DEFAULT_LUMA_FPS) {
  return means.map((mean, i) => ({ t: Math.round(i * step * 1000) / 1000, mean }));
}

/**
 * 分析亮度曲线：首/尾是否纯黑、全黑段、最低/平均/最高。
 * @param {{t: number, mean: number}[]} curve
 * @param {{step?: number, blackThreshold?: number, minBlackSeconds?: number}} [options]
 * @returns {object}
 */
export function analyzeBrightness(curve, options = {}) {
  const points = Array.isArray(curve) ? curve : [];
  const step = Number.isFinite(options.step) && options.step > 0 ? options.step : 1 / DEFAULT_LUMA_FPS;
  const blackThreshold = Number.isFinite(options.blackThreshold) ? options.blackThreshold : DEFAULT_BLACK_THRESHOLD;
  const minBlackSeconds = Number.isFinite(options.minBlackSeconds) ? options.minBlackSeconds : DEFAULT_MIN_BLACK_SECONDS;

  if (points.length === 0) {
    return {
      step,
      blackThreshold,
      min: null,
      max: null,
      avg: null,
      firstBlack: false,
      lastBlack: false,
      blackHeadSeconds: 0,
      blackTailSeconds: 0,
      blackSegments: [],
      allBlack: false,
    };
  }

  const means = points.map((p) => Number(p.mean));
  const isBlack = means.map((m) => m < blackThreshold);

  let headCount = 0;
  while (headCount < isBlack.length && isBlack[headCount]) headCount++;
  let tailCount = 0;
  while (tailCount < isBlack.length && isBlack[isBlack.length - 1 - tailCount]) tailCount++;

  // 连续全黑段（按桶数 × step 计算时长）
  const blackSegments = [];
  let runStart = -1;
  for (let i = 0; i <= isBlack.length; i++) {
    const on = i < isBlack.length && isBlack[i];
    if (on && runStart < 0) runStart = i;
    if (!on && runStart >= 0) {
      const duration = round2((i - runStart) * step);
      if (duration >= minBlackSeconds - 1e-9) {
        blackSegments.push({
          start: round2(points[runStart].t),
          end: round2(points[runStart].t + (i - runStart) * step),
          duration,
        });
      }
      runStart = -1;
    }
  }

  const sum = means.reduce((acc, m) => acc + m, 0);
  return {
    step,
    blackThreshold,
    min: round2(Math.min(...means)),
    max: round2(Math.max(...means)),
    avg: round2(sum / means.length),
    firstBlack: isBlack[0],
    lastBlack: isBlack[isBlack.length - 1],
    blackHeadSeconds: round2(headCount * step),
    blackTailSeconds: round2(tailCount * step),
    blackSegments,
    allBlack: isBlack.every(Boolean),
  };
}

/**
 * 抽亮度曲线并分析。
 * @param {string} filePath
 * @param {{fps?: number, width?: number, height?: number, timeoutMs?: number}} [options]
 * @returns {Promise<object>}
 */
export async function brightnessCurve(filePath, options = {}) {
  const fps = Number.isFinite(options.fps) && options.fps > 0 ? options.fps : DEFAULT_LUMA_FPS;
  const width = Number.isInteger(options.width) && options.width > 0 ? options.width : DEFAULT_LUMA_WIDTH;
  const height = Number.isInteger(options.height) && options.height > 0 ? options.height : DEFAULT_LUMA_HEIGHT;
  const result = await runFfmpeg(
    [
      '-hide_banner', '-v', 'error', '-i', filePath, '-an', '-sn',
      '-vf', `fps=${fps},scale=${width}:${height}`,
      '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
    ],
    { binary: true, timeoutMs: options.timeoutMs ?? 180_000 },
  );
  const means = meanLumaFramesFromRaw(result.stdout, width, height);
  const step = 1 / fps;
  const points = buildCurve(means, step);
  const analysis = analyzeBrightness(points, { step });
  return { ...analysis, points };
}
