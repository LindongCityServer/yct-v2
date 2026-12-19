# PR #168 复检（head `35bc350`）

> 复检对象：`perf/homepage-image-responsive-variants`，head `35bc350`（上一版为 `0d61ae5`）。
> 方式同上次：只读、worktree 生产构建 + standalone + headless Chrome 实测，GitHub 报告 `mergeable: MERGEABLE`。

## 结论

**可合并**。上次两个必须处理点：①「接线即 404」已修好且补了验收脚本；② 冲突解决方式已写进 PR 说明，且分支已实际合入 #163、代码与控件清单都已按合并态落地。图片性能与功能指标全部仍成立。

剩余 3 项均为**不阻塞**的跟进项（见 §4），其中「新 nginx conf 仍不进部署包 / 文档没提」建议在合并前补一句或另开 issue。

---

## 1. 两个必须处理点的状态

### 1.1 nginx 变体缓存 conf —— 「接线即 404」已修，剩余「未接线」

新 `deploy/nginx/yct-image-variants-cache.conf` 相对上一版实质改动：

| 项 | 上一版 | 现在 |
|---|---|---|
| 路径解析 | 无 `alias`，nginx 去旧静态站根找文件 → 全部 404 | `alias C:/wwwroot/yct-v2/apps/web/public/legacy-assets/__variants__/`（第 9、24 行） |
| `/v2` 子路径 | 无 | 新增独立的 `location ^~ /v2/legacy-assets/__variants__/`（第 23-32 行） |
| 缺文件语义 | 404 会被 `add_header ... always` 标成一年 immutable | `error_page 404 = @yct_image_variant_not_found;` + 命名 location `no-store`（第 34-38 行） |
| 头重复 | `expires 1y` + `add_header` 双 `Cache-Control` | 已删 `expires 1y` |
| 注释误导 | 原写"由 yct-root-locations.conf include" | 改为写清部署路径与「部署根不同请替换 alias」 |

配套新增 `scripts/checks/verify-image-variant-cache.mjs`（`pnpm content:images:cache:check`），对线上检查「存在的变体 = 200 + immutable」「缺失的变体 = 404 + no-store」。实测对本地 standalone：

```
200 检查：status=200 cache-control=public, max-age=31536000, immutable
404 检查：status=404 cache-control=private, no-cache, no-store, max-age=0, must-revalidate
验收通过：变体 200 长缓存正确，缺失变体 404 且 no-store。
```

**仍未处理的两点**（不阻塞，因为 Next 自身已下发正确缓存头，实测见 §2.3）：

1. `deploy/nginx/yct-root-locations.conf` 依然没有 include 这个文件；
2. `scripts/web-build-artifact.ps1:1440` 仍只 `Copy-Item` `yct-root-locations.conf`，新 conf **不会进部署包**；`docs/DEPLOYMENT.md` / `ROOT_PATH_MIGRATION.md` 也没有任何一句提到它。

也就是说：文件本身现在是正确的，但只能由运维从仓库手工拷贝到 `C:\BtSoft\nginx\conf\vhost\extension\<site>\`（该目录已被主配置 include）。建议要么在 `web-build-artifact.ps1` 的 nginx 拷贝清单里加一行、要么在 `ROOT_PATH_MIGRATION.md:229` 附近补一句安装说明。低风险但属于"文档与产物不一致"。

一个附带注意点：nginx 直发 `.webp` 依赖 `mime.types` 有 `image/webp`（`docs/MAP_HISTORY.md:80` 早前提过要手工补）；宝塔老版本 nginx 缺这条时会给 `application/octet-stream`，浏览器仍能渲染，但建议一并确认。

### 1.2 合并冲突解决方式 —— 已写入 PR 说明，且代码已是合并态

- PR 正文新增「基线确认与 #163 冲突面」小节，明确列出 `progressive-image.tsx` / `controls-inventory.json` 会冲突、冲突点位置，并写明"建议 #163 先合入，本分支 rebase 后重跑 `ui:controls:sync` 与 `content:images:check`"。
- 分支已实际合入 #163（`6987089` 在 head 的祖先链里），`origin/main` 现在也指向 `6987089`；`git merge-tree origin/main pr/168` 无冲突，`gh pr view` 报 `MERGEABLE`。
- 代码层面正是我上次要求的形式（`apps/web/components/progressive-image.tsx:107-110`、`:169-171`、`:257-262`）：

```ts
const optimizerSrc =
  optimize && !responsiveSrc && maxDisplayWidth && !deferForeground
    ? buildProgressiveImageOptimizerSrc(src, maxDisplayWidth)
    : undefined;
