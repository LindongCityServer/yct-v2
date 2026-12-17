# [性能] 字体子集化：全站字体传输从 11.2–17.1MB/页 降到 ≤850KB/页

> 状态：本地草稿（未改代码、未建分支、未 push、未创建或评论 GitHub issue）  
> 仓库：`yct-v2`  
> 建议标签：`performance`、`frontend`、`fonts`  
> 建议分支：`perf/font-subsetting-web`  
> 严重级别：高（不阻断功能，但持续占用移动端首屏带宽并放大 LCP）  
> 关联：与「首页图片治理」独立，可并行；LCP 的最终验收需两项都合入。

## 1. 现状与实测证据

### 1.1 线上实测（已完成，作为本 issue 的基线）

| 指标 | 实测值 |
| --- | --- |
| 单页字体传输 | 11.2–17.1MB |
| 未子集化 HarmonyOS TTF | 3 个，各约 5.5MB（传输体积） |
| 首页 390px 冷加载总传输 | 46MB |
| 首页 390px 移动端 LCP | 24.4s |

字体不是 LCP 的唯一原因，但在 46MB 中占 11.2–17.1MB，且与 hero 封面、信息流封面竞争同一条移动网络；`font-display: swap` 只是让文字先用回退字体出现，字体到达后仍会二次换字并造成布局/绘制抖动。

### 1.2 仓库侧复核（本次只读核对）

字体文件与声明：

| 字体 | 文件 | 原始体积 | `gzip -9` 体积 | 声明位置 |
| --- | --- | ---: | ---: | --- |
| HarmonyOS Sans SC Regular | `apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_Regular.ttf` | 7.9MB | 5.3MB | `apps/web/app/styles/10-base.css:2-8` |
| HarmonyOS Sans SC Medium | `apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_Medium.ttf` | 7.8MB | 5.3MB | `apps/web/app/styles/10-base.css:10-16` |
| HarmonyOS Sans SC Bold | `apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_Bold.ttf` | 7.8MB | 5.3MB | `apps/web/app/styles/10-base.css:18-24` |
| Telegraph Handwriting | `apps/web/public/fonts/telegraph/telegraph-handwriting.ttf` | 3.1MB | 2.2MB | `apps/web/app/styles/10-base.css:26-32` |
| Telegraph Dot Matrix | `apps/web/public/fonts/telegraph/telegraph-dot-matrix.otf` | 5.1MB | 1.3MB | `apps/web/app/styles/10-base.css:34-40` |
| YctChillJinshuSong | `apps/web/public/fonts/chill-jinshu-song-wide-bold.otf` | 15.2MB | 10.3MB | `apps/web/app/styles/10-base.css:42-49`，仅 OTF，不在本 issue 的 woff2 产物中 |
| Material Symbols Outlined | `apps/web/app/fonts/material-symbols/MaterialSymbolsOutlined.woff2` | 0.3MB | — | `apps/web/app/styles/10-base.css:51-57`，已按源码图标子集化 |
| Noto Sans Mongolian | `apps/web/app/fonts/noto-sans-mongolian/NotoSansMongolian-Regular.ttf` | 0.4MB | 0.1MB | `apps/web/app/styles/10-base.css:5606-5612`，仅蒙文行使用 |

仓库 woff2 现状（评审补充，必须遵守）：

- 仓库当前只有 `chill-jinshu-song-wide-bold.otf`，没有对应的 `.woff2`。
- 历史上生成过 `chill-jinshu-song-wide-bold.woff2`，但因其 `format 14` cmap 不合法，已在 `#127` 删除。
- 因此本 issue 的 woff2 分片管线**只允许** HarmonyOS 3 个字重与 Telegraph 2 个字体；Chill 保持在 `10-base.css:42-49` 的原始 OTF 加载方式，不进入 woff2 产物，避免重现 `#127` 的缺陷。Chill 的字体体积问题另开 issue 处理。

关键对齐：仓库 3 个 HarmonyOS TTF 的 `gzip -9` 体积均为 5.3MB，与线上实测「各约 5.5MB」同一量级，可推断线上字体基本按整文件压缩传输，没有做字形裁剪。

页面体积构成（按字重和页面类型推算，与 11.2MB / 17.1MB 两端吻合）：

