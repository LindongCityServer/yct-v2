# 性能 issue 草稿评审报告（8 份）

- 评审对象：`/trae/shared/agv2_328abaa6770a353a29ed15a79931324ef70f2530/perf-issue-drafts/` 下 8 份草稿
- 评审仓库：`yct-v2`（`/workspace/yct-v2-zlmykf18`，HEAD `1fd29a0`）
- 评审日期：2026-12-17
- 评审方式：**只读**。未改草稿、未改代码、未建分支、未 push、未创建或评论 issue。除读代码外，另在生产域名做了只读 GET/HEAD 与 TLS 协商探测用于交叉验证（命令与结果见第 2 节）。
- 结论口径：**通过**＝可进入发布流程（仍需消化"合并前必修"）；**打回**＝需重写/补充后复审。

---

## 1. 逐项结论表

| # | 草稿 | 结论 | 一句话理由 | 阻断级问题数 |
| --- | --- | --- | --- | --- |
| 1 | `font-subsetting-issue-draft.md` | **打回** | 未交代 `chill-jinshu-song-wide-bold.woff2` 与 #127 删除原因，且 Chill 仍规划输出 woff2，可能重现同一缺陷；缺 POI/站点名覆盖口径与运行期缺字检测 | 2 |
| 2 | `homepage-image-governance-issue-draft.md` | **通过** | 实测数字与仓库逐项吻合（13 张 / 29,542,411 B / 最大 10,414,068 B），方案避开已知 7s 超时优化器；补 2 处执行缺口即可合入 | 0 |
| 3 | `01-json-compression-and-cache-scope.md` | **通过** | 压缩缺失与 `no-store` 覆盖均已在生产复现；前缀白名单 + 未知默认 no-store 的安全设计正确；需补隐私前置条件与单一口径来源 | 0（1 项高） |
| 4 | `02-transit-network-health-cache.md` | **通过** | 行号与实现逐条对齐，生产 TTFB 复测 4.80–4.98s 佐证量级；A→B→C 分期克制；需补 SWR 并发实现细节 | 0（1 项高） |
| 5 | `map-ssr-shell.md` | **打回** | 把有 3s 网络探测的 `readUnminedMapMetadata()` 当"内存缓存"读，与本稿"TTFB ≤500ms"验收自相矛盾；9 张 preload 的中心点来源未定义 | 2 |
| 6 | `markers-tile-decoupling.md` | **打回** | 一个 issue 混入阻断热修 + 前端重构 + 接口 + 代理 + SW + nginx（约 10 人日），且与 01/07 稿争同一文件 owner；"512 张 / 128MB"算术不成立 | 2 |
| 7 | `http2-enablement-on-nginx.md` | **通过** | 落地位置（宝塔 vhost）、4 个 Stage 跨窗口、<1 分钟回滚、排在 CSS 拆分之前四项齐全；实测 ALPN 仅协商 http/1.1，前提成立 | 0（1 项中） |
| 8 | `global-css-route-splitting.md` | **打回** | 文件数与字节数已核对无误，但把 806KB 标成"生产压缩后"（实测 gzip 181,579 B），验收 #1 因此不可判定；缺 go/no-go 闸门与跨稿 owner | 1 |

> 打回 4 份（1、5、6、8），通过 4 份（2、3、4、7）。通过的 4 份均附"合并前必修"清单，未消化前不建议直接发布。

---

## 2. 我做了哪些独立复核（可复现）

在生产域名做的只读探测（本机 `curl 8.14.1 / nghttp2 1.64.0`，经出口代理但 TLS 端到端，证书为 `Let's Encrypt CN=YR1`，非中间人）：

| 断言（来自草稿） | 复测结果 | 结论 |
| --- | --- | --- |
| 线上仍是 HTTP/1.1 | `curl -sv --http2` → `ALPN: server accepted http/1.1`、`using HTTP/1.x`、`http_version=1.1` | 成立（`http2-enablement` 前提为真） |
| 上游瓦片站当前是 webp | `HEAD /tiles/zoom.0/0/0/tile.0.0.webp` → `200 image/webp Content-Length: 11900`；`tile.0.0.jpeg` → `404` | 成立（`markers` 的 404 归因为真） |
| markers 582KB 且无压缩 | `GET /api/map/markers` → 582,185 B，**无** `content-encoding`（已带 `Accept-Encoding: gzip`） | 成立 |
| markers 被强制 no-store | 响应头 `cache-control: no-store, max-age=0, must-revalidate` | 成立 |
| `search/wiki` 的 `s-maxage=300` 被覆盖 | 代码 `route.ts:21` 写 `public, max-age=60, s-maxage=300, swr=600`；线上返回 `no-store` | 成立，且**反证了 middleware header 覆盖 Route Handler 的假设** |
| `unmined-regions` 的 300/3600 被覆盖 | 代码 `route.ts:42-46`；线上 `no-store` | 成立 |
| network-health p50 6.30s | 3 次采样 TTFB 4.80 / 4.91 / 4.98 s（温暖进程） | 量级成立；p95 35.5s 未复现（样本少、非冷启动） |
| CSS 共 11 个文件 / 1,058,998 B | `wc -c apps/web/app/styles/*.css` = 1,058,998；`layout.tsx:24-34` 恰好 11 条 import | 成立 |
| CSS gzip 合计 184,102 B | 逐文件 gzip -9 求和 = 181,579 B；整体 `cat｜gzip -9` = 171,242 B | 偏差 1.4%，可接受 |
| 字体 gzip 各约 5.5MB / Chill 10.3MB | Regular 5,550,121 / Medium 5,588,175 / Bold 5,586,120；Chill 10,828,460；原始合计 49.19MB | 成立（Chill 实为 10.83MB，草稿 10.3MB 略低） |
| 首页封面 13 张 28.17MiB | 13 个文件 29,542,411 B；最大 `25报告头图.png` 10,414,068 B | 成立 |

