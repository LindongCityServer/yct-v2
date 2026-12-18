# yct-v2 性能 Issue 技术分析报告（#148–#156）

> 分析对象：yct-v2 当前仓库与生产站点 `https://yct.shangxiaoguan.top`。
> 分析方式：只读代码审查 + 生产响应抽样（2026-12-18）。未修改任何代码。
> 用途：作为「issue 初步结构化处理草案」的技术输入，可按 issue 编号直接拆分工作项。

## 0. 结论摘要

这 9 条 issue 不是 9 个彼此独立的性能点，而是同一条交付链路上的 5 个层次：

| 层次 | 含义 | 对应 issue |
| --- | --- | --- |
| L0 传输层 | TLS / ALPN / HTTP/2 / gzip / 反代缓冲 | #150（压缩部分）、#155 |
| L1 缓存与响应层 | Cache-Control / ETag / 中间件覆盖 / 客户端 fetch 策略 | #150（no-store 部分）、#151、#154 |
| L2 资源资产层 | 字体、图片、CSS、客户端 JS 包体 | #148、#149、#154（payload 部分）、#156 |
| L3 服务端计算与数据层 | 线网健康度计算、markers 快照、读模型缓存 | #151、#154（数据部分） |
| L4 渲染与交互层 | SSR / RSC / hydration / 地图客户端编排 | #152 |

**三个跨 issue 的根因：**

1. **传输层没有把该压的压下去。** 生产 JSON 响应普遍没有 `Content-Encoding`；HTML/CSS 有 gzip，说明压缩只覆盖了部分类型。线网健康度接口 269,893 B 未压缩（gzip 后约 39,127 B），markers 582,185 B 未压缩（gzip 后约 106,449 B）。
2. **缓存策略被一刀切。** `proxy.ts` 对几乎所有非静态路径写入 `no-store`，实测覆盖了 `tile-proxy` 路由自己设置的 `public, max-age=300`，也覆盖了 `search/wiki` 的公开缓存；同时地图客户端又对 7 个 GET 请求显式使用 `cache: 'no-store'`。
3. **首屏资源与首屏计算没有分层。** 字体单权重 8.2 MB、首页存在 2.66 MB 单图、地图首屏 JSON 约 1.07 MB、地图 JS 约 595 KB（压缩后），而地图 SSR 壳层只有 loading 面板；健康度报告则在每个请求里重复做 O(站点×地点) 与 O(地点²) 扫描。

**逐条定级：**

| Issue | 主题 | 严重级别 | 主层次 | 是否仓库内闭环 |
| --- | --- | --- | --- | --- |
| #148 | 字体子集化 | 高 | L2 资源/构建 | 是（字体许可另议） |
| #149 | 首页图片治理 | 高 | L2 图片管线 | 部分（存量资产/生产缓存在外） |
| #150 | JSON 压缩 + 全局 no-store | 高 | L0 传输 + L1 缓存 | 部分（压缩在 Nginx） |
| #151 | 健康度接口慢 | 高 | L3 计算 + L1 缓存 | 是（真实数据 profile 在生产） |
| #152 | 地图 SSR 无内容 | 高 | L4 渲染 + L2 包体 | 部分（外部瓦片/弱网） |
| #153 | 瓦片 jpeg 回退 404 | 阻断 | L0/L3 瓦片链路 | 部分（生产 env/上游在外） |
| #154 | markers/瓦片无缓存 | 高 | L3 数据 + L1 缓存 | 部分（Nginx 缓存在外） |
| #155 | HTTP/2 | 中 | L0 传输 | 否（Nginx server 块在外） |
| #156 | CSS 按路由拆分 | 中 | L2 CSS 构建 | 是（视觉基线工具在外） |

**建议的主顺序：**

```
P0  #153 阻断热修（格式探测/显式配置，先止血）
P1  #150a 传输压缩 + #155 HTTP/2（同一 Nginx 变更窗口，先 gzip 后 h2）
P1  #150b 缓存策略重构（proxy.ts + 客户端 fetch + 路由响应头）
P2  #148 字体子集化 + #149 首页图片治理（并行，字节收益最大）
P2  #154 markers/瓦片链路（依赖 #150b、#153）
P2  #151 健康度计算与结果缓存（算法优化可与 #150b 并行）
P3  #152 地图 SSR 首屏（依赖 #153/#150/#154/#148 的结论）
P3  #156 CSS 按路由拆分（最后做，视觉回归风险最高）
```

---

## 1. 逐条分析

### #148 字体子集化（全站字体 11.2–17.1 MB/页 → ≤850 KB/页）

**结论：高。L2 资源资产层 + 构建/字体管线。**

**技术面与架构层次**
- 这是构建期字体资产管线问题，不是运行时问题。当前是「完整 CJK TTF + `font-display: swap` + 无 `unicode-range`」。
- 字体通过全局 CSS `@font-face` 引入，根布局一次性加载，因此所有路由共享同一份字体预算。

**证据**
- `apps/web/app/styles/10-base.css:2-24` 定义了 HarmonyOS Sans SC 的 400 / 500–600 / 700–900 三个字重，`src` 全部指向 `.ttf`：`HarmonyOS_Sans_SC_Regular.ttf`、`_Medium.ttf`、`_Bold.ttf`。
- 生产实测文件大小：Regular 8,261,128 B、Medium 8,227,312 B、Bold 8,158,996 B；三个全量约 24.6 MB。页面按实际字重下载 1–2 个，正好对应 11.2–17.1 MB。
- `10-base.css:5/13/21` 只设置了 `font-display: swap`，没有 `unicode-range`、没有 woff2、没有子集。
- `apps/web/app/layout.tsx:24` 将 `10-base.css` 引入根布局，所有页面无条件加载。
- 现成的用户级降级钩子：`10-base.css:150-152` 已有 `:root[data-font='system']` 切换到系统字体栈，但默认仍是 HarmonyOS；可作为灰度/兜底，而不是根治。
- 仓库已有可复用的子集化先例：`scripts/sync-material-symbols-font.mjs:39-47` 会扫描源码图标名、向 Google Fonts 请求子集、限制最大 512 KB，并在构建前 `--check`。文字字体目前没有同类脚本。

**改动落点**
- 字体文件：`apps/web/app/fonts/harmonyos-sans/*.ttf`、`apps/web/public/fonts/telegraph/*`、`apps/web/public/fonts/chill-jinshu-song-wide-bold.otf`。
- 样式入口：`apps/web/app/styles/10-base.css` 的 `@font-face` 块。
- 构建脚本：新增 `scripts/build-font-subsets.mjs`（或复用 fonttools/pyftsubset），在 `apps/web/package.json` 的 `build` 中加 `--check`，模式对齐 `sync-material-symbols-font.mjs`。
- 依赖关系：字体 CSS 在 core 层，后续 #156 拆 CSS 时必须把 `@font-face` 保留在 core，不能随页面层拆走。

**实施顺序与冲突**
- 可与 #149 并行，二者都降低首屏字节，但改的文件不重叠。
- 与 #156 有文件级冲突：都改 `10-base.css`。建议先完成 #148 的 `@font-face` 收敛，再做 #156 的 core 抽取；或约定 `@font-face` 块在 #156 中保持原地不动。
- 不需要等 #150/#155；但 #150 的 gzip 对 TTF 也有一定收益（TTF 可压缩），可作为过渡缓解。若短期无法完成子集化，可在生产 Nginx 的 `gzip_types` 临时加入 `font/ttf font/otf`，先把 8.2 MB 降到约 4 MB 量级，再被 woff2 子集取代。

**风险与代价**
- **字形覆盖风险**：子集化后生僻字、地名、蒙古文、用户自定义内容可能缺字。需要按「UI 固定文案 + 内容库高频字 + GB2312/常用 3500 字」建字符集，并保留系统字体兜底。
- **字重与排版回退**：Medium/Bold 子集缺失时浏览器会合成粗体，字宽和行高会变；需要视觉回归。
- **许可风险**：HarmonyOS Sans、Telegraph、金书宋的再分发/子集化许可需确认；不允许时必须退回系统字体栈。
- **构建复杂度**：字体子集化依赖 Python/fonttools 或额外 Node 包，需锁定版本并纳入 CI；产物需带 hash 长缓存。
- **不建议**只做 TTF→WOFF2（约 3.5 MB/字重，仍不满足 ≤850 KB），必须同时做子集与按需字重。

