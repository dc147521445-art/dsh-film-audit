/**
 * measure/run.js — 子进程调用 ffmpeg / ffprobe 的唯一入口。
 *
 * 设计约束：
 *  - 零 npm 依赖，只用 node:child_process；
 *  - 不经过 shell（参数数组直传），文件名里带空格 / 引号 / 分号都不会变成命令注入；
 *  - ffmpeg / ffprobe 不在 PATH 上时，抛一句人话（而不是裸 ENOENT）；
 *  - 超时杀进程，二进制输出（rawvideo）走 Buffer，文本输出走 utf8 字符串。
 */

import { spawn } from 'node:child_process';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/** 单次子进程 stdout 上限：512 MB（4K 灰度帧 × 若干帧远小于此值）。 */
const MAX_STDOUT_BYTES = 512 * 1024 * 1024;
/** 单次子进程 stderr 上限：4 MB（ffmpeg 日志很多，但只保留尾部）。 */
const MAX_STDERR_BYTES = 4 * 1024 * 1024;

/**
 * 找不到可执行文件时给用户看的话。
 * @param {string} bin
 * @returns {string}
 */
export function missingBinaryMessage(bin) {
  return `${bin} 找不到：请先安装 ffmpeg（含 ffprobe）并确认它在 PATH 上。`
    + '（Debian/Ubuntu: sudo apt install ffmpeg；macOS: brew install ffmpeg；Windows: winget install ffmpeg）';
}

/**
 * 跑一个子进程并收集输出。
 * @param {string} command
 * @param {string[]} args
 * @param {{timeoutMs?: number, binary?: boolean, maxBytes?: number}} [options]
 * @returns {Promise<{code: number|null, signal: string|null, stdout: string|Buffer, stderr: string}>}
 */
export function runCommand(command, args, options = {}) {
  const {
    timeoutMs = 120_000,
    binary = false,
    maxBytes = MAX_STDOUT_BYTES,
  } = options;

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const settle = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn(value);
    };

    let child;
    try {
      child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    } catch (error) {
      reject(new Error(missingBinaryMessage(command), { cause: error }));
      return;
    }

    const outChunks = [];
    const errChunks = [];
    let outSize = 0;
    let errSize = 0;

    timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* 进程可能已经退出 */ }
      settle(reject, new Error(`${command} 超时（${timeoutMs} ms）`));
    }, timeoutMs);
    timer.unref?.();

    child.stdout.on('data', (chunk) => {
      outSize += chunk.length;
      if (outSize > maxBytes) {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        settle(reject, new Error(`${command} 输出超过上限（${maxBytes} 字节）`));
        return;
      }
      outChunks.push(chunk);
    });

    child.stderr.on('data', (chunk) => {
      // stderr 只保留最新的部分，避免超长日志吃内存
      errSize += chunk.length;
      errChunks.push(chunk);
      while (errSize > MAX_STDERR_BYTES && errChunks.length > 1) {
        const dropped = errChunks.shift();
        errSize -= dropped.length;
      }
    });

    child.on('error', (error) => {
      if (error?.code === 'ENOENT') {
        settle(reject, new Error(missingBinaryMessage(command), { cause: error }));
      } else {
        settle(reject, new Error(`${command} 启动失败：${error?.message ?? error}`, { cause: error }));
      }
    });

    child.on('close', (code, signal) => {
      const stdoutBuffer = Buffer.concat(outChunks);
      const stderr = Buffer.concat(errChunks).toString('utf8');
      settle(resolve, {
        code,
        signal: signal ?? null,
        stdout: binary ? stdoutBuffer : stdoutBuffer.toString('utf8'),
        stderr,
      });
    });
  });
}

/**
 * stderr 尾部（报错信息用）。
 * @param {string} text
 * @param {number} [maxChars]
 * @returns {string}
 */
export function stderrTail(text, maxChars = 600) {
  const clean = String(text ?? '').trim();
  if (clean.length <= maxChars) return clean;
  return `…${clean.slice(clean.length - maxChars)}`;
}

/**
 * 跑 ffprobe；非 0 退出码抛错。
 * @param {string[]} args
 * @param {{timeoutMs?: number, binary?: boolean}} [options]
 * @returns {Promise<{stdout: string|Buffer, stderr: string}>}
 */
export async function runFfprobe(args, options = {}) {
  const result = await runCommand('ffprobe', args, options);
  if (result.code !== 0) {
    throw new Error(`ffprobe 执行失败（exit ${result.code}）：${stderrTail(result.stderr)}`);
  }
  return result;
}

/**
 * 跑 ffmpeg；非 0 退出码抛错。
 * @param {string[]} args
 * @param {{timeoutMs?: number, binary?: boolean}} [options]
 * @returns {Promise<{stdout: string|Buffer, stderr: string}>}
 */
export async function runFfmpeg(args, options = {}) {
  const result = await runCommand('ffmpeg', args, options);
  if (result.code !== 0) {
    throw new Error(`ffmpeg 执行失败（exit ${result.code}）：${stderrTail(result.stderr)}`);
  }
  return result;
}

/**
 * 校验并归一化输入路径：必须是可读的本地文件，返回绝对路径。
 * @param {unknown} input
 * @returns {Promise<string>}
 */
export async function assertReadableFile(input) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) throw new Error('input 不能为空：请传入本地视频文件路径');
  if (/^https?:\/\//i.test(raw)) {
    throw new Error('film_* 工具只支持本地视频文件路径（链接请先下载，或先用 video_probe 查看）');
  }
  const absolute = path.resolve(raw);
  let info;
  try {
    info = await stat(absolute);
  } catch (error) {
    if (error?.code === 'ENOENT') throw new Error(`文件不存在：${raw}`);
    throw new Error(`无法读取文件 ${raw}：${error?.message ?? error}`);
  }
  if (!info.isFile()) throw new Error(`不是文件：${raw}`);
  if (info.size === 0) throw new Error(`文件为空（0 字节）：${raw}`);
  return absolute;
}