代码侧逐条核对（行号抽查全部命中，误差 ≤3 行）：`proxy.ts:16-26/31-43/47-50`、`10-base.css:2-8/10-16/18-24/26-32/34-40/43-49/51-57/62/147/5606-5612`、`layout.tsx:24-34/37`、`operations-home.tsx:242-250/596-602`、`progressive-image.tsx:10-15/34-45/68-76`、`map-stage.tsx:1424-1472/1456/1863-1869/4034-4061/4225-4254/8841-8849`、`tile-providers/route.ts:31-33/66-82/84-90`、`unmined-map-metadata.ts:15-22/106-125`、`map-tile-templates.ts:51/80-84`、`tile-proxy/route.ts:68-92/201-205/211-236`、`markers/route.ts:48-67/70-105/122/331-416`、`transit-network-health.ts:28/133-139/141-155`、`server-cache.ts:22-35`、`transit-network-planning-data.ts:25/48-56/67/77`、`runtime-config.ts:432`、`app-shell.tsx:199`、`sw.js:120`、`scripts/checks/app-styles.ts:10-18`、`verify-metro-wayfinding-features.ts:1730`、`ci.yml:35-63`。

无法复核的项：草稿内 `file:///workspace/yct-v2-ncf4b0x0/...` 是起草时另一个沙箱的绝对路径，本环境不存在（不影响结论，但**发布前必须换成仓库相对路径 + 行号**，否则读者点开即 404）。仓库为单条 squash 提交（`git log` 仅 1 条），**#127 与 woff2 删除历史无法从 git 自证**，只能以当前工作树状态（仅有 `.otf`、无 `.woff2`）为准。

---

## 3. 逐项评审

### 3.1 `font-subsetting-issue-draft.md` —— 打回

**先说通过的部分**：第 2 节根因的行号全部准确（6 个 `@font-face` 定位、`:62` 的全局字体赋值、`material-renderer.ts:192-207/253-264`、`telegraph-renderer.ts:297-312`、`material-glyph-browser-assets.ts:30-56`）；"服务端必须继续用全量字体、浏览器才用子集"这个判断是关键且正确；`Material Symbols`（312,308 B）与 `Noto Sans Mongolian`（374,732 B）排除在范围外也有依据；回滚路径清晰。

**打回原因（阻断级）**

1. **【阻断】完全没交代 woff2 现状与 #127。** 仓库当前 `apps/web/public/fonts/` 下只有 `chill-jinshu-song-wide-bold.otf`（15,931,456 B），**不存在任何 `.woff2`**；`10-base.css:45` 也只声明 `.otf`。草稿 §1.2 直接把它列入"要生成 woff2 分片"的输入，却没有说明"该字体的 woff2 曾因 format 14（cmap）不合法在 #127 被删除"。若照此实施，`fonttools` 很可能再次产出同样非法的 woff2，浏览器整族回退 —— 这是把一个已经踩过的坑原样再踩一遍，且草稿的风险表完全没有这一行。

2. **【阻断】子集覆盖口径自相矛盾，"POI/站点名"是否覆盖读不出来。**
   - Step 1（`:110-115`）写"未出现的 cmap 字符按 Unicode 顺序补齐"、Step 4 校验"并集等于源字体 cmap" → 这是**全 cmap 覆盖**设计。
   - 但 §1.3、§4 的收益叙述和"每页 2–4 片/字重"是按**页面语料子集**讲的。
   - 两套口径的差别决定了完全不同的问题：若真是全覆盖，POI/站点名（运行期数据，来自 BDSLM 与内容库，**不在 `apps/web/**` 源码里**）自动安全，语料只影响分桶顺序；若实施者按语料子集做，首页之外会出现大面积回退字体。评审要求：明确写"**分片并集 = 源字体完整 cmap；语料只决定分桶顺序，不决定覆盖范围**"，并加一条用真实 POI/站点名语料（含生僻字、蒙文、繁体、全角符号）跑的用例。

3. **【高】没有 `unicode-range` 回退链说明。** 草稿只保留 `font-display: swap`。缺：某个分片 404/超时/被拦截时，该 `unicode-range` 段落到哪个字体（`--yct-font-family-harmony` 的第二位 `system-ui` 是否覆盖）、swap 期间的字形宽度差如何用 `size-adjust`/`ascent-override` 补偿、以及"分片到达顺序不同导致同一段文字二次换字"的可接受次数。风险表里只有一句"必要时 `size-adjust`"，不足以实施。

4. **【高】缺"渲染后缺字检测"。** 现方案（Step 5.2）是"可见文本逐字与**源字体 cmap** 比对"——这是生成期断言的重复，测不出"字形存在但分片没下发/被缓存挡住"的真实线上缺字。需要补：浏览器侧逐字符 `document.fonts.check()` 或"用目标字体与 fallback 各测一次 advanceWidth，差异即视为缺字"的巡检，并给出样例路由与通过阈值。

5. **【高】"新字如何扩子集"没有闭环。** 生成是手动的（`fonts:web:sync` 只在开发/发布机跑），CI 只跑 Node 校验。因此**字体源升级或内容新增后，manifest 与产物会静默过期**。必须补：`manifest.json` 记录源字体 SHA-256，`verify-web-font-subsets.mjs` 断言"当前源字体 SHA == manifest 记录值"，否则构建直接失败并提示重跑 sync；同时写清"新增内容字符不需要重建（已在 cmap 内）/ 换字体源必须重建"。

6. **【中】验收数字自相矛盾。** 草稿自述"每页 2–4 片/字重、单片 55–67KB、3 个字重"，最坏 4×67×3 ≈ 804KB，却把首页硬指标定为 ≤700KB。要么把每页分片上限收紧到 3，要么把目标改成 ≤850KB，二者必须对齐。

7. **【中】Canvas 度量给出"或"而不是决策。** Step 3.3 / 风险表都是"等待 `document.fonts.load` **或**改用服务端度量"。物料工作台排版口径是硬约束，不能留二选一给实施者，必须指定一个并给出回归方法（服务端 PNG 哈希对比）。

8. **【低】工具链偏离仓库约定。** 仓库脚本体系是 Node/tsx（`scripts/*.mjs|ts`），本方案引入 Python + fonttools venv。CI 不需要 Python 这点写清楚了，但需在 `docs/DEPLOYMENT.md` 或 README 记录"开发/发布机需 Python 3 + fonttools"，否则下一个人无法复现分片。