- 常规页面使用 400 + 500/600 + 700/800，最多 3 个 HarmonyOS 字重：5.3 × 3 ≈ 15.9MB；
- 只触发 400 + 700 的页面：5.3 × 2 ≈ 10.6MB；
- 物料/导视工作台再加载 `YctChillJinshuSong`：再加 10.3MB（该字体本 issue 不处理，见 1.2 的 woff2 现状）；
- `/services/telegraph` 再加载两个电报字体：再加 3.5MB。

### 1.3 当前字体用途

- `apps/web/app/styles/10-base.css:60-62` 把 `--yct-font-family-harmony` 设为全局 `--yct-font-family`，因此 HarmonyOS 不是局部装饰字体，而是全站正文/标题默认字体。
- `apps/web/app/layout.tsx:24` 全局引入 `10-base.css`，没有任何按路由拆分字体的机制；只要页面出现对应字重文本，浏览器就会请求整份字重文件。
- 电报字体只在电报工具/模板相关样式出现，例如 `apps/web/app/styles/60-pages.css:48`、`apps/web/app/styles/30-components.css:1204-1209`。
- `YctChillJinshuSong` 用于香港导视牌、物料预览和浏览器 Canvas 字形度量：`apps/web/lib/material-renderer.ts:62-64`、`apps/web/lib/material-glyph-browser-assets.ts:30-56`、`apps/web/lib/metro-wayfinding-svg.ts:70-76`。

## 2. 根因（文件/函数）

1. **字体声明是整文件 TTF/OTF，没有子集化、没有 `unicode-range`**  
   `apps/web/app/styles/10-base.css:2-49` 的 6 个 `@font-face` 全部直接指向 3.1–15.2MB 的完整字体文件；`font-display: swap` 只改变显示策略，不减少字节。

2. **HarmonyOS 被设为全局默认字体，字重覆盖范围大**  
   `apps/web/app/styles/10-base.css:60-62` 使所有页面默认命中 HarmonyOS；`:2-24` 把 400、500–600、700–900 映射到 3 个独立整文件，常规页面很容易同时触发 2–3 个。

3. **没有可用的 CJK woff2 产物，且 Chill 的 woff2 路径已被证明不可用**  
   仓库内没有 HarmonyOS/Telegraph 的 woff2 子集或 `unicode-range` 分片；现有 `Material Symbols` 已有子集化范式（`apps/web/app/fonts/material-symbols/README.md`、`scripts/sync-material-symbols-font.mjs`），但 CJK 字体没有对应机制。Chill 曾生成 `chill-jinshu-song-wide-bold.woff2`，因 `format 14` cmap 不合法已在 `#127` 删除，本 issue 不再把 Chill 排进 woff2 管线。

4. **服务端渲染与浏览器共用同一份原始字体，不能直接替换成窄子集**  
   - `apps/web/lib/material-renderer.ts:192-207` 加载完整 HarmonyOS Regular/Bold 与 Chill 交给 resvg；
   - `apps/web/lib/material-renderer.ts:253-264` 从 `app/fonts` 或 `public/fonts` 读取原始文件；
   - `apps/web/lib/telegraph-renderer.ts:297-312` 加载完整电报字体。  
   因此修复必须是「浏览器用子集，服务端继续用全量原文件」，不能把原文件删掉或换成只含常用字的窄子集。

5. **浏览器 Canvas 度量依赖字体已加载**  
   `apps/web/lib/material-glyph-browser-assets.ts:30-56` 用 Canvas 读取 `HarmonyOS Sans SC` / `YctChillJinshuSong` 的字宽。HarmonyOS 分片后，某个生僻字所在分片可能尚未加载，度量会落到回退字体，影响物料排版；Chill 仍使用原 OTF，不受分片影响。需要把「字体分片加载完成后再度量」纳入实现或验收。

6. **缺少构建期体积/覆盖性守卫**  
   当前没有脚本校验 Web 字体是否整文件下发、单页字体请求是否超限、分片是否覆盖完整 cmap；同类问题会再次回归。

## 3. 具体改动范围

