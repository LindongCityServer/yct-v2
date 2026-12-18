# 雨城通 v2 性能 issue 产品影响分析（#148–#156）

- 分析对象：yct-v2 仓库 9 条性能 issue（来自 9 份已通过复核的方案草稿）
- 评审基线：`2.34.2`（commit `ce8b5e6`），只读分析，未修改任何代码
- 依据：仓库内代码、`docs/REQUIREMENTS.md`、`docs/GOALS.md`、`DESIGN.md`、`CHANGELOG.md`、`deploy/nginx`、实际文件体积与压缩体积
- 用途：作为「issue 初步结构化处理草案」的产品输入，可直接拆入各 issue 的 `user_impact`、`priority`、`acceptance`、`risks`、`open_questions` 字段

## 0. 一页结论

1. **#153 不是普通性能问题，而是可用性阻断。** 瓦片格式回退 jpeg 会让整层底图 404；直连静态源表现为整层破图/空白，走代理时 404 还会被转成 200 透明瓦片，前端可能仍显示「ready」。用户看到的是「有标记、没底图」且没有错误提示。应进热修，优先于所有性能收益项。
2. **地图首屏是当前最重的用户路径。** #152（SSR 空壳 + 16k 行客户端组件 + 5 个接口汇聚后才渲染瓦片）、#153、#154 叠加，弱网下用户面对的是几十秒的「地图正在加载」。先修 #153、再解 #152/#154 的耦合，收益最大。
3. **首页的两笔「隐形大文件」最容易被用户直接感知。** 字体 2–3 个字重压缩后约 11.2–16.7MB/页（#148）；本地迁移的 13 张 banner 原图合计约 29.5MB，且轮播所有 slide 以绝对定位叠在首屏，具备同时加载条件（#149）。这两项是「打开就慢、流量暴涨」的主因。
4. **#150 的全局 `no-store` 与产品文档已有约定冲突。** `docs/REQUIREMENTS.md` 明确要求公开地图/出行 API 使用 stale-while-revalidate，但中间件对所有非静态路径统一加 `no-store`；同时仓库内没有显式压缩配置。需要产品先定「新鲜度 SLA」，再改缓存。
5. **#151 的影响不止健康度页。** Service Worker 安装预热和账号页「刷新缓存/离线包」都把 `/api/transit/network-health` 放进 `Promise.all`；p95 35.5s 会直接拖住 PWA 安装和缓存刷新，用户感知是「点了没反应」。
6. **#155、#156 是使能项，不是独立收益项。** HTTP/2 能缓解 11 个 CSS + 字体 + 瓦片的 HTTP/1.1 排队；CSS 拆分必须依赖 HTTP/2 和视觉回归基线，否则可能用「首屏样式闪烁」换「少量字节」。

## 1. 用户全链条影响面

### 1.1 网络与设备档位定义

| 档位 | 定义 | 重点验证 |
| --- | --- | --- |
| N1 桌面宽带 | ≥20Mbps，RTT <50ms，DPR 1–2 | 回归基线、视觉质量 |
| N2 移动 4G | 4–10Mbps，RTT 80–150ms，DPR 2–3 | 390px 首屏、图片/字体预算 |
| N3 移动弱网 | 400kbps–1.5Mbps，RTT 300–800ms，丢包 1–3% | 首屏时间、超时、重试 |
| N4 极弱/拥塞 | <400kbps，RTT >1s，DPR 2–3 | 降级、错误提示、离线兜底 |
| D1 低端 Android | 4–6GB RAM，CPU/GPU 较弱，Chromium 114 | 地图 WebGL、图片解码、CSS 解析 |
| D2 iPhone Safari 17 | 390×844 逻辑分辨率，DPR 3，含安全区 | 字体替换、安全区、PWA |
| D3 桌面 Chrome/Edge | 1440×900 及以上 | 视觉回归、后台/物料 |

### 1.2 逐条 issue 影响