9. **【低】`fonts:web:check` 同时进根 `build` 与 `apps/web` 的 `next build` 前钩子**，会执行两次（根 `build` 先 `pnpm -r build`）。与图片稿同样的问题，建议只在 `apps/web` 前置执行一次。

**合并前必须补的内容**：①`woff2` 现状 + #127 结论 + Chill 是否可安全转 woff2（转不了就保留 `.otf` 只做 HarmonyOS/Telegraph）；②全 cmap 覆盖口径 + 运行期语料用例；③`unicode-range` 回退链与失败降级；④运行期缺字巡检；⑤manifest 源 SHA 校验与"何时必须重建"；⑥统一每页分片预算与 ≤700KB 目标；⑦Canvas 度量单一方案；⑧工具链记录。

---

### 3.2 `homepage-image-governance-issue-draft.md` —— 通过（附合并前必修）

**核对结果**：证据链是 8 份里最扎实的：13 张 / 29,542,411 B / 最大 10,414,068 B（占 35.3%）全部精确；`operations-home.tsx:242-250`（hero）与 `:596-602`（信息流）定位准确；`ProgressiveImage` 的 `maxDisplayWidth` 缺省即原图（`progressive-image.tsx:68-76`）判断正确；`20-layout.css` 的 `76px / aspect-ratio: 4/3` 确认为 76×57；`image-placeholder.ts:8-17` 的"7 秒超时"注释确实存在；`sharp@0.34.5` 在 `apps/web` 且 `serverExternalPackages` 已含 `sharp`（`next.config.mjs:30-31`）。"不用 `/_next/image` 作主路径"的决策有线上依据，方向正确。

**合并前必修**

1. **【高】"变体长缓存"没有落到改动清单。** 风险表写"nginx/Next 对 `__variants__` 设置长缓存"，但 §3 文件清单里没有 `next.config.mjs` 的 `headers()`，也没有 nginx 片段。实测 `next.config.mjs:38-64` 只给 `sw.js` 设头，Next 对 `public/` 静态文件默认是 `max-age=0`。若不补，文件名带哈希也拿不到一年缓存，"二次访问 0 原图字节"只是碰巧成立。必须补 `headers()`（`source: '/legacy-assets/__variants__/:path*'`, `public, max-age=31536000, immutable`）或 nginx 等价 location。
2. **【中】`ProgressiveImage` 自动解析 manifest 的行为要写成规格 + 用例。** "未显式传 `placeholderSrc` 时由组件按同一 manifest 解析 32px"会让组件对**所有**图片引入一次 manifest 查表；地图/POI/Markdown 插图必须保持原行为。需明确"仅当 `responsiveWidths` 存在且 manifest 命中时才介入"，并加一条回归用例。
3. **【低】`legacy:assets:download` 与 `__variants__` 的关系需要一句确认。** 我查了 `scripts/download-legacy-assets.ts`，未见对目标目录的删除逻辑，风险不大；但草稿把它写成"下载后自动重建"，应补"下载脚本不得清理 `__variants__`"的显式约束，避免以后改脚本时误删。

其余维度无问题：范围严格限定在首页两条链路 + 生成物，明确不做全站迁移与 CDN；验收 16 项均可量化；回滚只是还原两处传参 + 两个新文件；工作量 4–5 人日与改动面匹配。

---

### 3.3 `01-json-compression-and-cache-scope.md` —— 通过（附合并前必修）

**核对结果**：核心结论我全部在生产复现——20 个接口无 `Content-Encoding`、`markers` 582,185 B、"middleware 设置的 header 覆盖 Route Handler"（`search/wiki` 代码 `s-maxage=300`，线上 `no-store`）。`proxy.ts` 的三类例外（`:31-43` 公共 API、`:47-50` 带 `version` 的瓦片代理、`:13` SW）与描述一致；`deploy/nginx/yct-root-locations.conf` 确认**无任何 gzip 指令**；"压缩责任放 nginx、应用层只负责缓存策略"的分层是对的。

**私有接口是否会被误缓存**：设计上安全——`resolveApiCachePolicy` 对未知 `/api/*` 默认 `private-no-store`，且 `alwaysNoStore` 前缀先于 public 前缀匹配，所以 `/api/travel/ticketing/*` 不会被 `/api/travel/journeys` 之类吞掉。我逐条比对了 198 个 route：公共前缀下**没有**发现会被顺带放开的私有子路径。

**合并前必修**

1. **【高】`/api/map/poi-submission-images/[imageId]` 的隐私前置条件缺失。** 这是我发现的**遗漏关键风险**：该路由（`route.ts:6-19`）按 id 直出投稿图片，**不校验投稿是否已发布**，且已声明 `public, max-age=31536000, immutable`。现在它被 `proxy.ts` 的 `no-store` 遮盖；一旦按 3.4 解禁，未审核的用户投稿图会被浏览器/CDN 缓存一年。必须先确认"只服务已发布图片"，否则把它从 3.4 剔除、或改成 `private, max-age=60`。
2. **【中】两份白名单会漂移。** 应用侧 `api-cache-policy.ts` 与 nginx 正则 location 是两套独立清单（3.3 表 / 4.1 正则）。必须单一来源：要么 nginx 用统一前缀（如 `/api/public-cacheable/` 重写），要么加一个校验脚本断言两份清单逐项相等。
3. **【中】`/api/theme/ldpass` 的改动没进文件清单。** 该路由**所有分支**都调用 `markResponseNoStore`（`route.ts:22/40/42`），全仓共 18 个路由在用这个 helper。3.3 把它列为 public，但 §3.1 文件清单没提它，实施时极易漏改而"看起来解禁了其实还是 no-store"。
4. **【中】`search/wiki` 两个分支不一致。** 空查询分支（`route.ts:12`）只有 `max-age=60`，缺 `s-maxage`/`swr`，也缺 `X-Robots-Tag`。3.3 说"保留现有"会把这个不一致固化。
5. **【中】只有纯函数单测，缺"真实响应头"断言。** 4.5 只测 `resolveApiCachePolicy` 的返回值。真正的风险是"middleware 仍覆盖"或"某个 else 分支忘了加头"。需加集成断言：对 3.3/3.4 每个路径请求一次，断言 `cache-control` 与 `content-encoding` 符合预期（这也正好把 5.1 的验收自动化）。
6. **【低】3.2 私有清单漏了 `/api/operations/legacy-wordpress/[postId]`。** 因默认 no-store 兜底不会造成误缓存，但清单不全会让后续读者误判"这些是全部私有接口"。
7. **【低】4.1 的 nginx 正则包含 `/api/map/tile-proxy`**，但 `gzip_types application/json` 下对图片无效，留在正则里只是噪音，建议删掉以免与 06 稿的瓦片代理改动纠缠。