| 文件/目录 | 改动 |
| --- | --- |
| `apps/web/app/styles/10-base.css:2-40` | 只删除 HarmonyOS、Telegraph 的整文件 `@font-face`；保留 Chill `:42-49`、`Material Symbols` `:51-57` 与 `Noto Sans Mongolian` `:5606-5612` 不动 |
| `apps/web/app/styles/05-fonts.generated.css`（新增，生成物） | 写入 HarmonyOS/Telegraph 按字重/分片生成的 `@font-face`，每条只声明一个 `unicode-range` 和一个 woff2 文件；保持 `font-display: swap`；禁止出现 Chill 规则 |
| `apps/web/app/fonts/generated/**`（新增，生成物） | 只输出 HarmonyOS 3 字重、Telegraph 2 字体的 woff2 分片与 `manifest.json`；不输出 Chill |
| `apps/web/app/layout.tsx:24` | 在 `10-base.css` 之前引入 `05-fonts.generated.css`，保证基础 token/材质字体声明仍由 `10-base.css` 收口 |
| `scripts/fonts/generate-web-font-subsets.py`（新增） | 用 fonttools 生成分片：扫描仓库语料统计字频、按字频分桶、补齐 cmap 剩余字形、输出 woff2 与 manifest；输入白名单只允许 HarmonyOS/Telegraph，显式拒绝 Chill |
| `scripts/fonts/sync-web-fonts.mjs`（新增） | 跨平台包装器：定位 `.yct-data/fonttools-venv` 或系统 Python，调用生成脚本并透传 `--check` |
| `scripts/checks/verify-web-font-subsets.mjs`（新增） | 校验 manifest 与文件一致、分片 `unicode-range` 并集覆盖完整 cmap、单分片体积上限、CSS 中不再引用原始 HarmonyOS/Telegraph TTF/OTF，且不存在 Chill woff2 |
| `scripts/checks/verify-web-font-rendering.mjs`（新增） | 渲染后缺字检测：用外部 Playwright（与 `scripts/visual-regression/capture-controls.mjs` 相同的 `PLAYWRIGHT_MODULE_PATH` 注入方式）扫描可见文本，输出缺字清单 |
| `scripts/fonts/runtime-glyphs.txt`（新增，可选） | 运行期补字清单；新增字形后重新生成分片，避免直接手改 CSS |
| `package.json` | 新增 `fonts:web:sync`、`fonts:web:check`；把 `fonts:web:check` 加入根 `build` 链和 CI |
| `apps/web/package.json` | 在 `next build` 前执行 `verify-web-font-subsets.mjs`，缺分片或体积超限直接失败 |
| `.github/workflows/ci.yml` | 新增字体分片校验步骤，避免只在发布机发现 |
| `apps/web/lib/material-glyph-browser-assets.ts:30-56` | Canvas 度量统一为：对每个待测字符先 `await document.fonts.load('<weight> 100px "HarmonyOS Sans SC"', char)`，再在同一字重下用 Canvas 测量；不使用第二套服务端度量口径 |
| 原始字体文件 | **保持原位、保持内容不变**，继续供 `material-renderer.ts`、`telegraph-renderer.ts`、opentype.js 使用 |

## 4. 实施步骤

### Step 0：冻结基线

1. 在 390×844、1440×900 两个视口冷缓存打开 6 条代表路由：`/`、内容详情页、`/services/telegraph`、`/map`、`/services/materials`（或实际物料工作台路由）、一个普通列表页。
2. 保存 DevTools Network（仅 Font 过滤）与 Lighthouse 报告；记录每页字体请求数、传输字节、LCP 元素。
3. 保存页面截图作为视觉回归基线。

### Step 1：生成分片脚本

新增 `scripts/fonts/generate-web-font-subsets.py`，要求：

- 输入（白名单，脚本显式拒绝其他字体）：
  - `apps/web/app/fonts/harmonyos-sans/HarmonyOS_Sans_SC_{Regular,Medium,Bold}.ttf`
  - `apps/web/public/fonts/telegraph/telegraph-{handwriting.ttf,dot-matrix.otf}`
