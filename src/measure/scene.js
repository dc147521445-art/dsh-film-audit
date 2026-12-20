/**
 * measure/scene.js — 切镜检测（ffmpeg `select='gt(scene,T)',showinfo`）。
 *
 * `scene` 是 ffmpeg 自己算的帧间画面变化分数（0..1）。官方惯例阈值 0.3：
 * 硬切一般 0.3~0.8；AI 生成的「同一镜头内漂移/渐变转场」往往不到 0.1，不会报切镜。
 */

import { runFfmpeg } from './run.js';

export const DEFAULT_SCENE_THRESHOLD = 0.3;
export const MIN_SCENE_THRESHOLD = 0.01;

/**
 * 把用户传的阈值收敛到 [0.01, 1]；非法值回落到默认 0.3。
 * @param {unknown} value
 * @returns {number}
 */
export function clampSceneThreshold(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SCENE_THRESHOLD;
  return Math.min(1, Math.max(MIN_SCENE_THRESHOLD, n));
}

/**
 * 从 showinfo 的输出里解析被选中帧的时间点（秒）。
 * 只认 `pts_time:<秒>`；去重、升序、保留 3 位小数。
 * @param {string} text - ffmpeg 的 stderr
 * @returns {number[]}
 */
export function parseSceneTimes(text) {
  const raw = [];
  const re = /pts_time:(-?[0-9]+(?:\.[0-9]+)?)/g;
  let match;
  const source = String(text ?? '');
  while ((match = re.exec(source)) !== null) {
    const t = Number(match[1]);
    if (Number.isFinite(t) && t >= 0) raw.push(Math.round(t * 1000) / 1000);
  }
  raw.sort((a, b) => a - b);
  const unique = [];
  for (const t of raw) {
    if (unique.length === 0 || t - unique[unique.length - 1] >= 0.001) unique.push(t);
  }
  return unique;
}

/**
 * 跑 ffmpeg 找切镜，返回时间点列表。
 * @param {string} filePath
 * @param {{threshold?: number, timeoutMs?: number}} [options]
 * @returns {Promise<{threshold: number, times: number[], count: number}>}
 */
export async function detectCuts(filePath, options = {}) {
  const threshold = clampSceneThreshold(options.threshold ?? DEFAULT_SCENE_THRESHOLD);
  const filter = `select='gt(scene,${threshold})',showinfo`;
  const result = await runFfmpeg(
    ['-hide_banner', '-nostats', '-v', 'info', '-i', filePath, '-an', '-sn', '-vf', filter, '-f', 'null', '-'],
    { timeoutMs: options.timeoutMs ?? 180_000 },
  );
  const times = parseSceneTimes(result.stderr);
  return { threshold, times, count: times.length };
}