---

### 3.4 `02-transit-network-health-cache.md` —— 通过（附合并前必修）

**核对结果**：行号命中率最高的一份。`route.ts:4` 与 `:6-8`、`page.tsx:12`、`transit-network-health.ts:133-139/141-155/145/146/28`（`catchmentRadius = 600`）、`server-cache.ts:22-35`（失败恢复旧 entry 并抛出）、`transit-network-planning-data.ts:25/48-56/67/77`、`runtime-config.ts:432`（`?? 6000`）全部一致；"数据有缓存、计算没缓存"的判断正确；`analyzedAt` 每次变化导致无法做稳定 ETag 的分析也对。生产 TTFB 复测 4.80–4.98s，与"秒级、无缓存"一致。

**合并前必修**

1. **【高】5.1 的 SWR 示例代码有并发缺陷，不能照抄。** 问题点：stale 分支里 `entry.promise = loader().then(...)`，而 `.then` 内部把 `entry` **整体替换**成新对象；随后 `.finally` 用 `entry?.promise === tracked` 清理，此时 `entry` 已换对象、条件恒假，promise 永远不会被清掉；同时"过期但仍在 stale 窗口"与"首次无值"两条路径对 `entry.promise` 的判定不一致，并发下可能触发重复刷新。请改成"单飞 promise + 版本号（generation）"的写法，并补 3 条并发用例：①10 并发命中缓存只算 1 次；②stale 期间 10 并发只触发 1 次后台刷新；③刷新失败后旧值仍可用且 error 不抛给请求方。
2. **【中】预热依赖 `/api/health` 被调用。** `scheduleQqBotMaterialWarmup` 的模式（`qq-bot-material-warmup.ts:15-26`）确实存在，但若该实例无人调 `/api/health`（例如只被 nginx 反代、探活走 TCP），冷启动首请求仍是 5s。草稿给了"有预热 ≤1s"，请补一句"无预热时的可接受上限"或"在发布冒烟脚本里固定请求一次 `/api/health`"。
3. **【低】`page.tsx:9` 应为 `:6`。** 页面 `export const dynamic = 'force-dynamic'` 在 `page.tsx:6`，`:9` 是 `generateMetadata` 的结束大括号。
4. **【低】6.2 的"逐字段一致"要在固定 fixture 上做。** 对线上接口做 `jq -S` 再 diff，会被数据实时变化干扰；草稿已提"纯函数 fixture 测试"，请把线上 diff 从验收主项降为辅助项。

其余维度良好：A→B→C 分期把"低风险收益"和"高成本改造"分开是这 8 份里最克制的范围控制；负缓存 30–60s 与 `sourceMessage` 可诊断的设计合理；回滚是单文件改动；工作量 4.5–6.5 人日与"网格索引 + 一致性 fixture"匹配（偏紧但可接受）。

---

### 3.5 `map-ssr-shell.md` —— 打回

**通过的部分**：`map/page.tsx:9-15`、`map-stage-loader.tsx:6-19`（`ssr:false` + 文字 fallback）、`app-shell.tsx:199` 的 `fetch('/api/account/status', {cache:'no-store'})`、全仓 `preconnect`/`dns-prefetch` 0 命中、`map-stage.tsx` 顶层 import `html-to-image`/`lz-string`/`qrcode` —— 全部复核为真。"分享依赖拖累首包"与"瓦片源发现太晚"两条根因成立且有价值；"preload 必须排在格式修复之后"的顺序判断正确。

**打回原因（阻断级）**

1. **【阻断】把有网络探测的元信息读取当成"内存缓存"，与本稿验收直接冲突。**
   - 草稿 §3 / §4.2 / §6 反复写"`readUnminedMapMetadata()`（已有 5 分钟缓存）"、"SSR 只读内存配置与 5 分钟缓存的元信息，**禁止在 SSR 里 fetch 瓦片**"。
   - 实际实现：`unmined-map-metadata.ts:106-125` 在缓存未命中时执行 `fetch(..., { cache: 'no-store', signal: AbortSignal.timeout(3000) })`。**冷启动第一次渲染 `/map` 会同步阻塞最多 3 秒**（且失败负缓存还要等满超时）。
   - 这与本稿自己的验收项"`/map` HTML TTFB p95 ≤500ms（同机部署）"、"骨架绘制 ≤2.0s"直接矛盾，属于实施方案级错误。
   - 必须补：给元信息加一个**非阻塞读**（新增 `peekUnminedMapMetadata()` 只读缓存，未命中返回 `undefined` + 触发后台刷新），SSR 只用 peek 值，未命中就渲染骨架 + 依赖客户端；并把"SSR 阶段零网络调用"写成可断言条件（例如 SSR 单测 mock fetch 必须 0 次调用）。
2. **【阻断】"当前中心位置 9 张瓦片 preload"缺少中心点来源定义。** `mapView` 是客户端状态（还涉及 `localStorage` 持久化的 provider/视图），SSR 无法可靠得知用户将看到哪 9 张。若按"默认视图"猜，用户上次缩放/平移过就会 preload 9 个用不上的 URL，**反而抢占首屏带宽**，而验收项"首屏瓦片 preload 数 = 9"却会被判为通过。必须定义：中心点来自 URL query（并给出无 query 时的默认值）、或明确只 preload `zoom=defaultZoom` 的 1 张、或直接删除 preload 只保留 `preconnect`（我倾向先只做 `preconnect`，收益确定、风险最低）。