- **不输入** `apps/web/public/fonts/chill-jinshu-song-wide-bold.otf`。Chill 的 woff2 在 `#127` 因 `format 14` cmap 不合法被删除，本 issue 不允许生成或引用任何 Chill woff2；生成脚本收到 Chill 输入时应直接报错退出。
- 语料：扫描 `apps/web/**/*.{ts,tsx,css}`、`packages/**/*.ts`、`docs/**/*.md`、`README.md`、`DESIGN.md`、`CHANGELOG.md`，统计 CJK 字符频次；未出现的 cmap 字符按 Unicode 顺序补齐。
- **覆盖契约（唯一口径）**：
  - 产物是「全 cmap 覆盖的分片」，不是「按页面语料裁剪的子集」。字频只决定分桶顺序和边界，不排除任何字形；
  - 每个分片有唯一 `unicode-range`，所有分片的并集必须等于源字体 cmap（排除 `.notdef` 等预期忽略字形）；
  - POI 名、站点名、运营内容、后台输入等运行期文本不在构建语料中，但仍落在某个全量分片里，浏览器按 `unicode-range` 按需加载，不依赖构建期语料命中；
  - 若运行期字符本身不在源字体 cmap 中，子集化无法解决，按字体栈回退到系统字体，并进入缺字报告，后续决定是否补充回退字体；
  - 文档中的「首页 1,388 字符 / 186KB」只是收益探针，不是发布产物，不存在按路由生成的语料子集。
- 分桶：
  - 每个字重拆 1 个 `core` 分片（ASCII、拉丁扩展、数字、中英文标点、常用符号）；
  - CJK 按字频每 500 字一桶；
  - 每个分片生成唯一 `unicode-range`，保证桶之间不重叠、并集等于该字体 cmap 的可用字形集合；
  - 单分片 woff2 目标 ≤120KB。
- 输出（只包含 HarmonyOS 3 字重 + Telegraph 2 字体）：
  - `apps/web/app/fonts/generated/<family>/<weight>/<chunk>.woff2`
  - `apps/web/app/styles/05-fonts.generated.css`
  - `apps/web/app/fonts/generated/manifest.json`（源文件 SHA-256、分片列表、每片 unicode-range、字节数、覆盖的 cmap 哈希）
- 生成命令（只在开发/发布机执行，生成物入仓；CI 不需要 Python）：

```bash
python3 -m venv .yct-data/fonttools-venv
.yct-data/fonttools-venv/bin/pip install "fonttools[woff]"
node scripts/fonts/sync-web-fonts.mjs
```

`sync-web-fonts.mjs` 内部优先使用 `.yct-data/fonttools-venv/bin/python`（Windows 为 `Scripts\python.exe`），找不到时回退 `python3`/`py`；`.yct-data/` 已在 `.gitignore` 中，不污染工作区。

离线探针只用于证明量级：HarmonyOS Regular 整字体转 woff2 为 4.13MB；若某页实际用到首页相关的 1,388 个字符，按这些字符所在分片估算约 186KB/字重；每 500 个 CJK 字符的分片约 55–67KB。按上限 4 个分片/字重（1 个 core + 3 个 CJK）计算，3 个字重约 804KB，因此首页目标定为 ≤850KB；实际只命中 2–3 个分片时约 400–600KB。该探针不生成按页面裁剪的产物。

### Step 2：替换 CSS 声明

1. 从 `10-base.css` 删除 `:2-40` 的 HarmonyOS/Telegraph 整文件 `@font-face`；Chill 的 `:42-49` 原样保留，不生成 woff2。
2. 保留 `Chill`（`:42-49`）、`Material Symbols`（`:51-57`）和 `Noto Sans Mongolian`（`:5606-5612`）。
3. 新增 `05-fonts.generated.css`，由生成脚本写入；`layout.tsx` 在 `10-base.css` 前引入。
4. 保持所有 `font-family` 名称不变（`HarmonyOS Sans SC`、`Telegraph Handwriting`、`Telegraph Dot Matrix`、`YctChillJinshuSong`），避免改组件和 SVG 模板。

### Step 3：客户端加载与回退

1. 只对 `core` 分片可选加 `<link rel="preload" as="font" type="font/woff2" crossorigin>`；CJK 分片不要 preload，交给 `unicode-range` 按需命中。
2. 保留 `font-display: swap`；不改成 `block`/`optional`，避免破坏现有首屏文字可读性。
3. 复核 `material-glyph-browser-assets.ts:30-56`：Canvas 度量固定为「先 `await document.fonts.load('<weight> 100px "HarmonyOS Sans SC"', char)`，再在同一字重下用 Canvas 测量」；若 `load` 返回空数组（源字体无该字形），按 `not-in-cmap` 登记并统一使用回退字体度量，不切换到另一套度量实现。Chill 仍走原 OTF，本 issue 不改它的度量路径。

