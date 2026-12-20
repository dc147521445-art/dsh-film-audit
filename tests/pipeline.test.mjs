/**
 * tests/pipeline.test.mjs — 真跑 ffprobe/ffmpeg 的集成测试。
 *
 * 需要本机 PATH 上有 ffmpeg / ffprobe；样例视频不在当前机器时相关用例自动跳过。
 * 样例：
 *   G01：2 段黑色底字卡（8.096s, 1280×720, 24fps, 有音轨）
 *   G02（2026-12-20 最新）：11.104s, 1280×720, 24fps, 有音轨；重渲染后没有硬切（scene 最高 0.058）
 *   G02（2026-12-18 原版）：同一时长，7.291725s 处有一刀硬切（scene 0.566）
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import path from 'node:path';

import { runAudit } from '../src/measure/audit.js';
import { probeVideo } from '../src/measure/probe.js';
import { detectCuts } from '../src/measure/scene.js';
import { execute as probeExecute } from '../src/tools/film-probe.js';
import { execute as framesExecute } from '../src/tools/film-frames.js';
import * as plugin from '../src/index.js';

const G01 = '/root/主控SWE/上传/2026-12-18-G01视频/G01_主主生成.mp4';
const G02_LATEST = '/root/主控SWE/上传/2026-12-20-G02视频/G02_最新.mp4';
const G02_ORIGINAL = '/root/主控SWE/上传/2026-12-18-G02视频/G02_主主生成.mp4';

const hasG01 = existsSync(G01);
const hasG02Latest = existsSync(G02_LATEST);
const hasG02Original = existsSync(G02_ORIGINAL);

function closeTo(actual, expected, tol, label) {
  assert.ok(
    Math.abs(actual - expected) <= tol,
    `${label}: 实测 ${actual}，期望 ${expected} ± ${tol}`,
  );
}

// ---------------------------------------------------------------- G01

test('G01 film_audit：时长≈8.1s、1280×720、24fps、有音轨、PASS', { skip: !hasG01 }, async () => {
  const spec = { duration: 8.1, duration_tol: 0.2, width: 1280, height: 720, fps: 24, cuts: 0, silent: false };
  const { text, report } = await runAudit({ input: G01, spec });

  // 时长（以 ffprobe format.duration 为准：8.096s）
  closeTo(report.probe.duration, 8.1, 0.05, 'G01 时长');
  assert.equal(report.probe.width, 1280);
  assert.equal(report.probe.height, 720);
  closeTo(report.probe.fps, 24, 0.05, 'G01 fps');
  assert.equal(report.probe.hasAudio, true);
  assert.equal(report.probe.audio.length, 1);
  assert.equal(report.probe.audio[0].codec, 'aac');
  assert.equal(report.probe.audio[0].channels, 2);
  closeTo(report.probe.volume.meanDb, -16.0, 1.0, 'G01 平均音量');
  closeTo(report.probe.volume.maxDb, -1.9, 1.0, 'G01 峰值音量');

  // 判定
  assert.equal(report.verdict, 'PASS');
  // 5 个检查项：时长 / 分辨率 / 帧率 / 切镜 / 音轨（spec 没给 letterbox，不产生第 6 项）
  assert.equal(report.checks.length, 5);
  assert.ok(report.checks.every((c) => c.status === 'PASS'), JSON.stringify(report.checks));
  assert.match(text, /审片报告/);
  assert.match(text, /\*\*PASS\*\*/);

  // 切镜 / 亮度 / 字幕带
  assert.equal(report.cuts.count, 0);
  assert.deepEqual(report.cuts.times, []);
  assert.equal(report.brightness.points.length, 16);
  assert.equal(report.brightness.firstBlack, false);
  assert.equal(report.brightness.lastBlack, false);
  assert.equal(report.brightness.allBlack, false);
  assert.ok(report.brightness.min >= 4, `G01 最低亮度 ${report.brightness.min}`);
  assert.ok(report.brightness.max < 20, `G01 最高亮度 ${report.brightness.max}`);

  // 黑边：G01 是「黑底 + 居中白字」，按行均值 < 4 会数出很大的上下黑边（规则固有边界，报告里有说明）
  const lb = report.letterbox;
  assert.equal(lb.top + lb.contentHeight + lb.bottom, 720);
  assert.ok(lb.top > 250 && lb.top < 400, `G01 上黑边 ${lb.top}`);
  assert.ok(lb.bottom > 250 && lb.bottom < 400, `G01 下黑边 ${lb.bottom}`);
  assert.ok(lb.contentHeight > 0 && lb.contentHeight < 200, `G01 内容高 ${lb.contentHeight}`);

  // 字幕带：G01 的白字在画面中间，不在下 1/3 → 检测不到
  assert.deepEqual(report.subtitles.intervals, []);
  assert.equal(report.subtitles.maxRatio, 0);

  // 报告可 JSON 往返
  assert.deepEqual(JSON.parse(JSON.stringify(report)), report);
});