**其他需要补的**

3. **【高】R2 与"明确不做"脱节。** R2 把"壳层不可缓存（`layout.tsx:37 force-dynamic` + `proxy.ts` no-store）"列为根因，但 §3 又写"明确不做：不改 `proxy.ts` 的 no-store"。根因列了却不修、也不说明为什么可以接受，读者会以为收益包含"HTML 可缓存"。请把 R2 标注为"本 issue 不修，收益不计入"，或删掉。
4. **【中】"568KB 源码规模 chunk"口径不明。** `map-stage.tsx` 实测 579,744 B（源文件），构建后 chunk 体积未测。验收"首包 JS 较基线下降 ≥20%"必须先把基线测出来，现在写"基线待记录"等于不可度量。
5. **【中】校验脚本用类名断言太脆。** `grep -c map-stage-skeleton` 一旦重命名类名就失效（这正是 CSS 稿里 `app-styles.ts` 踩过的坑）。建议断言 DOM 结构（`[data-map-skeleton]`）+ 尺寸 + `preconnect` 的 href 等于运行时瓦片源。
6. **【中】缺视觉基线前置。** 仓库 `.screenshots/` 被 `.gitignore:10` 忽略且当前不存在；骨架与真实布局像素级对齐必须有基线才能验收，本稿未提，"视觉核对 1.5 人日"无法落地。
7. **【低】"约 6 人日"对 5 个切片偏紧**，尤其"SSR 注入 + 初始模板"要和 06 稿共享 `map-stage.tsx:1863-1869` 的同一处改动，联调成本未计。

---

### 3.6 `markers-tile-decoupling.md` —— 打回

**通过的部分**：证据与根因质量很高，且我全部复现——`map-stage.tsx:1424-1443` 五个请求 `Promise.all`、`:1445-1453` 顺序 `await`、`setTileResponse` 在 `:1456`、`loadStatus` 在 `:1463-1472` 要求三者全 ok、`visibleTiles` 依赖 `tilesVisible && tileTemplate`（`:4034-4061`）；`markers/route.ts:48-67/70-105/122/331-416`（每请求重建道路图 + 每请求 await 落盘 582KB）；`tile-providers:31-33` 在返回模板前等待探测；`unmined-map-metadata.ts:15-22` 的 5min/30s/3s 三元组；`map-tile-templates.ts:51` 默认 `jpeg`；`tile-proxy:211-236` 的 300/3600；`sw.js:120` 跨源直接 return；`<img className="unmined-tile">`（`:8841-8849`）无 `onError`。上游 webp 200 / jpeg 404 也实测确认。**"先修格式再切代理"的顺序要求正确**，严重级别标"阻断"也正确。

**打回原因（阻断级）**

1. **【阻断】范围越界：把阻断级热修和 10 人日的架构改造捆在一个 issue。** 2.0 是"瓦片全 404、底图全空"，属当天必须合的 P0；2.1 前端状态解耦、2.2 新接口/ETag/落盘异步化/proxy 白名单、2.3 代理切换 + LRU + in-flight + SW 缓存 + nginx gzip，任何一项延期都会让 2.0 一起卡在路上。必须拆：**2.0 独立 P0（1.5 人日内、可单独回滚）**，其余另开 issue。这也是本稿"2.0（阻断，必须先合）"自己写下的要求，但没有在交付形态上落实。
2. **【阻断】三处同一文件 owner 冲突未解决。**
   - 本稿 2.2.4 要在 `proxy.ts` 白名单化 `/api/map/*` 只读 GET；
   - `01-json-compression` 稿要新建 `lib/api-cache-policy.ts` 统一所有 API 策略（会重写 `proxy.ts:16-26`）；
   - 本稿 §3 与 `01` 稿 §4.1 都要改 `deploy/nginx/yct-root-locations.conf`（一个加 JSON location、一个加 gzip），`http2` 稿 Stage 3 还要在同一文件把 `proxy_pass` 改成 `upstream`。
   - 三个 PR 同改两处文件且实现机制不同，必然冲突。必须指定唯一 owner：建议 **`proxy.ts` 归 01 稿**（本稿只声明需要的 public 前缀），**nginx 归 01 稿**（本稿只依赖"JSON 已压缩"这一前提）。

**其他必须补的**

3. **【高】"LRU（512 张 / 约 128MB）"算术不成立。** 瓦片实测约 12KB/张，512 张 ≈ 6MB；128MB 对应约 1 万张。请二选一并写清：512 张 ≈ 6MB（够覆盖约 2–3 个视口层级）或 1 万张 ≈ 128MB（需评估内存）。这个数字会直接进实施。
4. **【高】把探测超时 3s→8s 的副作用没算全。** 本稿说"探测已移出响应关键路径"，但那只对 `tile-providers` 成立；`tile-proxy` 的 `resolveSourceTemplate`（`:201-205`）仍然 `await readUnminedMapMetadata(...)`。超时放宽到 8s 会让**代理路径冷缓存时最坏等 8s**，而本稿又把"默认静态源改走代理"作为 2.3。必须同步把 `tile-proxy` 改成 peek/短超时，否则 2.3 会让首屏更慢。
5. **【中】2.0 步骤 1 让运维写死 `YCT_UNMINED_TILE_FORMAT=webp` 与仓库既有约定冲突。** `.env.example:95` 该项为空，`docs/MAP_INTEGRATION.md:41-49` 明确写"跟随 `imageFormat`，不需要改代码或环境变量"。写死等于把动态探测退化成硬编码，站点下次换格式又是整层 404（虽然留了候选链）。建议把 env 定位为"应急覆盖"，主修负缓存（30s→5s）+ 失败重试 + 非阻塞探测；env 只在灰度期临时使用并在验收后清空。
6. **【中】`docs/MAP_INTEGRATION.md` 只改 `:37` 这一句。** 同文件 `:41-49` 已经正确描述了"跟随 imageFormat"的现行为，草稿写"更新 `:36-49`"容易把正确段落一起改写。
7. **【中】代理命中率指标未区分首访/复访。** 验收写"代理命中率 ≥90%"，但 SW 只接管同源且**首访时 SW 尚未接管**、LRU 也是空的，首访命中率必然接近 0。请拆成"复访 ≥90%""首访 LRU 命中 ≥ 同视口重叠部分"，否则指标不可判定。
8. **【低】2.1 提到 `/api/map/unmined-regions` 改为与 tileTemplate 并行**——该 effect（`:4225-4254`）依赖 `tileTemplate`，本质是"等 tile 模板"，不是"等 markers"；表述应改为"解除与 markers JSON 的串行"，避免实施者去改错的依赖。
9. **【低】工作量约 10 人日 + 缓冲 1 人日**，对四块耦合改造仍偏紧；拆成 2.0（1.5）+ 其余（8）后更可估。

