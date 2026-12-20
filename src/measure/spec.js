/**
 * measure/spec.js — 规格（spec）归一化与 PASS/WARN/FAIL 判定（纯函数，可单测）。
 *
 * spec 字段（全部可选）：
 *   duration / duration_tol(默认 0.2) / width / height / fps / cuts / silent / letterbox
 *
 * 判定口径（写进 README，测试照着断言）：
 *   - duration : 差 ≤ tol → PASS；超容差 ≤ 0.5s → WARN；再多 → FAIL
 *   - resolution: 宽/高任一不符 → FAIL
 *   - fps      : 差 ≤ 0.05 → PASS；≤ 0.5 → WARN；再多 → FAIL
 *   - cuts     : 实测 == 期望 → PASS；期望 0 但实测 > 0 → FAIL（不是一镜到底）；
 *                期望 > 0 且差 1 条 → WARN；其他 → FAIL
 *   - silent   : silent:true 且实测有音轨 → WARN（照需求单「有则警告」）；无音轨 → PASS
 *                silent:false 且实测无音轨 → WARN；有音轨 → PASS
 *   - letterbox: 上/下/内容高 任一项差 > 2px → FAIL；否则 PASS
 *   - 没给任何可判定字段 → verdict = 'INFO'（只出测量，不下结论）
 */

export const DEFAULT_DURATION_TOL = 0.2;
export const DURATION_WARN_MARGIN = 0.5;
export const FPS_PASS_TOL = 0.05;
export const FPS_WARN_TOL = 0.5;
export const LETTERBOX_TOL_PX = 2;