// ---------------------------------------------------------------- G02（2026-12-20 最新）

test('G02 最新 film_audit：时长≈11.1s、1280×720、有音轨、无硬切（重渲染后一镜到底）', { skip: !hasG02Latest }, async () => {
  const spec = { duration: 11.1, duration_tol: 0.2, width: 1280, height: 720, fps: 24, cuts: 0 };
  const { report } = await runAudit({ input: G02_LATEST, spec });

  closeTo(report.probe.duration, 11.1, 0.05, 'G02 最新 时长');
  assert.equal(report.probe.width, 1280);
  assert.equal(report.probe.height, 720);
  closeTo(report.probe.fps, 24, 0.05, 'G02 最新 fps');
  assert.equal(report.probe.hasAudio, true);
  assert.equal(report.probe.audio[0].codec, 'aac');
  assert.ok(report.probe.volume && Number.isFinite(report.probe.volume.meanDb));
  assert.ok(report.probe.volume.meanDb < 0);

  // 实测：scene>0.3 无切镜（最高 scene 0.058 @7.875s），与 spec.cuts=0 一致
  assert.equal(report.cuts.count, 0);
  assert.deepEqual(report.cuts.times, []);
  assert.equal(report.verdict, 'PASS');

  // 无黑边、无全黑、字幕带粗检有检出
  assert.equal(report.letterbox.top, 0);
  assert.equal(report.letterbox.bottom, 0);
  assert.equal(report.letterbox.contentHeight, 720);
  assert.equal(report.brightness.min > 4, true);
  assert.equal(report.brightness.blackSegments.length, 0);
  assert.ok(report.subtitles.intervals.length >= 1);
  assert.ok(report.subtitles.maxRatio > 0.001);
});

// ---------------------------------------------------------------- G02（2026-12-18 原版：7.29s 有一刀）

test('G02 原版 film_audit：切镜 ≥1 @7.29s、时长≈11.1、按 cuts:0 判 FAIL', { skip: !hasG02Original }, async () => {
  const { text, report } = await runAudit({ input: G02_ORIGINAL, spec: { duration: 11.1, width: 1280, height: 720, fps: 24, cuts: 0 } });

  closeTo(report.probe.duration, 11.1, 0.05, 'G02 原版 时长');
  assert.equal(report.probe.width, 1280);
  assert.equal(report.probe.height, 720);
  assert.equal(report.probe.hasAudio, true);

  // 切镜：7.291725s（scene 0.566 > 0.3）
  assert.ok(report.cuts.count >= 1, `G02 原版切镜数 ${report.cuts.count}`);
  const firstCut = report.cuts.times[0];
  assert.ok(firstCut >= 7.2 && firstCut <= 7.4, `G02 原版首刀 ${firstCut}s 应在 7.2–7.4s`);
  closeTo(firstCut, 7.292, 0.02, 'G02 原版首刀时间');

  // spec.cuts=0 但实测 1 刀 → FAIL
  assert.equal(report.verdict, 'FAIL');
  const cutCheck = report.checks.find((c) => c.key === 'cuts');
  assert.equal(cutCheck.status, 'FAIL');
  assert.match(cutCheck.detail, /7\.292s/);
  assert.match(report.conclusion, /审片不通过/);
  assert.match(text, /❌/);
});

// ---------------------------------------------------------------- 切镜阈值可调

test('G02 原版 detectCuts：默认 0.3 命中 7.29s；阈值 1.0 不可能命中', { skip: !hasG02Original }, async () => {
  const normal = await detectCuts(G02_ORIGINAL);
  assert.equal(normal.threshold, 0.3);
  assert.equal(normal.count, 1);
  assert.equal(normal.times[0], 7.292);

  const strict = await detectCuts(G02_ORIGINAL, { threshold: 1 });
  assert.equal(strict.threshold, 1);
  assert.equal(strict.count, 0);
});

// ---------------------------------------------------------------- film_probe

test('film_probe：只读容器头 + 音量（G01）', { skip: !hasG01 }, async () => {
  const { text, info } = await probeExecute({ input: G01 });
  closeTo(info.duration, 8.1, 0.05, 'probe 时长');
  assert.equal(info.width, 1280);
  assert.equal(info.height, 720);
  assert.equal(info.video.codec, 'h264');
  assert.equal(info.video.pixFmt, 'yuv420p');
  assert.equal(info.video.nbFrames, 193);
  assert.equal(info.hasAudio, true);
  closeTo(info.volume.meanDb, -16.0, 1.0, 'probe 平均音量');
  assert.match(text, /审片官 · film_probe/);
  assert.match(text, /1280×720/);
  assert.match(text, /音轨: 有 1 条/);
});

