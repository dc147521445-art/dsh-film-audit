/**
 * tool-spec.js — 三个工具的 author spec（不含 execute）。
 *
 * 只使用宿主支持的 author spec 子集：
 *   string / number / integer / boolean / null / array(items) / object(properties, additionalProperties) / json
 * 不支持 minimum / maximum / pattern / minItems 等注解式约束 —— 取值范围写在 description 里，
 * 由 handler 自己兜底校验（见 src/tools/*.js）。
 *
 * 参数名与 handler 读取严格一一对应：宿主按 schema 过滤参数，schema 没声明的会被静默丢掉。
 */

export const PROBE_TOOL_NAME = 'film_probe';
export const AUDIT_TOOL_NAME = 'film_audit';
export const FRAMES_TOOL_NAME = 'film_frames';

const DESC_SPEC = [
  'Optional expectations as a JSON object (all fields optional):',
  '{ duration: number (seconds), duration_tol: number (default 0.2), width: integer, height: integer,',
  'fps: number, cuts: integer (expected cut count; 0 = must be one take),',
  'silent: boolean (true = must have NO audio),',
  'letterbox: [top, bottom] or [top, contentHeight, bottom] in px }.',
  'Each present field yields a PASS/WARN/FAIL check.',
].join(' ');

const DESC_SCENE_THRESHOLD = 'Scene-cut threshold for ffmpeg `select=gt(scene,T)` (0.01-1, default 0.3). Lower catches soft cuts.';

export function probeToolSpec() {
  return {
    name: PROBE_TOOL_NAME,
    description: [
      'Read a local video\'s container metadata with ffprobe WITHOUT decoding frames:',
      'duration, width x height, fps, codec, pix_fmt, bitrate, frame count, rotation, audio track(s),',
      'plus audio loudness (volumedetect mean + peak dB). Cheap first look before film_audit.',
      'Requires ffmpeg / ffprobe on PATH. No image tokens.',
    ].join(' '),
    parameters: {
      input: {
        type: 'string',
        required: true,
        description: 'Local video file path (not a URL). Required.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true, description: 'Human-readable probe summary.' },
          info: { type: 'json', required: true, description: 'Structured probe result (duration, width, height, fps, audio, volume, ...).' },
        },
      },
      render(args, value) {
        return [{ type: 'text', text: value.text }];
      },
    },
    timeoutMs: 90_000,
    isConcurrencySafe() {
      return true;
    },
  };
}

export function auditToolSpec() {
  return {
    name: AUDIT_TOOL_NAME,
    description: [
      '审片官 — audit a local video for delivery and return a markdown report (text) + structured JSON (report).',
      'Measures with ffprobe/ffmpeg: duration, resolution, fps, codec, audio track + loudness;',
      'scene cuts (ffmpeg scene > threshold, default 0.3); letterbox black bars (rows with mean luma < 4, median of 5 frames);',
      'a 0.5s brightness curve (pure-black head/tail/all-black segments, threshold 4);',
      'rough subtitle-band intervals (bright pixels > 200 in the bottom third, 2 fps);',
      'audio presence (warns when spec.silent is true).',
      'Pass `spec` (JSON object) to get one PASS/WARN/FAIL line per check + a one-sentence verdict.',
      'Subtitle TEXT is not read here — call film_frames, then look at the frames with read_image for typos.',
    ].join(' '),
    parameters: {
      input: {
        type: 'string',
        required: true,
        description: 'Local video file path (not a URL). Required.',
      },
      spec: {
        type: 'json',
        description: DESC_SPEC,
      },
      sceneThreshold: {
        type: 'number',
        description: DESC_SCENE_THRESHOLD,
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true, description: 'Markdown audit report (verdict, checks table, measurements).' },
          report: { type: 'json', required: true, description: 'Structured audit result: probe, cuts, brightness, letterbox, subtitles, checks, verdict.' },
        },
      },
      render(args, value) {
        return [{ type: 'text', text: value.text }];
      },
    },
    timeoutMs: 300_000,
    isConcurrencySafe() {
      return true;
    },
  };
}

export function framesToolSpec() {
  return {
    name: FRAMES_TOOL_NAME,
    description: [
      'Extract frames from a local video at the given timestamps (seconds) into a temp directory and return their file paths,',
      'so the model can open them with read_image to check visuals, typos in burned-in text/subtitles, or scene content.',
      'Returns a text list + structured files[] ({ time, path, width, height }). Does NOT attach images itself.',
    ].join(' '),
    parameters: {
      input: {
        type: 'string',
        required: true,
        description: 'Local video file path (not a URL). Required.',
      },
      times: {
        type: 'array',
        required: true,
        description: 'Timestamps in seconds, e.g. [0.5, 4, 7.3]. 1-24 entries; each within the video duration.',
        items: { type: 'number' },
      },
      maxWidth: {
        type: 'integer',
        description: 'Downscale frames wider than this many pixels (64-4096, default 1280). Never upscales.',
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          text: { type: 'string', required: true, description: 'Human-readable list of extracted frame paths.' },
          files: {
            type: 'array',
            required: true,
            description: 'Extracted frames in the same order as `times`.',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                time: { type: 'number', required: true, description: 'Timestamp in seconds.' },
                path: { type: 'string', required: true, description: 'Absolute path of the PNG frame.' },
                width: { type: 'integer', required: true, description: 'Frame width in px.' },
                height: { type: 'integer', required: true, description: 'Frame height in px.' },
              },
            },
          },
        },
      },
      render(args, value) {
        return [{ type: 'text', text: value.text }];
      },
    },
    timeoutMs: 180_000,
    isConcurrencySafe() {
      return true;
    },
  };
}