### Step 4：构建守卫与 CI

1. `verify-web-font-subsets.mjs` 检查：
   - `manifest.json` 中每个文件存在且字节数一致；
   - manifest 的 family 白名单只有 HarmonyOS 与 Telegraph，不允许出现 Chill；
   - 每个字重的 `unicode-range` 并集等于源字体 cmap（排除 `.notdef` 等预期忽略字形）；
   - 单分片 ≤120KB；
   - `05-fonts.generated.css` 不含 HarmonyOS/Telegraph 的 `.ttf`/`.otf` 引用；Chill 仍由 `10-base.css` 的原 OTF 规则提供；
   - `app/fonts/generated/**` 下不存在任何 `chill-jinshu-song*.woff2`；
   - 生成物总字节 ≤ HarmonyOS/Telegraph 原始字体总字节的 60%。
2. `package.json` 增加：

```json
"fonts:web:sync": "node scripts/fonts/sync-web-fonts.mjs",
"fonts:web:check": "node scripts/checks/verify-web-font-subsets.mjs",
"fonts:web:render:check": "node scripts/checks/verify-web-font-rendering.mjs"
```

3. 根 `build` 和 `.github/workflows/ci.yml` 都执行 `pnpm fonts:web:check`；渲染缺字检测在预发或本地发布验证阶段执行 `pnpm fonts:web:render:check`。

### Step 5：渲染后缺字检测与扩子集

1. **构建期覆盖检查（必须）**：`verify-web-font-subsets.mjs` 以源字体 cmap 为准，校验每个码点恰好被一个分片覆盖；任何 cmap 内码点未分配即失败。该检查只证明「字体有、分片也有」，不证明页面真的加载到了正确分片。
2. **渲染后检测（必须）**：新增 `scripts/checks/verify-web-font-rendering.mjs`，沿用 `scripts/visual-regression/capture-controls.mjs` 的外部 Playwright 注入方式（`PLAYWRIGHT_MODULE_PATH`，允许 `PLAYWRIGHT_CHANNEL=msedge` / `PLAYWRIGHT_EXECUTABLE_PATH`），对 390/1440 的代表路由：
   - 等待 `document.fonts.ready` 和目标字重分片请求结束；
   - 遍历可见文本节点，逐字符执行 `document.fonts.check('400 16px "HarmonyOS Sans SC"', char)`（700/800 文本用对应字重）；
   - 同时用 manifest 的 cmap 覆盖表做交叉判定，把结果分成三类：
     - `in-cmap-not-rendered`：字体有该字形但页面未命中分片/未加载 → **阻断**，检查 `unicode-range`、分片 CSS、字体请求；
     - `not-in-cmap`：源字体本身没有该字形，子集化无法解决 → 记录为待补字体/回退项，不阻断本 issue；
     - `ok`；
   - 输出 `{route, locale, codepoint, family, weight, klass}` 报告；生产只上报码点与路由哈希，不上报页面文本；
   - 补充人工 tofu 检查与 390/1440 截图对比。
3. **扩子集流程（运行期数据兜底）**：
   - 从渲染报告、内容导入/迁移报告、后台输入抽样中收集 `not-in-cmap` 与新增业务字；
   - 把需要补的码点写入 `scripts/fonts/runtime-glyphs.txt`（每行一个码点或字符，附来源说明）；
   - 重新执行 `pnpm fonts:web:sync`：脚本把新字并入字频语料，重新分桶并生成新的 manifest/CSS；
   - 执行 `pnpm fonts:web:check` 与 `pnpm fonts:web:render:check`，确认新字进入 `ok`、旧路由无回归；
   - 若目标字仍不在 HarmonyOS/Telegraph 源字体 cmap 中，不要伪造字形：在字体栈中增加明确的回退字体，并把该回退策略写入验收记录；
   - 分片重排会改变文件名与缓存，按发布版本整体切换，不做单文件热替换。
