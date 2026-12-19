# PR #168 生产方向检查（issue #149）

> 只读审查：未合并、未修改 PR。所有结论基于本地 worktree 的模拟合并 + 生产构建 + headless Chrome 实测。

## 0. 结论

**需修改**（不是"可合并"）：性能目标全部达成，但有 1 个部署级配置陷阱必须先处理，另有 1 条合并动作的硬要求必须写进 PR 说明。

| # | 检查项 | 结论 | 级别 |
|---|---|---|---|
| 1 | content_banner 原图请求 = 0 | 通过（390/1440 全部 0） | — |
| 2 | 变体 404 | 通过（112/112 = 200，含中文名/空格） | — |
| 3 | 首屏图片 ≤250KB（390px） | 通过（最坏 141.7KB @DPR3） | — |
| 4 | 与 #163 的冲突解决 | **必须同时保留两个条件**，否则后台私有图预览会被优化器 404 | 高 |
| 5 | `ui:controls:sync` | 需要同步：`controls-inventory.json` 3 个行号（见 §3.2） | — |
| 6 | `content:images:check` | 通过（11/11），#163 的 21 个用例也全绿 | — |
| 7 | 私有图优化器行为 | 合并态未被破坏（`optimize=false` 仍短路） | — |
| 8 | CLS / hero 比例 / 76×57 栅格 | 与基线一致，无回归 | — |
| 9 | 变体 + 一年 immutable 缓存 | 头本身正确，但 `deploy/nginx/yct-image-variants-cache.conf` 是**未接线且一旦接线就 404** 的配置 | 高 |
| 10 | 2 张 wiki 远程封面 + 1 张 content 封面 | 远程 7s 超时是**基线既有**，本 PR 没引入；建议另开 issue | 中 |

---

## 1. 验证环境

| 项 | 值 |
|---|---|
| Node / pnpm | v22.23.4 / 11.7.0（与 `engines` 一致） |
| Next | 16.2.9（`next build --webpack`，`output: 'standalone'`） |
| worktree A（被测） | `pr/163` 上 merge `pr/168`，按 §3.1 手工解冲突 |
| worktree B（基线） | `pr/163` 单分支 |
| 数据 | 向隔离的 `YCT_RUNTIME_ROOT/.yct-data/content-store.json` 注入 15 条已发布内容：3 条 banner（含 10.4MB `25报告头图.png`）+ 12 条信息流（含 986KB 本地 content 封面 `施工 0.png` 与 2 张 wiki 远程封面） |
| 测量 | Chrome 157 headless + CDP `Network.*`，每场景禁用缓存；390×844 DPR1/2/3、1440×900 DPR1/2 |

基线/被测都用同一份数据与同一个 standalone 启动方式（`node server.js` + 复制 `.next/static`），口径可比。

---

## 2. 生产构建与实测

### 2.1 构建门禁全绿

```
pnpm build        # exit 0（content:images:check → -r build → ui:plan/portal/ui:breakpoints/map:measure/changelog）
pnpm typecheck    # exit 0
pnpm ui:controls:check      # 38 页面 / 175 文件 / 4185 节点
pnpm content:images:check   # tests 11 / pass 11
pnpm poi:image-cache:check  # tests 21 / pass 21（#163 的用例）
```

112 个变体文件 3.6MB，全部随 `public/` 进入 standalone 包（实测包内 112 个 `.webp`）。

### 2.2 网络实测（被测合并态，冷缓存）

| 视口 | 原图请求 | 变体请求 | 变体非 200 | 首屏图片 | 整页图片 |
|---|---|---|---|---|---|
| 390×844 DPR1 | **0** | 27 | 0 | 53.8KB | 99.6KB |
| 390×844 DPR2 | **0** | 27 | 0 | 77.6KB | 148.5KB |
| 390×844 DPR3 | **0** | 28 | 0 | **141.7KB** | 299.3KB |
| 1440×900 DPR1 | **0** | 28 | 0 | 52.1KB | 151.4KB |
| 1440×900 DPR2 | **0** | 28 | 0 | 130.0KB | 331.9KB |