**#148 字体子集化（全站字体 11.2–17.1MB/页 → ≤850KB/页）**
- 用户路径：所有页面首访与发版后首访；首页、地图、出行、线路详情、运营详情、账号、搜索、问诊/问一问、后台与物料工作台。
- 网络/设备：N2/N3/N4 移动端最严重；D1 低端机字体解析与排版更慢；D2 Safari 的 `font-display: swap` 会造成明显字体重排。
- 可感知表现：首屏文字先用系统字体出现，随后整页字重/字宽跳动；字体下载挤占封面与瓦片带宽，用户感觉「页面一直在加载」；首次访问或清缓存后流量消耗 11–17MB。按 4Mbps 估算，仅字体就要 22–34s；按 1Mbps 估算 90–137s。
- 证据：[10-base.css L2-L57](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/styles/10-base.css#L2-L57) 声明 3 个 HarmonyOS 字重、2 个电报纸字体、16MB 怀旧宋体和 Material Symbols；实测 3 个字重 TTF 分别 8.26/8.23/8.16MB，gzip 后 5.55/5.59/5.59MB，2 个字重约 11.14MB、3 个字重约 16.72MB，正好对应 issue 的 11.2–17.1MB；[10-base.css L146-L148](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/styles/10-base.css#L146-L148) 已有 `data-font='system'` 切换，但默认仍是品牌字体。

**#149 首页图片治理（信息流封面按展示尺寸下发，390px 冷加载图片 28.8MB → ≤250KB）**
- 用户路径：`/` 首页 hero 轮播、信息流、过期消息；`/operations/[id]` 正文图；全局搜索/地图 POI 图片为次要路径。
- 网络/设备：N2/N3/N4 390px 移动端；D1 低端机解码多张 4K 图会掉帧；流量敏感用户。
- 可感知表现：hero 先显示 32px LQIP，长时间模糊后才清晰；轮播 13 张 banner 原图可能同时进入加载，首屏 LCP 被最大 10.4MB 单图拖住；信息流 64/76px 缩略图也下载原图，滚动时逐张弹出；用户感觉「图片一直糊着」「流量偷跑」。
- 证据：[operations-home.tsx L241-L251](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/operations-home.tsx#L241-L251) hero 使用 `ProgressiveImage` 但未传 `maxDisplayWidth`；[operations-home.tsx L593-L600](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/operations-home.tsx#L593-L600) 信息流同样未限制展示宽度；[progressive-image.tsx L69-L75](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/progressive-image.tsx#L69-L75) 未传该参数时前景图直接用原图；[10-base.css L1393-L1404](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/styles/10-base.css#L1393-L1404) 所有 `.hero-slide` 绝对定位叠放在首屏；[20-layout.css L1861-L1880](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/styles/20-layout.css#L1861-L1880) 信息流缩略图仅 76px（移动端 64px）。本地迁移资源中 13 张 banner 合计 29,542,411B，最大单图 10,414,068B，与 28.8MB 观测同量级。

**#150 JSON 接口未启用压缩，且全局 no-store 覆盖接口自身缓存策略**
- 用户路径：首页 feed、地图 markers/tile-providers、搜索首屏 5 个 bootstrap 请求、出行/班次、运营详情、服务入口；所有浏览器前进/后退。
- 网络/设备：N2/N3/N4 全档位；高 RTT 弱网对未压缩 JSON 最敏感；低端机 JSON 解析与内存占用更高。
- 可感知表现：地图/搜索/首页每次进入都重新请求；返回上一页也要重新下载，滚动位置和已加载内容可能丢失；弱网下 582KB markers 未压缩约 4.7s（1Mbps），页面转圈；用户感觉「点返回又加载一遍」「流量用得快」。
- 证据：[proxy.ts L16-L26](file:///workspace/yct-v2-3g7gzfuk/apps/web/proxy.ts#L16-L26) 对所有非静态路径统一 `no-store`；[proxy.ts L45-L50](file:///workspace/yct-v2-3g7gzfuk/apps/web/proxy.ts#L45-L50) 仅对带 `version` 的历史瓦片放行；[image-placeholder route L19-L20](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/image-placeholder/route.ts#L19-L20) 注释明确「proxy.ts 会统一给 API 加上 no-store」；[next.config.mjs L38-L64](file:///workspace/yct-v2-3g7gzfuk/apps/web/next.config.mjs#L38-L64) 只配置了 `sw.js` 头，没有压缩配置；[deploy/nginx/yct-root-locations.conf L54-L63](file:///workspace/yct-v2-3g7gzfuk/deploy/nginx/yct-root-locations.conf#L54-L63) 仅含 location，无 gzip/brotli 指令。压缩是否实际缺失，还需用线上响应头确认（见开放问题 Q6）。

**#151 /api/transit/network-health TTFB p50 6.30s / p95 35.5s，重复 O(站点×地点) 扫描且无结果缓存**
- 用户路径：`/services/transit-network-health`；账号页「刷新缓存/离线包」；PWA 安装/Service Worker 预热；问一问检索的交通上下文为次要路径。
- 网络/设备：N2/N3/N4；D1 低端机等待更久；首次安装 PWA 的用户。
- 可感知表现：健康度页长时间只有骨架/加载态；账号页点「刷新缓存」后按钮长时间无响应；PWA 安装被该接口拖住；弱网下可能触发 60s 超时或直接失败；用户感觉「这个功能坏了」。
- 证据：[transit-network-health.ts L133-L139](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L133-L139) 每次请求都重新构建报告；[L169-L177](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L169-L177) 每个交通方式重复跑整轮统计；[L400-L416](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L400-L416) 道路覆盖对每个地点扫描全部站点；[L460-L469](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L460-L469) 与 [L470-L473](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L470-L473) 站点×地点双循环；[L500-L505](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L500-L505) 热点分析再对地点做 O(n²) 扫描；[network-health route L4-L8](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/transit/network-health/route.ts#L4-L8) 与 [page L6-L13](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/services/transit-network-health/page.tsx#L6-L13) 都是 `force-dynamic` 且无结果缓存；[sw.js L162-L182](file:///workspace/yct-v2-3g7gzfuk/apps/web/public/sw.js#L162-L182) 安装预热包含该接口；[account-settings-panel.tsx L2593-L2622](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/account-settings-panel.tsx#L2593-L2622) 与 [L2628-L2641](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/account-settings-panel.tsx#L2628-L2641) 的缓存刷新也把它放进 `Promise.all`。

**#152 地图页 SSR 壳层不产出地图内容，首屏被客户端包体与接口串行拖到 48–84s**
- 用户路径：`/map` 主地图、`/map` 内 POI/站点详情、路线规划入口、`/map/navigate` 回跳。
- 网络/设备：N3/N4 最严重；D1 低端 Android 下载与解析 16k 行组件、three.js 更慢；D2 Safari 首次进入地图。
- 可感知表现：进入 `/map` 只看到「地图正在加载」的空壳；客户端 chunk、three.js、5 个接口全部完成后才可能出现瓦片；弱网 48–84s 才见第一块底图，60s 超时后直接显示加载失败；用户无法判断地图是否可用。
- 证据：[map/page.tsx L10-L15](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/map/page.tsx#L10-L15) 只渲染 `AppShell + MapStageLoader`；[map-stage-loader.tsx L6-L9](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage-loader.tsx#L6-L9) 地图主体 `ssr: false`；[map-stage.tsx L35-L41](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L35-L41) 首层引入 `html-to-image`、`lz-string`、`qrcode` 等；[L852-L854](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L852-L854) 3D 场景动态加载；[L3126](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L3126) 有 WebGL 就默认挂载 3D；[L1425-L1466](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L1425-L1466) 5 个接口 `Promise.all` 后一次性 `setState`，最慢的 markers 会拖住瓦片数据；[L1418](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L1418) 与 [L1538](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L1538) 设有 60s 超时。

**#153 06-A 瓦片格式回退 jpeg 导致整层 404、底图全空（阻断热修）**
- 用户路径：`/map` 底图、地图内 POI/站点详情、路线规划、后台地图选点/POI 审核预览等所有依赖底图的页面。
- 网络/设备：全档位、全设备；与网速无关，只要格式回退错误就全空。
- 可感知表现：底图区域整层空白/透明，但标记、线路、HUD 可能仍显示，甚至显示 `ready`；用户看到「有站点悬浮在空白上」，无法定位、无法规划路线；没有错误提示和重试，容易被认为「地图没数据/服务器坏了」。这是当前唯一直接让核心功能不可用的阻断项。
- 证据：[map-tile-templates.ts L48-L52](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/map-tile-templates.ts#L48-L52) 与 [L73-L84](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/map-tile-templates.ts#L73-L84) 默认回退 `jpeg`；[unmined-map-metadata.ts L63-L73](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/unmined-map-metadata.ts#L63-L73) 读不到格式就回退 jpeg；[L106-L125](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/unmined-map-metadata.ts#L106-L125) 读取 properties 只有 3s 超时，失败只缓存 30s；[tile-providers route L20-L36](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/map/tile-providers/route.ts#L20-L36) 用同一回退生成模板；[tile-proxy route L73-L75](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/map/tile-proxy/route.ts#L73-L75) 与 [L238-L243](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/map/tile-proxy/route.ts#L238-L243) 在走代理时把 404 转成 200 透明 SVG，进一步掩盖故障；直连静态源则表现为整层破图/空白。

**#154 06-B markers 582KB 与瓦片串行耦合，瓦片链路无缓存、代理空转**
- 用户路径：`/map` 首次加载、平移/缩放、切换图层/历史版本、地图分享/回到地图。
- 网络/设备：N2/N3/N4；D1 低端机解析 582KB JSON 与大量 marker 更慢。
- 可感知表现：瓦片要等 markers 等 5 个接口全部返回才一起出现；markers 慢时底图也空白；平移/缩放时当前瓦片不走缓存，重复回源，出现网格状空白、逐块弹出；流量和等待叠加，用户感觉「地图一拖就卡」。
- 证据：[map-stage.tsx L1425-L1466](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/map-stage.tsx#L1425-L1466) 瓦片与 markers 在同一 `Promise.all` 后一起 `setState`；[tile-proxy route L68-L72](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/map/tile-proxy/route.ts#L68-L72) 上游 `fetch` 用 `cache: 'no-store'`；[L211-L217](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/api/map/tile-proxy/route.ts#L211-L217) 虽然设置了 `public, max-age=300`，但非历史版本请求会被 [proxy.ts L16-L26](file:///workspace/yct-v2-3g7gzfuk/apps/web/proxy.ts#L16-L26) 覆盖为 `no-store`；[proxy.ts L45-L50](file:///workspace/yct-v2-3g7gzfuk/apps/web/proxy.ts#L45-L50) 只放行带 `version` 的历史瓦片，形成「历史瓦片可缓存、当前瓦片不可缓存」的反差。

**#155 在生产 Nginx 启用 HTTP/2（客户端侧 ALPN，HTTP/1.1 回退）**
- 用户路径：全站首访；首页 11 个 CSS + 字体、地图数十张瓦片、搜索/地图多接口并发时最明显。
- 网络/设备：N2/N3/N4 高 RTT 弱网；D1/D2 移动端；HTTP/1.1 下同域 6 连接上限会放大排队。
- 可感知表现：首屏资源瀑布出现多轮排队，瓦片逐块出现；高 RTT 下「点了没反应」的时间被放大；HTTP/1.1 回退仍可用，但性能收益消失。用户不会直接看到「HTTP/2」，只会感觉「整体慢半拍」。
- 证据：[deploy/nginx/yct-root-locations.conf L1](file:///workspace/yct-v2-3g7gzfuk/deploy/nginx/yct-root-locations.conf#L1) 说明该文件被 include 在既有 server block 内；[L54-L63](file:///workspace/yct-v2-3g7gzfuk/deploy/nginx/yct-root-locations.conf#L54-L63) 只配置 `proxy_http_version 1.1` 与反代头，仓库内没有 `listen ... http2`、TLS 或 gzip 配置。客户端侧 HTTP/2 是否已开启，必须由运维在真实 server block 确认（见开放问题 Q7）。

**#156 按路由拆分 11 个全局 CSS，首屏只交付 core 层**
- 用户路径：全站所有路由；首页、地图、出行、运营详情、账号；后台/物料/电报纸为「被误加载」的重样式路径。
- 网络/设备：N2/N3/N4；D1 低端机 CSS 解析/样式计算更慢；HTTP/1.1 下 11 个请求更糟。
- 可感知表现：所有页面先下载约 1.0MB 原始 CSS（gzip 约 167KB）和 11 个样式请求；首页也用不到后台/物料/电报样式；低端机首屏解析变慢；如果拆分不当，会出现首屏无样式闪烁、布局跳动或客户端导航时样式缺失。
- 证据：[layout.tsx L24-L34](file:///workspace/yct-v2-3g7gzfuk/apps/web/app/layout.tsx#L24-L34) 在根布局顺序 import 11 个全局 CSS；实测 11 个文件合计 1,058,866B，gzip 171,224B；[PHASE3_CSS_SPLIT_PLAN.md L37-L56](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L37-L56) 记录「按顺序 import」的级联约束，[L64](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L64) 与 [L72](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L72) 说明视觉回归基线尚未进 CI；文档写「9 个文件」，实际已有 11 个（新增 65/66 地图导航层，见 [L137-L142](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L137-L142)），属于过期文档。

### 1.3 路径 × issue 矩阵

| 用户路径 | 主影响 | 次影响 |
| --- | --- | --- |
| 首页信息流 `/` | #148 #149 #150 #156 | #155 |
| 地图/乘车 `/map` | #152 #153 #154 | #148 #150 #155 #156 |
| 线路详情 `/map/lines/[id]` | #148 #150 #155 #156 | #151（共享线网数据） #154（站点详情依赖标记快照） |
| 站点详情/POI（地图内、全局搜索） | #152 #153 #154 | #148 #150 #156 |
| 出行/班次 `/travel` | #148 #150 #155 #156 | — |
| 搜索/问一问 | #148 #150 #156 | #154（markers 参与搜索/地图候选） |
| 账号/离线包 `/account` | #151（缓存刷新/离线包） #148 #150 #156 | — |
| 服务/健康度 `/services/transit-network-health` | #151 #148 #150 #156 | — |
| 运营详情 `/operations/[id]` | #148 #149 #150 #156 | — |
| 管理/物料/电报纸 | #148（怀旧宋体/电报纸字体） #156（admin/materials CSS） #155 | #149（POI 图片） |
| PWA/嵌入宿主 | #151（安装预热） #148 #150 #155 #156 | #149 |

## 2. 用户可感知的收益排序

### 2.1 评分口径

评分 = 影响用户量 R（1–5）× 体验损失 L（1–5）× 修复紧迫度 U（1–5），满分 125。分数只用于排序，**可用性阻断单独置顶**。

| Issue | R | L | U | 分数 | 说明 |
| --- | --- | --- | --- | --- | --- |
| #153 | 3–5 | 5 | 5 | 75–125 | 触发时全地图用户不可用；条件性但后果最重 |
| #152 | 5 | 5 | 5 | 125 | 所有地图用户，48–84s 等于不可用 |
| #148 | 5 | 4 | 4 | 80 | 全站每页 11–17MB，首访/发版后必现 |
| #149 | 5 | 4 | 4 | 80 | 首页入口，28.8MB 与轮播全量加载 |
| #154 | 5 | 4 | 4 | 80 | 地图用户，首瓦片被 markers 拖住且无缓存 |
| #150 | 5 | 3 | 4 | 60 | 全站每次导航/返回，未压缩 + no-store |
| #151 | 3–4 | 4 | 4 | 48–64 | 健康度页 + PWA 安装 + 账号缓存刷新 |
| #155 | 5 | 3 | 3 | 45 | 全站使能项，低风险快赢 |
| #156 | 5 | 2 | 3 | 30 | 1.0MB 原始 CSS，gzip 后 167KB，收益中等 |

### 2.2 排序结论

- **P0（可用性阻断/核心路径不可用）**：#153、#152。
  - #153 单独置顶：底图全空且无错误提示，直接违背「地图必须可用」的产品底线。
  - #152 紧随其后：地图是核心路径，弱网 48–84s 等价于不可用。
- **P1（高感知收益）**：#149、#148、#154、#150、#151、#155。
  - 首页图片（#149）和字体（#148）是「打开就慢、流量暴涨」的两大来源，建议同一批做。
  - #154 与 #152 强相关，建议在地图批次一起解耦。
  - #150 影响面最广但单次损失较小；压缩是低风险快赢，缓存需要先定新鲜度。
  - #151 页面本身较窄，但 PWA 安装/账号刷新会被拖住；若不改预热路径，优先级应上调。
  - #155 是使能项：不直接产生「内容更快」的感知，但能缓解 #156、#154 的请求排队，建议提前做。
- **P2（治理项）**：#156。
  - 需要视觉回归基线与 HTTP/2 配合，单独做收益有限，放在后批。

### 2.3 实施批次与依赖

| 批次 | 内容 | 依赖/前置 |
| --- | --- | --- |
| 第 0 批（热修） | #153 | 瓦片格式探测/回退策略；`pnpm map:tiles:check` 回归；运维确认静态站真实格式 |
| 第 1 批（低风险快赢） | #149、#150（先压缩，后缓存）、#155 | 图片展示尺寸与上传治理；缓存 allowlist 与新鲜度 SLA；Nginx server block 可改 |
| 第 2 批（结构性） | #148、#154、#152 | 字体子集语料与回退；瓦片/markers 解耦；地图 SSR 壳层方案 |
| 第 3 批（治理） | #151、#156 | 报告缓存与预热异步化；CSS 分层与视觉回归基线 |

**版本节奏建议**：`2.34.3` 只放 #153（必要时加 #155）；`2.35.0` 放第 1 批；`2.36.0` 放第 2 批；#151/#156 跟随治理批次。每个性能 PR 必须带「改前/改后」同一场景的指标，不接受只写「已优化」。

> 注：#152 的严重度是 P0，但结构性改造依赖 #153/#154 与 SSR 方案，因此实施落在第 2 批。等待期间先用「可见错误 + 骨架进度 + 首瓦片优先」止血，不能继续让用户面对无提示的 60s 空白。

## 3. 验收口径

### 3.1 通用测量方法

- 生产构建、全新浏览器 Profile、冷缓存；Chrome DevTools Network 预设 `Slow 4G`（1.6Mbps/750kbps/300ms）与自定义 `Weak 3G`（400kbps/400ms/2% 丢包）；CPU 4× 降速。
- 390×844、DPR 3（同时检查 DPR 2）；iPhone Safari 17 真机 + Android Chromium 114 真机。
- 采集 FCP、LCP、TTFB、CLS、`transferSize`（按 `font`/`img`/`script`/`stylesheet`/`fetch` 分类）、请求数、缓存命中、协议（h2/http1.1）。
- 页面样本：`/`、`/map`、`/map/lines/[真实线路]`、`/operations/[带图内容]`、`/travel`、`/services/transit-network-health`、`/account`（刷新缓存/离线包）。
- 每次验收同时记录「首次访问」与「二次访问（缓存命中）」两组数据。

### 3.2 逐条验收标准

**#148 字体子集化**
- 首访字体传输 ≤850KB（按线上压缩后字节计）；若 850KB 含 Material Symbols（305KB），则中文字体预算需 ≤545KB，需在方案中明确拆分。
- 关键文字 FCP ≤1.5s（Slow 4G）/≤3s（Weak 3G）；字体替换 CLS <0.02；不出现 FOIT。
- 真实数据前 500 个站名/POI/内容标题缺字 0；缺字时回退系统字体且不出现豆腐块。
- 二次访问字体 0 字节回源；离线可读；发版后不会因字体文件名变化导致全量重下（或明确可接受）。
- 物料/电报纸/香港样式等按需字体单独预算，不进入公共首屏；服务端导出仍用完整字体。

**#149 首页图片治理**
- 390×844、DPR 2/3、冷缓存，首屏可见图片总传输 ≤250KB；hero ≤150KB；信息流缩略图 ≤15KB/张；LQIP ≤2KB。
- 首屏最多请求 2 张 hero 图（当前 13 张 slide 全部具备加载条件）；非激活 slide 只加载占位/低清。
- hero LCP ≤2.5s（Slow 4G）/≤4s（Weak 3G）；滚动到下一屏前，信息流图片请求数 0。
- 2× 视觉对比无明显块状/色带/文字糊化；保留原图下载/查看入口。
- 编辑侧：新上传封面 ≤2MB 或自动转码；超限有明确提示，不再允许 20MB 原图直接进首页。

**#150 JSON 压缩与缓存**
- 所有 >1KB 的 JSON 响应带 `Content-Encoding: gzip` 或 `br`；`/api/map/markers` 压缩后 ≤120KB，`/api/operations/feed` ≤60KB，`/api/transit/overview` ≤150KB。
- 公共只读 API 具备 `Cache-Control: public, max-age=..., stale-while-revalidate=...` 与 ETag；二次导航命中缓存或 304；返回上一页不重新下载。
- `/api/auth`、`/account`、`/admin`、`/api/admin` 保持 `no-store`；缓存响应不含个人化字段；`Vary` 正确。
- 新鲜度：内容发布后 ≤60s 可见（或事件 purge 立即）；地图标记 ≤60s；瓦片配置 ≤5min；页面显示「数据更新时间」。
- `curl -I` 矩阵（匿名/登录/后台/瓦片/JSON）全部符合预期，无全局 `no-store` 误覆盖。

**#151 线网健康度**
- API TTFB p50 ≤1.0s、p95 ≤2.5s（缓存命中）；冷计算 ≤5s；页面 p95 TTFB ≤3s。
- TTL 内重复请求 ≤300ms 且无重算；缓存命中率 >80%；数据更新后 ≤15min 或事件 purge。
- 账号页「刷新缓存/离线包」≤10s 完成，或 ≤15s 给出分项成功/失败状态；不因单个接口失败整单失败。
- PWA 安装/Service Worker 激活不被该接口阻塞 >5s；预热改为后台非阻塞。
- 「分析时间」与「数据快照时间」分开展示，避免缓存后时间标签误导。

**#152 地图首屏**
- `/map` HTML 含地图容器与可感知的首帧（底图/静态占位/明确加载进度），不是空白壳。
- 首块瓦片 ≤3s（Slow 4G）/≤6s（Weak 3G）；可平移缩放 ≤5s/≤10s；LCP ≤2.5s/≤4s。
- 正常网络不触发 60s 超时；数据失败 10s 内显示错误与重试，不无限转圈。
- 3D 延迟到首瓦片之后；无 WebGL/低端机回退 2D；无重复瓦片请求、无水合错误。
- 地图仍是页面主体，不被卡片框住（符合 [GOALS L186](file:///workspace/yct-v2-3g7gzfuk/docs/GOALS.md#L186) 与 [DESIGN L252](file:///workspace/yct-v2-3g7gzfuk/DESIGN.md#L252)）。

**#153 瓦片格式回退**
- 格式矩阵全通过：`jpeg/png/webp` × properties `200/超时/404/字段缺失` × 当前/历史版本；底图空白 0 次；瓦片成功率 >99%，404 <1%。
- 格式未知时自动探测或回退到可用 provider；不得静默显示 `ready`。
- 全部失败时显示「底图不可用」+ 重试 + 数据时间；标记、线路、路线规划仍可用。
- 当前 jpeg 站点回归 0 404；webp/png 站点正常；`pnpm map:tiles:check` 通过；回滚方案可一键恢复。

**#154 markers 与瓦片解耦**
- 瓦片先于 markers 渲染；markers 慢/失败时首瓦片仍 ≤3s。
- markers 首屏 ≤150KB（gzip）或按视口分片；分片边界有 prefetch buffer，不丢点。
- 瓦片缓存命中率 ≥80%；5min 内回看同一区域 0 回源；304 比例 >70%；代理 warm p95 ≤300ms。
- 平移 5min 流量 ≤5MB；无网格状空白/逐块弹出；错误响应与透明瓦片不被长缓存。
- markers 失败不影响底图与路线；POI 列表给出重试。

**#155 HTTP/2**
- HTTPS 响应 `protocol=h2`，ALPN 协商 h2；HTTP/1.1 回退页面功能完整；无证书/混合内容错误。
- 同源主要资源复用 1 条连接（允许浏览器并行 1–2 条）；Safari 17、Chromium 114 通过；高 RTT 下 LCP/资源瀑布改善 ≥20%。
- 不在明文端口开 h2c；回滚为单条配置；上线 24h 监控 5xx/TLS 错误。
- `curl -I --http2` 与浏览器 DevTools 双验证。

**#156 CSS 分层**
- `/` 首屏 core CSS ≤50KB（gzip）；单路由 CSS 总量 ≤80KB（gzip）；CSS 请求 ≤3。
- 公共路由加载 admin/materials CSS 0 字节；后台/物料页只加载对应层。
- FCP ≤1.5s（Slow 4G）；CLS <0.1；无 FOUC；24 张视觉回归截图差异 ≤1%。
- 级联顺序保持（兼容层最后）；客户端导航无无样式闪烁；发布原子性满足 [ROOT_PATH_MIGRATION.md L293-L296](file:///workspace/yct-v2-3g7gzfuk/docs/ROOT_PATH_MIGRATION.md#L293-L296) 的警告。

### 3.3 真机/弱网场景清单

1. iPhone 13/14 Safari 17，390×844，4G 与 Weak 3G，冷/热缓存；首页 → 运营详情 → 返回；观察字体替换与 hero LCP。
2. iPhone SE 小屏 Safari 17；安全区、底部导航、字体回退。
3. Android 中低端（Chromium 114，4× CPU 降速，WebGL 开/关）；`/map` 首瓦片、平移、POI 详情。
4. 桌面 Chrome/Edge 1440×900 宽带；视觉回归与后台/物料。
5. 400kbps/400ms/2% 丢包；全关键页冷加载；记录超时、重试、错误提示。
6. PWA 安装、SW 更新、离线→在线；字体/CSS/最近数据缓存；账号页刷新缓存/离线包。
7. 省流量模式、减少动效、深色模式、系统字体偏好。
8. zh-CN / zh-Hant / en 三语言；生僻站名、繁体字、蒙古文、数字与标点。
9. 瓦片格式矩阵：jpeg/png/webp × properties 正常/超时/404；历史版本切换。
10. 发布一致性：后台发布内容/地图标记后，前台在约定时间内可见；缓存不返回已下线内容。
11. 嵌入宿主（FluentOS/KJ OS）内打开首页与地图；登录回跳与资源加载。
12. 反代/CDN 头检查：`curl -I` 验证 h2、gzip、Cache-Control、ETag、Vary；禁用 h2 验证回退。

## 4. 风险与副作用

| Issue | 产品侧副作用 | 兜底要求 |
| --- | --- | --- |
| #148 | 子集缺字导致生僻站名、用户 POI、繁体/蒙古文出现豆腐块；字重/字宽变化引起排版跳动；品牌字体与系统字体观感不一致；发版后字体缓存失效导致重新下载 | 构建期扫描真实站名/POI/内容语料；保留 `HarmonyOS 子集 → system-ui` 回退链；管理端输入生僻字时提示；物料/电报纸服务端导出继续用完整字体；保留 `font-display: swap`；字体文件长缓存 + 哈希；灰度发布并监控缺字反馈 |
| #149 | 过度压缩导致封面文字/细节糊、渐变出现色带；裁切焦点错误把标题/主体裁掉；透明 PNG 转 JPEG 丢 alpha；原图下载/放大需求丢失 | 按展示尺寸 + 2× DPR 生成，不无脑压到 1×；保留原图用于查看/下载；裁切使用焦点/安全区；透明图用 WebP/AVIF 或 PNG；建立 2× 视觉对比基线；上传侧自动转码与 ≤2MB 限制；优化器失败回退原图（现有逻辑保留） |
| #150 | 缓存导致发布/下线内容延迟可见；个性化响应被共享缓存；压缩大 JSON 增加 CPU；ETag/Vary 错误导致串数据 | 只对匿名公开只读 API 开缓存；auth/account/admin 保持 `no-store`；短 TTL + 发布事件 purge；`Vary: Accept-Language`/Cookie 按需；不压缩图片/瓦片/流；上线前用响应头矩阵与登录态回归 |
| #151 | 缓存报告过期，用户看到旧结论；按语言/数据版本缓存键错误导致标签混乱；预热仍阻塞安装 | 报告 TTL 5–15min + 数据版本键 + 事件 purge；区分「分析时间/数据快照时间」；预热改后台非阻塞；失败返回最近一次可用结果并标注时间；缓存错误结果短 TTL |
| #152 | SSR 与客户端重复请求/水合不一致；服务端渲染瓦片泄露内部源或增加 TTFB；低端机 3D 仍拖慢 | SSR 只渲染壳层/首帧，不重复拉全量；瓦片统一走同源代理；3D 延迟且可回退 2D；服务端缓存壳层；错误/重试可见；功能开关可回退到当前壳层方案 |
| #153 | 自动探测/回退掩盖真实配置错误；频繁探测增加延迟；历史版本误用当前格式；热修硬编码 webp 反而打断 jpeg 站 | 元信息 + 显式 `YCT_UNMINED_TILE_FORMAT` 双通道；探测结果短缓存 + single-flight；历史版本按自己的模板；失败要可见（日志 + 状态），不能只返回透明 200；jpeg 站回归用例必跑 |
| #154 | markers 分片/裁剪字段破坏详情、搜索、分享；瓦片缓存导致地图更新后仍显示旧图；缓存占满磁盘/内存 | 契约版本化，分片保留详情所需最小字段；瓦片按版本/ETag 失效，透明/错误不缓存；有界缓存 + 淘汰；边界 prefetch；markers 失败不影响底图；监控命中率与回源量 |
| #155 | TLS/HTTP/2 配置错误导致站点不可用；旧客户端/中间代理兼容问题；h2 与 no-store 组合收益被抵消 | 先在 staging 验证证书与 ALPN；保留 HTTP/1.1 回退；灰度/可一键回滚；不在明文开 h2c；监控协议占比与 5xx；与 #150 缓存策略一起验收 |
| #156 | 拆分后首屏无样式闪烁/布局跳动；级联顺序破坏导致全局样式回归；客户端导航 CSS 未就绪；请求数增加在 HTTP/1.1 下更慢 | 先建 24 张视觉回归基线并进 CI；保留 core 层与兼容层顺序；SSR HTML 注入对应路由 CSS；动态类名不做死代码清除；与 #155 同批上线；保留单包回退开关 |

## 5. 与既有产品约定的冲突点与开放问题

| Issue | 既有约定 | 冲突/缺口 | 需要决策 |
| --- | --- | --- | --- |
| #148 | [DESIGN L239](file:///workspace/yct-v2-3g7gzfuk/DESIGN.md#L239) 默认 HarmonyOS Sans SC、可切系统字体；[GOALS L201](file:///workspace/yct-v2-3g7gzfuk/docs/GOALS.md#L201) 同义；但 [DESIGN L66-L106](file:///workspace/yct-v2-3g7gzfuk/DESIGN.md#L66-L106) 的排版 token 全部写 `system-ui` | 文档内部对「默认字体」不一致；850KB 是否含 Material Symbols/电报纸/怀旧宋体未定义 | 产品+设计确认默认字体与预算边界；是否接受生僻字回退系统字体 |
| #149 | [content-asset-workflow.ts L274](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/content-asset-workflow.ts#L274) 允许单文件 20MB；[DESIGN L385](file:///workspace/yct-v2-3g7gzfuk/DESIGN.md#L385) 只要求固定比例/懒加载 | 上传 20MB 与首屏 ≤250KB 直接冲突；250KB 是「首屏可见图片」还是「全部图片」未定义 | 产品确认图片预算口径；是否把上传限制降到 2MB 并自动转码 |
| #150 | [REQUIREMENTS L444](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L444) 明确要求公开地图/出行 API 使用 stale-while-revalidate；[GOALS L382](file:///workspace/yct-v2-3g7gzfuk/docs/GOALS.md#L382) 只要求登录相关接口 no-store | [proxy.ts L16-L26](file:///workspace/yct-v2-3g7gzfuk/apps/web/proxy.ts#L16-L26) 把 no-store 扩大到所有非静态路径，覆盖接口自身策略；仓库内无显式压缩配置 | 产品确认各数据新鲜度 SLA；研发给出 allowlist + purge；运维确认线上是否已压缩 |
| #151 | [REQUIREMENTS L430](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L430) 要求弱网显示「最近一次可用数据」并标时间；[sw.js L162-L182](file:///workspace/yct-v2-3g7gzfuk/apps/web/public/sw.js#L162-L182) 把健康度放进安装预热 | 报告无缓存、无 SLA；`analyzedAt` 是分析时间却作为「数据时间」展示（[transit-network-health.ts L149](file:///workspace/yct-v2-3g7gzfuk/apps/web/lib/transit-network-health.ts#L149)、[panel L108](file:///workspace/yct-v2-3g7gzfuk/apps/web/components/transit-network-health-panel.tsx#L108)） | 产品确认报告新鲜度与标签口径；PWA 预热是否允许阻塞安装 |
| #152 | [REQUIREMENTS L244](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L244) 明确「地图主体客户端懒加载，服务端先返回页面壳」 | #152 要求 SSR 壳层产出地图内容，与既有架构约定直接冲突 | 产品/架构决定：修改 REQUIREMENTS 走 SSR 首帧，还是保留壳层但优化加载/骨架 |
| #153 | [REQUIREMENTS L184](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L184) 要求较新瓦片失败时必须继续显示静态瓦片，不能空白；[GOALS L36](file:///workspace/yct-v2-3g7gzfuk/docs/GOALS.md#L36) 静态 HTTPS 为安全默认 | 当前回退 jpeg + 透明 200 会静默空白，违反约定；[MAP_INTEGRATION L36-L49](file:///workspace/yct-v2-3g7gzfuk/docs/MAP_INTEGRATION.md#L36-L49) 仍写「静态站为 jpeg」 | 产品确认「失败要可见」的 UX；运维确认静态站真实格式；文档需同步更新 |
| #154 | [REQUIREMENTS L243](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L243) 要求公开地图 API 请求合并 + 短 TTL；[L444](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L444) 要求 SWR | 当前瓦片上游 `no-store`、当前瓦片被全局 no-store 覆盖，只有历史瓦片可缓存；markers 与瓦片耦合 | 产品确认地图数据可接受的新鲜度；研发统一当前/历史瓦片缓存策略 |
| #155 | 仓库只有 [deploy/nginx/yct-root-locations.conf](file:///workspace/yct-v2-3g7gzfuk/deploy/nginx/yct-root-locations.conf#L1-L63)，server block 在仓库外 | 无法确认生产是否已开 HTTP/2、TLS、gzip；Windows Nginx 版本与指令兼容性未知 | 运维确认 server block 与证书；产品确认是否要求全站 h2、是否接受 HTTP/1.1 回退 |
| #156 | [PHASE3_CSS_SPLIT_PLAN.md L37-L56](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L37-L56) 规定顺序 import；[L64](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L64)/[L72](file:///workspace/yct-v2-3g7gzfuk/docs/PHASE3_CSS_SPLIT_PLAN.md#L72) 说明视觉回归基线未进 CI | 文档写 9 个文件，实际 11 个；按路由拆分是新方案，尚未定义 FOUC/级联验收 | 设计/前端确认视觉回归基线；产品确认可接受的首屏样式闪烁为 0；与 #155 同批 |

### 开放问题清单（建议在草案中逐条挂到对应 issue）

- **Q1（#148）**：「全站 ≤850KB/页」是否包含 Material Symbols（当前 305KB）、电报纸字体（约 8.3MB）和怀旧宋体（约 15.9MB）？若不包含，需给这三类单独预算。
- **Q2（#148）**：默认字体继续用 HarmonyOS，还是弱网/省流量下默认系统字体？品牌一致性与首屏速度如何取舍？
- **Q3（#148）**：是否接受「生僻字回退系统字体」？如果不接受，需要为 CJK 扩展区单独准备回退字体，体积预算会上升。
- **Q4（#149）**：250KB 是「首屏可见图片」还是「整个首页所有图片」？hero 与信息流缩略图是否分预算？
- **Q5（#149）**：是否把编辑侧上传上限从 20MB 降到 2MB 并自动转码？历史 29.5MB banner 是否一次性重制？
- **Q6（#150）**：线上 JSON 当前是否已由 Next 压缩？若已压缩，问题只剩 no-store 与缓存策略；若未压缩，压缩放在 Next 还是 Nginx？
- **Q7（#150/#154）**：各类公开数据可接受的新鲜度是多少？内容发布必须秒级可见，还是 60s 内可见即可？
- **Q8（#151）**：健康度报告缓存 5/15/60min 哪一档？PWA 安装预热是否允许完全异步、不阻塞安装？
- **Q9（#152）**：是否修改 [REQUIREMENTS L244](file:///workspace/yct-v2-3g7gzfuk/docs/REQUIREMENTS.md#L244) 的「客户端懒加载 + 壳层」约定？若改，SSR 首帧由谁提供、是否走同源代理？
- **Q10（#153）**：底图失败时产品要「静默降级」还是「显式报错」？建议显式提示 + 重试，但需设计确认文案与位置。
- **Q11（#154）**：markers 是否允许按视口分片？分片会影响搜索「全量候选」与分享，需要产品确认搜索是否仍要全量。
- **Q12（#155）**：HTTP/2 是否作为生产硬要求？是否覆盖所有域名/CDN？Windows Nginx 版本是否支持所选指令？
- **Q13（#156）**：是否接受「路由级 CSS 拆分 + HTTP/2」作为方案？视觉回归基线由谁维护、是否进 CI？
- **Q14（全局）**：性能预算是否进 CI/发布门禁？建议至少对 `/`、`/map`、`/map/lines/[id]` 三条路径设硬阈值，回归即阻断。

## 6. 给「issue 初步结构化处理草案」的字段建议

建议每条 issue 在草案中至少包含以下字段，本报告第 1/3/4/5 节可逐条映射：

```yaml
issue: 148
priority: P1
user_paths: [首页, 地图, 出行, 线路详情, 运营详情, 账号, 搜索, 后台/物料]
network_profiles: [N2, N3, N4]
device_profiles: [D1, D2]
user_visible_symptom: "首屏字体替换/重排，11–17MB 流量，封面与瓦片被挤占"
acceptance:
  - "首访字体传输 ≤850KB"
  - "关键文字 FCP ≤1.5s Slow4G / ≤3s Weak3G"
  - "缺字 0，回退系统字体不出现豆腐块"
risks: [子集缺字, 字重映射, 品牌一致性, 发版缓存失效]
fallbacks: [system-ui 回退, 物料导出完整字体, 灰度发布]
open_questions: [Q1, Q2, Q3]
dependencies: [字体语料扫描, PWA 缓存策略]
```

### 草案速填表

| Issue | 优先级 | 批次 | 关键依赖 | 需产品拍板 |
| --- | --- | --- | --- | --- |
| #153 | P0 | 第 0 批 | 格式探测/回退、运维确认站点格式 | Q10 |
| #152 | P0 | 第 2 批 | #153/#154、SSR 方案 | Q9 |
| #149 | P1 | 第 1 批 | 上传治理、展示尺寸 | Q4/Q5 |
| #148 | P1 | 第 2 批 | 字体语料、回退链 | Q1/Q2/Q3 |
| #154 | P1 | 第 2 批 | 瓦片缓存、markers 分片 | Q11 |
| #150 | P1 | 第 1 批 | 缓存 allowlist、purge、压缩位置 | Q6/Q7 |
| #151 | P1 | 第 3 批 | 报告缓存、预热异步 | Q8 |
| #155 | P1 | 第 1 批 | 运维 server block/TLS | Q12 |
| #156 | P2 | 第 3 批 | 视觉回归基线、HTTP/2 | Q13 |

---

**审查结论**：9 条 issue 中，#153 是唯一应作为「可用性事故」处理的热修项；#152/#154 是地图核心路径的结构性问题；#148/#149 是首页与全站「打开就慢、流量暴涨」的最大来源；#150/#151 涉及既有产品约定（缓存/新鲜度）需要先拍板；#155/#156 是使能项与治理项，应与前几批配合而不是单独追求字节数。