**验收与可测性**
- 指标：单页字体资源 `transferSize` 总和 ≤850 KB；首屏字体请求数 ≤2；`document.fonts.check` 对核心字符集全部为 true；Lighthouse mobile LCP 不劣化。
- 本地/生产测试：
  - Playwright 打开首页/地图/健康度页，`performance.getEntriesByType('resource')` 过滤字体，汇总 `transferSize`。
  - `pnpm --filter @yct/web build` 后检查 `/_next/static/media/*.woff2` 体积与 hash。
  - 新增字形覆盖脚本：对 `apps/web` 与内容库抽样文本逐字 `fontTools` 检查 cmap。
- 建议目标拆分：正文用系统字体栈（0 字节），品牌/标题用子集 WOFF2（≤300 KB），特殊字体（Telegraph/金书宋）只在对应页面加载。

---

### #149 首页图片治理（信息流封面按展示尺寸下发，390px 冷加载图片 28.8 MB → ≤250 KB）

**结论：高。L2 图片管线 + L4 首屏渲染。**

**技术面与架构层次**
- 图片「上传/存量资产 → 优化器 → 响应式下发」链路问题，同时涉及 Next Image Optimizer 配置与前端组件契约。
- 不是单纯的图片压缩问题，而是「是否按展示尺寸请求」的问题。

**证据**
- `apps/web/components/operations-home.tsx:241-250` 的 hero 轮播图使用 `ProgressiveImage`，但没有传 `maxDisplayWidth`。
- `apps/web/components/operations-home.tsx:593-600` 的信息流封面同样没有传 `maxDisplayWidth`。
- `apps/web/components/progressive-image.tsx:68-74`：只有传入 `maxDisplayWidth` 时，前景图才走 `buildProgressiveImageOptimizerSrc`；否则 `foregroundSrc` 就是原图。低清阶梯只影响背景占位，不改变前景原图。
- 生产首页 HTML 中 hero 与 feed 的 `img src` 直接指向原始 PNG/JPG；实测单张 banner PNG 为 2,657,381 B，另一张 remote PNG 为 392,526 B，`content-assets` JPG 为 83,672 B。首页有 14+ 张内容图，冷加载达到 28.8 MB 量级与代码行为一致。
- `apps/web/next.config.mjs:18-28` 配了 `deviceSizes` 和远程白名单，但没有 `formats: ['image/avif','image/webp']`；生产优化器默认返回 webp。
- `apps/web/lib/progressive-image-source.ts:68-78` 对 `/content-assets/` 要求同源绝对地址，且 `:90-110` 要求当前 origin 在 `shangxiaoguan.top` 白名单内；否则回退原图。这意味着**用局域网 IP 测试时可能看不到优化效果**，必须用生产域名或配置 `YCT_DEV_ORIGINS`/hosts 验证。

**改动落点**
- 组件：`apps/web/components/operations-home.tsx`（hero、feed 两处传 `maxDisplayWidth` 或 `srcSet`）。
- 组件契约：`apps/web/components/progressive-image.tsx`（建议增加 `sizes`/`srcSet`，但会影响 map-stage、admin、app-shell 等 10 处调用，需回归）。
- 配置：`apps/web/next.config.mjs` 的 `images.formats`、`minimumCacheTTL`。
- 存量资产：`apps/web/public/legacy-assets/**`、`/content-assets/**`（生产在 `C:/wwwroot/yct-runtime/content-assets`，不在仓库内）。
- 预热脚本：`scripts/warm-image-placeholders.ts` 目前只预热 32/64 两档；建议扩展到 256/384/768 或在上传时生成派生图。

**实施顺序与冲突**
- 可与 #148 并行。
- 与 #152 共用 `ProgressiveImage`：如果本轮只传 `maxDisplayWidth`，不改变组件 API，冲突最小；如果加 `srcSet`，需与地图/后台的调用一起回归。
- 依赖 #150 的传输压缩与缓存策略才能把「重复访问」也降下来；但首访收益不依赖 #150。

**风险与代价**
- **冷缓存优化器超时**：`ProgressiveImage` 注释已说明大图冷缓存可能 7 秒超时；2.66 MB PNG 首次走 `_next/image` 有冷启动成本。建议对首页 top N 图片做部署预热，或上传时生成派生图。
- **画质与 DPR**：只传 `maxDisplayWidth` 可能在 2x/3x 屏偏糊；应按「展示宽度 × DPR」选择宽度，或使用 `srcSet`。
- **远程源**：`wiki.shangxiaoguan.top` 由优化器服务端抓取，若对方限流/防盗链会回退原图；需要监控 `_next/image` 4xx/5xx。
- **缓存失效**：`content-assets` 是内容寻址文件名，可长缓存；`legacy-assets` 目前生产 `Cache-Control: public, max-age=0`，重复访问仍会回源，建议在 Nginx 层加长缓存或版本化文件名（不在仓库内闭环）。
- **本地不可复现**：局域网 IP 不在白名单时优化器回退原图，容易误判「已修复」。

**验收与可测性**
- 指标：390px 视口冷加载（禁用缓存）首页图片总 `transferSize` ≤250 KB；首屏 hero ≤80 KB；LCP ≤2.5 s（Slow 4G 模拟）；优化器 5xx 率 <0.5%。
- 测试：
  - Playwright 390×844、`context.setOffline(false)` + `page.route` 禁用缓存，汇总 `img` 资源 `transferSize`。
  - 直接 curl 优化地址，确认 `Content-Type: image/webp`/`image/avif`、`Content-Length` 与 `Cache-Control`。
  - 用生产域名验证 `content-assets` 走同源绝对地址；局域网测试时把 origin 加入白名单。

---

### #150 JSON 接口未启用压缩，且全局 no-store 覆盖接口自身缓存策略

**结论：高。应拆成两个工作项：#150a 传输压缩（L0，仓库外为主）、#150b 缓存策略（L1，仓库内）。**

**技术面与架构层次**
- #150a 是 Nginx/传输层压缩问题；#150b 是 Next middleware 与 Route Handler 的响应头治理问题。
- 两者混在一条 issue 里会掩盖责任边界：一个在服务器配置，一个在仓库代码。

**证据**
- `apps/web/proxy.ts:16-26`：除 `_next/static`、`_next/image`、静态扩展名、`/api/v1/public`、带 `version` 的 tile-proxy 外，一律写入 `Cache-Control: no-store` 和 `Pragma: no-cache`。
- 实测覆盖证据：
  - `apps/web/app/api/map/tile-proxy/route.ts:211-219` 设置 `public, max-age=300, stale-while-revalidate=3600`，生产响应仍是 `no-store`。
  - `apps/web/app/api/search/wiki/route.ts:12/21` 设置 `public, max-age=60, s-maxage=300`，生产响应仍是 `no-store`。
  - `apps/web/app/api/image-placeholder/route.ts:18-20` 的注释直接写明「proxy.ts 会统一给 API 加上 no-store，这里设置短缓存只作为直连部署时的兜底」。
- 压缩证据：生产 `Accept-Encoding: gzip` 请求下，HTML/CSS 有 `Content-Encoding: gzip`，但 `/api/transit/network-health`、`/api/map/markers`、`/api/transit/overview` 均无 `Content-Encoding`。从行为判断，Nginx 的 `gzip_types` 未覆盖 `application/json`，且/或 `gzip_proxied` 未对反代响应启用。
- 规模：198 个 API Route 中只有 49 个显式设置 `Cache-Control` 或调用 `markResponseNoStore`；其余 149 个目前依赖 proxy 的全局 no-store 兜底。`apps/web/lib/http-cache.ts:3-7` 已有 `markResponseNoStore`，是现成的安全默认实现。

