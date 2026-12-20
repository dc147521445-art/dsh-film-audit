/**
 * index.js — DSH 插件入口（只做注册）。三个工具：
 *
 *   film_probe   只读容器头 + 音量（免费、最快）
 *   film_audit   主工具：测量 + 可选 spec → PASS/WARN/FAIL + Markdown 报告 + JSON
 *   film_frames  按时间点抽帧到临时目录，返回路径给模型 read_image 看画面
 *
 * 契约要点（对照 @deepseek-ai/dsh-tools）：
 *  - export const name = 'dsh-film-audit'
 *  - export const inject = ['tools']（不声明 attachments —— 本插件不提交图片附件）
 *  - export async function apply(ctx)，返回 disposer（把 ctx.tools.register() 的返回值串起来）
 *  - apply 永不把异常抛给宿主：最坏情况是插件不工作，不是应用起不来
 *  - defineTool 动态 import '@deepseek-ai/dsh-tools'，解析不到时走内置兜底（define-tool.js）
 */

import { filmAuditTools } from './tools/register.js';
import { defineToolCompat } from './define-tool.js';

export const name = 'dsh-film-audit';
export const inject = ['tools'];

/**
 * 解析宿主的 defineTool：宿主包 → DSH_TOOLS_PATH → 内置兜底。
 * @returns {Promise<{defineTool: Function, source: 'host'|'env'|'compat'}>}
 */
async function loadDefineTool() {
  try {
    const mod = await import('@deepseek-ai/dsh-tools');
    if (mod?.defineTool) return { defineTool: mod.defineTool, source: 'host' };
  } catch { /* 宿主包不可解析：落到下一跳 */ }

  const override = process.env.DSH_TOOLS_PATH;
  if (override) {
    try {
      const { pathToFileURL } = await import('node:url');
      const mod = await import(pathToFileURL(override).href);
      if (mod?.defineTool) return { defineTool: mod.defineTool, source: 'env' };
    } catch { /* 路径不对：落到兜底 */ }
  }
  return { defineTool: defineToolCompat, source: 'compat' };
}

/** 宿主启动会等 apply；卡超过这个时间就放弃注册，保应用不卡启动屏。 */
const APPLY_TIMEOUT_MS = 15_000;

export async function apply(ctx) {
  try {
    return await withTimeout(registerAll(ctx), APPLY_TIMEOUT_MS, 'registerAll');
  } catch (error) {
    try {
      ctx?.logger?.error?.(`[dsh-film-audit] failed to load: ${error?.stack ?? error}`);
    } catch { /* 连日志都写不了就算了 */ }
    if (process.env.DSH_FILM_DEBUG) throw error;
    return () => {};
  }
}

async function registerAll(ctx) {
  const { defineTool, source } = await loadDefineTool();
  if (source === 'compat') {
    try {
      ctx?.logger?.warn?.('[dsh-film-audit] @deepseek-ai/dsh-tools 无法解析，使用内置 schema 兜底（不做运行时参数校验）。');
    } catch { /* ignore */ }
  }
  const tools = filmAuditTools(defineTool);

  const disposers = [];
  for (const tool of tools) {
    disposers.push(ctx.tools.register(tool));
  }
  return () => {
    for (const dispose of disposers.reverse()) dispose?.();
  };
}

/** Promise 超时包装（超时抛错，调用方吞掉并交回空 disposer）。 */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