- 112 个变体 URL 逐个 `curl`：`total 112 / 200 112 / bad 0`（验证了中文名与 `+`/百分号编码在 standalone 下不会 404）。
- 首屏 390 口径下最坏 141.7KB < 250KB；按 manifest 逐档求和的最坏组合（hero@1080 + 全部信息流@320 + 全部 32px LQIP）= 190.9KB，仍有余量。
- **注意**：390 DPR3 的"整页 299.3KB"已超过 250KB，因为口径包含折叠以下懒加载 + 3 张非 content_banner 封面（见 §6）。验收口径必须写清是"首屏"，否则这条预算会被误判。

### 2.3 与基线对比

| 场景 | 基线（#163） | 被测（#163+#168） |
|---|---|---|
| 390 DPR1 原图请求 / 字节 | 12 个 / **23.35MB** | 0 个 / 0 |
| 390 DPR1 首屏 | 16721KB | 53.8KB |
| CLS（390 DPR1/2/3） | 0.0016 / 0 / 0 | 0 / 0 / 0 |
| CLS（1440 DPR1/2） | 0.0183 / 0.0356 | 0.0186 / 0.0186 |

收益明确：同一份数据下首页图片从 23MB 量级降到 0.1MB 量级。

---

## 3. 与 #163 的冲突面

`git merge pr/168`（基于 `pr/163`）只冲突 2 个文件，与你的预判一致：

```
UU apps/web/app/dev/controls/controls-inventory.json
UU apps/web/components/progressive-image.tsx
```

### 3.1 progressive-image.tsx：3 个冲突块，必须两个条件都保留

#163 加了 `optimize`，#168 重写了 `optimizerSrc` 的判定。**如果冲突按"取 #168 一侧"解决**，就会变成：

```ts
// 错误解决：optimize 被丢掉，后台编辑器 optimize={false} 失效
const optimizerSrc = !responsiveSrc && maxDisplayWidth && !deferForeground ? ... : undefined;
```

后果正是 #163 注释里写的那个故障：`admin-poi-panel.tsx:6881` 传 `optimize={false}` + `maxDisplayWidth={1024}`、不传 `responsiveWidths`，于是 `responsiveSrc` 为空 → 仍然生成 `/_next/image?...` → 优化器内部取图不带管理员会话 → 未发布投稿图 **404**。

正确解法（实测通过的合并结果）：

```ts
const optimizerSrc =
  optimize && !responsiveSrc && maxDisplayWidth && !deferForeground
    ? buildProgressiveImageOptimizerSrc(src, maxDisplayWidth)
    : undefined;
```

另外两处：props 声明要把 `optimize` 和 `deferForeground` 都保留；`useEffect` 依赖数组要合并成
`[deferForeground, deferPlaceholder, foregroundSrc, ladderBaseSrc, loading, optimize, placeholderSrc, responsiveLqipSrc, src]`。

#163 的 `startLadder` 早退（`if (!optimize) return;`）与 #168 的 `buildProgressiveImageOptimizerSrc(ladderBaseSrc, width)` 在非冲突区，自动合并且语义正确。

**合并态验证私有图链路仍安全**（不是只靠推理）：

- `optimize=false` → `optimizerSrc` 为空 → 前景直接是原图；
- `startLadder` 在 `optimize` 为假时早退，不会偷偷发优化器请求；
- LQIP 仍走 `/api/image-placeholder`（带浏览器 Cookie），#163 的发布态判定继续生效；
- `pnpm poi:image-cache:check` 21/21 通过。

### 3.2 controls-inventory.json：只有 3 个行号要同步