**改动落点**
- #150a（仓库外）：生产 Nginx server 块增加/修正：
  - `gzip on; gzip_vary on; gzip_proxied any;`
  - `gzip_types` 增加 `application/json application/manifest+json`（保留现有 text/css、application/javascript、text/plain、image/svg+xml）。
  - 可选 Brotli（若模块存在）。
- #150b（仓库内）：
  - `apps/web/proxy.ts`：把「全量 no-store」改为「敏感路径默认 no-store + 公开可缓存 API 白名单」；或反向改为「所有敏感路由显式 `markResponseNoStore`，proxy 不再覆盖 API」。
  - `apps/web/lib/http-cache.ts`：增加 `markResponsePublicCache`/`markResponsePrivateNoStore` 统一策略。
  - `apps/web/app/api/map/tile-proxy/route.ts`、`apps/web/app/api/search/wiki/route.ts`、`apps/web/app/api/map/unmined-regions/route.ts`、`apps/web/app/api/material-symbols/[iconName]/route.ts`、`apps/web/app/api/image-placeholder/route.ts` 等已有显式缓存头的路由，纳入白名单。
  - `apps/web/components/map-stage.tsx:1426-1443`、`:1545-1552` 等客户端 `cache: 'no-store'` 改为按资源语义使用默认缓存或 `force-cache`；注意同一文件 `:4235-4237` 对 `unmined-regions` 使用 `force-cache`，但服务端仍是 no-store，客户端与服务端策略当前互相矛盾。

**实施顺序与冲突**
- #150a 与 #155 同一个 Nginx 变更窗口，建议先 gzip 验证，再开 h2。
- #150b 是 #151 结果缓存、#154 markers/瓦片缓存、#152 重复访问优化的前置。
- #150b 与 #154 在 tile-proxy 响应头上重叠：**只允许一个工作项修改 tile-proxy 的 Cache-Control**，建议 #150b 定策略、#154 只加数据层缓存，不再改头。
- 与 ldpass 边界强相关：`/api/auth/ldpass/**`、`/api/account/**`（含乘车码）、`/api/internal/ride-code/**`、`/api/theme/ldpass` 必须保持 no-store/private，不能被白名单误放。

**风险与代价**
- **缓存泄漏**：149 个未显式设置缓存头的路由中，大量是 `account/admin/internal`。直接删掉全局 no-store 风险很高，推荐白名单而不是「一刀切放开」。
- **中间件优先级**：实测 proxy 后写的头会覆盖 Route Handler；修改后要验证每个白名单路由的最终响应头，而不是只看代码。
- **压缩风险**：不要压缩 `text/event-stream`、已压缩图片/字体；注意 `Vary: Accept-Encoding`；Nginx 与 Node 双重压缩只会浪费 CPU。
- **CDN/浏览器**：HTML/RSC 必须继续 no-store；公开 JSON 使用 `public, s-maxage` 前要确认没有用户态字段。
- **不可闭环部分**：gzip 指令、`gzip_proxied`、Brotli 模块在生产 Nginx/宝塔配置里，仓库只有 `deploy/nginx/yct-root-locations.conf` 的 location 片段。

**验收与可测性**
- 指标：
  - 所有 JSON API 在 `Accept-Encoding: gzip` 下返回 `Content-Encoding: gzip`；markers 582 KB → ≤110 KB，health 270 KB → ≤40 KB，overview 423 KB → ≤46 KB。
  - 白名单路由返回预期 `Cache-Control`；账户/认证/后台仍为 `no-store`。
  - 重复请求 tiles/markers/search 命中浏览器缓存，服务器请求数下降 ≥50%。
- 测试：
  - `curl -H 'Accept-Encoding: gzip' -D - -o /dev/null` 检查 `Content-Encoding`、`Cache-Control`、`Vary`。
  - 新增 `scripts/checks/verify-http-cache-policy.ts`，对路由清单断言响应头（可复用 `scripts/checks/verify-server-status.mjs` 的模式）。
  - 生产 Nginx `nginx -T` 确认 `gzip_types`/`gzip_proxied`；`nginx -t && nginx -s reload` 灰度。

---

### #151 /api/transit/network-health TTFB p50 6.30s / p95 35.5s，重复 O(站点×地点) 扫描且无结果缓存

**结论：高。L3 服务端计算与数据层 + L1 缓存层。**

**技术面与架构层次**
- 这是「分析型读模型」被当成「实时接口」实现的问题：输入数据有短缓存，但报告本身每次请求重算，且按交通方式重复整轮计算。
- 不是单点慢查询，而是算法复杂度与缓存粒度不匹配。

**证据**
- `apps/web/app/api/transit/network-health/route.ts:4-8`：`dynamic = 'force-dynamic'`，每次请求直接 `readTransitNetworkHealthReport()`，响应无缓存头。
- `apps/web/lib/transit-network-health.ts:145-149`：先对所有线路 `buildScopeStats`，再 `buildModeStats`。
- `apps/web/lib/transit-network-health.ts:169-183`：每个 mode 再调用一次 `buildScopeStats`，即 1 + N（模式数）轮全量站点/区段/空间/规划计算。
- `apps/web/lib/transit-network-health.ts:400-416`：`coveredRoadNodeCount` 对每个道路点遍历所有站点，O(道路点×站点)。
- `apps/web/lib/transit-network-health.ts:460-499`：`coveredPointIds` 再对每个地点遍历所有站点，O(地点×站点)；随后每个站点再过滤全部地点，继续 O(站点×地点)。
- `apps/web/lib/transit-network-health.ts:500-534`：`selectPotentialDemandHotspots` 对每个中心点过滤全部地点，O(地点²)，这是比「站点×地点」更危险的一项。
- `apps/web/lib/transit-network-health.ts:958-973`、`:997-1013`、`:1231-1252`：建议生成阶段又重复多轮 O(站点×地点)。
- 输入缓存确实存在：`apps/web/lib/transit-data.ts:28` 的 overview 30 秒缓存；`apps/web/lib/transit-network-planning-data.ts:30` 的规划数据 5 分钟缓存。但**报告结果没有缓存**，`analyzedAt` 每次刷新（`transit-network-health.ts:149`）。
- 生产实测：TTFB 5.6–7.3 s，响应 269,893 B；SSR 页面 `/services/transit-network-health` TTFB 5.22 s、HTML 367,308 B。
- 调用面：SSR 页面（`app/services/transit-network-health/page.tsx:12`）、API、离线包预热（`components/account-settings-panel.tsx:2610/2634`）、助手检索（`lib/assistant/extra-retrieval.ts:190`）都会触发同一重计算。

**改动落点**
- `apps/web/lib/transit-network-health.ts`：空间索引、去重扫描、按数据版本缓存。
- `apps/web/app/api/transit/network-health/route.ts`：响应缓存/ETag。
- `apps/web/app/services/transit-network-health/page.tsx`：Suspense 流式渲染，避免整页等报告。
- `apps/web/lib/transit-data.ts`、`transit-network-planning-data.ts`：在发布/失效事件中清报告缓存；可复用 `transit-cache-invalidation-listeners.ts`。
- 数据量：生产 `.yct-data`/外部 uNmINeD 数据，不在仓库内；需要生产 profile 确认真实站点/地点数。

**建议方案（按收益/成本排序）**
1. **结果缓存**：用 `createTimedCache<TransitNetworkHealthReport>`（5 分钟） + single-flight；缓存键包含数据修订号/配置；`analyzedAt` 改为 `computedAt` 或保留首次计算时间。页面与 API 共享同一缓存。
2. **空间网格索引**：把地点按 600 地图单位分桶，站点/地点查询 3×3 邻桶；把 O(S×P) 与 O(P²) 降为近似 O((S+P)×k)。
3. **去重扫描**：一次遍历同时产出 `coveredPointIds`、`stationDemand`、`hotspotCandidates`；建议阶段复用这些结果，不再重复 `locatedStations.some(...)`。
4. **模式维度优化**：`buildScopeStats` 的全量部分只算一次，按 mode 过滤时复用站点/区段索引；至少把 mode-independent 的 planning 统计提出。
5. **预计算/物化**：在 transit 数据集发布后异步生成报告快照（`readPublishedTransitEntitySnapshot` 变更时），API 直接读快照；这是长期最稳的架构。
6. **SSR 流式**：页面用 `<Suspense>` 包住报告面板，先返回壳层；TTFB 从 5.2 s 降到数百毫秒。