// ---------------------------------------------------------------- film_frames

test('film_frames：按时间点抽帧到临时目录，返回存在的 PNG 路径', { skip: !hasG01 }, async () => {
  const times = [0.5, 4.0];
  const { text, files } = await framesExecute({ input: G01, times, maxWidth: 640 });
  assert.equal(files.length, 2);
  const dir = path.dirname(files[0].path);
  try {
    for (const [i, file] of files.entries()) {
      assert.equal(file.time, times[i]);
      const info = await stat(file.path);
      assert.ok(info.isFile() && info.size > 0, `帧文件不存在或为空：${file.path}`);
      assert.ok(file.path.startsWith(dir));
      assert.equal(file.width, 640);
      assert.equal(file.height, 360); // 1280×720 等比例缩到 640×360
      const head = await readFile(file.path, { encoding: null });
      assert.deepEqual([...head.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], 'PNG 魔数不对');
    }
    assert.match(text, /已抽取 2 帧/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('film_frames：time 超出时长 / times 空 → 人话报错', { skip: !hasG01 }, async () => {
  await assert.rejects(() => framesExecute({ input: G01, times: [999] }), /超出视频时长/);
  await assert.rejects(() => framesExecute({ input: G01, times: [] }), /非空数组/);
  await assert.rejects(() => framesExecute({ input: '/nonexistent/x.mp4', times: [1] }), /文件不存在/);
});

// ---------------------------------------------------------------- 插件注册契约

test('apply(ctx)：注册 film_probe / film_audit / film_frames，并返回可用 disposer', async () => {
  assert.equal(plugin.name, 'dsh-film-audit');
  assert.deepEqual(plugin.inject, ['tools']);

  const registered = [];
  const disposed = [];
  const logs = [];
  const ctx = {
    tools: {
      register(tool) {
        registered.push(tool);
        return () => disposed.push(tool.name);
      },
    },
    logger: { warn: (m) => logs.push(m), error: (m) => logs.push(m), info: () => {} },
  };
  const dispose = await plugin.apply(ctx);
  assert.deepEqual(registered.map((t) => t.name), ['film_probe', 'film_audit', 'film_frames']);
  for (const tool of registered) {
    assert.equal(typeof tool.execute, 'function');
    assert.equal(tool.parameters.type, 'object');
    assert.ok(Array.isArray(tool.parameters.required) && tool.parameters.required.includes('input'));
  }
  assert.equal(typeof dispose, 'function');
  dispose();
  assert.deepEqual(disposed, ['film_frames', 'film_audit', 'film_probe']);
});

test('apply(ctx)：注册抛错时吞掉并返回空 disposer（插件坏不能拖垮宿主）', async () => {
  const ctx = {
    tools: { register() { throw new Error('boom'); } },
    logger: { error: () => {}, warn: () => {} },
  };
  const dispose = await plugin.apply(ctx);
  assert.equal(typeof dispose, 'function');
  assert.doesNotThrow(() => dispose());
});

// ---------------------------------------------------------------- 无音轨文件 + silent spec

test('probeVideo：无音轨文件 hasAudio=false、volume=null；spec.silent 判定', { skip: !hasG01 }, async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const os = await import('node:os');
  const { runFfmpeg } = await import('../src/measure/run.js');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-film-audit-silent-'));
  const silentFile = path.join(dir, 'g01-silent.mp4');
  try {
    // 流拷贝去掉音轨（不重编码，几十毫秒）
    await runFfmpeg(['-hide_banner', '-v', 'error', '-i', G01, '-an', '-c:v', 'copy', '-y', silentFile]);
    const info = await probeVideo(silentFile);
    assert.equal(info.hasAudio, false);
    assert.equal(info.volume, null);
    assert.deepEqual(info.audio, []);
    // 去掉音轨后容器时长回落到视频流时长 8.041731s（原文件 8.096s 是音轨略长）
    closeTo(info.duration, 8.04, 0.05, '静音副本时长');

    const silentPass = await runAudit({ input: silentFile, spec: { silent: true } });
    assert.equal(silentPass.report.verdict, 'PASS');
    const silentWarn = await runAudit({ input: silentFile, spec: { silent: false } });
    assert.equal(silentWarn.report.verdict, 'WARN');
    assert.equal(silentWarn.report.checks.find((c) => c.key === 'silent').status, 'WARN');

    // 有音轨的 G01 要求 silent:true → WARN（照需求单「有则警告」）
    const warn = await runAudit({ input: G01, spec: { silent: true } });
    assert.equal(warn.report.verdict, 'WARN');
    assert.equal(warn.report.checks.find((c) => c.key === 'silent').status, 'WARN');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