冲突块全是 `ProgressiveImage` 的 `img` / `span` 行号，两边各执一词（HEAD 210/251/252，PR 168/306/307）。**都不要手挑**，在合并态跑：

```
$ pnpm ui:controls:sync
控件清单已更新：38 个页面，175 个源码文件，4185 组源码节点。
$ git diff --stat
apps/web/app/dev/controls/controls-inventory.json | 6 +++---
```

实际需要落盘的是（`controls-inventory.json:51413-51443`）：

| 控件 | 合并前 | 合并后 |
|---|---|---|
| ProgressiveImage img | 210 | **269** |
| ProgressiveImage span 状态图标 | 251 | **317** |
| ProgressiveImage span material 图标 | 252 | **318** |

不跑 sync 的后果不是"提示"，是直接断构建：

```
$ pnpm ui:controls:check
Error: 控件清单与源码不一致，请运行 pnpm ui:controls:sync 并检查新增控件的预览状态
```

`apps/web/package.json` 的 `build` 会先跑 `ui-controls-inventory.mjs --check`，所以**冲突解决后必须补一次 sync 提交**，否则 `pnpm build` / CI 红。#163 侧 `admin-poi-panel.tsx` 的 +1 行偏移不在冲突块内，自动合并正确，不需要额外处理。

### 3.3 合并顺序依赖

合并态 `content:images:check` 11/11 通过、`ui:controls:check` 通过、`typecheck` 通过、`build` 通过。"先 #163 后 #168"没有顺序性问题，唯一人工决策点就是 §3.1 的 `optimize` 条件。

---

## 4. 布局回归

#168 没有改任何 CSS（diff 里 0 个 `.css`），所以布局只可能因图片尺寸提示变化。实测与基线逐项一致：

| 指标 | 基线 | 被测 |
|---|---|---|
| hero 盒（390 视口） | 560.9 × 315.5，ratio 1.778 | 560.9 × 315.5，ratio 1.778 |
| hero 盒（1440 视口） | 763.2 × 429.3，ratio 1.778 | 763.2 × 429.3，ratio 1.778 |
| 信息流封面（1440） | 76 × 57 | 76 × 57 |
| 信息流封面（390） | 64 × 48 | 64 × 48 |
| CLS 390 / 1440 | 0.0016 / 0.0183 | 0 / 0.0186 |

原因在 CSS 本身：`10-base.css:1263` hero 图是 `position:absolute; inset:0; object-fit:cover`，比例由父容器决定；`20-layout.css:1861` `.feed-item-cover { width:76px; aspect-ratio:4/3 }`，`60-pages.css:4641` 窄屏改 64px。加 `srcSet/sizes` 不会改盒子。

两点值得记录，但都不是本 PR 引入：

1. **390 视口横向溢出**：`document.scrollWidth = 541`（基线同样 541），所以移动端实际布局宽是 541。`sizes="(max-width:760px) calc(100vw - 32px)"` 因此按 509px 计算，而 hero 真实渲染宽 529px，DPR1 下会选 390w 档，略软。这是既有溢出的连带影响，建议单独排查。
2. **信息流 `sizes="76px"` 与窄屏 64px 槽位**：多取约 19%，可忽略。

---

## 5. 变体、缓存头与"未发布内容"

### 5.1 缓存头本身是对的

`next.config.mjs:63-72` 给 `/legacy-assets/__variants__/:path*` 加 `public, max-age=31536000, immutable`，实测：

```
GET /legacy-assets/__variants__/390/data/content_banner/25报告头图.png.c5d0e4fb.webp
Cache-Control: public, max-age=31536000, immutable      ← 变体
GET /legacy-assets/data/content_banner/25报告头图.png
Cache-Control: public, max-age=0                        ← 原图
```

### 5.2 `deploy/nginx/yct-image-variants-cache.conf`：**高**，需修改

三个事实叠在一起：