**实施顺序与冲突**
- 算法优化（2/3/4）可立即开始，不依赖其他 issue。
- 结果缓存依赖 #150b，否则响应头仍是 no-store，浏览器/CDN 无法缓存；但进程内缓存不受影响。
- 与 #152 的交叉点：两者都读 `readTransitOverview`；不要让 #151 改变地图所需的 `includePlanned` 语义。共享缓存失效要一起考虑。
- 与 #154 的交叉点：markers 也读 `readTransitOverview`，缓存失效事件应统一。

**风险与代价**
- **正确性回归**：健康度指标/建议文案依赖精确几何；空间索引与去重必须保持结果一致，建议加 golden snapshot 测试。
- **缓存陈旧**：5 分钟缓存对「发布后立即查看」可能显示旧报告；用发布事件主动失效，而不是只靠 TTL。
- **内存/CPU**：缓存整份报告约 270 KB JSON，单进程可接受；多 worker 各自一份，需评估 Windows 内存。
- **`analyzedAt` 语义**：现在每次请求变化，不能做 ETag；改缓存后要明确「分析时间」与「数据时间」。
- **不可闭环**：真实数据规模与 p95 只能在生产/接近生产的数据集上验证。

**验收与可测性**
- 指标：热缓存 p50 ≤300 ms、p95 ≤1 s；冷计算 p95 ≤3 s（优化后）；SSR TTFB ≤500 ms（流式）；响应 gzip ≤40 KB；报告字段与旧版逐项一致。
- 测试：
  - 生产/预发循环 `curl -w '%{time_starttransfer} %{time_total}'` 采样 ≥50 次，算 p50/p95。
  - `pnpm transit-network:check` 与新增 golden 快照对比（忽略 `analyzedAt`）。
  - Node `--cpu-prof` 或 `Server-Timing` 分段（读数据/拓扑/空间/建议）。
  - 发布后立即请求，确认缓存失效生效。

---

### #152 地图页 SSR 壳层不产出地图内容，首屏被客户端包体与接口串行拖到 48–84s

**结论：高。L4 渲染层 + L2 包体 + L1 接口编排。**

**技术面与架构层次**
- SSR/RSC 只产出页面壳层，地图内容完全由客户端动态 chunk + 7 个接口驱动；这是渲染架构与数据编排共同造成的首屏空窗。
- 「接口串行」不是 HTTP 串行，而是 **all-or-nothing 状态更新**：所有请求完成后才一次性 setState，最慢的 markers 决定地图出现时间。

**证据**
- `apps/web/app/map/page.tsx:9-14` 只渲染 `AppShell + MapStageLoader`。
- `apps/web/components/map-stage-loader.tsx:6-9` 使用 `dynamic(..., { ssr: false })`，SSR HTML 只有 `MapStageLoadingFallback`，没有地图内容。
- `apps/web/components/map-stage.tsx:1424-1443` 同时发起 5 个请求：`tile-providers`、`markers`、`poi-categories`、`spatial-profile`、`administrative-areas`。
- `apps/web/components/map-stage.tsx:1455-1472` 只有全部响应到达后才设置 `tileResponse`、`markerResponse`、`categoryResponse` 等；`loadStatus` 也要求三者都 ok。markers 582 KB 会直接拖延瓦片模板生效。
- `apps/web/components/map-stage.tsx:1534-1585` 再并行请求 `transit/overview?includePlanned=1`（423 KB）与 `transit/station-details`（34 KB）。
- `apps/web/components/map-stage.tsx:1089` 默认 `browseMode='satellite'`，`:1868` `tilesVisible` 为真，因此瓦片是首屏关键路径。
- 包体：生产 `/map` 初始 JS（压缩后）约 436,741 B；`map-stage` 懒加载 8 个 chunk 合计约 158,185 B；`map-stage.tsx:40-42` 静态引入 `html-to-image`、`lz-string`、`qrcode`，其中分享相关代码只在 `:8445/:10937/:11152` 使用，却进入地图 chunk。
- 生产 `/map` HTML TTFB 仅 0.069 s，说明**服务端不慢，慢在客户端资源与数据**。首屏总字节：字体 8.2 MB+、CSS 119 KB、JS 595 KB、地图 JSON 约 1.07 MB（gzip 后约 160 KB）。

**改动落点**
- `apps/web/app/map/page.tsx`、`components/map-stage-loader.tsx`：SSR 占位/首屏内容。
- `apps/web/components/map-stage.tsx`：数据编排、重依赖懒加载、瓦片 `<img>` 属性。
- `apps/web/components/map-stage.tsx:8808-8852`：`TileLayerView` 的 `<img>` 目前没有 `decoding`/`fetchPriority`；首屏瓦片应高优先级。
- `apps/web/app/api/map/tile-providers/route.ts`、`markers/route.ts`、`transit/overview`：见 #153/#154/#151。
- `apps/web/next.config.mjs`：`images`/缓存配置；不直接解决 SSR，但影响资源。

**建议方案**
1. **SSR 静态地图预览（推荐，低风险）**：在 map page 服务端读取 tile 模板与默认视图（`mapDefaults` 在 `map-stage.tsx:874-880`），输出 1–4 张默认中心瓦片 `<img>` 或一张预生成预览图，作为 LCP 占位；客户端 hydration 后覆盖。默认视图可能被 localStorage/URL 改变，预览只做背景，不参与交互，避免 hydration mismatch。
2. **拆分数据状态（必须）**：tile-providers 到达就设置 `tileResponse` 并渲染瓦片；markers 单独状态、单独超时；不要用 `Promise.all` 的完成作为唯一 setState 时机。即使 markers 慢，地图底图先出现。
3. **重依赖懒加载**：把 `html-to-image`、`qrcode`、`lz-string` 改为分享/导出动作内 `await import()`，预计可削掉地图懒加载 chunk 的一部分。
4. **瓦片请求属性**：首屏 tile 加 `decoding="async"`、`fetchPriority="high"`；非首屏低优先级。
5. **字体/传输前置**：#148、#150、#155 完成后，首屏字节会从 10 MB+ 降到可控范围；否则 SSR 预览也会被字体带宽挤占。

**实施顺序与冲突**
- 必须等 #153 修正瓦片格式，否则 SSR 预览会直接渲染 404 底图。
- 依赖 #154 的 markers 解耦；两者都改 `map-stage.tsx:1405-1491`，需要统一负责人或先合 #154 的 API，再改 #152 的编排。
- 依赖 #150b 才能让重复访问命中缓存；首访仍受 #148/#149 影响。
- 与 #151 无直接文件冲突，但共享 `transit/overview` 读模型。

**风险与代价**
- **hydration mismatch**：SSR 预览视图必须与客户端初始状态一致；用户保存的视图/定位只能在 effect 后应用。
- **交互回归**：地图手势、图层、路线、3D 切换都在 `map-stage.tsx`，拆状态容易引入竞态；需要地图专项回归。
- **预览图维护**：预生成预览需要构建/部署步骤；直接输出瓦片 URL 更简单，但依赖外部瓦片站可用性（#153）。
- **隐私**：SSR 不得渲染账号位置、实时玩家位置；这些仍应由客户端按登录态请求。
- **不可闭环**：外部瓦片站、真实移动网络、CDN 行为无法在仓库内完全模拟。

