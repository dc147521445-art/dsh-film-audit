/**
 * tests/measure.test.mjs — 纯函数单测（不调用 ffmpeg / 不读真实视频）。
 * 跑法：node --test tests/  或  node tests/measure.test.mjs
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import {
  parseRate,
  parseVolumeDetect,
  normalizeProbe,
  clampSceneThreshold,
  parseSceneTimes,
  meanLumaFramesFromRaw,
  buildCurve,
  analyzeBrightness,
  blackBarsFromGray,
  median,
  sampleTimes,
  brightPixelRatiosFromRaw,
  analyzeSubtitleBand,
  normalizeSpec,
  judgeSpec,
  sparkline,
  formatBytes,
  missingBinaryMessage,
} from '../src/measure/index.js';
import { defineToolCompat, parametersToJsonSchema, outputSchemaToJsonSchema } from '../src/define-tool.js';
import { probeToolSpec, auditToolSpec, framesToolSpec } from '../src/tool-spec.js';
import { normalizeTimes, normalizeMaxWidth } from '../src/tools/film-frames.js';

// ---------------------------------------------------------------- 容器 / 音量解析

test('parseRate: 分数帧率 → 数字', () => {
  assert.ok(Math.abs(parseRate('1000000/41667') - 23.9998) < 0.001);
  assert.equal(parseRate('24/1'), 24);
  assert.ok(Number.isNaN(parseRate('0/0')));
  assert.ok(Number.isNaN(parseRate('24')));
  assert.ok(Number.isNaN(parseRate(undefined)));
});

test('parseVolumeDetect: 解析 mean / max dB', () => {
  const stderr = [
    '[Parsed_volumedetect_0 @ 0x1] n_samples: 260000',
    '[Parsed_volumedetect_0 @ 0x1] mean_volume: -16.0 dB',
    '[Parsed_volumedetect_0 @ 0x1] max_volume: -1.9 dB',
    '[Parsed_volumedetect_0 @ 0x1] histogram_0db: 0',
  ].join('\n');
  const parsed = parseVolumeDetect(stderr);
  assert.equal(parsed.meanDb, -16);
  assert.equal(parsed.maxDb, -1.9);
  assert.equal(parsed.histogram0db, 0);
  assert.deepEqual(parseVolumeDetect('nothing here'), { meanDb: null, maxDb: null, histogram0db: null });
});

test('normalizeProbe: 从 ffprobe JSON 取时长/宽高/fps/音轨/旋转', () => {
  const raw = {
    format: { duration: '8.096000', size: '290632', bit_rate: '287185', format_name: 'mov,mp4,m4a' },
    streams: [
      {
        index: 0, codec_type: 'video', codec_name: 'h264', width: 1280, height: 720, pix_fmt: 'yuv420p',
        r_frame_rate: '1000000/41667', avg_frame_rate: '1000000/41667', nb_frames: '193',
        duration: '8.041731', bit_rate: '161032', tags: { rotate: '90' },
      },
      { index: 1, codec_type: 'audio', codec_name: 'aac', sample_rate: '32000', channels: 2, duration: '8.096000', bit_rate: '119694' },
    ],
  };
  const info = normalizeProbe(raw, { path: '/x/a.mp4', volume: { meanDb: -16, maxDb: -1.9 } });
  assert.equal(info.duration, 8.096);
  assert.equal(info.width, 1280);
  assert.equal(info.height, 720);
  assert.equal(info.fps, 24);
  assert.equal(info.fpsRational, '1000000/41667');
  assert.equal(info.rotation, 90);
  assert.equal(info.video.codec, 'h264');
  assert.equal(info.video.nbFrames, 193);
  assert.equal(info.hasAudio, true);
  assert.equal(info.audio.length, 1);
  assert.equal(info.audio[0].sampleRate, 32000);
  assert.equal(info.audioDuration, 8.096);
  assert.deepEqual(info.volume, { meanDb: -16, maxDb: -1.9 });
});

test('normalizeProbe: 无音轨 / 缺 duration 时回落到流时长', () => {
  const raw = {
    format: {},
    streams: [{ codec_type: 'video', width: 640, height: 360, avg_frame_rate: '25/1', duration: '3.2' }],
  };
  const info = normalizeProbe(raw);
  assert.equal(info.duration, 3.2);
  assert.equal(info.fps, 25);
  assert.equal(info.hasAudio, false);
  assert.deepEqual(info.audio, []);
  assert.equal(info.audioDuration, null);
});

// ---------------------------------------------------------------- 切镜

test('parseSceneTimes: 只认 pts_time、去重、升序、3 位小数', () => {
  const stderr = [
    '[Parsed_showinfo_1 @ 0x1] config in time_base: 1/1000000, frame_rate: 1000000/41667',
    '[Parsed_showinfo_1 @ 0x1] n:   0 pts: 175000032 pts_time:7.291725 duration:41667',
    '[Parsed_showinfo_1 @ 0x1] n:   1 pts: 175000032 pts_time:7.291725 duration:41667',
    '[Parsed_showinfo_1 @ 0x1] n:   2 pts: 300000000 pts_time:12.5 duration:41667',
    '[Parsed_showinfo_1 @ 0x1] n:   3 pts: 100000000 pts_time:4.1667 duration:41667',
  ].join('\n');
  assert.deepEqual(parseSceneTimes(stderr), [4.167, 7.292, 12.5]);
  assert.deepEqual(parseSceneTimes(''), []);
  assert.deepEqual(parseSceneTimes(undefined), []);
});

test('clampSceneThreshold: 收敛到 [0.01, 1]，非法回落 0.3', () => {
  assert.equal(clampSceneThreshold(0.3), 0.3);
  assert.equal(clampSceneThreshold(0), 0.01);
  assert.equal(clampSceneThreshold(5), 1);
  assert.equal(clampSceneThreshold('abc'), 0.3);
  assert.equal(clampSceneThreshold(undefined), 0.3);
});

// ---------------------------------------------------------------- 亮度曲线

test('meanLumaFramesFromRaw: 每帧均值 + 丢弃不足一帧的尾巴', () => {
  const buf = Buffer.from([
    0, 0, 0, 100,       // 第 1 帧：均值 25
    255, 255, 255, 255, // 第 2 帧：均值 255
    9, 9,               // 尾巴不足 4 字节 → 丢弃
  ]);
  assert.deepEqual(meanLumaFramesFromRaw(buf, 2, 2), [25, 255]);
  assert.deepEqual(meanLumaFramesFromRaw(Buffer.alloc(0), 2, 2), []);
  assert.throws(() => meanLumaFramesFromRaw(buf, 0, 2), /width\/height/);
});

test('buildCurve: 每 0.5s 一个桶起点时间戳', () => {
  assert.deepEqual(buildCurve([10, 20, 30], 0.5), [
    { t: 0, mean: 10 },
    { t: 0.5, mean: 20 },
    { t: 1, mean: 30 },
  ]);
});

test('analyzeBrightness: 首尾纯黑 + 全黑段 + 统计量', () => {
  // t = 0, 0.5, ..., 4.5
  const means = [2, 2, 50, 50, 2, 2, 2, 50, 2, 2];
  const curve = buildCurve(means, 0.5);
  const result = analyzeBrightness(curve, { step: 0.5 });
  assert.equal(result.firstBlack, true);
  assert.equal(result.lastBlack, true);
  assert.equal(result.blackHeadSeconds, 1);
  assert.equal(result.blackTailSeconds, 1);
  assert.equal(result.min, 2);
  assert.equal(result.max, 50);
  // 7 个 2 + 3 个 50 = 164，164 / 10 = 16.4
  assert.equal(result.avg, 16.4);
  assert.equal(result.allBlack, false);
  assert.deepEqual(result.blackSegments, [
    { start: 0, end: 1, duration: 1 },
    { start: 2, end: 3.5, duration: 1.5 },
    { start: 4, end: 5, duration: 1 },
  ]);
});

test('analyzeBrightness: 黑段阈值 4 是严格小于；短黑段被 minBlackSeconds 过滤', () => {
  // 单桶亮度正好 4 不算黑；两桶 3.99 共 1.0s 算黑
  const curve = buildCurve([4, 3.99, 3.99, 50, 50, 50, 50, 50, 50, 50], 0.5);
  const result = analyzeBrightness(curve, { step: 0.5, minBlackSeconds: 1 });
  assert.equal(result.firstBlack, false);
  assert.equal(result.lastBlack, false);
  assert.deepEqual(result.blackSegments, [{ start: 0.5, end: 1.5, duration: 1 }]);

  // 只有 0.5s 的黑段 → 被过滤
  const short = analyzeBrightness(buildCurve([50, 2, 50, 50], 0.5), { step: 0.5, minBlackSeconds: 1 });
  assert.deepEqual(short.blackSegments, []);
  assert.equal(short.firstBlack, false);
});

test('analyzeBrightness: 全黑曲线与空曲线', () => {
  const allBlack = analyzeBrightness(buildCurve([0, 0, 0], 0.5), { step: 0.5 });
  assert.equal(allBlack.allBlack, true);
  assert.equal(allBlack.firstBlack, true);
  assert.equal(allBlack.lastBlack, true);
  assert.equal(allBlack.blackHeadSeconds, 1.5);
  assert.equal(allBlack.blackTailSeconds, 1.5);

  const empty = analyzeBrightness([], {});
  assert.equal(empty.min, null);
  assert.equal(empty.allBlack, false);
  assert.deepEqual(empty.blackSegments, []);
  assert.equal(empty.step, 0.5);
});

// ---------------------------------------------------------------- 黑边

test('blackBarsFromGray: 行均值 < 4 才算黑行（严格小于）', () => {
  const width = 4;
  const height = 8;
  const rows = [
    [0, 0, 0, 0],       // 黑
    [3, 3, 3, 3],       // 均值 3 < 4 → 黑
    [4, 4, 4, 4],       // 均值 4 → 不算黑（内容顶行）
    [200, 200, 200, 200],
    [200, 200, 200, 200],
    [200, 200, 200, 200],
    [0, 0, 0, 0],       // 黑
    [3.9, 3.9, 3.9, 3.9].map(Math.floor), // 3 → 黑
  ];
  const buf = Buffer.from(rows.flat());
  const bars = blackBarsFromGray(buf, width, height);
  assert.deepEqual(bars, { top: 2, bottom: 2, contentHeight: 4, allBlack: false });
});

test('blackBarsFromGray: 全黑帧 → allBlack，无黑边 → 0/0', () => {
  const allBlack = blackBarsFromGray(Buffer.alloc(4 * 6), 4, 6);
  assert.deepEqual(allBlack, { top: 6, bottom: 6, contentHeight: 0, allBlack: true });

  const full = blackBarsFromGray(Buffer.alloc(4 * 6, 120), 4, 6);
  assert.deepEqual(full, { top: 0, bottom: 0, contentHeight: 6, allBlack: false });

  assert.throws(() => blackBarsFromGray(Buffer.alloc(4), 4, 6), /数据不足/);
});

test('median / sampleTimes', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([1, 2, 3, 4]), 3);
  assert.equal(median([]), null);
  assert.equal(median([5, 'x', NaN, 1]), 3);
  assert.deepEqual(sampleTimes(10, 5), [1, 3, 5, 7, 9]);
  assert.deepEqual(sampleTimes(0.1, 3), [0.017, 0.05, 0.05]);
  assert.deepEqual(sampleTimes(0, 5), [0]);
});

// ---------------------------------------------------------------- 字幕带

test('brightPixelRatiosFromRaw: 高亮像素（> 200 严格大于）占比', () => {
  const buf = Buffer.from([
    255, 0, 0, 0,     // 帧 1：1/4 = 0.25
    255, 255, 255, 255, // 帧 2：1
    200, 201, 200, 201, // 帧 3：200 不算，201 算 → 2/4 = 0.5
  ]);
  assert.deepEqual(brightPixelRatiosFromRaw(buf, 2, 2), [0.25, 1, 0.5]);
  assert.throws(() => brightPixelRatiosFromRaw(buf, 0, 2), /frameWidth\/frameHeight/);
});

test('analyzeSubtitleBand: 连续桶合并、小间隔合并、短段过滤', () => {
  const step = 0.5;
  const ratios = [
    0, 0.002, 0.002, 0, 0, 0.003, 0, 0, 0, 0, 0.002, 0.002,
  ];
  const result = analyzeSubtitleBand(ratios, { step });
  // 1..2 桶（0.5s–1.5s）与 5 桶（2.5s–3.0s）间隔 1.0s ≤ gapMerge → 合并为 0.5–3.0s
  assert.deepEqual(result.intervals, [
    { start: 0.5, end: 3, duration: 2.5 },
    { start: 5, end: 6, duration: 1 },
  ]);
  assert.equal(result.maxRatio, 0.003);
  assert.equal(result.ratioThreshold, 0.001);
});

test('analyzeSubtitleBand: 少于最短时长被丢弃；空序列', () => {
  const drop = analyzeSubtitleBand([0, 0.002, 0, 0, 0], { step: 0.5, minDurationSeconds: 1 });
  assert.deepEqual(drop.intervals, []);

  const empty = analyzeSubtitleBand([], {});
  assert.deepEqual(empty.intervals, []);
  assert.equal(empty.maxRatio, null);
});

// ---------------------------------------------------------------- spec 归一化

test('normalizeSpec: undefined / 空 → null；JSON 字符串可解析', () => {
  assert.deepEqual(normalizeSpec(undefined), { spec: null, notes: [] });
  assert.deepEqual(normalizeSpec('   '), { spec: null, notes: [] });
  const parsed = normalizeSpec('{"duration": 8.1, "width": 1280}');
  assert.deepEqual(parsed.spec, { duration: 8.1, width: 1280 });
  assert.deepEqual(parsed.notes, []);
  assert.throws(() => normalizeSpec('{bad json'), /不是合法 JSON/);
  assert.throws(() => normalizeSpec([1, 2]), /JSON 对象/);
});

test('normalizeSpec: letterbox 支持 [上,下] / [上,中,下] / 对象', () => {
  assert.deepEqual(normalizeSpec({ letterbox: [10, 20] }).spec.letterbox, { top: 10, bottom: 20 });
  assert.deepEqual(normalizeSpec({ letterbox: [10, 600, 20] }).spec.letterbox, { top: 10, contentHeight: 600, bottom: 20 });
  assert.deepEqual(normalizeSpec({ letterbox: { top: 10, bottom: 20 } }).spec.letterbox, { top: 10, bottom: 20 });
  const bad = normalizeSpec({ letterbox: [1] });
  assert.equal(bad.spec.letterbox, undefined);
  assert.match(bad.notes.join(' '), /letterbox/);
});

test('normalizeSpec: 非法字段忽略并写 notes，未知字段提示', () => {
  const { spec, notes } = normalizeSpec({ foo: 1, cuts: -1, width: 'abc', silent: 'yes', height: 720 });
  assert.deepEqual(spec, { height: 720 });
  assert.ok(notes.some((n) => n.includes('未知字段 foo')));
  assert.ok(notes.some((n) => n.includes('cuts')));
  assert.ok(notes.some((n) => n.includes('width')));
  assert.ok(notes.some((n) => n.includes('silent')));
});

// ---------------------------------------------------------------- spec 判定

const baseMeasure = {
  duration: 8.05,
  width: 1280,
  height: 720,
  fps: 23.9998,
  hasAudio: true,
  audio: [{ codec: 'aac', sampleRate: 32000, channels: 2 }],
  cuts: { threshold: 0.3, times: [], count: 0 },
  letterbox: { top: 0, bottom: 0, contentHeight: 720 },
};

test('judgeSpec: 全部满足 → PASS（6 项检查）', () => {
  const spec = {
    duration: 8.1,
    duration_tol: 0.2,
    width: 1280,
    height: 720,
    fps: 24,
    cuts: 0,
    silent: false,
    letterbox: [0, 0],
  };
  const result = judgeSpec(baseMeasure, spec);
  assert.equal(result.verdict, 'PASS');
  assert.equal(result.checks.length, 6);
  assert.ok(result.checks.every((c) => c.status === 'PASS'));
  assert.deepEqual(result.checks.map((c) => c.key), ['duration', 'resolution', 'fps', 'cuts', 'silent', 'letterbox']);
  assert.match(result.conclusion, /审片通过/);
});

test('judgeSpec: 容差边界 — 时长超容差 ≤0.5s 记 WARN', () => {
  const warn = judgeSpec({ ...baseMeasure, duration: 8.4 }, { duration: 8.0, duration_tol: 0.2 });
  assert.equal(warn.verdict, 'WARN');
  assert.equal(warn.checks.find((c) => c.key === 'duration').status, 'WARN');

  const passEdge = judgeSpec({ ...baseMeasure, duration: 8.2 }, { duration: 8.0, duration_tol: 0.2 });
  assert.equal(passEdge.verdict, 'PASS');

  const fail = judgeSpec({ ...baseMeasure, duration: 9.0 }, { duration: 8.0, duration_tol: 0.2 });
  assert.equal(fail.verdict, 'FAIL');
  assert.equal(fail.checks.find((c) => c.key === 'duration').status, 'FAIL');
});

test('judgeSpec: 切镜 — 期望 0 实测 1 → FAIL（不是一镜到底）', () => {
  const measure = { ...baseMeasure, cuts: { threshold: 0.3, times: [7.292], count: 1 } };
  const result = judgeSpec(measure, { cuts: 0 });
  assert.equal(result.verdict, 'FAIL');
  const cutCheck = result.checks.find((c) => c.key === 'cuts');
  assert.equal(cutCheck.status, 'FAIL');
  assert.match(cutCheck.detail, /7\.292s/);
  assert.match(result.conclusion, /审片不通过/);

  // 期望 1 实测 2 → WARN（差 1 刀）
  const warn = judgeSpec({ ...baseMeasure, cuts: { threshold: 0.3, times: [1, 2], count: 2 } }, { cuts: 1 });
  assert.equal(warn.verdict, 'WARN');
  assert.equal(warn.checks.find((c) => c.key === 'cuts').status, 'WARN');

  // 期望 1 实测 3 → FAIL
  const fail = judgeSpec({ ...baseMeasure, cuts: { threshold: 0.3, times: [1, 2, 3], count: 3 } }, { cuts: 1 });
  assert.equal(fail.verdict, 'FAIL');
});

test('judgeSpec: 分辨率 / 帧率不符 → FAIL；fps 小幅偏差 → WARN', () => {
  const res = judgeSpec({ ...baseMeasure, width: 720, height: 1280 }, { width: 1920, height: 1080 });
  assert.equal(res.verdict, 'FAIL');
  const resCheck = res.checks.find((c) => c.key === 'resolution');
  assert.equal(resCheck.status, 'FAIL');
  assert.match(resCheck.detail, /宽 720 ≠ 1920/);
  assert.match(resCheck.detail, /高 1280 ≠ 1080/);

  const fpsWarn = judgeSpec({ ...baseMeasure, fps: 24.3 }, { fps: 24 });
  assert.equal(fpsWarn.verdict, 'WARN');
  assert.equal(fpsWarn.checks.find((c) => c.key === 'fps').status, 'WARN');

  const fpsFail = judgeSpec({ ...baseMeasure, fps: 30 }, { fps: 24 });
  assert.equal(fpsFail.verdict, 'FAIL');
  assert.equal(fpsFail.checks.find((c) => c.key === 'fps').status, 'FAIL');

  // 23.976 vs 24：差 0.024 ≤ 0.05 → PASS
  const ntsc = judgeSpec({ ...baseMeasure, fps: 23.976 }, { fps: 24 });
  assert.equal(ntsc.verdict, 'PASS');
});

test('judgeSpec: silent true 但视频有音轨 → WARN（照需求单「有则警告」）', () => {
  const warn = judgeSpec(baseMeasure, { silent: true });
  assert.equal(warn.verdict, 'WARN');
  const check = warn.checks.find((c) => c.key === 'silent');
  assert.equal(check.status, 'WARN');
  assert.match(check.actual, /有音轨/);

  const silentMeasure = { ...baseMeasure, hasAudio: false, audio: [] };
  assert.equal(judgeSpec(silentMeasure, { silent: true }).verdict, 'PASS');
  assert.equal(judgeSpec(silentMeasure, { silent: false }).verdict, 'WARN');
});

test('judgeSpec: letterbox 2 值 / 3 值 / 容差 ±2px', () => {
  const measure = { ...baseMeasure, letterbox: { top: 324, bottom: 316, contentHeight: 80 } };
  assert.equal(judgeSpec(measure, { letterbox: [324, 316] }).verdict, 'PASS');
  assert.equal(judgeSpec(measure, { letterbox: [324, 80, 316] }).verdict, 'PASS');
  assert.equal(judgeSpec(measure, { letterbox: [326, 314] }).verdict, 'PASS'); // 差 2px 在容差内
  const fail = judgeSpec(measure, { letterbox: [0, 0] });
  assert.equal(fail.verdict, 'FAIL');
  assert.equal(fail.checks.find((c) => c.key === 'letterbox').status, 'FAIL');
});

test('judgeSpec: 无 spec 或空 spec → INFO（只测量不判定）', () => {
  const none = judgeSpec(baseMeasure, null);
  assert.equal(none.verdict, 'INFO');
  assert.deepEqual(none.checks, []);
  const empty = judgeSpec(baseMeasure, {});
  assert.equal(empty.verdict, 'INFO');
  assert.match(empty.conclusion, /不做判定/);
});

test('judgeSpec: 多 FAIL 时结论列出全部 FAIL 项', () => {
  const measure = { ...baseMeasure, width: 1920, height: 1080, cuts: { threshold: 0.3, times: [7.292], count: 1 } };
  const result = judgeSpec(measure, { width: 1280, height: 720, cuts: 0 });
  assert.equal(result.verdict, 'FAIL');
  assert.equal(result.checks.filter((c) => c.status === 'FAIL').length, 2);
  assert.match(result.conclusion, /2 项 FAIL/);
  assert.match(result.conclusion, /分辨率/);
  assert.match(result.conclusion, /切镜/);
});

// ---------------------------------------------------------------- 工具契约

const toolSpecs = [
  ['film_probe', probeToolSpec],
  ['film_audit', auditToolSpec],
  ['film_frames', framesToolSpec],
];

/** 递归检查：所有 object 节点必须显式 additionalProperties: boolean。 */
function assertObjectNodesDeclareAdditionalProperties(schema, path = 'schema') {
  if (!schema || typeof schema !== 'object') return;
  if (schema.type === 'object') {
    assert.equal(typeof schema.additionalProperties, 'boolean', `${path}.additionalProperties 必须显式声明`);
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      assertObjectNodesDeclareAdditionalProperties(child, `${path}.${key}`);
    }
  }
  if (schema.type === 'array' && schema.items) {
    assertObjectNodesDeclareAdditionalProperties(schema.items, `${path}.items`);
  }
}