---

### 3.7 `http2-enablement-on-nginx.md` —— 通过（附合并前必修）

**核对结果**：四项"重点必查"全部满足：
- **宝塔 vhost 落地**：明确写"仓库内无 `listen`/`http2`，片段只是被 include 的 location 文件（`yct-root-locations.conf:1`）"，主改动落在 `C:\BtSoft\nginx\conf\vhost\yct.shangxiaoguan.top.conf`，并给出 `nginx ≥1.25.1 → http2 on;` / `<1.25.1 → listen 443 ssl http2;` 两种写法。
- **跨变更窗口**：Stage 1（h2）→ Stage 2（SSE 缓冲）→ 观察 24h → Stage 3（upstream keepalive）→ Stage 4（仓库断言），且引用运行手册硬性规则 6"一次只做一个可回滚变更"（`SERVER_PRODUCTION_CONFIG_RUNBOOK.md:22-23`，已核对原文一致）。
- **回滚**：备份 vhost + proxy 目录（沿用 `prepare-yct-root-migration.ps1:245-251` 的备份结构，已核对）+ `nginx -t` + `reload`，<1 分钟，不触碰代码与 `.yct-data`。
- **排在 CSS 拆分之前**：本稿 §8 与 CSS 稿 §11 双向声明，顺序一致。

另外，草稿诚实标注"线上仍是 HTTP/1.1 属运行时数据、仓库不可复核"；我实测 `ALPN: server accepted http/1.1`、`http_version=1.1`，**前提为真**。`proxy_http_version 1.1` 不是根因的口径说明也是对的（很容易被误改）。

**合并前必修**

1. **【中】漏了"证书自动续期重写 vhost"这一触发条件。** 实测证书签发者是 `Let's Encrypt`，宝塔的续期流程会重写 `#SSL-START/#SSL-END` 段，`listen` 行有较大概率被还原。风险表只写了"面板保存重写"，请补"证书续期/面板 SSL 设置变更后必须复核 ALPN"，并给出复核命令（`openssl s_client -alpn h2` 或 `curl -sI --http2 | head -1`）。
2. **【中】验收 #6（SSE 不被缓冲）命令不可执行。** 现写 `curl -N -s ... -d '{...}' https://.../api/assistant/chat | ts`：缺 URL 路径、缺鉴权（该路由需要会话）、`{...}` 是占位、`ts` 需要 `moreutils`。请给可直接跑的命令或降级为"手工在页面观察逐字输出"。
3. **【低】应写明"本 issue 不改善跨源瓦片并发"。** 实测 `map.shangxiaoguan.top` 同样只协商 http/1.1，而瓦片是跨源直连；h2 只作用于 `yct.shangxiaoguan.top`。这一边界要写清，否则 06 稿的"瓦片请求数/首瓦片时间"指标会被错误归因到 h2。
4. **【低】沿用"~806KB 阻塞样式表"**，与本报告第 4 节的口径问题同源，等 CSS 稿统一后再引用。
5. **【低】Stage 3 要改仓库 `deploy/nginx/yct-root-locations.conf` 的 `proxy_pass`**，与 01/06 两稿同文件。建议在 Stage 3 前先完成 01 的 nginx 改动，避免三次改同一段。

---

### 3.8 `global-css-route-splitting.md` —— 打回（补充口径与闸门，结构与证据保留）

**通过的部分（这份的证据密度是最高的）**：11 条 import 与 1,058,998 B 完全对得上；逐文件字节表与 `wc -c` 逐行一致；5,745 条规则、277 个 `!important` 的大盘估算可信；`!important` 集中在 `30-components`(112)/`70-data`(98) 的方向性判断合理；**校验脚本风险清单全部核对为真**——`app-styles.ts:10-18` 确实非递归且注释明确警告"断言静默失效"、`verify-metro-wayfinding-features.ts:1730` 确实硬编码 `20-layout.css`、`ui-plan.mjs:23-25/350` 与 `ui-breakpoints.mjs:17` 确实已递归、`split-globals-css.mjs` 确实是历史一次性脚本；`.screenshots/` 被忽略且不存在、只有 `admin` 与 `services/faq` 两个嵌套布局、0 个 `*.module.css`、`url()` 共 10 处（5 绝对 + 5 相对）——全部一致。**"`styles/10-base.css` 移到 `styles/core/` 后 `../fonts/` 会断"这个坑抓得非常准**，是这份草稿最有价值的部分。

**打回原因**

1. **【阻断】806KB 的口径标注是错的，导致验收 #1 不可判定。**
   - `§1.1` 写"806KB 与「生产压缩后」同口径，合理"，并在标题与正文使用"806KB（生产压缩后）"。
   - 实测：11 个文件 gzip 合计 **181,579 B（177KB）**；去注释/压空白的估算 **833KB**。也就是说 806KB 只能是"**压缩空白但未 gzip**"的产物，**不可能是"生产压缩后（gzip）"**——两者差 4.5 倍。
   - 验收 #1 又写"首页首屏阻塞 CSS（压缩后）806 KB → ≤250 KB"，#2 写"gzip 180 KB → ≤60 KB"。同一份文档里"压缩后"指两个不同量，实施者无法判定通过与否。
   - 必须统一为三个固定名词：`源字节`（1,058,998 B）/ `未 gzip 压缩字节`（≈806–833KB）/ `gzip 传输字节`（≈180KB），并让每一条验收都写明用哪一个。