**验收与可测性**
- 指标：`/map` SSR HTML 包含地图预览内容（非仅 loading）；LCP ≤2.5 s（Slow 4G）；地图底图可见时间 ≤5 s；markers 未返回时底图已可交互；地图 JS 压缩后 ≤500 KB。
- 测试：
  - Playwright 打开 `/map`，`PerformanceObserver` 记录 LCP，截图确认首屏有底图。
  - 用网络节流把 `/api/map/markers` 延迟 10 s，确认瓦片仍先出现（验证解耦）。
  - 禁用 JS 检查 SSR HTML 是否有地图内容/可读文本（SEO 兜底）。
  - 记录首屏请求瀑布，确认 tile-providers 与瓦片请求不再等待 markers。

---

### #153 06-A 瓦片格式回退 jpeg 导致整层 404、底图全空（阻断热修）

**结论：阻断。L0/L3 地图瓦片链路 + 配置解析。**

**技术面与架构层次**
- 这是「格式探测失败时的默认值」问题：代码把「未知」静默降级为 `jpeg`，而上游站点实际只提供 `webp`，导致整层 404。
- 属于可用性事故，不是性能优化；必须最先处理。

**证据**
- `apps/web/lib/unmined-map-metadata.ts:63-72`：`pickUnminedTileImageFormat` 的优先级是「显式配置 → 站点 metadata → 默认 jpeg」。
- `apps/web/lib/unmined-map-metadata.ts:106-124`：`fetch` 超时 3 s；任何异常/非 2xx 都返回 `null`；`:15-17` 失败结果缓存 30 秒。
- `apps/web/lib/map-tile-templates.ts:51`：`defaultUnminedTileImageFormat = 'jpeg'`；`:80-83` 在格式未知时拼 `.jpeg`。
- `apps/web/app/api/map/tile-providers/route.ts:29-39` 与 `apps/web/app/api/map/tile-proxy/route.ts:200-205` 都走同一个 `pickUnminedTileImageFormat`。
- 生产实测：`https://map.shangxiaoguan.top/unmined.map.properties.js` 返回 `imageFormat: "webp"`；`zoom.0/0/0/tile.0.0.webp` 返回 200（11,900 B），`.jpeg` 与 `.png` 均 404。当前 `tile-providers` 返回的是 `.webp`，说明**本次抽样时自动探测成功**；但一旦 properties 读取失败，代码会在 30 秒内把所有瓦片指到必然 404 的 `.jpeg`。
- `scripts/checks/verify-map-tile-formats.ts:97-112` 现有测试明确断言「读不到格式时保持 jpeg」，这与热修目标冲突，必须同步修改。
- 显式覆盖已存在：`.env.example:92-95` 的 `YCT_UNMINED_TILE_FORMAT`；生产若误设为空/`jpeg` 或 `YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE` 写死 `.jpeg`，同样触发。

**阻断热修定位步骤**
1. 生产确认 `GET /api/map/tile-providers` 返回的 `tileTemplate` 扩展名。
2. 直接探测上游三种格式：`curl -I .../tile.0.0.{webp,jpeg,png}`；再读 `unmined.map.properties.js`。
3. 检查生产 `.env`：`YCT_UNMINED_TILE_FORMAT`、`YCT_TILE_SAFE_HTTPS_STATIC_TEMPLATE`、`YCT_TILE_HISTORY_VERSIONS` 是否写死 jpeg。
4. 若确认是「metadata 读取失败 → jpeg 回退」，立即设置 `YCT_UNMINED_TILE_FORMAT=webp` 并重启；这是无需改代码的止血。
5. 若显式模板写死 jpeg，直接修正模板并重启；历史版本模板同样检查。
6. 重启后验证 tile-proxy 与 tile-providers 都返回 webp 且瓦片 200。

**代码修复建议**
- 不允许「未知格式静默回退 jpeg」。把格式解析拆成：
  - 显式配置；
  - metadata；
  - **主动探测**：对 `z=0,x=0,y=0` 依次 HEAD/GET `webp/png/jpeg`，带 1–2 s 超时，结果缓存 5 分钟；
  - 全部失败时返回 `unknown`，在 `tile-providers` 标记 `sourceStatus='degraded'`/`formatSource='unknown'`，UI 显示提示，而不是下发全 404 模板。
- `readUnminedMapMetadata` 的失败缓存 30 秒可保留，但探测结果应独立缓存，避免「一次抖动 → 30 秒全站底图空」。
- 在 `tile-providers` 响应中增加 `formatSource`（`config|metadata|probe|unknown`），便于监控和排障。
- 更新 `verify-map-tile-formats.ts`：把「缺格式 → jpeg」改为「缺格式 → 探测；探测失败 → degraded/不返回可用模板」。
- 增加健康检查：`tile-providers` 模板扩展名与探测结果不一致时告警；监控瓦片 404/`X-YCT-Tile-Empty` 比例。

**实施顺序与冲突**
- **必须先于 #152/#154**：否则 SSR 预览、瓦片缓存、markers 解耦都建立在错误底图上。
- 与 #154 都改 `unmined-map-metadata.ts`/`tile-proxy` 相关逻辑：先修 #153 的格式语义，再加 #154 的缓存，避免缓存了错误格式的 404。
- 与 #150b 的 tile-proxy 响应头改动可并行，但需同一个人协调 tile-proxy 文件。

**风险与代价**
- **显式覆盖会过时**：今天设 webp，未来站点换 png/jpeg 会再次全空；必须把显式覆盖当作「临时止血」，长期靠探测 + 监控。
- **探测延迟**：在 tile-providers 冷启动增加 1–3 次探测请求；必须缓存并异步/有限超时，不能拖慢地图首屏。
- **历史瓦片**：历史版本有自己的 template，不走 `pickUnminedTileImageFormat`；需要单独校验，避免只修当前底图。
- **不可闭环**：上游地图站、生产 env、Nginx 缓存不在仓库内；代码只能保证「不静默错误」。

**验收与可测性**
- 指标：默认视图瓦片 200 率 100%；`X-YCT-Tile-Empty`/404 为 0；`tile-providers` 模板扩展名与实际 200 格式一致；metadata 故障注入时不再返回 jpeg 模板。
- 测试：
  - `pnpm map:tiles:check`（更新后的测试）覆盖 metadata 失败、显式配置、探测三路。
  - 生产 `curl` 三种格式 + `tile-proxy` 实测；连续请求确认无 404。
  - 故障演练：把 `YCT_UNMINED_MAP_BASE_URL` 指向不可达地址，确认响应标记 degraded，而不是静默 jpeg。

---

### #154 06-B markers 582KB 与瓦片串行耦合，瓦片链路无缓存、代理空转

**结论：高。L3 数据层 + L1 缓存层 + L4 地图编排。**

**技术面与架构层次**
- markers 是「全量快照」接口，既承担数据下发又承担在线重建；瓦片代理则是「每次回源、不缓存、不转发条件请求」。
- 两者在客户端被 `Promise.all` 绑在一起，形成「大 JSON 拖住底图」的耦合。

**证据**
- `apps/web/app/api/map/markers/route.ts:48-67` 并行读取 categories、POI、线路 marker、transit overview、翻译、空间配置、发布快照；`:69-105` 每次请求都做覆盖、分组、合并、翻译、关系增强。
- `:122` 每次成功响应都 `writePublicMapMarkerSnapshot` 写 582 KB 文件；即使内容未变也写，存在 Windows 磁盘/杀毒软件开销。
- `:317-328` 只有上游静态 marker 有 60 秒缓存；最终合并结果没有缓存。
- `:123` 直接 `NextResponse.json(response)`，没有 `Cache-Control`/ETag；生产实测 582,185 B、TTFB 1.16 s、无压缩、`no-store`。
- `apps/web/app/api/map/tile-proxy/route.ts:69-72` 对上游 `fetch(..., { cache: 'no-store' })`；`:211-219` 虽设置 `public, max-age=300`，但被 proxy 覆盖为 no-store；`:221-229` 只把上游 ETag/Last-Modified 回传，没有转发 `If-None-Match`/`If-Modified-Since`，无法 304。
- `apps/web/components/map-stage.tsx:1424-1472` 的 all-or-nothing 状态更新，使 markers 582 KB 成为瓦片模板生效的前置。
- 已有正面先例：`apps/web/app/api/v1/public/map/markers/route.ts:19-40` 优先读持久化快照；`apps/web/lib/public-api.ts:60-73` 提供 `public, max-age=60`。内部 markers 路由没有复用这套模式。

