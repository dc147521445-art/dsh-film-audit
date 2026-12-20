/**
 * tools/film-frames.js — `film_frames` 的 execute：按时间点抽帧到临时目录，返回路径。
 *
 * 只返回路径，不提交附件（本插件 inject 只有 tools，不碰 attachments）。
 * 模型拿到路径后用 read_image 自己看画面 / 查错别字。
 */

import path from 'node:path';
import os from 'node:os';
import { mkdtemp, rm, stat } from 'node:fs/promises';

import { assertReadableFile, runFfmpeg, runFfprobe } from '../measure/run.js';
import { probeContainer } from '../measure/probe.js';
import { formatFramesText } from '../measure/report.js';

const DEFAULT_MAX_WIDTH = 1280;
const MIN_MAX_WIDTH = 64;
const MAX_MAX_WIDTH = 4096;
const MAX_TIMES = 24;

/** 文件名里只留安全字符。 */
function sanitizeName(value) {
  const cleaned = String(value ?? '').replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '');
  return cleaned.slice(0, 60) || 'frame';
}

/**
 * 校验 times 参数并归一化成数字数组。
 * @param {unknown} rawTimes
 * @returns {number[]}
 */
export function normalizeTimes(rawTimes) {
  if (!Array.isArray(rawTimes) || rawTimes.length === 0) {
    throw new Error('times 必须是非空数组，例如 [0.5, 4, 7.3]（单位：秒）');
  }
  if (rawTimes.length > MAX_TIMES) {
    throw new Error(`times 最多 ${MAX_TIMES} 个，收到 ${rawTimes.length} 个`);
  }
  return rawTimes.map((value, index) => {
    const n = Number(value);
    if (typeof value === 'boolean' || !Number.isFinite(n) || n < 0) {
      throw new Error(`times[${index}] 必须是非负数字（秒），收到 ${JSON.stringify(value)}`);
    }
    return n;
  });
}

/**
 * 校验 maxWidth。
 * @param {unknown} raw
 * @returns {number}
 */
export function normalizeMaxWidth(raw) {
  if (raw === undefined || raw === null) return DEFAULT_MAX_WIDTH;
  const n = Number(raw);
  if (typeof raw === 'boolean' || !Number.isFinite(n) || n < MIN_MAX_WIDTH) {
    throw new Error(`maxWidth 必须是 ≥ ${MIN_MAX_WIDTH} 的数字，收到 ${JSON.stringify(raw)}`);
  }
  return Math.min(MAX_MAX_WIDTH, Math.round(n));
}

export async function execute(args) {
  const filePath = await assertReadableFile(args?.input);
  const times = normalizeTimes(args?.times);
  const maxWidth = normalizeMaxWidth(args?.maxWidth);

  const meta = await probeContainer(filePath);
  const duration = meta.duration;
  if (Number.isFinite(duration)) {
    for (const [index, t] of times.entries()) {
      if (t > duration + 0.05) {
        throw new Error(`times[${index}]=${t}s 超出视频时长 ${duration.toFixed(2)}s`);
      }
    }
  }

  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-film-audit-'));
  const base = sanitizeName(path.basename(filePath, path.extname(filePath)));
  const files = [];
  try {
    for (const [index, t] of times.entries()) {
      const stamp = Math.max(0, t).toFixed(3).replace('.', '_');
      const outPath = path.join(dir, `${base}_${String(index + 1).padStart(2, '0')}_${stamp}s.png`);
      const vf = `scale='min(${maxWidth},iw)':-2`;
      await runFfmpeg(
        ['-hide_banner', '-v', 'error', '-ss', String(t), '-i', filePath, '-frames:v', '1', '-an', '-sn', '-vf', vf, '-y', outPath],
        { timeoutMs: 60_000 },
      );
      const dim = await runFfprobe(
        ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', outPath],
        { timeoutMs: 15_000 },
      );
      const [w, h] = String(dim.stdout).trim().split(',').map(Number);
      const info = await stat(outPath);
      if (!info.isFile() || info.size === 0) {
        throw new Error(`抽帧失败（文件为空）：${outPath}`);
      }
      files.push({
        time: t,
        path: outPath,
        width: Number.isInteger(w) ? w : 0,
        height: Number.isInteger(h) ? h : 0,
      });
    }
  } catch (error) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  return { text: formatFramesText({ files, dir }), files };
}