4. Network 检查：HarmonyOS/Telegraph 页面不得再请求 >100KB 的 `.ttf`/`.otf`；Chill 页面仍请求原 OTF，属于已知未治理项。
5. Lighthouse 移动端冷加载复测，记录 LCP 元素与总传输。

### Step 6：发布与观察

1. 先在预发/灰度环境发布，观察 24 小时字体 404、CLS、LCP。
2. 生产发布后按 Step 5 复测；保留原始字体文件，随时可回滚 CSS。

## 5. 量化验收指标

| 指标 | 基线 | 目标 | 测量方法 |
| --- | ---: | ---: | --- |
| 首页 390px 冷加载字体传输 | 11.2–17.1MB | ≤850KB | DevTools Network 过滤 Font，禁用缓存，Slow 4G |
| 普通内容页字体传输 | 11.2–17.1MB | ≤950KB | 同上 |
| `/services/telegraph` 字体传输 | 含 3.5MB 电报字体 | ≤900KB | 同上 |
| Chill 页面字体传输 | 原 OTF 约 10.3MB | 不回归：仍为原 OTF，本 issue 不设体积目标 | Network；由后续 issue 处理 |
| 单页字体传输硬上限（不含 Chill） | — | ≤1.5MB | 所有抽样路由 |
| 单字体分片体积 | Harmony/Telegraph 5.3MB/文件 | ≤120KB | `manifest.json` + 文件 `stat` |
| Chill woff2 产物 | `#127` 已删除非法 woff2 | 0 个 | `find app/fonts/generated -name '*chill*'` |
| 单页字体请求数 | 2–3 个整文件 | ≤16 个 woff2 | Network 面板 |
| >100KB 的 `.ttf`/`.otf` 请求 | 有 | HarmonyOS/Telegraph 页面 0；Chill 页面允许原 OTF | Network 过滤 `font` 类型 |
| 缺字/tofu | 无基线统计 | `in-cmap-not-rendered` = 0；`not-in-cmap` 全部登记 | 渲染后检测 + 截图 |
| 字体导致 CLS | 未单独统计 | ≤0.02 | Lighthouse/PerformanceObserver |
| 视觉回归差异 | 基线截图 | 文本区域像素差 <0.5% | 390/1440 截图对比 |
| LCP（仅字体修复后） | 24.4s | ≤12s | Lighthouse 移动端冷加载 |
| LCP（与图片治理同时合入） | 24.4s | ≤3.0s | 同上，Slow 4G + 4× CPU |
| 生成物覆盖率 | — | 100% cmap | `fonts:web:check` |
| 生成物总体积 | Harmony/Telegraph 原始约 33MB | ≤60% 原始体积 | `du` + manifest |

## 6. 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 分片漏字/`unicode-range` 重叠 | 出现回退字体或 tofu | 生成脚本以源字体 cmap 为准做并集校验；CI 阻断；逐字缺字检测 |
| 分片过多导致请求数上升 | HTTP/2 下仍有头部与调度成本 | 每片 500 字、单页 ≤16 个请求；不足时合并相邻低频桶到 120KB 上限 |
| Canvas 度量早于分片加载 | 物料工作台字宽/排版偏差 | 统一先 `await document.fonts.load(...)` 再 Canvas 测量；`not-in-cmap` 用回退字体度量并登记 |
| 分片陆续到达造成多次换字 | CLS/闪烁 | 保留 `swap`；只 preload core；对回退字体做度量匹配（必要时 `size-adjust`） |
| 生成物体积进入仓库/发布包 | 仓库与制品变大 | 生成物总量 ≤60% 原始字体；只提交 woff2，不提交中间文件；可改为发布机构建 |
| 旧浏览器 `unicode-range`/woff2 兼容 | 回退系统字体 | 目标浏览器均支持 woff2；验收覆盖 iOS 16.7 与当前 Chrome/Edge |
| 把 Chill 重新排进 woff2 管线 | 重现 `#127` 的 `format 14` cmap 非法缺陷 | 生成脚本白名单拒绝 Chill；CI 检查 `app/fonts/generated` 中无 Chill woff2；Chill 继续用原 OTF |
| 运行期新字不在构建语料中 | 误判为「缺字」或漏检 | 覆盖契约以完整 cmap 为准，语料只排序；运行期字按 `unicode-range` 加载；`not-in-cmap` 单独登记 |
| 渲染缺字检测误报/漏报 | 阻塞发布或放过真实缺字 | 同时用 `document.fonts.check` 与 manifest cmap 交叉判定；区分 `in-cmap-not-rendered` 与 `not-in-cmap`；保留人工截图复核 |
| 扩子集后分片重排 | 缓存失效、文件名变化 | 按发布版本整体切换；manifest 记录源哈希；不做单文件热替换 |
| 误删服务端原始字体 | 物料/电报纸张渲染失败 | 原始文件保持原位；代码评审明确禁止删除；服务端出图哈希回归 |
| 全局字体替换导致设计走样 | 品牌字体失效 | 字体家族名、字重映射、字号/行高 token 全部不变；只换文件与加载方式 |