**改动落点**
- `apps/web/app/api/map/markers/route.ts`：结果缓存、快照复用、条件写盘、响应头、payload 裁剪。
- `apps/web/app/api/map/tile-proxy/route.ts`：上游缓存/条件请求、响应头归属。
- `apps/web/components/map-stage.tsx:1405-1491`：解耦 tile/marker 状态。
- `apps/web/lib/map-marker-public-snapshot-store.ts`：快照读写/内容 hash。
- `packages/contracts/src/providers.ts:25-66`：markers 契约；若要 bbox/裁剪字段，需跨包变更，注意 v1 公共 API 兼容。
- `apps/web/app/api/v1/public/map/markers/route.ts`：复用新缓存策略，保持公共 API 兼容。

**建议方案**
1. **markers 结果缓存**：用 `createTimedCache` 缓存最终响应 30–60 秒（键含数据修订/配置），single-flight；发布/编辑事件主动失效。
2. **快照优先**：内部路由也优先 `readPublicMapMarkerSnapshot()`；快照超过 TTL 后后台刷新，先返回旧快照（stale-while-revalidate）。
3. **避免重复写盘**：写快照前比较内容 hash/`fetchedAt`，未变化不写。
4. **响应头**：`Cache-Control: public, max-age=30, stale-while-revalidate=300` + `ETag`（基于内容 hash/`fetchedAt`）；确认不含用户态字段（当前 markers 不含 playerLocation，安全）。
5. **payload 裁剪（中期）**：支持 bbox/zoom/category 查询；把 `transitLineSegments` 等大几何拆到按需接口；几何坐标降精度/增量编码。先测量哪些字段占大头，再改契约。
6. **瓦片缓存**：
   - 短期：修 #150b 让 `public, max-age=300` 生效；浏览器重复访问直接命中。
   - 中期：`fetch` 改为 `next: { revalidate: 300 }` 或进程内 LRU（按 `source|z|x|y|xd|yd`，限制条数/字节）；转发条件请求，上游 304 直接返回 304。
   - 长期：Nginx `proxy_cache` 磁盘缓存（仓库外），多用户共享。
7. **客户端解耦**：tile-providers 到达即渲染瓦片；markers 单独状态；`loadStatus` 不再要求 markers ok。

**实施顺序与冲突**
- 依赖 #153 先修正格式，否则缓存可能固化错误模板。
- 依赖 #150b 先定义 tile-proxy/公开 API 的缓存头归属；#154 不再重复改头。
- 与 #152 都改 `map-stage.tsx:1405-1491`：先合 #154 的 API/缓存，再改 #152 的 SSR/编排。
- 与 #151 共享 `readTransitOverview` 缓存与失效事件，需统一。

**风险与代价**
- **陈旧数据**：POI 编辑/发布后 30–60 秒才可见；用发布事件主动失效降低。
- **契约兼容**：裁剪 payload 会影响 v1 公共 API、助手、路线规划；必须版本化或保留全量端点。
- **缓存内存/磁盘**：582 KB × 多版本/多键容易膨胀；限制 TTL、条数、字节。
- **瓦片缓存一致性**：上游地图可能更新而 URL 不变；300 秒 TTL 是可接受折中，但历史瓦片必须 immutable 区分。
- **代理安全**：不要缓存带用户身份/位置的响应；tile-proxy 只允许已配置 source/版本，现有校验已覆盖。
- **不可闭环**：Nginx 磁盘缓存、上游瓦片站缓存策略不在仓库内。

**验收与可测性**
- 指标：markers 压缩后 ≤110 KB、TTFB 热缓存 ≤300 ms；重复访问 markers 命中缓存；瓦片重复请求 304/缓存命中率 ≥80%；markers 延迟 10 s 时底图仍先出现。
- 测试：
  - `curl` 连续两次 markers，检查 `Cache-Control`/`ETag`/第二次 `304` 或浏览器缓存。
  - tile-proxy 连续请求同一坐标，检查响应时间与 `Cache-Control`；用 `X-YCT-Tile-Empty` 监控空瓦片。
  - Playwright 延迟 markers 请求，确认 `.unmined-tile` 先渲染。
  - 对比 `/api/v1/public/map/markers` 与内部路由的 payload/缓存行为，确保兼容。

---

### #155 在生产 Nginx 启用 HTTP/2（客户端侧 ALPN，HTTP/1.1 回退）

**结论：中。L0 传输层，仓库外为主。**

**技术面与架构层次**
- 客户端 ↔ Nginx 的 TLS/ALPN 协商；Nginx ↔ Node 仍是 `proxy_http_version 1.1`。
- HTTP/2 解决连接复用/头部压缩，不解决 8 MB 字体或 582 KB JSON 的字节量。

**证据**
- `deploy/nginx/yct-root-locations.conf:1-63` 只有 location 片段，`proxy_http_version 1.1`；没有 `listen 443 ssl`、`http2`、`gzip`。
- 生产实测 `curl --http2` 协商结果仍是 `HTTP/1.1`；curl 本身支持 HTTP/2（nghttp2/1.64.0），可排除客户端能力问题。
- 仓库文档 `docs/SERVER_PRODUCTION_CONFIG_RUNBOOK.md:84-87` 强调反代必须保留 Host/X-Forwarded-*，这与 ldpass OAuth 回跳直接相关。

**改动落点**
- 生产 Nginx server 块（宝塔/Windows）：
  - Nginx ≥1.25.1：`listen 443 ssl;` + `http2 on;`
  - 旧版：`listen 443 ssl http2;`
  - 保持 `ssl_protocols TLSv1.2 TLSv1.3;`，确保 ALPN 可用。
- `deploy/nginx/yct-root-locations.conf` 的 location 片段不需要改；如需上游 keepalive，可在 server 块加 `upstream` + `keepalive`，location 加 `proxy_set_header Connection "";`。
- 证书/私钥/域名解析不在仓库内。

**实施顺序与冲突**
- 与 #150a 同一变更窗口：先 gzip，再 h2；两步分别验证，便于回滚。
- 建议在 #154 瓦片缓存之后或同时设置 `http2_max_concurrent_streams` 上限，避免 h2 多路复用把大量瓦片请求同时打到 Node。
- 与 #156 无直接冲突；h2 对多 CSS/JS 请求有收益，但 CSS 拆分后请求数会变化，需一起复测。

**风险与代价**
- **源站并发压力**：HTTP/1.1 浏览器每域 6 连接；h2 可能瞬间复用出更多并发流，瓦片代理未缓存时会放大 Node/上游压力。必须配 `http2_max_concurrent_streams`、上游 keepalive、瓦片缓存。
- **Windows 端口/连接**：高并发短连接可能耗尽动态端口；keepalive 与连接复用是关键。
- **TLS/ALPN**：证书链、旧客户端、宝塔模板可能覆盖 `http2` 指令；改完必须 `nginx -t`。
- **OAuth 回跳**：改 server 块时若丢失 `Host`/`X-Forwarded-Proto`，ldpass 登录回跳会落回 `localhost:3300`；这是跨仓高风险点。
- **CDN**：若前面还有 CDN，客户端 ALPN 终止在 CDN，源站 h2 不会改变客户端协议；需确认链路。
- **不可闭环**：全部在仓库外；仓库只能提供配置片段与验收脚本。