1. 文件第 3 行写"由 `yct-root-locations.conf` 在 server 级以 include 引入"，但 PR 没有改 `deploy/nginx/yct-root-locations.conf`，里面**没有 include**。
2. 打包脚本只搬一个 nginx 文件：`scripts/web-build-artifact.ps1:1440` 只 `Copy-Item ... yct-root-locations.conf`，新 conf 不会进部署包。
3. 即便如此，按注释手工接线反而更危险：`location ^~ /legacy-assets/__variants__/` 里没有 `alias` / `proxy_pass`，nginx 会去 server root 找文件。而生产上这些文件在 `yct-v2/apps/web/public/legacy-assets/__variants__`，站点根是旧静态站（`yct-root-locations.conf` 的 `location / { try_files $uri $uri/ @yct_root_app; }` 正是这个结构）。`^~` 命中后不会回退 `@yct_root_app` → **112 个变体全部 404**。
4. 更糟的是故障会自我掩盖：`progressive-image.tsx:291-296` 在变体失败时会 `setResponsiveFallbackSrc(src)` 回退原图，页面看起来"正常"，只是又回到 10MB PNG。
5. 顺带：`expires 1y` 与 `add_header Cache-Control ...` 同时存在会产生两条 `Cache-Control`（`max-age=31536000` 和 `public, max-age=31536000, immutable`），语义重复。

建议二选一：

- **（推荐，最小改动）** 删除该 conf，仅依赖 `next.config.mjs` 的头——已实测生效，且不引入 nginx 侧路径假设；在 `DEPLOYMENT.md` 记一句"变体缓存头由应用自身下发"。
- 或者保留但补 `alias C:/wwwroot/yct-v2/apps/web/public/legacy-assets/__variants__/;`、去掉重复的 `expires 1y`，并把它加进 `web-build-artifact.ps1` 的拷贝清单 + `yct-root-locations.conf` 的 include。

另建议给 `scripts/check-web-deployment-smoke.ps1` 加一条变体 200 检查：现在它完全不覆盖 `/legacy-assets/__variants__/`（只有 `/map`、`/sw.js`、markers 等），上面的 404 陷阱在验收阶段发现不了。

### 5.3 未发布内容会不会被带出去

- 生成器读的是**磁盘目录**（`scripts/generate-content-image-variants.mjs:36-38`），与内容仓储的发布态无关。所以"草稿封面"只要提交进 `apps/web/public/legacy-assets/data/content_banner/` 就会出变体。
- 但同一份原图本来就在 `public/` 下可直接匿名访问（实测 200 + 10.4MB），所以**增量暴露 = 0**：变体没有让未发布素材变得可访问。
- 真正新增的是两点，均为中/低：
  1. 变体清单被打进客户端包：`apps/web/lib/content-image-variants.ts:2` 直接 `import` 整个 JSON，实测首页 chunk `chunks/1677-*.js` 里含 112 条变体路径 + 全部源文件名（37KB raw / **9.8KB gzip**）。等于把 content_banner 目录清单公开给任何人，并给首屏 JS 加约 10KB。建议只注入首页实际用到的源，或改成按需接口。
  2. `immutable` 一年：素材下架后浏览器/CDN 仍可能继续供图最长一年。按内容哈希命名，风险可控，但"紧急撤图"会失效，运维文档需要写清。

---

## 6. 信息流里 2 张 wiki 远程封面 + 1 张 content 封面

### 6.1 实测行为（合并态，1440 DPR1 与 390 各视口一致）

```
/_next/image?url=/legacy-assets/content/res/250722/施工+0.png&w=384   → 200, 45.9KB, 0.19s（冷）
/_next/image?url=https://shangxiaoguan.top/wiki/lindong-station.jpg  → 504, 7.02s
/_next/image?url=https://shangxiaoguan.top/wiki/jinhua-airport.jpg    → 504, 7.02s
```

7.02s 精确命中 Next 图片优化器的上游 7s 超时；超时后浏览器按 `onError` 回退原图。

