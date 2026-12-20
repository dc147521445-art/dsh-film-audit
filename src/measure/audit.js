/**
 * measure/audit.js — film_audit 的编排：probe → 切镜 / 亮度 / 黑边 / 字幕带 → 判定 → 报告。
 */

import path from 'node:path';
import { stat } from 'node:fs/promises';

import { assertReadableFile } from './run.js';
import { probeVideo } from './probe.js';
import { detectCuts, DEFAULT_SCENE_THRESHOLD } from './scene.js';
import { brightnessCurve } from './luma.js';
import { detectLetterbox } from './letterbox.js';
import { subtitleBand } from './subtitle-band.js';
import { normalizeSpec, judgeSpec } from './spec.js';
import { renderAuditMarkdown, TOOL_VERSION } from './report.js';

/**
 * 跑一次完整审片。
 * @param {{input?: string, spec?: object|string, sceneThreshold?: number}} args
 * @returns {Promise<{text: string, report: object}>}
 */
export async function runAudit(args = {}) {
  const filePath = await assertReadableFile(args?.input);
  const { spec, notes: specNotes } = normalizeSpec(args?.spec);

  const probe = await probeVideo(filePath);
  if (!probe.width || !probe.height) {
    throw new Error('文件里没有可用的视频流（ffprobe 未找到 video stream）');
  }

  const sceneThreshold = args?.sceneThreshold ?? DEFAULT_SCENE_THRESHOLD;
  const [cuts, brightness, letterbox, subtitles] = await Promise.all([
    detectCuts(filePath, { threshold: sceneThreshold }),
    brightnessCurve(filePath),
    detectLetterbox(filePath, { width: probe.width, height: probe.height, duration: probe.duration }),
    subtitleBand(filePath, { width: probe.width, height: probe.height }),
  ]);

  const judge = judgeSpec(
    {
      duration: probe.duration,
      width: probe.width,
      height: probe.height,
      fps: probe.fps,
      hasAudio: probe.hasAudio,
      audio: probe.audio,
      cuts,
      letterbox,
    },
    spec,
  );

  const fileStat = await stat(filePath);
  const report = {
    tool: 'film_audit',
    version: TOOL_VERSION,
    generatedAt: new Date().toISOString(),
    file: { path: filePath, name: path.basename(filePath), sizeBytes: fileStat.size },
    probe,
    cuts,
    brightness,
    letterbox,
    subtitles,
    spec: spec ?? null,
    specNotes,
    verdict: judge.verdict,
    conclusion: judge.conclusion,
    checks: judge.checks,
  };

  return { text: renderAuditMarkdown(report), report };
}