**验收与可测性**
- 指标：`curl --http2 -I https://yct.shangxiaoguan.top/` 返回 `HTTP/2 200`；`openssl s_client -alpn h2` 协商 h2；`curl --http1.1` 仍 200（回退）；OAuth 回跳 URL 仍为公网域名；瓦片/JSON 请求 p95 不劣化。
- 测试：
  - `nginx -T` 确认 `listen ... http2`/`http2 on`、`ssl_protocols`、`gzip`。
  - Chrome DevTools Protocol `Network.responseReceived` 的 `protocol === 'h2'`。
  - 压测 20–50 个并发瓦片请求，对比 h2 前后 Node CPU、TIME_WAIT、p95。
  - 登录 ldpass 全流程回归，检查 `redirect_uri` 与回调。

---

### #156 按路由拆分 11 个全局 CSS，首屏只交付 core 层

**结论：中。L2 CSS 构建 + L4 渲染层。**

**技术面与架构层次**
- 当前是「单入口全局 CSS」：根布局一次性 import 11 个文件，所有路由共享全部样式。
- 拆分不是简单移动 import：现有文件是「按原顺序切分」而非「按域切分」，选择器严重交叉。

**证据**
- `apps/web/app/layout.tsx:24-34` 一次性 import 11 个 CSS：10-base、20-layout、30-components、40-admin、50-materials、60-pages、65/66-map、70-data、80-controls-board、90-compat。
- `apps/web/app/globals.css` 只剩一行说明桩；`docs/PHASE3_CSS_SPLIT_PLAN.md:37-51` 明确写的是「按顺序拆分，保持全局级联」，`:141-143` 也把「按域重排」列为后续可选。
- 体量：11 个文件共 42,484 行；本地 raw 约 1.03 MB、gzip 约 170 KB；生产首页 10 个 CSS 文件 raw 825,294 B、gzip transfer 119,085 B。
- 域交叉证据（顶层选择器前缀计数）：
  - `10-base.css`：478 个 `map` 前缀选择器；
  - `20-layout.css`：266 个 `metro`、241 个 `map`；
  - `30-components.css`：383 个 `telegraph`、286 个 `admin`；
  - `40-admin.css`：387 个 `transit`、285 个 `admin`；
  - `50-materials.css`：203 个 `transit`；
  - `60-pages.css`：138 个 `transit`、91 个 `map`；
  - `90-compat-standard.css`：172 个 `global`、107 个 `assistant`。
  这说明文件名与内容域并不一致，直接按文件名拆路由会漏样式。
- 低风险可先拆的域：`80-controls-board.css`（仅 `/dev/controls`，19 KB raw）、`65-map-navigation.css`（44 KB）、`66-map-navigation-ask.css`（8 KB）、`40-admin.css`（124 KB）、`50-materials.css`（150 KB）——但仍需确认这些类没有被其他路由复用。
- Next 配置没有 `cssChunking`/`inlineCss` 相关设置；当前完全依赖根布局的全量 import。

**改动落点**
- `apps/web/app/layout.tsx`：只保留 core（tokens + base reset + shell/topbar/nav + compat 中真正全局的部分）。
- 新增路由级 layout（或 route group）：
  - `app/map/layout.tsx` → 65/66 + 地图域样式；
  - `app/admin/layout.tsx`（已存在）→ 40-admin；
  - `app/services/road-materials`、`transit-materials`、`telegraph` → 50-materials；
  - `app/travel/*` → travel 域；
  - `app/dev/controls` → 80-controls-board。
- 建议新增 `apps/web/app/styles/core.css` 作为唯一 core 入口，内部按 `@layer` 声明顺序，降低跨 chunk 顺序不确定性。
- 校验脚本：新增 `scripts/checks/verify-css-route-split.mjs`，扫描 layout/page 的 CSS import，禁止非 core 全局 import。
- 视觉回归：复用 `scripts/visual-regression/capture-controls.mjs` / `compare-controls.mjs`（当前依赖外部 Playwright）。

**实施顺序与冲突**
- 放在最后：其他 issue 会改字体（10-base）、地图（65/66）、首页（60-pages），先拆会反复冲突。
- 与 #148 冲突：`@font-face` 在 10-base，必须留在 core。
- 与 #152 冲突：地图 SSR 可能新增地图样式/骨架，先定 #152 结构再拆地图 CSS。
- 可先做「低风险域」里程碑：80、65、66、40、50；core 仍含 10/20/30/60/70/90。

**风险与代价**
- **级联顺序**：现有 274 个 `!important`，加上大量同优先级覆盖；跨 chunk 加载顺序在 dev/prod 可能不同。必须用 `@layer` 或严格的 core-first 顺序。
- **视觉回归**：媒体查询、暗色/材质、窄屏覆盖分散在 90-compat；拆错会闪烁/错位。需要 24 张基线与逐页核对。
- **路由过渡 FOUC**：按需 CSS 可能在导航时后加载；Next 通常会预取，但要验证慢网。
- **重复 CSS**：多个路由共享的选择器可能被复制进多个 chunk，压缩收益打折；需构建后分析。
- **收益有限**：生产 CSS 已 gzip 到 119 KB；拆 core 预计降到 60–80 KB，收益小于 #148/#149，优先级应靠后。
- **不可闭环**：视觉基线采集依赖 Playwright/浏览器，CI 目前未内置。

**验收与可测性**
- 指标：首屏 CSS gzip ≤70 KB；地图/后台路由按需 CSS 不进入首页；像素 diff <1%（现有噪声阈值）；无 FOUC；构建后每路由 CSS chunk 清单符合预期。
- 测试：
  - Playwright 收集 `performance.getEntriesByType('resource')` 中 `.css` 的 `transferSize`，按路由对比。
  - `pnpm build` 后检查 `.next` 的 CSS chunk 与路由映射。
  - 视觉回归：`pnpm visual:controls:capture` + `compare`，并补首页/地图/后台截图。
  - 慢网/路由跳转测试：`/` → `/map` → `/admin`，确认样式不闪。

---

## 2. 实施顺序、依赖与冲突

### 2.1 推荐批次

| 批次 | 工作项 | 并行性 | 前置 | 产出 |
| --- | --- | --- | --- | --- |
| P0 | #153 热修 | 独立 | 无 | 底图恢复/格式探测，阻断解除 |
| P1 | #150a 压缩 + #155 h2 | 同一 Nginx 窗口，串行验证 | #153 可并行 | JSON/HTML/CSS 压缩，HTTP/2 |
| P1 | #150b 缓存策略 | 可与 P1 并行（不同文件） | 无 | proxy/route/client 缓存契约 |
| P2 | #148 字体 | 与 #149 并行 | 无 | 字体 ≤850 KB/页 |
| P2 | #149 图片 | 与 #148 并行 | 无 | 首页图片 ≤250 KB |
| P2 | #151 算法 | 可立即开始 | #150b 仅影响响应缓存 | 健康度 p95 降低 |
| P2 | #154 markers/瓦片 | 依赖 #153/#150b | #153、#150b | markers ≤110 KB gzip、瓦片缓存 |
| P3 | #152 地图 SSR | 依赖 #153/#154/#148 | 上述 | 地图首屏有内容、LCP 改善 |
| P3 | #156 CSS 拆分 | 最后 | #148/#152 | 首屏 CSS 减小 |

### 2.2 明确冲突/重复改动

| 冲突点 | 涉及 issue | 处理原则 |
| --- | --- | --- |
| `proxy.ts` 全局 no-store | #150b、#154 | #150b 定策略；#154 不再改 proxy，只加数据缓存 |
| tile-proxy 响应头 | #150b、#154 | 只允许一个工作项改 `tile-proxy/route.ts` 的 `Cache-Control` |
| `map-stage.tsx:1405-1491` 数据编排 | #152、#154 | 先合 #154 的 API/缓存，再改 #152 的 SSR/解耦 |
| 瓦片格式解析 | #153、#154 | 先修 #153 格式语义，再加缓存，避免缓存错误 404 |
| `10-base.css` `@font-face` | #148、#156 | `@font-face` 固定在 core；#148 先改，或 #156 不动该块 |
| `ProgressiveImage` 组件 | #149、#152 | 本轮只传 props 不改 API；若加 `srcSet`，统一回归 10 处调用 |
| Nginx server 块 | #150a、#155 | 同一窗口，先 gzip 后 h2，分别回滚 |
| `readTransitOverview` 缓存/失效 | #151、#152、#154 | 统一失效事件与缓存键，避免各自清各自 |

