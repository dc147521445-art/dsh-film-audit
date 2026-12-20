/**
 * measure/report.js — 把结构化测量结果渲染成人看的文本 / Markdown。
 */

import path from 'node:path';

export const TOOL_VERSION = '0.1.0';

/** 字节数 → 人话（KB / MB）。 */
export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '未知';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** kbps 文本。 */
export function formatBitrate(bps) {
  const n = Number(bps);
  if (!Number.isFinite(n) || n <= 0) return '未知';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(n / 1000)} kbps`;
}

function formatSeconds(value, digits = 2) {
  const n = Number(value);
  return Number.isFinite(n) ? `${n.toFixed(digits)}s` : '未知';
}

function formatAudioLine(audio) {
  const parts = [audio.codec ?? 'unknown'];
  if (audio.sampleRate) parts.push(`${audio.sampleRate} Hz`);
  if (audio.channels) parts.push(audio.channels === 1 ? '单声道' : audio.channels === 2 ? '立体声' : `${audio.channels}ch`);
  if (Number.isFinite(audio.duration)) parts.push(formatSeconds(audio.duration));
  return parts.join(' · ');
}

function formatVolume(volume) {
  if (!volume || !Number.isFinite(volume.meanDb) && !Number.isFinite(volume.maxDb)) return null;
  const mean = Number.isFinite(volume.meanDb) ? `${volume.meanDb.toFixed(1)} dB` : '未知';
  const max = Number.isFinite(volume.maxDb) ? `${volume.maxDb.toFixed(1)} dB` : '未知';
  return `均值 ${mean} / 峰值 ${max}`;
}

/**
 * film_probe 的纯文本摘要。
 * @param {object} info - probeVideo 的返回值
 * @returns {string}
 */
export function formatProbeText(info) {
  const lines = [];
  const name = info.path ? path.basename(info.path) : '视频';
  lines.push(`审片官 · film_probe — ${name}`);
  lines.push(`文件: ${info.path ?? '未知'} (${formatBytes(info.sizeBytes)})`);
  lines.push(`时长: ${formatSeconds(info.duration)} · 帧数 ${info.video?.nbFrames ?? '未知'} · 码率 ${formatBitrate(info.bitrate)}`);
  const rotation = info.rotation ? ` · 旋转 ${info.rotation}°` : '';
  lines.push(`画面: ${info.width ?? '?'}×${info.height ?? '?'} · ${info.fps !== null && info.fps !== undefined ? info.fps.toFixed(2) : '?'} fps${info.fpsRational ? ` (${info.fpsRational})` : ''} · ${info.video?.codec ?? '?'} / ${info.video?.pixFmt ?? '?'}${rotation}`);
  if (info.hasAudio) {
    lines.push(`音轨: 有 ${info.audio.length} 条 — ${info.audio.map(formatAudioLine).join('；')}`);
    const volume = formatVolume(info.volume);
    lines.push(`音量: ${volume ?? '未测出（volumedetect 不可用）'}`);
  } else {
    lines.push('音轨: 无');
  }
  return lines.join('\n');
}

/**
 * 把亮度曲线压成一行 sparkline（0-255 → 8 档方块）。
 * @param {{mean: number}[]} points
 * @returns {string}
 */
export function sparkline(points) {
  const blocks = '▁▂▃▄▅▆▇█';
  if (!Array.isArray(points) || points.length === 0) return '';
  return points.map((p) => {
    const mean = Number(p.mean);
    if (!Number.isFinite(mean)) return '·';
    const level = Math.max(0, Math.min(blocks.length - 1, Math.floor((mean / 255) * blocks.length)));
    return blocks[level];
  }).join('');
}

function renderChecksTable(checks) {
  if (!Array.isArray(checks) || checks.length === 0) {
    return '（未提供 spec，未做判定）';
  }
  const rows = [
    '| 检查项 | 期望 | 实测 | 结果 | 说明 |',
    '|---|---|---|---|---|',
  ];
  for (const check of checks) {
    rows.push(`| ${check.label} | ${check.expected} | ${check.actual} | **${check.status}** | ${check.detail} |`);
  }
  return rows.join('\n');
}

/**
 * film_audit 的 Markdown 报告。
 * @param {object} report
 * @returns {string}
 */
export function renderAuditMarkdown(report) {
  const probe = report.probe ?? {};
  const lines = [];
  lines.push(`# 审片报告 · ${report.file?.name ?? '视频'}`);
  lines.push('');
  lines.push(`**结论**：${report.conclusion}`);
  lines.push('');
  lines.push('## 一、规格检查');
  lines.push('');
  lines.push(renderChecksTable(report.checks));
  if (Array.isArray(report.specNotes) && report.specNotes.length > 0) {
    lines.push('');
    lines.push(`> spec 备注：${report.specNotes.join('；')}`);
  }
  lines.push('');
  lines.push('## 二、容器与流');
  lines.push('');
  lines.push(`- 文件：${report.file?.path ?? '未知'} (${formatBytes(report.file?.sizeBytes)})`);
  lines.push(`- 时长：${formatSeconds(probe.duration)} · 帧数 ${probe.video?.nbFrames ?? '未知'} · 码率 ${formatBitrate(probe.bitrate)}`);
  lines.push(`- 画面：${probe.width ?? '?'}×${probe.height ?? '?'} · ${probe.fps !== null && probe.fps !== undefined ? probe.fps.toFixed(2) : '?'} fps${probe.fpsRational ? ` (${probe.fpsRational})` : ''} · ${probe.video?.codec ?? '?'} / ${probe.video?.pixFmt ?? '?'}${probe.rotation ? ` · 旋转 ${probe.rotation}°` : ''}`);
  if (probe.hasAudio) {
    lines.push(`- 音轨：有 ${probe.audio.length} 条 — ${probe.audio.map(formatAudioLine).join('；')}`);
    lines.push(`- 音量：${formatVolume(probe.volume) ?? '未测出'}`);
  } else {
    lines.push('- 音轨：无');
  }

  const cuts = report.cuts ?? { threshold: 0.3, times: [], count: 0 };
  lines.push('');
  lines.push('## 三、切镜检测');
  lines.push('');
  lines.push(`- 阈值：scene > ${cuts.threshold}`);
  if (cuts.count > 0) {
    lines.push(`- 结果：${cuts.count} 处 — ${cuts.times.map((t) => `${Number(t).toFixed(3)}s`).join('、')}`);
  } else {
    lines.push('- 结果：0 处（未检测到硬切，一镜到底或仅软转场）');
  }

  const brightness = report.brightness;
  lines.push('');
  lines.push('## 四、亮度曲线（每 0.5s 平均亮度，0-255）');
  lines.push('');
  if (brightness) {
    const blackRule = brightness.blackThreshold ?? 4;
    lines.push(`- 最低 / 平均 / 最高：${brightness.min} / ${brightness.avg} / ${brightness.max}`);
    lines.push(`- 首帧纯黑（< ${blackRule}）：${brightness.firstBlack ? '是' : '否'} · 尾帧纯黑：${brightness.lastBlack ? '是' : '否'} · 首黑 ${brightness.blackHeadSeconds}s / 尾黑 ${brightness.blackTailSeconds}s`);
    if (brightness.blackSegments.length > 0) {
      const segs = brightness.blackSegments.map((s) => `${s.start.toFixed(2)}s–${s.end.toFixed(2)}s（${s.duration}s）`).join('、');
      lines.push(`- 全黑段（≥ 0.5s）：${segs}`);
    } else {
      lines.push('- 全黑段（≥ 0.5s）：无');
    }
    lines.push(`- 曲线：\`${sparkline(brightness.points)}\``);
    const sample = brightness.points.map((p) => `${p.t.toFixed(1)}s:${Number(p.mean).toFixed(1)}`).join(' ');
    lines.push(`- 采样点：${sample}`);
  } else {
    lines.push('（未测量）');
  }

  const lb = report.letterbox;
  lines.push('');
  lines.push('## 五、黑边（行均值 < 4 记为黑行，多帧取中位数）');
  lines.push('');
  if (lb) {
    if (lb.allBlack) {
      lines.push(`- 所有采样帧均为整帧纯黑（${lb.allBlackFrames ?? 0} 帧），无法判定黑边`);
    } else {
      const range = lb.topRange && lb.bottomRange
        ? `；采样范围 上 ${lb.topRange[0]}–${lb.topRange[1]} / 下 ${lb.bottomRange[0]}–${lb.bottomRange[1]}`
        : '';
      lines.push(`- 上 ${lb.top} px · 内容高 ${lb.contentHeight} px · 下 ${lb.bottom} px（${lb.samples} 帧中位数${range}）`);
      lines.push('- 说明：黑底字卡也会被数成大量「黑边」，请结合 film_frames 抽帧判断是否为真 letterbox。');
    }
  } else {
    lines.push('（未测量）');
  }

  const subs = report.subtitles;
  lines.push('');
  lines.push('## 六、字幕带（画面下 1/3，高亮像素 > 200，粗检）');
  lines.push('');
  if (subs) {
    if (subs.intervals.length > 0) {
      lines.push(`- 检测到 ${subs.intervals.length} 段：${subs.intervals.map((i) => `${i.start.toFixed(2)}s–${i.end.toFixed(2)}s`).join('、')}`);
    } else {
      lines.push(`- 未检测到字幕带（最高亮像素占比 ${subs.maxRatio ?? 0}，阈值 ${subs.ratioThreshold}）`);
    }
    lines.push('- 备注：只统计下 1/3 亮像素占比，不认字；字幕文字/错别字请用 `film_frames` 抽帧 + 模型看图核对。');
  } else {
    lines.push('（未测量）');
  }

  lines.push('');
  lines.push('---');
  lines.push(`_由 dsh-film-audit v${TOOL_VERSION} 生成 · ${report.generatedAt ?? ''}_`);
  lines.push('');
  return lines.join('\n');
}

/**
 * film_frames 的结果文本。
 * @param {{files: {time:number, path:string, width:number, height:number}[], dir: string}} result
 * @returns {string}
 */
export function formatFramesText(result) {
  const lines = [`审片官 · film_frames：已抽取 ${result.files.length} 帧（目录 ${result.dir}）`];
  for (const file of result.files) {
    lines.push(`- ${Number(file.time).toFixed(2)}s → ${file.path} (${file.width}×${file.height})`);
  }
  lines.push('');
  lines.push('下一步：用 read_image 打开这些路径看画面 / 查错别字。');
  return lines.join('\n');
}
