/**
 * measure/probe.js — 只读容器头（ffprobe）+ 音量（ffmpeg volumedetect）。
 */

import { runCommand, runFfprobe, stderrTail } from './run.js';

/**
 * 把 ffprobe 的分数帧率（如 "1000000/41667"、"24/1"）转成数字；非法返回 NaN。
 * @param {unknown} rate
 * @returns {number}
 */
export function parseRate(rate) {
  if (typeof rate !== 'string') return NaN;
  const parts = rate.split('/');
  if (parts.length !== 2) return NaN;
  const numerator = Number(parts[0]);
  const denominator = Number(parts[1]);
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) return NaN;
  return numerator / denominator;
}

/**
 * 从 `ffmpeg -af volumedetect` 的 stderr 里解析平均 / 峰值音量（dB）。
 * @param {string} stderr
 * @returns {{meanDb: number|null, maxDb: number|null, histogram0db: number|null}}
 */
export function parseVolumeDetect(stderr) {
  const text = String(stderr ?? '');
  const mean = /mean_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB/.exec(text);
  const max = /max_volume:\s*(-?[0-9]+(?:\.[0-9]+)?)\s*dB/.exec(text);
  const hist0 = /histogram_0db:\s*([0-9]+)/.exec(text);
  return {
    meanDb: mean ? Number(mean[1]) : null,
    maxDb: max ? Number(max[1]) : null,
    histogram0db: hist0 ? Number(hist0[1]) : null,
  };
}

/**
 * 从视频流标签 / side_data 里取旋转角度（0 / 90 / 180 / 270）。
 * @param {object|null} stream
 * @returns {number}
 */
function readRotation(stream) {
  if (!stream) return 0;
  const fromTag = Number(stream.tags?.rotate);
  if (Number.isFinite(fromTag)) return ((fromTag % 360) + 360) % 360;
  const sideData = Array.isArray(stream.side_data_list) ? stream.side_data_list : [];
  for (const item of sideData) {
    const value = Number(item?.rotation);
    if (Number.isFinite(value)) return ((value % 360) + 360) % 360;
  }
  return 0;
}

/**
 * 把 ffprobe 的 JSON 规范化为本插件自己的结构（纯函数）。
 * @param {object} raw - ffprobe -print_format json 的解析结果
 * @param {{path?: string, volume?: object|null}} [extra]
 * @returns {object}
 */
export function normalizeProbe(raw, extra = {}) {
  const format = raw?.format && typeof raw.format === 'object' ? raw.format : {};
  const streams = Array.isArray(raw?.streams) ? raw.streams : [];
  const videoStream = streams.find((s) => s?.codec_type === 'video') ?? null;
  const audioStreams = streams.filter((s) => s?.codec_type === 'audio');

  const streamDurations = streams
    .map((s) => Number(s?.duration))
    .filter((n) => Number.isFinite(n) && n > 0);
  const formatDuration = Number(format.duration);
  const duration = Number.isFinite(formatDuration) && formatDuration > 0
    ? formatDuration
    : (streamDurations.length > 0 ? Math.max(...streamDurations) : null);

  const width = Number(videoStream?.width) || null;
  const height = Number(videoStream?.height) || null;
  const avgFps = parseRate(videoStream?.avg_frame_rate);
  const rFps = parseRate(videoStream?.r_frame_rate);
  const fpsValue = Number.isFinite(avgFps) && avgFps > 0 ? avgFps : (Number.isFinite(rFps) && rFps > 0 ? rFps : null);
  const fps = fpsValue === null ? null : Math.round(fpsValue * 1000) / 1000;
  const fpsRational = Number.isFinite(avgFps) && avgFps > 0
    ? String(videoStream?.avg_frame_rate ?? '')
    : (Number.isFinite(rFps) && rFps > 0 ? String(videoStream?.r_frame_rate ?? '') : null);

  const audio = audioStreams.map((s, index) => ({
    index: Number.isInteger(s?.index) ? s.index : index,
    codec: s?.codec_name ?? null,
    sampleRate: Number(s?.sample_rate) || null,
    channels: Number(s?.channels) || null,
    duration: Number(s?.duration) || null,
    bitrate: Number(s?.bit_rate) || null,
  }));
  const audioDurations = audio.map((a) => a.duration).filter((n) => Number.isFinite(n) && n > 0);

  const bitrate = Number(format.bit_rate);
  const size = Number(format.size);
  const nbFrames = Number(videoStream?.nb_frames);

  return {
    path: extra.path ?? null,
    formatName: format.format_name ?? null,
    duration,
    sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
    bitrate: Number.isFinite(bitrate) && bitrate > 0 ? bitrate : null,
    width,
    height,
    fps,
    fpsRational,
    rotation: readRotation(videoStream),
    video: videoStream ? {
      codec: videoStream.codec_name ?? null,
      pixFmt: videoStream.pix_fmt ?? null,
      profile: videoStream.profile ?? null,
      bitrate: Number(videoStream.bit_rate) > 0 ? Number(videoStream.bit_rate) : null,
      nbFrames: Number.isFinite(nbFrames) && nbFrames > 0 ? nbFrames : null,
      duration: Number(videoStream.duration) > 0 ? Number(videoStream.duration) : null,
    } : null,
    hasAudio: audio.length > 0,
    audio,
    audioDuration: audioDurations.length > 0 ? Math.max(...audioDurations) : null,
    volume: extra.volume ?? null,
  };
}

/**
 * 只跑 ffprobe：不碰音频解码，最快。
 * @param {string} filePath
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<object>}
 */
export async function probeContainer(filePath, options = {}) {
  const result = await runFfprobe(
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeoutMs: options.timeoutMs ?? 30_000 },
  );
  let raw;
  try {
    raw = JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(`ffprobe 输出无法解析为 JSON：${error?.message ?? error}`);
  }
  return normalizeProbe(raw, { path: filePath });
}

/**
 * 完整 probe：容器头 +（有音轨时）volumedetect 平均/峰值音量。
 * @param {string} filePath
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<object>}
 */
export async function probeVideo(filePath, options = {}) {
  const info = await probeContainer(filePath, options);
  if (!info.hasAudio) return info;

  // volumedetect 是 best-effort：失败不拖垮 probe，只把 volume 置 null。
  try {
    const result = await runCommand(
      'ffmpeg',
      ['-hide_banner', '-nostats', '-i', filePath, '-vn', '-sn', '-af', 'volumedetect', '-f', 'null', '-'],
      { timeoutMs: options.timeoutMs ?? 120_000 },
    );
    if (result.code === 0) {
      const parsed = parseVolumeDetect(result.stderr);
      info.volume = { meanDb: parsed.meanDb, maxDb: parsed.maxDb };
    } else {
      info.volume = null;
      info.volumeError = stderrTail(result.stderr, 200);
    }
  } catch (error) {
    info.volume = null;
    info.volumeError = String(error?.message ?? error).slice(0, 200);
  }
  return info;
}