test('defineToolCompat: 三个工具都能编译，parameters / output.schema 合规', () => {
  for (const [expectedName, makeSpec] of toolSpecs) {
    const spec = makeSpec();
    assert.equal(spec.name, expectedName);
    const tool = defineToolCompat({ ...spec, execute: async () => ({ text: 'ok' }) });
    assert.equal(tool.name, expectedName);
    assert.equal(tool.parameters.type, 'object');
    assert.ok(tool.parameters.required.includes('input'));
    assertObjectNodesDeclareAdditionalProperties(tool.output.schema);
    assert.equal(tool.output.schema.type, 'object');
    assert.equal(tool.output.schema.additionalProperties, false);
    assert.equal(typeof tool.output.render, 'function');
    const rendered = tool.output.render({}, { text: 'hello' });
    assert.deepEqual(rendered, [{ type: 'text', text: 'hello' }]);
  }
});

test('tool-spec: film_audit 的 spec 参数是 author-only json（不产生 type 约束）', () => {
  const compiled = parametersToJsonSchema(auditToolSpec().parameters);
  assert.equal(compiled.properties.input.type, 'string');
  assert.equal(compiled.properties.spec.type, undefined);
  assert.match(compiled.properties.spec.description, /duration_tol/);
  assert.equal(compiled.properties.sceneThreshold.type, 'number');
  assert.deepEqual(compiled.required, ['input']);
});