### 2.3 不建议的做法

- 不要为了 #150b 直接删除全局 no-store 而不建白名单：149 个 API 路由没有显式缓存头，容易把 account/admin 数据放进共享缓存。
- 不要用 #152 的 SSR 预览掩盖 #154 的 markers 慢：预览只改善首屏观感，不减少 582 KB 传输与解析。
- 不要把 #148 简化成「TTF 转 WOFF2」：单字重仍约 3.5 MB，达不到 ≤850 KB。
- 不要先做 #156 再做 #148：CSS 拆分后字体 `@font-face` 位置变化，会反复冲突。
- 不要在没有瓦片缓存/限流时直接开 h2：多路复用会放大源站并发。

---

## 3. 验收与可测性总表

| Issue | 核心量化指标 | 本地测试 | 生产测试 |
| --- | --- | --- | --- |
| #148 | 单页字体 `transferSize` ≤850 KB；核心字符覆盖 100% | Playwright resource entries；fontTools cmap 检查；`build` 产物检查 | 同左 + Lighthouse mobile |
| #149 | 390px 冷加载图片 ≤250 KB；hero ≤80 KB；LCP ≤2.5 s | Playwright 390×844 + 禁用缓存；curl `_next/image` | 生产域名验证 content-assets 同源优化；优化器 5xx 监控 |
| #150 | JSON 全部 gzip；markers ≤110 KB、health ≤40 KB、overview ≤46 KB；白名单缓存头正确；敏感路由 no-store | `curl -H 'Accept-Encoding: gzip' -D -`；新增 header contract 脚本 | `nginx -T` + 生产 curl + 浏览器重复访问 |
| #151 | 热缓存 p50 ≤300 ms、p95 ≤1 s；冷 p95 ≤3 s；SSR TTFB ≤500 ms；gzip ≤40 KB | `curl -w` 50 次；`transit-network:check`；golden 快照 | 生产采样 p50/p95；发布后失效验证 |
| #152 | SSR 有地图内容；LCP ≤2.5 s；底图 ≤5 s 可见；markers 延迟不阻塞底图；JS ≤500 KB | Playwright + 网络节流 + 延迟 markers；禁用 JS 查看 HTML | 真实 4G/弱网；CDN/边缘行为 |
| #153 | 瓦片 200 率 100%；空瓦片 0；模板格式=实际格式；故障注入不返回 jpeg | `pnpm map:tiles:check`（更新）；故障注入单测 | curl 三种格式 + tile-providers/tile-proxy；404 监控 |
| #154 | markers gzip ≤110 KB、热 TTFB ≤300 ms；瓦片缓存命中 ≥80%；底图不等待 markers | curl 连续请求；Playwright 延迟 markers；tile-proxy 缓存测试 | Nginx/浏览器缓存命中率；上游请求量；POI 发布失效 |
| #155 | `HTTP/2 200`；h2 协商成功；HTTP/1.1 回退正常；OAuth 回跳正常；p95 不劣化 | `curl --http2`、`openssl s_client -alpn h2` | `nginx -T`；Chrome protocol；并发压测；ldpass 登录回归 |
| #156 | 首屏 CSS gzip ≤70 KB；路由 CSS 不串场；像素 diff <1%；无 FOUC | Playwright 资源收集；视觉回归脚本；`build` chunk 检查 | 生产多路由截图/弱网导航 |

---

## 4. 对 ldpass 下游接入的影响

yct-v2 通过 OAuth 回跳、Provider API Key/Webhook、乘车码网关依赖 ldpass。本批 issue 中需要特别守住边界的是 **#150b、#152、#154、#155**：

- **#150b 缓存白名单必须排除身份相关路径**：`/api/auth/ldpass/**`、`/api/account/**`（含 `/api/account/ride-code`）、`/api/internal/ride-code/**`、`/api/theme/ldpass`、`/api/account/status`。这些路由已有 `markResponseNoStore` 的应保留；没有的应补上，再放开公开 API 缓存。
- **#152 SSR 不得渲染账号/实时位置**：地图 SSR 预览只能是公共底图；实时玩家位置、登录态、乘车码仍由客户端按身份请求，且保持 no-store/private。
- **#154 不要缓存玩家位置**：markers 当前不含 `playerLocation`，可公开缓存；`/api/map/player-locations` 与 `/api/map/navigation/live-location` 必须继续 no-store，不能因为「地图数据都缓存」而误伤。
- **#155 改 Nginx 时必须保留 `Host`/`X-Forwarded-Host`/`X-Forwarded-Proto`/`X-Forwarded-Port`**：否则 ldpass OAuth 的 `redirect_uri` 会回落到 `localhost:3300`，登录链路直接断。这是本批变更中唯一的跨仓阻断风险。
- **#150a 压缩**对 OAuth 回调/JSON 无副作用，但不要压缩 `text/event-stream` 或已压缩二进制；`/api/qq-bot/*`、`/api/mcp` 等流式/大响应需单独确认。

---

## 5. 建议并入结构化草案的字段

为了让后续「issue 初步结构化处理草案」可直接消费，建议每条 issue 至少包含：

| 字段 | 示例（#153） |
| --- | --- |
| issue 编号/标题 | #153 瓦片格式回退 jpeg 导致整层 404 |
| 严重级别 | 阻断 |
| 技术层 | L0/L3 地图瓦片链路 |
| 问题类型 | 可用性缺陷 / 配置回退 |
| 改动面 | `unmined-map-metadata.ts`、`map-tile-templates.ts`、`tile-providers`、`tile-proxy`、env |
| 上下游 | 上游 uNmINeD 站点；下游地图页/SSR/瓦片缓存 |
| 前置依赖 | 无（P0） |
| 冲突项 | #154（同文件）、#152（依赖格式正确） |
| 是否仓库内闭环 | 代码可闭环；生产 env/上游站点不可闭环 |
| 验收指标 | 瓦片 200 率 100%、空瓦片 0、故障注入不返回 jpeg |
| 测试方式 | `pnpm map:tiles:check` + 生产 curl 三格式 |
| 回滚方案 | 恢复原 env/模板并重启；保留旧构建包 |

其余 issue 可按同一模板填充；本报告第 1 节已给出每条的「证据/改动落点/风险/验收」，可直接映射到上述字段。

---

## 6. 附：本次生产抽样关键数据

| 项目 | 数值 |
| --- | --- |
| `/` HTML | 126,186 B raw；29,467 B gzip transfer；TTFB 0.144 s |
| `/map` HTML | 41,180 B raw；10,670 B gzip；TTFB 0.069 s |
| `/services/transit-network-health` | 367,308 B；TTFB 5.22 s |
| 首页 CSS（10 文件） | 825,294 B raw；119,085 B gzip |
| `/map` 初始 JS | 436,741 B gzip |
| `map-stage` 懒加载 chunks | 158,185 B gzip |
| HarmonyOS Regular/Medium/Bold | 8,261,128 / 8,227,312 / 8,158,996 B |
| Material Symbols woff2 | 312,308 B |
| `/api/transit/network-health` | 269,893 B raw；39,127 B gzip；TTFB 5.6–7.3 s |
| `/api/map/markers` | 582,185 B raw；106,449 B gzip；TTFB 1.16 s |
| `/api/transit/overview?includePlanned=1` | 423,319 B raw；45,106 B gzip；TTFB 0.245 s |
| tile-proxy 当前瓦片 | 200，11,900 B，`image/webp`，响应头 `no-store` |
| 上游瓦片格式 | `imageFormat: "webp"`；webp 200，jpeg/png 404 |
| 协议 | `curl --http2` 仍协商 `HTTP/1.1` |
| 首页单图样本 | 一张 banner PNG 2,657,381 B；remote PNG 392,526 B |

> 注：以上为 2026-12-18 单次抽样，生产数据/配置可能变化；落地前应以同一环境的重复采样为准。
