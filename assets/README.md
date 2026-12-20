# 审片官 · 品牌图（assets）

`dsh-film-audit` 插件的两张品牌图，仓库自带，可直接用于 README 与 GitHub Social Preview。

| 文件 | 尺寸 | 模式 | 用途 |
|---|---|---|---|
| `logo.png` | 512 × 512 | RGBA（透明底，120 432 px 全透明 = 45.9%） | 图标 / 头像 / README 徽标 |
| `cover.png` | 1200 × 630 | RGB | GitHub Social Preview（仓库社交预览图） |
| `src/logo.html`、`src/cover.html` | — | — | 可复现源码（改字/改色后重跑一条命令即可） |

## 怎么做的

**HTML + 内联 SVG → Chromium 无头截图**（不用 PIL，也不让任何工具往图上叠文字；文字直接由 HTML 排版生成，保证是字体本体）。

```bash
CHROME="/root/主控SWE/tools/motion/chromium/chrome-linux64/chrome"
A="产出/2026-12-20-审片官插件_dsh-film-audit/assets"

# 1) logo：透明底需要 --default-background-color=00000000
"$CHROME" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=1 --default-background-color=00000000 \
  --window-size=512,512 --screenshot="$A/logo.png" "file://$PWD/$A/src/logo.html"

# 2) cover
"$CHROME" --headless=new --no-sandbox --disable-gpu --hide-scrollbars \
  --force-device-scale-factor=1 --window-size=1200,630 \
  --screenshot="$A/cover.png" "file://$PWD/$A/src/cover.html"

# 3) 自检尺寸
python3 -c "from PIL import Image;[print(n,Image.open('$A/'+n).size,Image.open('$A/'+n).mode) for n in ('logo.png','cover.png')]"
```

重出图就是改 `src/*.html` 再跑上面两条命令，尺寸由 `--window-size` 锁定，不会跑偏。

## 主色

| 角色 | 色值 | 用在哪 |
|---|---|---|
| 深墨蓝（主） | `#0B1F3A` | cover 底色、`logo.png` 的胶片格外框 |
| 亮蓝（强调） | `#2F6BFF` | 镜片圆盘 + 放大镜手柄、cover 的竖条与柔光、环线 |
| 白 | `#FFFFFF` | 主标「审片官」、对勾、cover 版胶片格 |
| 浅蓝（副标） | `#7FA6FF` | 副标 `dsh-film-audit` |
| 70% 白 | `rgba(255,255,255,.72)` | 小字 `AI 生成视频的体检工具 · DSH 插件` |

底色只用品牌深墨蓝的明暗梯度（`#0D2444 → #0B1F3A → #081729`）加一层 4.5% 白的技术网格，无杂色、无渐变花活。

## 图标构思（几何，不写实）

- **胶片格**：圆角方框 + 左右各 3 个**镂空**齿孔（SVG `<mask>` 挖空，所以透明底上是真透明，不是白块）
- **放大镜**：亮蓝实心镜片 + 同色圆头手柄，斜指右下
- **对勾**：镜片内白色勾 → 「审片 + PASS」，对应插件输出的 PASS / WARN / FAIL
- 无文字；缩到 64 px 仍能认出「蓝镜片 + 白勾」

两版差异：`logo.png` 用**深墨蓝**胶片格（浅底/透明底通用）；`cover.png` 里换成**白色**胶片格，深底上才看得见，两版几何完全一致（同一份 SVG 坐标）。

## 字体

- 中文：`Noto Sans CJK SC` Bold（主标 148 px / 小字 31 px，字距 .02–.06em）
- 拉丁与副标：`Noto Sans Mono CJK SC` Bold（`dsh-film-audit` 42 px，字距 .02em）

## 自检

- `logo.png` 512 × 512 RGBA，透明通道存在（四角 alpha = 0）
- `cover.png` 1200 × 630 RGB（GitHub Social Preview 标准尺寸）
- 文案与要求逐字一致：`审片官` / `dsh-film-audit` / `AI 生成视频的体检工具 · DSH 插件`
- 文字全部由 HTML 排版渲染，未经任何后期叠加
