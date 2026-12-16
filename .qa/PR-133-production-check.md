# PR #133 生产环境检查报告

- PR：`perf(bundle): 搜索面板改为动态加载，移出首包 (#86)` — https://github.com/LindongCityServer/yct-v2/pull/133
- 触发：`pr.updated` / WangKai-878787
- 拉取：`git fetch origin pull/133/head:pr-133` → HEAD `9f2fd51`，merge-base `c60a44b`（= 当前 master）
- 环境：Linux，Node v22.23.4，pnpm 11.7.0，Chrome 可用（`/usr/bin/google-chrome`）
- 本地检查分支：`qa/pr-133`（PR 代码）；所有日志在本目录 `*.log` / `*.json`

## 一、结论

| 检查项 | 结果 |
| --- | --- |
| diff 是否把搜索面板改为动态加载并移出首包 | 通过（`next/dynamic` + `ssr: false`，仅 `/ask` 页保留静态引入） |
| production 安装 | 通过（`pnpm install --frozen-lockfile`，lockfile 未变） |
| production 构建 | 通过（`pnpm --filter @yct/web build` EXIT=0，Compiled successfully in 32.8s） |
| 生产启动与路由可用 | 通过（standalone `server.js`，`/`、`/ask`、`/search`、`/services/faq`、`/offline` 全部 200） |
| 搜索面板按需加载 / 功能可用 | 通过（首屏不请求面板 chunk，点击后拉取 4 个独立 chunk，检索出 12 条结果，Escape 关闭、二次打开正常，`/ask` 正常） |
| SSR / 水合 / 运行时错误 | 无（console error 0、page exception 0、hydration 命中 0） |
| 首包体积实际下降 | 通过（**427.9KB → 335.3KB gzip，-92.6KB / -21.6%**，首屏脚本 16 → 13） |
| **首包门禁在发布脚本的调用方式下可用** | **不通过（高）**：`verify-initial-bundle.mjs` 只复制 `standalone/apps/web`，pnpm 相对软链接失效；经 `pnpm`(tsx) 调用因 `NODE_PATH` 泄漏而"假通过"，按 `web-build-artifact.ps1` 的 `node` 方式调用必然失败 |

**总判定：功能与体积目标达成，可进入发布候选；但首包门禁的 standalone 副本逻辑需先修，否则发布打包链路（`pnpm web:artifact`）在纯 node 调用下会直接失败。**

## 二、diff 核对（是否真正移出首包）