回滚：

1. 还原 `layout.tsx` 的 `05-fonts.generated.css` 引入；
2. 恢复 `10-base.css:2-40` 的 HarmonyOS/Telegraph 原始 `@font-face`；Chill 的 `:42-49` 未被删除，无需恢复；
3. 保留或删除 `app/fonts/generated/**` 均不影响运行；
4. 重新 `pnpm build`，确认页面重新请求原始 TTF/OTF 且视觉恢复。

## 7. 依赖与顺序

- **生成期依赖**：Python 3 + `fonttools[woff]`（含 brotli）。只在生成分片时需要；CI 只跑 Node 校验，不安装 Python。
- **无后端/数据依赖**：不改 API、数据库、内容数据。
- **Chill 依赖边界**：本 issue 只处理 HarmonyOS/Telegraph；Chill 的 woff2 在 `#127` 因 `format 14` cmap 不合法被删除，必须另开 issue 处理（重制字体或修复 cmap 后再评估），不能在本 issue 里顺手转换。
- **与「首页图片治理」的关系**：两项互相独立，可并行开发；若串行，建议先合图片治理（首页单点收益最大、回滚面更小），再合字体（全站收益、需要更完整的视觉回归）。最终 LCP ≤3.0s 的验收必须在两项都合入后执行。
- **协作冲突点**：两项都会改 `package.json` 的脚本与 `build` 链，建议合并时统一排一次脚本顺序，避免重复执行。
- **建议拆分（可选）**：若单 PR 过大，可拆为 `1a HarmonyOS 3 字重` 与 `1b Telegraph 2 字体`；Chill 不进入任何子 PR。本 issue 的验收以 HarmonyOS/Telegraph 路由为准，拆分子 PR 不降低验收标准。

## 8. 工作量估算

总量级：**L，约 7 人日**（不含评审等待）。

| 工作项 | 估算 |
| --- | ---: |
| 分片策略、语料统计、生成脚本与 manifest | 2.5 人日 |
| CSS 生成/替换、layout 接入、构建守卫 | 1.0 人日 |
| Canvas 度量与服务端出图回归 | 1.0 人日 |
| 视觉回归、缺字检测、Network/Lighthouse 验收 | 1.5 人日 |
| 灰度发布与回滚演练 | 1.0 人日 |

## 9. 明确不做什么

- 不更换字体家族，不调整字重映射、字号、行高、字距等视觉 token。
- 不删除、覆盖或移动原始 TTF/OTF；服务端 resvg/opentype.js 继续使用全量字体，Chill 继续使用原 OTF。
- 不生成、不引用任何 Chill woff2；不把 Chill 排进本 issue 的 woff2 产物（`#127` 的 `format 14` cmap 非法缺陷）。
- 不做「按页面语料裁剪」或「按路由生成子集」的方案；语料只用于分桶排序，生产产物必须是完整 cmap 覆盖的分片。
- 不把 HarmonyOS 直接替换成系统字体来「省流量」；这违反 `DESIGN.md:239-244` 的字体约定。
- 不改 Material Symbols（已子集化，312KB）与 Noto Sans Mongolian（374KB，非本次瓶颈）。
- 不引入 Google Fonts/CDN 或任何运行时外部字体依赖。
- 不做「每次请求按页面文本动态子集」的服务端方案；缓存命中率差、实现和回滚成本高。
- 不重写文本渲染、物料导出、电报纸张生成逻辑；服务端 PNG 输出应与改动前保持一致。
- 不修改 `ldpass` / `ldpass-services` 两个仓库。