test('tool-spec: film_frames 的 times 是 number 数组；输出 files 字段齐全', () => {
  const tool = defineToolCompat({ ...framesToolSpec(), execute: async () => ({ text: 'x' }) });
  assert.equal(tool.parameters.properties.times.type, 'array');
  assert.equal(tool.parameters.properties.times.items.type, 'number');
  const files = tool.output.schema.properties.files;
  assert.equal(files.type, 'array');
  assert.deepEqual(files.items.required, ['time', 'path', 'width', 'height']);
  assert.equal(files.items.additionalProperties, false);
});

test('defineToolCompat: author spec 违规会抛（additionalProperties / 不支持的 type）', () => {
  assert.throws(
    () => outputSchemaToJsonSchema({ type: 'object', properties: {} }),
    /additionalProperties/,
  );
  assert.throws(() => outputSchemaToJsonSchema({ type: 'date' }), /type 必须是/);
  assert.throws(
    () => parametersToJsonSchema({ x: { type: 'string', required: false } }),
    /只能是 true/,
  );
});

test('film_frames 参数校验：times / maxWidth', () => {
  assert.deepEqual(normalizeTimes([0, 1.5, 3]), [0, 1.5, 3]);
  assert.throws(() => normalizeTimes([]), /非空数组/);
  assert.throws(() => normalizeTimes('1,2'), /非空数组/);
  assert.throws(() => normalizeTimes([1, -1]), /times\[1\]/);
  assert.throws(() => normalizeTimes(Array.from({ length: 25 }, (_, i) => i)), /最多 24 个/);
  assert.equal(normalizeMaxWidth(undefined), 1280);
  assert.equal(normalizeMaxWidth(640), 640);
  assert.throws(() => normalizeMaxWidth(10), /maxWidth/);
});

