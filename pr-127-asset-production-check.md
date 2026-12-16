# PR #127 生产环境资源加载检查

- PR：perf(assets): 字体改用 woff2 优先，横幅与封面改走图片优化器 (#75)
- 提交：`691138d`（`origin/pr-127`），作者 WangKai-878787
- 检查人：质量与发布工程师　检查日期：2026-12-16
- 检查方式：PR 分支本地构建 + 生产产物实测（Chromium 157、Node 22.23.4、pnpm 11.7.0），并对线上 `https://yct.shangxiaoguan.top` 做只读探测

---

## 一、结论

**有条件可上线：功能不会坏（实测无 404、无破图、字体均能加载），但 PR 标题宣称的两项收益一项只兑现了一半，且材料类页面会多下载 8.4MB 无效字体。**

| 判定 | 说明 |
| --- | --- |
| 是否阻断发布 | 否。不阻断，回滚成本也低（只涉及静态资源与 CSS） |
| 是否建议按现状上线 | 不建议。建议先修 1 个高优先级问题（`/content-assets` 封面优化实际未生效）+ 1 个中优先级问题（寒蝉锦书宋 woff2 在 Chromium 解析失败、白下载 8.4MB） |
| 字体收益 | 兑现。首页首访字体从 23.9MB（ttf）降到 13.3MB（woff2），Telegraph/寒蝉从 `no-store` 变为 `immutable` |
| 图片收益 | 部分兑现。`/legacy-assets` 与白名单远程图正常走优化器；`/content-assets`（后台上传图的落盘目录）封面**完全没走优化器**，仍直出原图 |

---

## 二、验证范围与命令

```bash
# 1) 取 PR 分支、独立 worktree（不改动工作区）
git fetch origin 'refs/pull/127/head:refs/remotes/origin/pr-127'
git worktree add /tmp/pr127 origin/pr-127
pnpm install && pnpm -r --filter "./packages/**" build
cd apps/web && npx next build --webpack          # 构建成功，BUILD_ID=BSyPdT7_8R2UD-fj7nDsW

# 2) 新增校验脚本
pnpm assets:budget:check                          # 4/4 通过

# 3) 生产产物本地起服 + Chromium 实测（观测网络请求、document.fonts、React fiber）
PORT=3311 NODE_ENV=production npx next start -p 3311
```

线上只读探测（不写任何数据）：`/_next/image`、`/_next/static/media/*.woff2`、`/fonts/*`、`/content-assets/*` 的响应码、MIME、缓存头与耗时。

---

## 三、字体：woff2 优先级与回退

### 3.1 结论：优先级正确，回退链在 Chromium 中生效

| 字体 | woff2 体积 | 回退体积 | Chromium `document.fonts` |
| --- | --- | --- | --- |
| HarmonyOS Sans SC Regular | 4,279,032 | ttf 8,261,128 | `loaded` |
| HarmonyOS Sans SC Medium | 4,341,792 | ttf 8,227,312 | `loaded` |
| HarmonyOS Sans SC Bold | 4,403,468 | ttf 8,158,996 | `loaded` |
| Telegraph Handwriting | 1,969,080 | ttf 3,284,632 | `loaded` |
| Telegraph Dot Matrix | 911,560 | otf 5,325,060 | `loaded` |
| Noto Sans Mongolian | 91,720 | ttf 374,732 | `loaded` |
| YctChillJinshuSong | 8,425,676 | otf 15,931,456 | **`error`** |

- 构建产物 CSS（`apps/web/.next/static/css/97b4181dadf98ece.css`）每个 `@font-face` 的首个 `src` 均为 woff2，且 `font-display: swap` 保留：[10-base.css](file:///workspace/yct-v2-m8f5lyvt/apps/web/app/styles/10-base.css)（PR 分支第 2–58、5617–5625 行）。
- Chromium 实测只请求 woff2，未请求 ttf，说明优先级生效。
- 回退链确实可用：寒蝉锦书宋 woff2 解码失败后，Chromium 继续请求 `.otf` 回退源并同样失败，最终落到系统字体——即"首个 src 失败不会导致整条链失效"。
- 体积核对：woff2 合计 23.29MB，原 ttf/otf 合计 48.4MB，减半。首页首访实际下载 Regular/Medium/Bold + Material Symbols ≈ **13.3MB**（此前约 23.9MB）。

### 3.2 问题 1（中）：寒蝉锦书宋 woff2 在 Chromium 中解析失败，且白下载 8.4MB

- 证据：Chromium 控制台
  ```
  Failed to decode downloaded font: .../chill-jinshu-song-wide-bold.56515c47.woff2
  OTS parsing error: cmap: Bad mapping (4E82 -> 0) in mapping 0 of variation selector 0
  cmap: Failed to parse table
  ```
  `.otf` 回退源报**完全相同**的 OTS 错误，说明字体源文件本身不合法（`cmap` 表损坏），不是 woff2 转换引入的问题。
- 影响：该字体在 Chromium 从未真正生效（属既有缺陷）；本次 PR 只是在其前面加了一个 8.4MB 的必然失败下载。实测加载链为：woff2 8.4MB（失败）→ otf 14.4MB（gzip 后，失败）→ 系统字体，页面因此付出约 19MB 无效流量（此前约 10.8MB）。
- 触发面：`@font-face` 声明 + 浏览器端 canvas 取字（[material-glyph-browser-assets.ts](file:///workspace/yct-v2-m8f5lyvt/apps/web/lib/material-glyph-browser-assets.ts#L40)），主要在素材/海报编辑类页面。
- 建议：本次先不发布该 woff2（删掉文件与首个 `src`），或修 `cmap` 后重新生成；同时给 `verify-asset-budget` 增加"字体可被解析"的校验。

### 3.3 问题 2（低）：仍无子集化/分片，"25MB 字体预算"只是给现状兜底

- `scripts/checks/verify-asset-budget.mjs:38-53` 把阈值设为 25MB，实测 23.29MB，**仅剩 1.71MB 余量**；再加一个字重就会误报。
- 三个 HarmonyOS 字重各 4.2–4.4MB 全量 CJK，无 `unicode-range` 分片、无 `preload`。首页首访 13.3MB 字体对移动网络仍属高风险。
- 建议：按 `unicode-range` 切常用字 + 提供 `font-display: swap` 的前提下补 `preload` 关键子集；预算按"首屏实际加载"而非"仓库内文件总和"计算。

### 3.4 观察（低）：ttf/otf 回退仍会被打进构建产物

`.next/static/media` 同时产出 woff2 与 ttf/otf（目录 48MB），`apps/web/public/fonts` 仍保留 15.9MB otf + 3.3MB ttf。现代浏览器不会请求这些回退，属构建产物与发布包冗余。

---

## 四、横幅与封面：走图片优化器

### 4.1 结论：`/legacy-assets` 与白名单远程图正常；`/content-assets` 封面实际未生效（高）

**线上（当前 main 构建）优化器可用性实测**（用 PR 将生成的同款 URL）：

| 请求 | 结果 |
| --- | --- |
| `/_next/image?url=https%3A%2F%2Fyct.shangxiaoguan.top%2Fcontent-assets%2Fwp-2ea0….jpg&w=1920&q=75` | **200** `image/webp` 43,720B，0.53s（原图 83,672B，降 48%） |
| 同上 `w=640` | 200 `image/webp` 19,732B |
| `url=%2Fcontent-assets%2F…`（相对路径） | **400** `The requested resource isn't a valid image.` |
| `url=%2Flegacy-assets%2Fdata%2Fcontent_banner%2F….png&w=640` | 200 |
| 白名单远程 `wiki.shangxiaoguan.top/…&w=1920` | 200 `image/webp` 33,650B |
| 非法宽度 `w=1000` | 400（`deviceSizes` 未包含） |

- 说明"必须转同源绝对地址"的代码分支是对的：[progressive-image-source.ts](file:///workspace/yct-v2-m8f5lyvt/apps/web/lib/progressive-image-source.ts#L61-L111)；线上自环回抓取可用（0.5s），无 7 秒超时风险。
- 缓存头正常：`/_next/image` → `Cache-Control: public, max-age=14400, must-revalidate`；`/_next/static/media/*.woff2` → `public, max-age=31536000, immutable`。
- `w=1920` / `w=640` 均命中 `next.config.mjs` 的 `images.deviceSizes`，不会 400。

**问题（高）：`/content-assets` 封面在 SSR 与 CSR 结果不一致，导致优化地址始终没有被浏览器采用。**

- 根因：优化地址需要 `window.location.origin` 才能拼出同源绝对地址（[progressive-image-source.ts](file:///workspace/yct-v2-m8f5lyvt/apps/web/lib/progressive-image-source.ts#L90-L101)），服务端没有 `window` → SSR 输出**原图** `src`；水合后客户端算出优化地址，但 React 未回写该属性。
- 实测（同一构建，只改封面前缀做 A/B）：
  - `/legacy-assets/qa/cover.png`：SSR 直接输出 `/_next/image?...w=1920`，浏览器发出 1920/640 两个优化请求，均 200 `image/webp`，DOM `src` 为优化地址。
  - `/content-assets/qa-cover.jpg`：SSR 输出 `src="/content-assets/qa-cover.jpg"` + `<link rel="preload" as="image" fetchPriority="high">`；整个页面生命周期内**没有任何 `/_next/image` 请求**，DOM `src` 始终为原图。
  - React fiber 佐证：`maxDisplayWidth=1920`、effect 依赖里 `foregroundSrc` 已是 `/_next/image?...`、`optimizerFallbackSrc=null`（说明不是"失败回退"），但 DOM 属性仍为原图——即 SSR/CSR 属性不一致且未被修正。
- 影响面：线上首页当前 22 张横幅/封面中仅 1 张是 `/content-assets`，其余为 `/legacy-assets` 或白名单远程图（不受影响）。但后台上传图默认落在 `apps/web/public/content-assets`（`.env.example` 的 `YCT_CONTENT_ASSET_UPLOAD_DIR`），新增内容会持续进入这条失效路径。
- 建议（二选一）：
  1. 服务端显式传入 origin（如 `YCT_PUBLIC_SITE_URL`）给 `buildProgressiveImageOptimizerSrc`，让 SSR/CSR 结果一致；
  2. 让 `/content-assets` 也能用相对路径（例如加一个站内图片读取路由），从根上不再依赖 origin。

**问题（低）：`w` 取值与 `deviceSizes` 隐式耦合**

`maxDisplayWidth={1920}` / `{640}`（[operations-home.tsx](file:///workspace/yct-v2-m8f5lyvt/apps/web/components/operations-home.tsx) PR 分支第 250、603 行）只在 `deviceSizes` 命中时才有效，否则优化器返回 400 并静默回退原图。新增的 `verify-asset-budget.mjs:72-78` 只做正则匹配，不校验与 `deviceSizes` 的一致性。

---

## 五、发布与流程侧观察

1. **CI 不跑 `next build`**：[ci.yml](file:///workspace/yct-v2-m8f5lyvt/.github/workflows/ci.yml) 只有一个 `checks` 作业（typecheck + 各类校验）。本次 PR 的 CSS 资源解析、优化器行为、SSR/CSR 一致性都不会被 CI 拦住；PR 新增的 `assets:budget:check` 只覆盖"首个 src 是 woff2 / 文件总量"。
2. **`public` 体积已接近阈值**：实测 94.96MiB，检查脚本上限 100MB（`verify-asset-budget.mjs:55-70`），余量 5.04MB，后续任意素材新增都可能让 CI 变红。
3. **部署脚本兼容性**：`scripts/web-build-artifact.ps1:1180` 仍按 ttf 名单校验并复制 HarmonyOS 字体，本次改动不影响服务端渲染用字（`material-renderer.ts:194-203` 仍读 ttf/otf），静态目录整体复制也包含新 woff2，无需改动。
4. **无 CSP、Service Worker 不缓存字体**，本次改动不引入头策略风险。

---

## 六、上线前建议修复清单

| 级别 | 项目 | 位置 |
| --- | --- | --- |
| 高 | `/content-assets` 封面 SSR/CSR 不一致，优化地址未生效；SSR 还输出高优先级原图 preload | `apps/web/lib/progressive-image-source.ts:68-111`、`apps/web/components/progressive-image.tsx:69-82` |
| 中 | 寒蝉锦书宋 woff2 在 Chromium `cmap` 解析失败，白下载 8.4MB | `apps/web/app/fonts/chill-jinshu-song-wide-bold.woff2`、`apps/web/app/styles/10-base.css:52-58` |
| 中 | CI 缺少生产构建（`next build`）与资源端到端校验 | `.github/workflows/ci.yml` |
| 低 | 字体预算阈值形同兜底（23.29/25MB），且校验不验证字体可解析 | `scripts/checks/verify-asset-budget.mjs:38-53` |
| 低 | `maxDisplayWidth` 与 `deviceSizes` 隐式耦合，无校验 | `scripts/checks/verify-asset-budget.mjs:72-78`、`next.config.mjs` |
| 低 | 回退 ttf/otf 仍进入构建产物（media 48MB）与 public 目录，建议清理或明确保留理由 | `.next/static/media`、`apps/web/public/fonts` |

---

## 七、未能验证的部分

- 生产服务器侧的自环回抓取（hairpin）只在公网侧完成验证（`/_next/image` 对 `https://yct.shangxiaoguan.top/content-assets/...` 返回 200，0.53s），未登录服务器确认 nginx/防火墙对"本机访问自身公网域名"的长期稳定性。
- 未在真实移动网络与 iOS Safari/Firefox 上验证 woff2 解码（Chromium 157 已覆盖主流内核；Safari 对 woff2/CFF 的支持需另测）。
- 未做整站回归（仅在首页与素材取字路径上验证字体与图片链路）。