- [global-search-host.tsx:20-23](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-host.tsx#L20-L23)：`dynamic(() => import('./global-search-panel'), { ssr: false })`，宿主不再静态 import 面板。
- [global-search-host.tsx:31](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-host.tsx#L31)：新增 `SearchPanelBoundary` 错误边界，chunk 失败只降级为提示条，不拖垮整页。
- [global-search-host.tsx:186](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-host.tsx#L186)、[:232](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-host.tsx#L232)：打开请求先缓存再加载；双击 Shift / 长按语音手势下沉到宿主层，面板未挂载也能触发。
- [global-search-panel.tsx:402-413](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-panel.tsx#L402-L413)、[:423](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-panel.tsx#L423)：消费宿主缓存的首次打开请求；订阅完成后回调 `onReady`。
- 全仓仅在 [app/ask/page.tsx:2](file:///workspace/yct-v2-frdjhnxk/apps/web/app/ask/page.tsx#L2) 仍静态引入面板（独立页，非首包链路）。
- `app/layout.tsx` 未改动，仍然只挂 `<GlobalSearchHost />`（面板因此从 layout 首屏 chunk 中移出）。

构建产物侧证据（`react-loadable-manifest.json`）：

```
components/global-search-host.tsx -> ./global-search-panel
  files: 9481(3.5KB gz) 5784(4.7KB) 1687(57.5KB) 7097(3.2KB) 4699(3.8KB) 4082(30.6KB)
```
其中 `1687`、`4082` 在基线中正是首屏脚本（见下表），共 **95.1KB gzip** 移出首屏。

## 三、构建日志

- 基线（`c60a44b`）：`.qa/build-baseline.log`，`EXIT=0`
- PR（`9f2fd51`）：`.qa/build-pr.log`，`EXIT=0`

```
$ node ../../scripts/ui-controls-inventory.mjs --check && node ../../scripts/sync-material-symbols-font.mjs --check && next build --webpack
控件清单校验通过：38 个页面，175 个源码文件，4183 组源码节点。
Material Symbols 清单校验通过，共 344 个图标。
▲ Next.js 16.2.9 (webpack)
✓ Compiled successfully in 32.8s
EXIT=0
```

补充校验（`.qa/checks-pr.log`，全部 EXIT=0）：`typecheck`、`ui:controls:check`、`ui:plan:check`、`portal:tokens:check`、`ui:breakpoints:check`、`changelog:check`。

## 四、bundle 前后体积（同一度量脚本，production standalone + 首页 HTML 的脚本标签逐个 gzip）

| 指标 | 基线 c60a44b | PR 9f2fd51 | 变化 |
| --- | --- | --- | --- |
| 首屏脚本数 | 16 | 13 | -3 |
| **首包 gzip 合计** | **427.9KB** | **335.3KB** | **-92.6KB（-21.6%）** |
| 首屏 HTML 字节 | 43,982B | 40,689B | -3,293B |
| 全站 JS chunk 总数 | 291 | 293 | +2 |
| 全站 JS gzip 合计 | 1850.1KB | 1852.2KB | +2.1KB（+0.11%） |

口径核对：移出 95.1KB（1687+4082+7097+4699）− 宿主新增 2.7KB（layout chunk 15.2→17.9KB）≈ -92.4KB，与实测 -92.6KB 吻合；总量仅 +2.1KB，说明是"位置后移"而非删代码。

原始数据：`.qa/measure-baseline.json`、`.qa/measure-pr.json`；门禁自测输出 `首屏脚本 13 个，gzip 335KB；面板独立 chunk 4 个`，与独立度量一致。

## 五、生产运行验证

方式：复制整个 `standalone` 到临时目录 + 相对链接 `.next/static`，`NODE_ENV=production node server.js`，Chrome headless 经 CDP 驱动（`/tmp/qa-runtime-check.mjs`，结果 `.qa/runtime-pr.json`）。

| 路由/场景 | 结果 |
| --- | --- |
| `/`、`/ask`、`/search?q=地铁`、`/services/faq`、`/offline` | HTTP 200 |
| 首页首屏未交互 | 未请求面板独立 chunk，DOM 无 `.global-search-panel`，console error 0 |
| 点击「问一问」入口 | 面板打开，新拉取 `7097/4699/4082/1687` 四个 chunk |
| 输入「地铁」 | 实时结果渲染 12 条（服务/FAQ/Wiki 等分组正常） |
| Escape | 面板关闭；再次点击可重新打开（复用已加载 chunk） |
| `/ask` 独立页 | 面板正常渲染，无新增报错 |
| hydration | `hydrationIssues: []`（无 did not match / Minified React error） |
| page exception | `[]` |

运行期出现的 API 响应 `503 /api/theme/ldpass`、`401 /api/account/locale-preference`、`404 /api/material-symbols/*` 与本 PR 无关（diff 未触及这些路由，本沙箱无 ldpass 上游、无登录态、无图标代理上游），界面无报错提示。

仓库门禁 `pnpm bundle:initial:check`（`.qa/bundle-check.log`）：**18/18 通过**，含首击不丢、长按语音首帧不丢、chunk 失败可重试、双击 Shift 拉起面板、发布目录快照一致等浏览器用例。

## 六、问题清单

### 1.（高）首包门禁的 standalone 副本在纯 node 调用下不可运行
- 位置：[verify-initial-bundle.mjs:202](file:///workspace/yct-v2-frdjhnxk/scripts/checks/verify-initial-bundle.mjs#L202)（`releaseStandaloneRoot = .next/standalone/apps/web`）、[:208-234](file:///workspace/yct-v2-frdjhnxk/scripts/checks/verify-initial-bundle.mjs#L208-L234)（只复制 `apps/web`）；调用方 [web-build-artifact.ps1:1160-1163](file:///workspace/yct-v2-frdjhnxk/scripts/web-build-artifact.ps1#L1160-L1163)（`node scripts\checks\verify-initial-bundle.mjs`）。
- 原因：pnpm 隔离布局下 `standalone/apps/web/node_modules/next` 是指回 `standalone/node_modules/.pnpm/...` 的**相对软链接**（`../../../node_modules/.pnpm/next@16.2.9...`）。只复制 `apps/web` 后，链接上跳三级落到 `/tmp`，`require('next')` 直接 ENOENT。
- 实测证据：
  - `pnpm bundle:initial:check`（= `tsx --test`）：18/18 通过。
  - `node scripts/checks/verify-initial-bundle.mjs`（发布脚本的调用方式）：`not ok 12 - 构建产物：面板 chunk 不在首屏脚本`，报 `服务器在 60000ms 内未就绪... Cannot find module 'next'`（`.qa/gate-plain-node.log`）。
  - 差异根因：tsx 会向子进程泄漏 `NODE_PATH`（含 `node_modules/.pnpm/node_modules`，其中确有 `next`/`react`）。同一子进程在 tsx 父进程下 `require.resolve('next')` 成功，在纯 node 父进程下失败。
- 影响：CI（`pnpm bundle:initial:check`）会"假通过"，而发布打包（PowerShell 里用 `node` 调用）会抛 `Initial bundle check failed`，或（Windows junction 场景）悄悄回到原发布目录，违背"门禁不改动发布目录"的断言。
- 建议：复制整个 `.next/standalone`（保留 `node_modules/.pnpm`）再进入 `apps/web` 启动；或在副本内重建 `node_modules`；不要依赖 `NODE_PATH`。

### 2.（中）"根布局不再引入 FAQ"是恒真断言
- 位置：[verify-initial-bundle.mjs:78-80](file:///workspace/yct-v2-frdjhnxk/scripts/checks/verify-initial-bundle.mjs#L78-L80)。
- 基线 `app/layout.tsx` 本来就没有 `faq-translations|faq-content|global-search-panel` 引用，此断言在改动前后都成立，无法证明"移出首包"。真正起作用的是 [:52-76](file:///workspace/yct-v2-frdjhnxk/scripts/checks/verify-initial-bundle.mjs#L52-L76) 的静态引入检查与 [:295-343](file:///workspace/yct-v2-frdjhnxk/scripts/checks/verify-initial-bundle.mjs#L295-L343) 的产物断言。建议删除或改为对构建产物断言。

### 3.（中）首屏预算余量偏小
- 位置：[verify-initial-bundle.mjs:21](file:///workspace/yct-v2-frdjhnxk/scripts/checks/verify-initial-bundle.mjs#L21)，预算 360KB，实测 335.3KB，余量约 25KB（6.9%）。任何首屏新增依赖都会触线，可能逼迫后续 PR 做与业务无关的拆包。建议预算与基线绑定（如基线 +5%）并在报告中打印基线值。

### 4.（低）首次打开搜索需冷下载 95.1KB gzip
- 4 个独立 chunk 合计 95.1KB gzip（1687 57.5 + 4082 30.6 + 7097 3.2 + 4699 3.8）。未做 hover/idle 预取（门禁明确禁止 idle 预取），首击到面板可见存在一次网络往返。属可接受权衡，建议产品侧确认弱网体验。

### 5.（低）PowerShell 打包改动未能实机验证
- 位置：[web-build-artifact.ps1:1144-1166](file:///workspace/yct-v2-frdjhnxk/scripts/web-build-artifact.ps1#L1144-L1166)（门禁接入）、`:433-470`（`.yct-data` 剔除 + static 可迁移断言）、[`:468`](file:///workspace/yct-v2-frdjhnxk/scripts/web-build-artifact.ps1#L468)（`function Copy-YctPublicAssets {  param(` 换行合并，仅格式问题）。
- 本沙箱无 `pwsh`/`robocopy`，无法执行；语义上 `.yct-data` 排除与 `Assert-YctStagingRelocatable` 方向正确，但未获得运行证据。

### 6.（低）语音手势 `source` 丢失
- [global-search-host.tsx:232-260](file:///workspace/yct-v2-frdjhnxk/apps/web/components/global-search-host.tsx#L232-L260) 宿主层 `onStart: () => publishAssistantVoiceRequested('start')` 未携带 `source`，面板侧 `start(source)` 依赖该参数区分入口。功能不受阻（面板挂载后会接管），但埋点/提示可能缺失来源。

## 七、建议的后续动作

1. 修复门禁副本策略（问题 1），并在 CI 里额外跑一次纯 `node` 调用，避免 tsx 的 `NODE_PATH` 掩盖问题。
2. 删除/改写恒真断言（问题 2），预算改为与基线联动（问题 3）。
3. 在本机 PowerShell + Chrome 环境跑一次 `pnpm web:artifact`，确认 `.yct-data` 排除与 static 可迁移断言实际生效（问题 5）。
4. 产品确认首次打开面板的 95KB 冷下载体验（问题 4）。