test('小工具：sparkline / formatBytes / missingBinaryMessage', () => {
  assert.equal(sparkline([{ mean: 0 }, { mean: 255 }]), '▁█');
  assert.equal(sparkline([]), '');
  assert.equal(formatBytes(512), '512 B');
  assert.equal(formatBytes(290632), '284 KB');
  assert.match(missingBinaryMessage('ffmpeg'), /apt install ffmpeg/);
});

// ---------------------------------------------------------------- 与宿主真实 dsh-tools 的契约（环境里有就测，没有跳过）

const HOST_TOOLS_CANDIDATES = [
  process.env.DSH_TOOLS_PATH,
  '/usr/lib/node_modules/@deepseek-ai/dsh/node_modules/@deepseek-ai/dsh-tools/lib/index.js',
].filter(Boolean);
const hostToolsPath = HOST_TOOLS_CANDIDATES.find((p) => existsSync(p));

test('宿主真实 defineTool 能编译三个工具 spec 并通过参数/输出校验', { skip: !hostToolsPath }, async () => {
  const mod = await import(pathToFileURL(hostToolsPath).href);
  assert.equal(typeof mod.defineTool, 'function');

  for (const [expectedName, makeSpec] of toolSpecs) {
    const tool = mod.defineTool({ ...makeSpec(), execute: async () => ({ text: 'x', files: [] }) });
    assert.equal(tool.name, expectedName);
    assert.equal(tool.parameters.type, 'object');
  }

  const audit = mod.defineTool({ ...auditToolSpec(), execute: async () => ({}) });
  assert.deepEqual(
    mod.validateJsonSchemaValue(audit.parameters, { input: 'a.mp4', spec: { duration: 8.1, letterbox: [0, 0] }, sceneThreshold: 0.2 }, ''),
    [],
  );
  assert.ok(mod.validateJsonSchemaValue(audit.parameters, {}, '').length > 0);

  const auditOut = { text: '# report', report: { verdict: 'PASS', checks: [], nested: { any: [1, 2] } } };
  assert.deepEqual(mod.validateJsonSchemaValue(audit.output.schema, auditOut, ''), []);

  const frames = mod.defineTool({ ...framesToolSpec(), execute: async () => ({}) });
  const framesOut = { text: 'ok', files: [{ time: 1, path: '/tmp/a.png', width: 1280, height: 720 }] };
  assert.deepEqual(mod.validateJsonSchemaValue(frames.output.schema, framesOut, ''), []);
});