2. **【高】缺 go/no-go 闸门，投入与收益未对齐。** 生产实际传输只有 ~180KB gzip。CSS 拆分对 LCP 的真实边际收益**未被测量**，而这是全部 8 份里最大的一笔投入（8.5–14 人日，S3 单块就 3–5 人日）。S0 只"采集记录"，没有"若阻塞 CSS 对 LCP 的贡献 < 阈值则停止/缩小范围"的判定。必须补一个闸门：S0 用 Lighthouse 的"Eliminate render-blocking resources"给出 CSS 造成的估算节省，若 < 0.5s 则只做 S1（整文件迁移）并把 S2–S5 降级为技术债。
3. **【高】与字体稿的改动冲突没有排期。** 字体稿要把 `10-base.css:2-49` 的 6 个 `@font-face` 移到新增的 `05-fonts.generated.css`；本稿要把 `10-base.css` 整体迁成 `core/00-reset.css` 并同批修 5 处 `url('../fonts/...')`。两稿改的是**同一个定义块和同一批相对路径**，且字体稿的"协作冲突点"只提了 `package.json`。必须明确先后（建议先字体、后拆分，因为拆分要重算路径深度）并指定 owner。
4. **【中】验收 #3 与 #1/#4/#5 之间没有换算关系，#3 几乎无收益。** `§1.4` 自己给出 `/map` 需要 306KB 规则文本、`/services/transit-materials` 315KB；而验收 #3 要求"任一路由阻塞 CSS ≤320KB"。扣除 tokens 与 core 后，重路由（map/materials）几乎没有下降空间，却要付全部分拆与视觉回归成本。请把 #3 按路由分组重设（例如 map ≤ 380KB、首页 ≤ 250KB），或明确 #3 只约束轻路由。
5. **【中】"首选：由领域入口组件 import 全局 CSS"缺少可行性证据。** App Router 允许在任意组件 import 全局 CSS，但这些组件多为 `'use client'`，且根布局 `force-dynamic`（`layout.tsx:37`）每次 SSR；组件级 CSS 的 chunk 归属需要 `next build` 产物验证。稿中把它列为"首选"，却只把"构建产物核对"放在 S0 第 2 步、没有"若组件级 import 不生效则退回布局 import"的判定。建议把 S0 扩展成"用 1 个文件做 10 分钟 spike，确认 chunk 归属后再定策略"。
6. **【中】12 个 bridge 组件的 shell 选择器没有清单。** §9.2 说"它们属于 shell 语义，样式必须留在 core"，但没列出这 12 个组件用到的选择器。S2 拆 `core/10-shell.css` 时，这是最容易漏的一类。
7. **【中】`!important` 与 286KB 未命中规则被推到 S5"可选"。** 这两项恰恰是拆分后视觉回归失败的第一大来源（277 个 `!important` 里有跨域覆盖）。建议把"`!important` 归类 + 死样式确认"前置到 S1 作为探针，否则 S3 每块都要返工。
8. **【低】S0 的视觉基线工作量偏乐观。** 要求从单一 `/dev/controls` 扩到 8 路由 × 亮/暗 × 3 断点，还要修 Coverage 采集脚本，却只给 1–1.5 人日。
9. **【低】"压缩后 806KB"这一数字进入 http2 稿**，会连带传播口径错误（见 3.7 第 4 条）。

**打回后必须补的内容**：①字节口径三分法 + 全部验收按口径重写；②S0 的 go/no-go 闸门与 LCP 归因；③与字体稿的先后与 owner；④重算 #3；⑤组件级 import 的 spike 结论；⑥bridge/shell 选择器清单；⑦`!important`/死样式前置。

---

## 4. 跨稿一致性与冲突（重点必查第 5 条）

### 4.1 数字口径

| 项目 | 各稿写法 | 复核值 | 判定 |
| --- | --- | --- | --- |
| CSS 文件数 | 原始描述"10 个"；`global-css` 更正为"11 个 + tokens"；`http2` 用"单一 ~806KB" | 11 个（`layout.tsx:24-34`） | 数量已更正 ✅；"单一"未验证（构建后是否 1 个 link 未知），`global-css` S0 已列核对项 ✅ |
| CSS 源字节 | 1,034KB（1,058,998 B） | 1,058,998 B | 一致 ✅ |
| CSS "806KB" | `global-css` §1.1「生产压缩后」；验收 #1「压缩后」；`http2` 引用 | gzip 181,579 B；未 gzip 估算 833KB | **不一致 ❌**：806KB 不可能是 gzip 后，必须改称"未 gzip 压缩字节" |
| CSS gzip | 184,102 B（180KB） | 181,579 B（逐文件）/171,242 B（整体） | 偏差 1.4%，可接受 ✅ |
| 首页字体 | 11.2–17.1MB | 5.55/5.59/5.59 MB × 2/3 字重 = 11.1/16.7MB | 一致 ✅ |
| 首页图片 | 28.8MB vs 仓库 28.17MiB | 29,542,411 B | 一致（差额解释合理）✅ |
| markers | 582KB | 582,185 B | 一致 ✅ |
| network-health | p50 6.30s / p95 35.5s | 4.80–4.98s（3 次温暖采样） | 量级一致，p95 未复现 ⚠️ |
| 瓦片 | webp 200 / jpeg 404 | 已复现 | 一致 ✅ |

**结论**：只有"806KB 的性质"这一处是真正的口径错误（且被 `http2` 稿二次引用）；其余数字互相一致。CSS 稿的"10→11 更正"做对了，但把 806KB 归因为"生产压缩后"是错的方向性解释。

### 4.2 文件 owner 冲突（必须在发布前裁决）