const KNOWN_FIELDS = new Set([
  'duration', 'duration_tol', 'width', 'height', 'fps', 'cuts', 'silent', 'letterbox',
]);

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function round(value, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function normalizeLetterboxSpec(value) {
  const readPx = (v) => {
    const n = Number(v);
    if (typeof v === 'boolean' || !Number.isFinite(n) || n < 0) return null;
    return Math.round(n);
  };
  if (Array.isArray(value)) {
    if (value.length === 2) {
      const top = readPx(value[0]);
      const bottom = readPx(value[1]);
      if (top === null || bottom === null) {
        return { ok: false, reason: 'letterbox 数组元素必须是非负数字（px）' };
      }
      return { ok: true, value: { top, bottom } };
    }
    if (value.length === 3) {
      // [上, 中(内容高), 下]
      const top = readPx(value[0]);
      const contentHeight = readPx(value[1]);
      const bottom = readPx(value[2]);
      if (top === null || contentHeight === null || bottom === null) {
        return { ok: false, reason: 'letterbox 数组元素必须是非负数字（px）' };
      }
      return { ok: true, value: { top, contentHeight, bottom } };
    }
    return { ok: false, reason: 'letterbox 应为 [上,下] 或 [上,中(内容高),下]（px）' };
  }
  if (isPlainObject(value)) {
    const out = {};
    for (const key of ['top', 'bottom', 'contentHeight']) {
      if (value[key] === undefined || value[key] === null) continue;
      const px = readPx(value[key]);
      if (px === null) return { ok: false, reason: `letterbox.${key} 必须是非负数字（px）` };
      out[key] = px;
    }
    if (out.top === undefined && out.bottom === undefined && out.contentHeight === undefined) {
      return { ok: false, reason: 'letterbox 对象至少要给 top / bottom / contentHeight 之一' };
    }
    return { ok: true, value: out };
  }
  return { ok: false, reason: 'letterbox 应为数组 [上,下] / [上,中,下] 或对象 {top,bottom,contentHeight}' };
}

/**
 * 归一化用户提供的 spec（对象或 JSON 字符串）。
 * 非法字段会被忽略并写入 notes，不抛错（除非整体不是对象 / JSON 解析失败）。
 * @param {unknown} raw
 * @returns {{spec: object|null, notes: string[]}}
 */
export function normalizeSpec(raw) {
  const notes = [];
  if (raw === undefined || raw === null) return { spec: null, notes };

  let input = raw;
  if (typeof raw === 'string') {
    const text = raw.trim();
    if (!text) return { spec: null, notes };
    try {
      input = JSON.parse(text);
    } catch (error) {
      throw new Error(`spec 不是合法 JSON：${error?.message ?? error}`);
    }
  }
  if (!isPlainObject(input)) {
    throw new Error('spec 必须是一个 JSON 对象（字段全部可选，如 {"duration": 8.1, "width": 1280}）');
  }

  const spec = {};
  const readNumber = (key, { min, integer = false } = {}) => {
    const value = input[key];
    if (value === undefined || value === null) return;
    const n = Number(value);
    const bad = typeof value === 'boolean' || !Number.isFinite(n)
      || (min !== undefined && n < min) || (integer && !Number.isInteger(n));
    if (bad) {
      notes.push(`${key} 应为${integer ? '整数' : '数字'}${min !== undefined ? `且 ≥ ${min}` : ''}，已忽略（收到 ${JSON.stringify(value)}）`);
      return;
    }
    spec[key] = n;
  };

  readNumber('duration', { min: 0 });
  readNumber('duration_tol', { min: 0 });
  readNumber('width', { min: 1, integer: true });
  readNumber('height', { min: 1, integer: true });
  readNumber('fps', { min: 0.1 });
  readNumber('cuts', { min: 0, integer: true });

  if (input.silent !== undefined && input.silent !== null) {
    if (typeof input.silent !== 'boolean') notes.push(`silent 应为 true/false，已忽略（收到 ${JSON.stringify(input.silent)}）`);
    else spec.silent = input.silent;
  }

  if (input.letterbox !== undefined && input.letterbox !== null) {
    const parsed = normalizeLetterboxSpec(input.letterbox);
    if (parsed.ok) spec.letterbox = parsed.value;
    else notes.push(`${parsed.reason}，已忽略`);
  }

  for (const key of Object.keys(input)) {
    if (!KNOWN_FIELDS.has(key)) notes.push(`未知字段 ${key}（已忽略）`);
  }

  return { spec, notes };
}

function makeCheck(key, label, status, expected, actual, detail) {
  return { key, label, status, expected, actual, detail };
}

function formatAudioSummary(audio) {
  if (!Array.isArray(audio) || audio.length === 0) return '无音轨';
  return audio.map((a) => {
    const parts = [a.codec ?? 'unknown'];
    if (a.sampleRate) parts.push(`${a.sampleRate} Hz`);
    if (a.channels) parts.push(`${a.channels}ch`);
    return parts.join(' ');
  }).join('；');
}

function judgeDuration(measure, spec) {
  if (spec.duration === undefined) return null;
  const tol = spec.duration_tol ?? DEFAULT_DURATION_TOL;
  const actual = Number(measure.duration);
  const diff = actual - spec.duration;
  const abs = Math.abs(diff);
  let status;
  let note;
  if (abs <= tol + 1e-9) {
    status = 'PASS';
    note = `在 ±${tol}s 容差内`;
  } else if (abs <= tol + DURATION_WARN_MARGIN + 1e-9) {
    status = 'WARN';
    note = `超出 ±${tol}s 容差 ${round(abs - tol)}s（≤ ${DURATION_WARN_MARGIN}s 记 WARN）`;
  } else {
    status = 'FAIL';
    note = `超出 ±${tol}s 容差 ${round(abs - tol)}s（> ${DURATION_WARN_MARGIN}s）`;
  }
  return makeCheck(
    'duration', '时长', status,
    `${spec.duration}s ± ${tol}s`,
    `${round(actual, 2)}s`,
    `实测 ${round(actual, 2)}s，差 ${diff >= 0 ? '+' : ''}${round(diff, 3)}s，${note}`,
  );
}

function judgeResolution(measure, spec) {
  if (spec.width === undefined && spec.height === undefined) return null;
  const expected = `${spec.width ?? '任意'}×${spec.height ?? '任意'}`;
  const actual = `${measure.width}×${measure.height}`;
  const problems = [];
  if (spec.width !== undefined && measure.width !== spec.width) problems.push(`宽 ${measure.width} ≠ ${spec.width}`);
  if (spec.height !== undefined && measure.height !== spec.height) problems.push(`高 ${measure.height} ≠ ${spec.height}`);
  return makeCheck(
    'resolution', '分辨率', problems.length > 0 ? 'FAIL' : 'PASS',
    expected, actual,
    problems.length > 0 ? problems.join('；') : '一致',
  );
}

function judgeFps(measure, spec) {
  if (spec.fps === undefined) return null;
  const actual = Number(measure.fps);
  if (!Number.isFinite(actual)) {
    return makeCheck('fps', '帧率', 'FAIL', `${spec.fps} fps`, '未知', '无法从容器读出帧率');
  }
  const diff = actual - spec.fps;
  const abs = Math.abs(diff);
  let status;
  if (abs <= FPS_PASS_TOL + 1e-9) status = 'PASS';
  else if (abs <= FPS_WARN_TOL + 1e-9) status = 'WARN';
  else status = 'FAIL';
  const reason = status === 'PASS'
    ? `差 ${round(Math.abs(diff))} fps（≤ ${FPS_PASS_TOL} 记 PASS）`
    : `差 ${round(Math.abs(diff))} fps（期望 ${spec.fps}，实测 ${round(actual, 3)}）`;
  return makeCheck('fps', '帧率', status, `${spec.fps} fps`, `${round(actual, 2)} fps`, reason);
}

function judgeCuts(measure, spec) {
  if (spec.cuts === undefined) return null;
  const cuts = measure.cuts ?? { times: [], count: 0, threshold: 0.3 };
  const actual = Number.isInteger(cuts.count) ? cuts.count : cuts.times.length;
  const expected = spec.cuts;
  let status;
  let note;
  if (actual === expected) {
    status = 'PASS';
    note = '与期望一致';
  } else if (expected === 0) {
    status = 'FAIL';
    note = `期望一镜到底，实测多出 ${actual} 刀`;
  } else if (Math.abs(actual - expected) === 1) {
    status = 'WARN';
    note = actual > expected ? '比期望多 1 刀' : '比期望少 1 刀';
  } else {
    status = 'FAIL';
    note = `与期望相差 ${actual - expected} 刀`;
  }
  const timesText = cuts.times.length > 0
    ? cuts.times.map((t) => `${Number(t).toFixed(3)}s`).join(', ')
    : '无';
  return makeCheck(
    'cuts', '切镜', status,
    `${expected} 处`,
    `${actual} 处`,
    `${note}（scene>${cuts.threshold}：${timesText}）`,
  );
}

function judgeSilent(measure, spec) {
  if (spec.silent === undefined) return null;
  const actualAudio = formatAudioSummary(measure.audio);
  if (spec.silent === true) {
    return makeCheck(
      'silent', '音轨', measure.hasAudio ? 'WARN' : 'PASS',
      '要求无音轨（silent: true）',
      measure.hasAudio ? `有音轨（${actualAudio}）` : '无音轨',
      measure.hasAudio ? 'spec 要求 silent，但视频自带音轨（按需求单记 WARN）' : '符合要求',
    );
  }
  return makeCheck(
    'silent', '音轨', measure.hasAudio ? 'PASS' : 'WARN',
    '要求有音轨（silent: false）',
    measure.hasAudio ? `有音轨（${actualAudio}）` : '无音轨',
    measure.hasAudio ? '符合要求' : 'spec 要求有音轨，但未检测到音轨',
  );
}

function judgeLetterbox(measure, spec) {
  if (!spec.letterbox) return null;
  const lb = measure.letterbox ?? { top: 0, bottom: 0, contentHeight: 0 };
  const expectedParts = [];
  const actualParts = [];
  const problems = [];
  const compare = (label, expected, actual) => {
    if (expected === undefined) return;
    expectedParts.push(`${label} ${expected}px`);
    actualParts.push(`${label} ${actual}px`);
    const diff = actual - expected;
    if (Math.abs(diff) > LETTERBOX_TOL_PX) problems.push(`${label}差 ${diff > 0 ? '+' : ''}${diff}px`);
  };
  compare('上', spec.letterbox.top, lb.top);
  compare('中', spec.letterbox.contentHeight, lb.contentHeight);
  compare('下', spec.letterbox.bottom, lb.bottom);
  const ok = problems.length === 0;
  return makeCheck(
    'letterbox', '黑边', ok ? 'PASS' : 'FAIL',
    expectedParts.join(' / ') || '任意',
    `上 ${lb.top} / 中 ${lb.contentHeight} / 下 ${lb.bottom} px`,
    ok ? `各项差 ≤ ${LETTERBOX_TOL_PX}px` : `${problems.join('；')}（容差 ±${LETTERBOX_TOL_PX}px）`,
  );
}

/**
 * 逐条判定 + 总结论（纯函数）。
 * `spec` 既可以是 normalizeSpec() 的返回值，也可以是原始 spec 对象（这里会再过一遍 normalizeSpec，
 * 所以 `letterbox: [上,下]` 这种原始写法也能直接用）。
 * @param {object} measure - { duration, width, height, fps, hasAudio, audio, cuts, letterbox }
 * @param {object|null} spec
 * @returns {{verdict: 'PASS'|'WARN'|'FAIL'|'INFO', checks: object[], conclusion: string}}
 */
export function judgeSpec(measure, spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    return { verdict: 'INFO', checks: [], conclusion: '未提供 spec：只输出测量结果，不做判定。' };
  }
  const { spec: normalized } = normalizeSpec(spec);
  const checks = [
    judgeDuration(measure, normalized),
    judgeResolution(measure, normalized),
    judgeFps(measure, normalized),
    judgeCuts(measure, normalized),
    judgeSilent(measure, normalized),
    judgeLetterbox(measure, normalized),
  ].filter(Boolean);

  if (checks.length === 0) {
    return { verdict: 'INFO', checks, conclusion: 'spec 为空：只输出测量结果，不做判定。' };
  }

  const fails = checks.filter((c) => c.status === 'FAIL');
  const warns = checks.filter((c) => c.status === 'WARN');
  if (fails.length > 0) {
    const warnText = warns.length > 0 ? `，另有 ${warns.length} 项 WARN（${warns.map((c) => c.label).join('、')}）` : '';
    return {
      verdict: 'FAIL',
      checks,
      conclusion: `❌ 审片不通过：${fails.length} 项 FAIL（${fails.map((c) => c.label).join('、')}）${warnText}。`,
    };
  }
  if (warns.length > 0) {
    return {
      verdict: 'WARN',
      checks,
      conclusion: `⚠️ 审片有警告：${warns.length} 项 WARN（${warns.map((c) => c.label).join('、')}），无 FAIL。`,
    };
  }
  return {
    verdict: 'PASS',
    checks,
    conclusion: `✅ 审片通过：${checks.length} 项检查全部 PASS。`,
  };
}