### 6.2 但这不是本 PR 引入的

基线（只有 #163）同样会对这两张远程封面发优化器请求——来自既有的 LQIP 阶梯 `buildProgressiveImageOptimizerSrc`（基线实测：390 DPR2/DPR3 有 `w=64` 的 504；1440 DPR1 对 hero 原图有 `w=128/w=64`）。本 PR 的变化只是：

- 前景从原图改为 `w=384`，失败后阶梯再补一次 `w=64` → **每张失败远程图从 1 次超时变 2 次**（服务端多一次 7s 抓取）；
- 986KB 的本地 content 封面反而从原图直出变成 45.9KB 的优化图，**明显变好**（你观察到的"1MB PNG 7s 超时回退 1.9MB"在本机没复现：冷请求 0.19s / 45.9KB；2 核生产机冷启动 sharp 可能超 7s，属于容量问题而非本 PR 逻辑问题）。

### 6.3 判断：不阻塞，另开 issue

理由：失败路径在基线就存在；本 PR 让 1 张变好、2 张各多一次 7s 重试，且都在首屏下方、有固定比例槽位，不产生 CLS。建议单独开一条 issue，内容建议写成：

> 信息流封面中非 `content_banner` 来源（2 张 wiki 远程图 + content/res 下的历史图）仍走运行时优化器：远程图 7s 超时后回退原图。计划：把这些封面收进 `content_banner`（或建 `content-assets` 变体目录）纳入同一套预生成；短期可让 `FeedList` 在没有命中 manifest 时不传 `maxDisplayWidth`，避免把非变体源交给优化器。

---

## 7. 建议顺手改（不阻塞）

1. **LQIP 阶梯仍然对变体本身走优化器**（中）：`progressive-image.tsx:169-180` 在命中静态变体后仍以 `ladderBaseSrc = 390 变体` 调 `buildProgressiveImageOptimizerSrc`，实测产生 `/_next/image?url=...__variants__/390/...` 的额外请求（1.2KB / 6.5KB / 13.5KB）。注释里"两套路径不叠加"只对前景成立。3 行修法：`startLadder` 里 `if (!optimize || responsiveSrc) return;`。
2. **`sizes` 与真实渲染宽不符**（低）：见 §4 第 1 点，源于既有 390 横向溢出。
3. **部署恢复策略**（低）：`docs/DEPLOYMENT.md:338` 的 `legacy-assets` 是"包覆盖 + 旧目录回填"，会让历史变体残留（哈希命名，无害），但服务器上不会跑 `content:images:check`，需靠 `--prune` 或定期清理。
4. **打包编码**（低）：变体文件名带中文，新增 112 个非 ASCII 条目，必须保持 `-mcu=on`（`web-build-artifact.ps1:1592`）；走 `Compress-Archive` 兜底分支时仍可能乱码 → 变体 404 → 静默回退原图。

---

## 8. 复现步骤

```bash
# 被测：先 #163 再 #168
git worktree add /tmp/sim/merge -b sim/merge-163-168 refs/remotes/pr/163
cd /tmp/sim/merge && git merge refs/remotes/pr/168
# 冲突：apps/web/components/progressive-image.tsx、apps/web/app/dev/controls/controls-inventory.json
# 按 §3.1 合并 optimizerSrc / props / deps；然后
pnpm ui:controls:sync && git add -A && git commit
pnpm build && pnpm typecheck && pnpm content:images:check

cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static
cd apps/web/.next/standalone/apps/web
PORT=3300 HOSTNAME=127.0.0.1 YCT_RUNTIME_ROOT=/tmp/sim/runtime node server.js
# 再按 §1 的方式用 headless Chrome 采 Network.*，或直接
curl -sI 'http://127.0.0.1:3300/legacy-assets/__variants__/390/data/content_banner/25报告头图.png.c5d0e4fb.webp'
```