```

`startLadder` 保留 `if (!optimize) return;`，`useEffect` 依赖包含 `optimize`，注释也改成"optimize=false 时禁用优化器；静态变体优先于运行时优化器"。**#163 的后台私有图链路没有被破坏**：`pnpm poi:image-cache:check` 21/21 通过。
- 控件清单已在 `35bc350` 同步：`pnpm ui:controls:check` → `38 个页面 / 175 个文件 / 4185 节点` 通过。

---

## 2. 生产环境指标复测（head `35bc350`，standalone + 冷缓存）

构建门禁：`pnpm build` exit 0（含 `content:images:check`、`ui:*`、`map:measure:check`、`changelog:check`，其中 changelog 已收录 #163）；`pnpm typecheck` 通过；`content:images:check` 11/11；`poi:image-cache:check` 21/21；`content:images:cache:check` 通过。

### 2.1 网络实测

| 视口 | content_banner 原图请求 | 变体请求 | 变体非 200 | 首屏图片 | 整页图片 | CLS |
|---|---:|---:|---:|---:|---:|---:|
| 390×844 DPR1 | **0** | 28 | 0 | 53.8KB | 100.8KB | 0 |
| 390×844 DPR2 | **0** | 27 | 0 | 77.6KB | 148.5KB | 0.0009 |
| 390×844 DPR3 | **0** | 28 | 0 | **141.7KB** | 299.3KB | 0 |
| 1440×900 DPR1 | **0** | 28 | 0 | 52.1KB | 151.4KB | 0.0186 |
| 1440×900 DPR2 | **0** | 28 | 0 | 130.0KB | 318.3KB | 0.0186 |

与上一版 `0d61ae5` 的合并态数值逐项一致（首屏 53.8/77.6/141.7KB、CLS 0~0.0186），说明这次更新只动了部署配置、注释与清单行号，没有回归。

- 112 个变体 URL 逐个 `curl`：**200 112 / 非 200 0**。
- 图片实际渲染正常：`.hero-feature-image` 与 `.feed-item-cover img` 全部 `is-loaded`、`complete=true`、`naturalWidth>0`，`currentSrc` 指向 `__variants__`，无破图。
- 信息流 `sizes="76px"` 生效，`srcSet` 为 160w/320w；hero 为 390/720/768/1080/1440 + `sizes="(max-width:760px) calc(100vw - 32px), 720px"`。

### 2.2 布局 / CLS 回归

| 指标 | 现在 | 上次（基线 = #163） |
|---|---|---|
| hero 盒 390 | 560.9 × 315.5（1.778） | 相同 |
| hero 盒 1440 | 763.2 × 429.3（1.778） | 相同 |
| 信息流封面 1440 / 390 | 76 × 57 / 64 × 48 | 相同 |
| `scrollWidth` @390 | 541（既有横向溢出） | 541 |

CLS 0~0.0186，远低于 0.1；无新增位移。

### 2.3 缓存头

```
GET /legacy-assets/__variants__/720/data/content_banner/yct-v2.jpg.8e963357.webp
200  cache-control: public, max-age=31536000, immutable
GET /legacy-assets/__variants__/720/data/content_banner/__missing__.webp
404  cache-control: private, no-cache, no-store, max-age=0, must-revalidate
```

即：不依赖任何 nginx 手工配置，应用自身已经满足新验收脚本的两条断言。

---

## 3. 仍未变化的两项（上次已报，属跟踪项）

1. **信息流里 2 张 wiki 远程封面仍会 7s 超时后回退原图**：`/_next/image?url=https://shangxiaoguan.top/wiki/...&w=384` → 504 / 7.02s，服务端日志 `upstream image response timed out`。这是基线既有行为（基线走 `w=64`），不是本 PR 引入；结论同上次：**另开 issue，不阻塞**。
2. **LQIP 阶梯仍会对变体本身再走一次优化器**：`/_next/image?url=...__variants__/390/...`（1–6.5KB）。注释说的"两套路径不叠加"只对前景成立。建议 `startLadder` 里加 `|| responsiveSrc`。

另外，变体 manifest 仍整体打进客户端 chunk（`chunks/1677-*.js`，37KB raw / **9.8KB gzip**），与上次一致。

---

## 4. 建议跟进（均不阻塞合并）

| 优先级 | 事项 |
|---|---|
| P2 | `web-build-artifact.ps1:1440` 的 nginx 拷贝清单补 `yct-image-variants-cache.conf`，或在 `ROOT_PATH_MIGRATION.md` 写一句安装位置；否则该 conf 事实上是死配置 |
| P3 | `content:images:cache:check` 只挂在 `package.json`，未进 CI / 部署 runbook；建议写进发布验收步骤（它需要活服务，不适合 CI 直接跑） |
| P3 | `startLadder` 命中静态变体时跳过 LQIP 阶梯，省掉对变体的重复优化请求 |
| P3 | 变体 manifest 只注入首页实际使用的源，减小 9.8KB gzip 首屏 JS 并减少文件名暴露 |
| P3 | 确认生产 nginx `mime.types` 含 `image/webp`（若最终启用 nginx 直发） |

---

## 5. 复现

```bash
git worktree add /tmp/sim/pr168 -b sim/pr168-latest refs/remotes/pr/168   # 35bc350
cd /tmp/sim/pr168 && pnpm install --frozen-lockfile && pnpm build
cp -r apps/web/.next/static apps/web/.next/standalone/apps/web/.next/static
cd apps/web/.next/standalone/apps/web && PORT=3300 YCT_RUNTIME_ROOT=/tmp/sim/runtime node server.js
node scripts/checks/verify-image-variant-cache.mjs --base-url http://127.0.0.1:3300
```
