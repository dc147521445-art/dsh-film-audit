# dsh-film-audit · 审片官

<p align="center"><img src="./assets/logo.png" width="120" alt="审片官 logo"></p>

[![npm version](https://img.shields.io/npm/v/dsh-film-audit.svg)](https://www.npmjs.com/package/dsh-film-audit)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![node >= 20](https://img.shields.io/badge/node-%3E%3D20-brightgreen.svg)](https://nodejs.org/)
[![dsh plugin](https://img.shields.io/badge/dsh-plugin-1f6feb)](https://dshopen.org/zh/)

**把 AI（即梦 / 可灵等）生成的视频丢进 DSH，用 ffprobe / ffmpeg 量出毛病，出一张「审片报告」。**

## 为什么

AI 生成的视频常常「看着差不多，交付差点意思」：时长多 0.4 秒、说好一镜到底却多了一刀、
分辨率悄悄变成 720p、要求静音却自带音轨、片头片尾一片黑。
肉眼逐条核对很累，`dsh-film-audit` 把这些**能量化的东西**一次量完，逐条给 PASS / WARN / FAIL。

- 只调本机 `ffmpeg` / `ffprobe`，**零 npm 依赖**
- 只读本地文件，不上传、不联网
- 宿主机侧三个工具（无 UI），Markdown 报告 + 结构化 JSON 一起返回

## 能测什么

| 项目 | 怎么量 | 工具 |
|---|---|---|
| 时长 / 宽高 / fps / 编码 / 码率 / 帧数 | `ffprobe` 容器头 | `film_probe` `film_audit` |
| 音轨有无、编码、声道、时长；音量均值 / 峰值 | `ffprobe` + `volumedetect` | `film_probe` `film_audit` |
| 切镜时间点（条数） | `ffmpeg select=gt(scene,阈值)`，默认 0.3 | `film_audit` |
| 黑边（letterbox）上 / 下 px | 多帧行均值 < 4 记黑行，取中位数 | `film_audit` |
| 亮度曲线（每 0.5s 平均亮度） | 灰度整帧均值；判首 / 尾纯黑、全黑段 | `film_audit` |
| 字幕带出现 / 消失区间（粗） | 下 1/3 高亮像素（> 200）占比，2fps | `film_audit` |
| 画面内容 / 字幕文字错别字 | 抽帧 → 模型 `read_image` 看 | `film_frames` |

## 安装

前置：`ffmpeg` 与 `ffprobe` 在 PATH 上（`ffmpeg -version` 能跑）。Node ≥ 20。

```bash
dsh plugin --profile web add dsh-film-audit
```

装完重启 DSH，对话里会出现 `film_probe` / `film_audit` / `film_frames` 三个工具。
卸载：`dsh plugin --profile web remove dsh-film-audit`。

## 三个工具怎么用

### 1. `film_probe` — 先看一眼（最便宜）

```json
{ "input": "/path/to/video.mp4" }
```

只读容器头，不解码画面。返回 `text`（人话摘要）+ `info`（时长、宽高、fps、编码、帧数、音轨、音量 dB 等）。

### 2. `film_audit` — 主工具（审片报告）

```json
{
  "input": "/path/to/video.mp4",
  "spec": {
    "duration": 11.1,
    "duration_tol": 0.2,
    "width": 1280,
    "height": 720,
    "fps": 24,
    "cuts": 0,
    "silent": true,
    "letterbox": [0, 0]
  }
}
```

- `input`：本地视频路径（必填）
- `spec`：期望值（全部可选；不给就只测量、不判定，verdict = `INFO`）
- `sceneThreshold`：可选，切镜阈值 0.01–1（默认 0.3）

返回 `text`（Markdown 报告）与 `report`（结构化 JSON：`probe` / `cuts` / `brightness` /
`letterbox` / `subtitles` / `checks[]` / `verdict` / `conclusion`）。
`verdict` 取值：`PASS`（无 FAIL 无 WARN）/ `WARN` / `FAIL` / `INFO`（没给 spec）。

#### spec 字段与判定口径

| 字段 | 含义 | 判定 |
|---|---|---|
| `duration` | 期望时长（秒） | 差 ≤ `duration_tol`(默认 0.2) → PASS；超容差 ≤ 0.5s → WARN；再多 → FAIL |
| `width` / `height` | 期望分辨率（px） | 任一项不符 → FAIL |
| `fps` | 期望帧率 | 差 ≤ 0.05 → PASS；≤ 0.5 → WARN；再多 → FAIL |
| `cuts` | 期望切镜条数（0 = 一镜到底） | 相等 → PASS；期望 0 实测 > 0 → FAIL；期望 > 0 差 1 条 → WARN；其他 → FAIL |
| `silent` | `true` = 要求无音轨；`false` = 要求有音轨 | 不符 → WARN（照需求单「有则警告」） |
| `letterbox` | 期望黑边 px：`[上, 下]` 或 `[上, 中(内容高), 下]` | 任一项差 > 2px → FAIL |

没写的字段不产生检查项；非法字段会被忽略并在报告「spec 备注」里提示。

### 3. `film_frames` — 抽帧给模型看

```json
{ "input": "/path/to/video.mp4", "times": [0.5, 4.0, 7.3], "maxWidth": 1280 }
```

按时间点（秒，1–24 个）抽 PNG 到系统临时目录 `dsh-film-audit-*`，返回 `files[]`
（`time` / `path` / `width` / `height`）。模型再用 `read_image` 打开这些路径看画面、查错别字。
`maxWidth` 默认 1280，只缩不放。

## 局限（诚实标注）

- **不认字**：字幕带只是「下 1/3 亮像素占比」粗检；字幕写了什么、有没有错别字，要 `film_frames` + 模型看图。
- **软转场不算切镜**：切镜靠 ffmpeg `scene` 分数（默认 > 0.3）。同一镜头内的漂移、渐变转场
  （AI 视频常见，scene 分数往往 < 0.1）检测不到；可用 `sceneThreshold` 调低，但误报会变多。
- **黑底字卡会被数成黑边**：黑边规则是「行均值 < 4 算黑行」，整屏黑 + 居中白字的片头也会得到很大的
  上 / 下黑边；报告会同时给出内容区高度，请结合抽帧判断。
- **字幕带位置敏感**：只统计画面下 1/3；字幕在画面中部 / 顶部时可能检不到或只检到一部分。
- **本地文件 + 全程解码**：只接受本地路径；`film_audit` 会完整解码视频 / 音频各一遍，几十秒的短视频很快，
  超长视频请先用 `film_probe` 看时长。
- 旋转视频按编码宽高（ffprobe width/height）判定，另在报告里标注旋转角度。

## 开发与测试

```bash
npm test                      # node --test，纯函数单测 + 本机样例视频集成测试
node tests/measure.test.mjs   # 只跑纯函数
```

样例视频不在本机时，集成测试自动跳过。测量纯函数在 `src/measure/*.js`，可单独 import（`dsh-film-audit/measure`）。

## 许可证

MIT © 2026 dsh-film-audit contributors
