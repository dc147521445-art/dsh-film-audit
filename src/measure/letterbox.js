/**
 * measure/letterbox.js — 黑边检测（letterbox）。
 *
 * 判定规则（照需求单）：整行灰度均值 < 4（0-255）算黑行；
 * 从画面最顶 / 最底连续数黑行，得到上 / 下黑边像素数。
 * 多帧取中位数（默认 5 帧均匀采样），避免单帧异常（如闪白/片头字卡）带偏。
 *
 * 注意：黑底字卡（整屏黑 + 中间白字）也会被数成很大的「上下黑边」——
 * 这是「行均值 < 4」这一规则的固有边界，报告里会同时给出内容区高度，由人/模型结合画面判断。
 */

import { runFfmpeg } from './run.js';

export const DEFAULT_BLACK_ROW_THRESHOLD = 4;
export const DEFAULT_LETTERBOX_SAMPLES = 5;

/**
 * 单帧灰度图 → 上下黑边像素数（纯函数）。
 * @param {Buffer|Uint8Array} buffer - gray8 原始帧，长度至少 width*height
 * @param {number} width
 * @param {number} height
 * @param {{blackThreshold?: number}} [options]
 * @returns {{top: number, bottom: number, contentHeight: number, allBlack: boolean}}
 */
export function blackBarsFromGray(buffer, width, height, options = {}) {
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('blackBarsFromGray: width/height 必须是正整数');
  }
  const blackThreshold = Number.isFinite(options.blackThreshold) ? options.blackThreshold : DEFAULT_BLACK_ROW_THRESHOLD;
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? []);
  const frameSize = width * height;
  if (buf.length < frameSize) {
    throw new Error(`blackBarsFromGray: 灰度帧数据不足（需要 ${frameSize} 字节，实际 ${buf.length}）`);
  }

  const rowIsBlack = (y) => {
    let sum = 0;
    const rowStart = y * width;
    for (let x = 0; x < width; x++) sum += buf[rowStart + x];
    return sum / width < blackThreshold;
  };

  let top = 0;
  while (top < height && rowIsBlack(top)) top++;
  if (top === height) {
    // 整帧全黑：没有内容区，黑边无定义
    return { top: height, bottom: height, contentHeight: 0, allBlack: true };
  }
  let bottom = 0;
  while (bottom < height && rowIsBlack(height - 1 - bottom)) bottom++;
  const contentHeight = Math.max(0, height - top - bottom);
  return { top, bottom, contentHeight, allBlack: false };
}

/**
 * 中位数（空数组返回 null）；偶数个取中间两个的平均并取整。
 * @param {number[]} values
 * @returns {number|null}
 */
export function median(values) {
  const arr = (Array.isArray(values) ? values : [])
    .filter((v) => Number.isFinite(v))
    .slice()
    .sort((a, b) => a - b);
  if (arr.length === 0) return null;
  const mid = Math.floor(arr.length / 2);
  if (arr.length % 2 === 1) return arr[mid];
  return Math.round((arr[mid - 1] + arr[mid]) / 2);
}

/**
 * 均匀采样时间点：取每个 1/count 分段的正中，且不超过 duration-0.05。
 * @param {number} duration
 * @param {number} [count]
 * @returns {number[]}
 */
export function sampleTimes(duration, count = DEFAULT_LETTERBOX_SAMPLES) {
  if (!Number.isFinite(duration) || duration <= 0) return [0];
  const n = Number.isInteger(count) && count > 0 ? count : DEFAULT_LETTERBOX_SAMPLES;
  const times = [];
  for (let i = 0; i < n; i++) {
    const t = duration * ((i + 0.5) / n);
    times.push(Math.round(Math.min(Math.max(0, t), Math.max(0, duration - 0.05)) * 1000) / 1000);
  }
  return times;
}

/**
 * 多帧检测黑边。
 * @param {string} filePath
 * @param {{width: number, height: number, duration: number, samples?: number, blackThreshold?: number, timeoutMs?: number}} options
 * @returns {Promise<object>}
 */
export async function detectLetterbox(filePath, options = {}) {
  const { width, height } = options;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error('detectLetterbox: 需要正整数 width/height');
  }
  const count = Number.isInteger(options.samples) && options.samples > 0 ? options.samples : DEFAULT_LETTERBOX_SAMPLES;
  const blackThreshold = Number.isFinite(options.blackThreshold) ? options.blackThreshold : DEFAULT_BLACK_ROW_THRESHOLD;
  const times = sampleTimes(options.duration, count);

  const tops = [];
  const bottoms = [];
  let allBlackFrames = 0;
  for (const time of times) {
    const result = await runFfmpeg(
      [
        '-hide_banner', '-v', 'error', '-ss', String(time), '-i', filePath,
        '-frames:v', '1', '-an', '-sn', '-f', 'rawvideo', '-pix_fmt', 'gray', '-',
      ],
      { binary: true, timeoutMs: options.timeoutMs ?? 60_000 },
    );
    const bars = blackBarsFromGray(result.stdout, width, height, { blackThreshold });
    if (bars.allBlack) {
      allBlackFrames++;
      continue;
    }
    tops.push(bars.top);
    bottoms.push(bars.bottom);
  }

  if (tops.length === 0) {
    return {
      top: 0,
      bottom: 0,
      contentHeight: 0,
      height,
      samples: 0,
      sampledTimes: times,
      allBlack: true,
      allBlackFrames,
      topRange: null,
      bottomRange: null,
    };
  }

  const top = median(tops);
  const bottom = median(bottoms);
  return {
    top,
    bottom,
    contentHeight: Math.max(0, height - top - bottom),
    height,
    samples: tops.length,
    sampledTimes: times,
    allBlack: false,
    allBlackFrames,
    topRange: [Math.min(...tops), Math.max(...tops)],
    bottomRange: [Math.min(...bottoms), Math.max(...bottoms)],
  };
}