| 文件 | 想改它的草稿 | 冲突 |
| --- | --- | --- |
| `apps/web/proxy.ts` | `01`（重写 `:16-26` 为策略函数）、`06`（`/api/map/*` 白名单） | 两套机制同时存在 → 后合者覆盖前者。**建议 owner：01**，06 只声明所需前缀。 |
| `deploy/nginx/yct-root-locations.conf` | `01`（加 JSON 正则 location + gzip）、`06`（加 gzip）、`07` Stage 3（`proxy_pass` → `upstream`） | 三处改动同文件。**建议顺序：01 → 06（改用 01 的 gzip）→ 07 Stage 3**。 |
| `apps/web/app/styles/10-base.css`（含 `@font-face` 与 `url()`） | `01`/字体（移走 `@font-face`）、`08`（迁到 `core/00-reset.css` 并改 5 处相对路径） | **建议先字体、后拆分**，拆分时按新路径重算 `url()`。 |
| `map-stage.tsx:1863-1869` | `05`（`initialTileTemplate`）、`06`（2.1 状态解耦） | 两稿自己已声明要同 PR/紧邻合并 ✅ |
| `package.json` / 根 `build` / `ci.yml` | 字体、图片、06、08 四稿 | 各稿都只在"协作冲突点"提了 `package.json`，未排顺序。建议**唯一一次**统一改 build 链。 |
| `docs/MAP_INTEGRATION.md` | `06` | 无冲突 |

### 4.3 依赖顺序（建议合并序列）

```
P0（当天，阻断）
  1. 06-2.0 瓦片格式热修（webp/jpeg 负缓存 + 非阻塞探测）      ← 唯一阻断项
  2. 07-Stage1+2 HTTP/2 + SSE 缓冲（运维窗口，0.5–0.75 人日）

P1（立即收益，互不冲突）
  3. 01 nginx gzip（先拿 5–22× 传输收益）→ 01 no-store 收窄 → 01 每接口缓存头
  4. 02-A 报告级 SWR + 预热 + 负缓存（不依赖 01）

P2
  5. 02-B 网格索引（依赖 4 的测试夹具）
  6. 首页图片变体（独立，可与 3/4 并行）
  7. 字体子集化（依赖 08 的路径决策，或反过来先行）
  8. 06-2.2/2.3 接口瘦身 + 代理切换（依赖 1、3、07-Stage3）

P3
  9. 08 CSS 路由拆分（依赖 07 完成，且必须先过 go/no-go 闸门）
  10. 05 地图 SSR 壳层（依赖 1；preload 部分依赖 1 完成）
```

要点：**07 必须在 08 之前**（两稿已一致）；**06-2.0 必须先于 06-2.3 与 05 的 preload**（两稿已一致）；**01 必须先于 02 的 HTTP 缓存验收与 06 的 proxy 白名单**（01/02 已一致，06 未写）。

---

## 5. 共性问题（8 份通用）

1. **【中】所有草稿内嵌 `file:///workspace/yct-v2-ncf4b0x0/...` 绝对路径。** 该沙箱目录对其他读者不存在，点开即 404。发布前统一改成仓库相对路径 + 行号（如 `apps/web/app/layout.tsx:24-34`），或等仓库有稳定 URL 后再加链接。
2. **【中】"基线待记录"类验收项。** `05`（首包 JS 基线）、`08`（首屏 used/unused 未测）都留了这个口子。基线必须先测、写进 issue，否则验收无法判定。
3. **【低】构建守卫重复执行。** 字体/图片两稿都同时要"根 build 链"和"`apps/web` 的 `next build` 前"，根 build 先 `pnpm -r build`，会跑两遍。建议统一收敛到 `apps/web/package.json` 的前置钩子（现有 `ui-controls-inventory.mjs --check && sync-material-symbols-font.mjs --check` 就是现成范式）。
4. **【低】单实例前提。** `02`、`06` 都涉及进程内缓存与 `.yct-data` 原子写，而 `SERVER_PRODUCTION_CONFIG_RUNBOOK.md:24-25` 明确禁止双实例。两稿都提到了，但建议在 issue 正文顶部加一行硬约束，避免扩容时被忽略。
5. **【低】工作量口径。** 四份大稿合计约 26–33 人日（字体 7 + 图片 4–5 + 02 4.5–6.5 + 01 3.25–5.75 + 06 10 + 05 6 + 07 2–2.5 + 08 8.5–14 ≈ 45–56 人日，其中部分可并行）。建议在总览里给出一条依赖链上的关键路径，而不是逐稿报数。

---

## 6. 未验证事项与原因

| 事项 | 原因 |
| --- | --- |
| 字体分片的真实体积（186KB/字重、55–67KB/片） | 沙箱无 Python/fonttools，且不允许在只读评审中安装；仅能确认源字体 gzip 体积与草稿一致 |
| `#127` 删除 woff2 的提交内容 | 仓库为单条 squash 提交，`git log` 无 #127；工作树仅能证明"当前无 `.woff2`" |
| `next build` 后 CSS 是否为"1 个 806KB 的阻塞样式表" | 仓库无 `node_modules`，未构建（`http2` 稿也自述同样情况） |
| 首页 390px 冷加载 46MB / LCP 24.4s | 需真实移动端限速环境与登录态，本轮只做接口级探测 |
| network-health p95 35.5s | 需冷启动或数据变更触发；3 次采样均为温暖进程 |
| markers 的实际 gzip 收益（107KB） | 服务端未压缩，需本地 gzip 估算（582KB→约 107KB 可信） |

---

## 7. 给发布流程的建议

- **可直接进入发布流程**：`02`（改完 SWR 代码后）、`01`（补隐私前置条件与单一口径后）、`07`（补证书续期复核后）、`02` 之外的 `homepage-image`（补 `headers()` 后）。
- **必须重写/拆分后复审**：`font`（口径与 woff2 风险）、`05`（SSR 阻塞与 preload 中心点）、`06`（拆成 P0 热修 + 后续 issue）、`08`（口径 + 闸门 + owner）。
- **发布前统一动作**：把 8 份草稿里的 `file:///workspace/yct-v2-ncf4b0x0/...` 全部换成仓库相对路径；在总览 issue 里固化第 4.2 节的 owner 表与第 4.3 节的合并序列。
