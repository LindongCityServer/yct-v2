# [性能] 首页图片治理：信息流封面按展示尺寸下发，390px 冷加载图片从 28.8MB 降到 ≤250KB

> 状态：本地草稿（未改代码、未建分支、未 push、未创建或评论 GitHub issue）  
> 仓库：`yct-v2`  
> 建议标签：`performance`、`frontend`、`images`  
> 建议分支：`perf/homepage-image-variants`  
> 严重级别：高（首页最大单项传输来源，直接放大移动端 LCP）  
> 关联：与「字体子集化」独立，可并行；LCP 的最终验收需两项都合入。

## 1. 现状与实测证据

### 1.1 线上实测（已完成，作为本 issue 的基线）

| 指标 | 实测值 |
| --- | ---: |
| 首页 390px 冷加载总传输 | 46MB |
| 其中图片传输 | 28.8MB |
| 其中单张信息流封面 | 10.4MB |
| 首页 390px 移动端 LCP | 24.4s |

图片占首页冷加载传输的约 62.6%，是第一大单项；字体占 11.2–17.1MB，两者共同挤压首屏 hero 的下载带宽。

### 1.2 仓库侧复核（本次只读核对）

首页封面目录：`apps/web/public/legacy-assets/data/content_banner/`

| 统计项 | 数值 |
| --- | ---: |
| 封面文件数 | 13 |
| 13 个文件总字节 | 29,542,411 B（28.17MiB） |
| 与实测图片 28.8MB 的差异 | 约 0.6MB，差额为头像/图标/占位图等 |
| 最大单文件 | `25报告头图.png`，10,414,068 B（9.93MiB），占封面总量 35.3% |
| 其余大图 | `公交水镜未来馆站.png` 2.94MB、`服管会呼吁共同维护线路运营秩序.png` 2.84MB、`综合保税区部分公交站更名.png` 2.80MB、`北联轨交展展厅.png` 2.66MB、`临东金桦机场开工.png` 2.40MB 等 |

首页两条渲染链路都直接使用原图：

| 位置 | 代码 | 展示尺寸 | 现状 |
| --- | --- | --- | --- |
| Hero 轮播 | `apps/web/components/operations-home.tsx:242-250` | 390px 视口下约 358×201 CSS px；容器固定 16:9（`apps/web/app/styles/10-base.css:1214-1216`） | `ProgressiveImage` 未传 `maxDisplayWidth`/`srcSet`，`loading` 仅控制时机，不控制字节 |
| 信息流封面 | `apps/web/components/operations-home.tsx:596-602` | 76×57 CSS px（`apps/web/app/styles/20-layout.css:1849-1871`） | 同上；13 条信息流各下载一张原图，单张最大 10.4MB |

`ProgressiveImage` 的默认行为：

- `apps/web/components/progressive-image.tsx:68-76`：没有 `maxDisplayWidth` 时，`optimizerSrc` 为 `undefined`，`foregroundSrc` 直接等于原图。
- `apps/web/components/progressive-image.tsx:34-45`：多级 LQIP 只替换背景占位层，原图仍通过原生 `loading/decoding` 下载；组件文档明确写了「原图始终通过原生 loading/decoding 正常加载」。
- `apps/web/components/progressive-image.tsx:42-44`：代码注释明确说明 Next 优化器对多 MB PNG 冷缓存会 7 秒超时并 500，因此低清首档才绕过优化器。

已有能力但未用于首页：

- `apps/web/components/map-stage.tsx:12788` 与 `apps/web/components/admin-poi-panel.tsx:6881` 已使用 `maxDisplayWidth={1024}`。
- `apps/web/lib/progressive-image-source.ts:47-82` 已支持站内路径的 `/_next/image?url=...&w=...` 生成。
- `apps/web/app/api/image-placeholder/route.ts` 与 `apps/web/lib/image-placeholder.ts:36-39` 只生成 32/64/96/128 四档，且 `maxSourceBytes` 为 24MB；它解决的是占位，不是前景图字节。

离线转码探针（用仓库现有原图 + WebP q75，与 Next 优化器默认 q75 同档；仅用于证明量级）：

| 源文件 | 原始 | 160px WebP | 768px WebP | 1536px WebP |
| --- | ---: | ---: | ---: | ---: |
| `25报告头图.png`（3840×1657） | 10.4MB | 2.8KB | 40.6KB | 133.5KB |
| `公交水镜未来馆站.png`（1920×1080） | 2.94MB | 2.3KB | 27.9KB | 84.5KB |
| 13 张封面合计 | 28.17MiB | **39KB** | **452KB** | **1,202KB** |

结论：把信息流封面按 160px、hero 按 768px 下发，390px 首屏图片传输可从 28.8MB 降到约 0.1MB 量级；即使轮播预加载 3 张 768px，也只有约 0.15MB。

### 1.3 为什么不能只加 `maxDisplayWidth`

`apps/web/lib/image-placeholder.ts:8-17` 已经记录了线上事实：Next 优化器对上游大图固定 7 秒超时，数 MB 的 PNG 冷缓存经常直接 500；`apps/web/components/progressive-image.tsx:42-44` 也重复了这一约束。首页封面多为 1–10MB 的 PNG（仅两张时刻表 JPG 较小），若直接改成 `/_next/image`：

- 冷缓存首次请求会现场解码 4K PNG，命中超时/500 的概率高；
- 优化器默认 `minimumCacheTTL` 只有 60 秒，重复回源会反复解码；
- 13 张缩略图 + hero 会集中压到优化器并发。

因此本 issue 采用「构建/发布期预生成响应式变体 + 静态直出」，而不是把运行时优化器作为主路径。

## 2. 根因（文件/函数）

1. **信息流缩略图用原图**  
   `apps/web/components/operations-home.tsx:596-602` 对 76×57 CSS px 的缩略图渲染 `ProgressiveImage`，未传 `maxDisplayWidth`、`srcSet`、`sizes`；`apps/web/components/progressive-image.tsx:68-76` 因此把 `src` 原样作为前景图。仅这一条链路就解释了 13 张封面合计 28.17MiB。

2. **Hero 用原图**  
   `apps/web/components/operations-home.tsx:242-250` 的 hero 同样没有尺寸参数；`fetchPriority="high"` 会让 4K 原图更早占用首屏带宽。容器固定 16:9（`10-base.css:1214-1216`）只防止布局抖动，不减少下载量。

3. **没有构建期响应式图片产物**  
   首页封面来自 `apps/web/public/legacy-assets/data/content_banner/`，以原始文件名直接由 Next/nginx 静态托管；仓库没有针对这些封面的多宽度 WebP/AVIF 生成脚本。现有 `scripts/generate-portal-lqip.mjs` 已证明「静态 LQIP 阶梯 + 提交产物」的模式可行，但只覆盖 `apps/portal/assets`。

4. **`ProgressiveImage` 没有「按展示尺寸生成响应式源」的能力**  
   `apps/web/components/progressive-image.tsx:10-15` 的 `maxDisplayWidth` 只能生成一个宽度；原生 `srcSet` 虽可通过 `...props` 透传，但仓库没有给首页封面准备多宽度变体，前景图、占位和阶梯仍以原图为 base，调用方也无法让 76px 缩略图只取 160px、hero 按 DPR 取 768/1536。

5. **封面入库没有尺寸/体积约束**  
   `apps/web/lib/admin-content-draft-schema.ts:4-9` 只校验「站内路径或完整 URL」，不限制图片像素、格式、体积；`apps/web/lib/legacy-content.ts:92-125` 只做旧资源迁移与 URL 重写。只要运营上传/引用一张 10MB 头图，问题就会复发。

6. **低清占位仍在运行时解码原图**  
   `apps/web/lib/image-placeholder.ts:46-99` 首次请求会 `sharp(sourcePath)` 解码原图再缩到 32px。对 10.4MB 的 PNG，即使有磁盘缓存，首次冷启动仍有解码成本和超时风险；本 issue 一并改为预生成 32px 占位。

## 3. 具体改动范围

| 文件/目录 | 改动 |
| --- | --- |
| `scripts/generate-content-image-variants.mjs`（新增） | 用 sharp 为首页封面生成 32/160/320/480/768/1024/1536 宽度 WebP；输出到 `public/legacy-assets/__variants__/`；按源文件 SHA-256 命名，天然缓存失效 |
| `apps/web/lib/data/content-image-variants.json`（新增，生成物） | 源路径 → 各宽度变体 URL 的映射；只收录 `legacy-assets/data/content_banner/**`，避免把全站图片塞进客户端包 |
| `scripts/checks/verify-content-image-variants.mjs`（新增） | 校验每个封面都有 32/160/320/768/1536 变体、源文件哈希与 manifest 一致、无过期变体；缺文件或体积超限直接失败 |
| `apps/web/lib/content-image-variants.ts`（新增） | `buildContentImageVariantSrc(src, width)` 与 `buildContentImageSrcSet(src, widths)`；只处理 `/legacy-assets/` 本地路径，其他来源返回 `undefined`，调用方保持原行为 |
| `apps/web/components/progressive-image.tsx:10-15, 68-76, 208` | 新增可选 `responsiveWidths`、`sizes`；有变体时设置 `srcSet`/`sizes`，前景 `src` 取最小变体；LQIP 阶梯与占位也以最小变体为 base；失败回退原图 |
| `apps/web/components/operations-home.tsx:242-250` | Hero 传 `responsiveWidths={[480,768,1024,1536]}`、`sizes="(max-width: 760px) calc(100vw - 32px), 720px"`，保留 `fetchPriority`/`loading`/`deferPlaceholder` |
| `apps/web/components/operations-home.tsx:596-602` | 信息流传 `responsiveWidths={[160,320]}`、`sizes="76px"`，保留 `loading="lazy"`、`fetchPriority="low"` |
| `package.json` | 新增 `content:images:variants`、`content:images:check`；在 `legacy:assets:download` 之后执行生成，在根 `build` 与 CI 执行校验 |
| `apps/web/package.json` | `next build` 前执行 `verify-content-image-variants.mjs`，缺变体直接失败 |
| `.github/workflows/ci.yml` | 新增 `pnpm content:images:check` |
| `apps/web/public/legacy-assets/__variants__/**`（新增，生成物） | 静态变体文件；原图保留不删 |
| `apps/web/next.config.mjs` | 本稿 owner：为 `__variants__` 增加 `headers()` 长缓存规则 |
| `deploy/nginx/yct-image-variants-cache.conf`（新增） | 本稿 owner：独立 include，只包含 `__variants__` 的 `location` 与缓存头；不改 `proxy.ts`、nginx gzip 或 root locations 主体 |
| `deploy/nginx/yct-root-locations.conf`（owner: 01） | 由 01 仅增加一行 `include yct-image-variants-cache.conf;`；本稿不直接修改该文件 |
| 原始封面文件 | **保持原位、保持内容不变**，作为回退和服务端/其他页面来源 |

## 4. 实施步骤

### Step 0：冻结基线

1. 在 390×844、1440×900 冷缓存打开首页，保存 HAR 与 Lighthouse 报告。
2. 从 Network 面板导出所有 `content_banner` 请求，记录 URL、传输字节、`Content-Type`、缓存头。
3. 确认 LCP 元素：若 LCP 是 hero 图片，图片治理直接改善 LCP；若是 hero 标题文本，则主要收益是带宽释放与 CLS，LCP 目标仍按联合验收执行。

### Step 1：实现变体生成脚本

新增 `scripts/generate-content-image-variants.mjs`，要求：

- 输入目录：`apps/web/public/legacy-assets/data/content_banner/`（首期只治理首页封面，避免全站图片一次性进入 manifest）。
- 输出目录：`apps/web/public/legacy-assets/__variants__/<width>/<相对路径>.<hash8>.webp`。
- 宽度：`32`（LQIP）、`160`（信息流 76px @2x/3x）、`320`、`480`、`768`（390px hero）、`1024`、`1536`（桌面 720px @2x）。
- 处理：
  - `sharp(...).rotate().resize({ width, withoutEnlargement: true }).webp({ quality: 75, effort: 4 })`；
  - 保留原始宽高比，不裁切；
  - 跳过动画图，保留透明通道；
  - 输出文件名包含源文件内容哈希前 8 位，避免源图更新后浏览器继续用旧缓存。
- 生成 `apps/web/lib/data/content-image-variants.json`：
  ```json
  {
    "generatedAt": "...",
    "sources": {
      "/legacy-assets/data/content_banner/25报告头图.png": {
        "hash": "a1b2c3d4",
        "widths": { "32": "...", "160": "...", "768": "..." }
      }
    }
  }
  ```
- 幂等：源文件与哈希未变时跳过；`--check` 只校验不写文件；`--prune` 清理不再被引用的变体。

命令：

```bash
node scripts/generate-content-image-variants.mjs
node scripts/generate-content-image-variants.mjs --check
```

预计产物：13 张封面 × 7 档，总体积约 2.7MB（其中 1536 档 1.2MB、1024 档 682KB、768 档 452KB、160 档 39KB、32 档 3KB）；不删除 28.17MiB 原图。

### Step 2：新增 URL 辅助函数

`apps/web/lib/content-image-variants.ts`：

```ts
export function buildContentImageVariantSrc(src: string, width: number): string | undefined;
export function buildContentImageSrcSet(src: string, widths: readonly number[]): string | undefined;
```

约束：

- 先剥离 `appBasePath`，只接受 `/legacy-assets/data/content_banner/` 下的本地路径；
- 通过 manifest 查表，而不是拼路径，保证哈希文件名可缓存；
- 远程 URL、`/content-assets/`、SVG、`data:`、已优化 URL 一律返回 `undefined`；
- 返回前重新套 `appPath()`，兼容根路径与 `/v2` 子路径部署。

### Step 3：扩展 `ProgressiveImage`

在 `apps/web/components/progressive-image.tsx` 增加两个可选 props：

```ts
responsiveWidths?: readonly number[];
sizes?: string;
```

行为：

1. `srcSet` = `buildContentImageSrcSet(src, responsiveWidths)`；`src` = 最小变体（不是原图），避免不支持 `srcSet` 的客户端下载原图。
2. `sizes` 原样传给 `<img>`；未传 `sizes` 时用 `100vw` 兜底。
3. LQIP 首档优先用 manifest 的 32px 变体（未显式传 `placeholderSrc` 时由组件按同一 manifest 解析）；阶梯预加载和 `buildPlaceholderSrc` 的 base 改为最小前景变体，避免再让优化器/占位接口解码 10MB 原图。
4. `onError`：变体请求失败时回退到原始 `src` 重试一次，再失败才走现有失败态；不能出现破图。
5. `responsiveWidths` 存在时优先于 `maxDisplayWidth`，避免两套优化路径叠加。
6. 未传 `responsiveWidths` 的调用方（地图、POI、Markdown 插图等）行为完全不变。

### Step 4：接入首页两处调用

Hero：

```tsx
<ProgressiveImage
  className="hero-feature-image"
  src={appPath(item.coverImageUrl)}
  alt=""
  loading={isActive ? 'eager' : 'lazy'}
  decoding="async"
  deferPlaceholder={!isActive}
  fetchPriority={isActive ? 'high' : 'low'}
  responsiveWidths={[480, 768, 1024, 1536]}
  sizes="(max-width: 760px) calc(100vw - 32px), 720px"
/>
```

信息流：

```tsx
<ProgressiveImage
  src={appPath(item.coverImageUrl)}
  alt=""
  loading="lazy"
  decoding="async"
  fetchPriority="low"
  responsiveWidths={[160, 320]}
  sizes="76px"
/>
```

注意：390px 视口下 hero 约 358 CSS px，DPR2 约 716px，浏览器会命中 768 档；信息流 76 CSS px，DPR2 为 152px，命中 160 档，DPR3 为 228px，命中 320 档。不要为了「保险」把信息流最小档设成 480。

### Step 5：构建守卫

`scripts/checks/verify-content-image-variants.mjs`：

- 扫描 `content_banner` 下每个图片源，确认 manifest 存在且哈希一致；
- 确认 7 档都存在（至少包含 32/160/320/768/1536）；
- 确认变体体积上限：160 档 ≤8KB、768 档 ≤60KB、1536 档 ≤160KB（按探针留余量）；
- 确认没有引用已删除源的陈旧条目；
- 失败信息指出具体文件与缺失宽度。
- **manifest/URL 行为用例**（用 `node:test` 覆盖，和文件扫描同脚本执行）：
  - 已知本地封面 → `buildContentImageSrcSet` 返回升序、无重复的 `160w/320w/768w/1536w`，且 `src` 取最小档；
  - 未知站内路径、远程 `https://`、`/content-assets/`、SVG、`data:`、`/_next/image?...` → 一律返回 `undefined`，调用方回退原图；
  - basePath 为 `/v2` → 先剥离 `/v2` 查 manifest，返回的 URL 只带一次 `/v2` 前缀；
  - 中文、空格、`#`、`?` 文件名 → 查表用解码后的相对路径，输出 URL 正确编码；
  - manifest 缺少某个宽度 → `srcSet` 省略该档，不产生 `undefined 768w` 之类的非法描述符；
  - 源文件哈希变化 → 旧变体 URL 不再返回，`--check` 失败并提示重新生成；
  - 32px 仅用于 LQIP/占位，不得进入前景 `srcSet`。

接入：

- `package.json`：`"content:images:variants": "node scripts/generate-content-image-variants.mjs"`、`"content:images:check": "node scripts/checks/verify-content-image-variants.mjs"`；
- `legacy:assets:download` 完成后追加 `content:images:variants`（旧资源更新后自动重建）；
- 根 `build` 与 `apps/web` 的 `next build` 前执行 `content:images:check`；
- `.github/workflows/ci.yml` 增加校验步骤。

### Step 6：`__variants__` 长缓存头

1. 变体文件名已含源内容哈希，可按不可变资源处理。Next 侧在 `apps/web/next.config.mjs` 的 `headers()` 增加：

   ```js
   {
     source: '/legacy-assets/__variants__/:path*',
     headers: [
       { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
     ],
   }
   ```

2. nginx 侧新增独立 include `deploy/nginx/yct-image-variants-cache.conf`（本稿 owner），内容仅包含：

   ```nginx
   location ^~ /legacy-assets/__variants__/ {
       expires 1y;
       add_header Cache-Control "public, max-age=31536000, immutable";
   }
   ```

3. **Owner 边界**：
   - `proxy.ts`、nginx gzip、`deploy/nginx/yct-root-locations.conf` 主体归 01；
   - 本稿只新增 `yct-image-variants-cache.conf`，不直接改上述文件；
   - 由 01 在 `yct-root-locations.conf` 的 server 级增加一行 `include yct-image-variants-cache.conf;`（路径按 01 的部署约定）；
   - 若 01 使用 `conf.d` 或模板生成，按 01 的挂载约定接入，本稿不另写主配置。
4. 根路径与 `/v2` 子路径都要验证；先确认 Next 当前版本 `headers().source` 是否自动带 basePath：若自动带，`source` 只写应用内路径；若不自动带，再显式补 `/v2`，且不能重复前缀。以 `curl -I` 的实际响应为准。
5. 验收：响应头包含 `immutable`；刷新/二次访问只出现 `from disk cache`/`from memory cache`，不重新下载变体；源图更新后新哈希 URL 自动绕过旧缓存。

### Step 7：测量与发布

1. 预热：`node scripts/generate-content-image-variants.mjs`，确认 13 张封面全部生成。
2. 本地 `pnpm build && pnpm start`，分别测 390/1440、DPR1/2/3。
3. 对比 HAR：首页不得再出现 `content_banner/*.png` 原图请求；只能出现 `__variants__/160/...`、`__variants__/768/...`、`__variants__/32/...`。
4. 灰度发布，观察图片 404、LCP、CLS 与首屏破图报警。

## 5. 量化验收指标

| 指标 | 基线 | 目标 | 测量方法 |
| --- | ---: | ---: | --- |
| 首页 390px 冷加载图片传输 | 28.8MB | ≤250KB（硬上限 500KB） | DevTools Network 过滤 Img，禁用缓存，Slow 4G |
| 首页 1440px 冷加载图片传输 | 未单独统计 | ≤600KB | 同上 |
| 13 张信息流缩略图合计 | 28.17MiB | ≤50KB | 160 档合计（探针 39KB） |
| 单张 160px 信息流封面 | 最大 10.4MB | ≤8KB | `25报告头图` 探针 2.8KB |
| Hero 768px | 最大 10.4MB | ≤60KB | `25报告头图` 探针 40.6KB |
| Hero 1536px（桌面） | 最大 10.4MB | ≤160KB | 探针 133.5KB |
| 首页原图封面请求 | 13 个 | 0 | Network 中不得出现 `content_banner/*.png`/`*.jpg` |
| 单张图片响应硬上限（移动端） | 10.4MB | ≤200KB | Network `Content-Length` |
| 图片请求数（仅封面 + hero，不含图标） | 13+ | ≤35 | 含 13 张信息流前景 + 13 个 LQIP + hero 及其 LQIP |
| 首页总传输（仅图片治理） | 46MB | ≤18MB | Lighthouse/Network |
| 首页总传输（与字体治理同时合入） | 46MB | ≤3MB | 同上 |
| LCP（仅图片治理） | 24.4s | ≤8s | Lighthouse 移动端冷加载 |
| LCP（与字体治理同时合入） | 24.4s | ≤3.0s | Slow 4G + 4× CPU |
| CLS | 未单独统计 | ≤0.02 | Lighthouse/PerformanceObserver |
| Hero/信息流比例 | 16:9 / 4:3 | 不变 | 截图 + 计算样式 |
| 破图/404 | 0 | 0 | Network + 截图 |
| 变体完整性 | — | 13×7 档全部存在 | `pnpm content:images:check` |
| manifest 行为用例 | — | 7 类用例全部通过 | `node --test scripts/checks/verify-content-image-variants.mjs` |
| `__variants__` 缓存头 | 未设置 | `public, max-age=31536000, immutable` | `curl -I` 根路径与 `/v2` 变体 URL |
| 二次访问 | 原图缓存 | 0 原图字节 | 刷新后 Network 只命中变体缓存 |

## 6. 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| 源图更新但变体未重建 | 页面继续显示旧图 | manifest 记录源文件 SHA-256；`legacy:assets:download` 后自动重建；`--check` 在构建期失败 |
| 变体缺失/404 | 破图或回退原图，性能回退 | `ProgressiveImage` 的 `onError` 回退原图；构建守卫要求 13×7 档齐全 |
| 中文文件名、空格、子路径 | 404 或 basePath 错误 | 保留相对目录结构；统一 `encodeURI`；根路径与 `/v2` 子路径都测 |
| 海报类文字图 WebP q75 出现振铃/模糊 | 视觉质量下降 | 先做 13 张截图对比；必要时对文字密集图用 q80 或 AVIF；保留原图可回滚 |
| DPR 选择过大/过小 | 多下载或模糊 | `sizes` 固定为实际 CSS 尺寸；DPR1/2/3 都验证命中档位 |
| 变体产物进入仓库/发布包 | 体积增加约 2.7MB | 只保留 WebP，不提交中间文件；可改为发布机构建；原图已 28MB，增量可接受 |
| 远程/`content-assets` 封面不在 manifest | 仍走原图，问题残留 | 首期只承诺 `legacy-assets/data/content_banner`；检查脚本输出未覆盖清单，后续单独治理 |
| 缓存头缺失或只在一层配置 | 二次访问仍回源 | Next `headers()` 与独立 nginx include 同时配置；根路径/`/v2` 都用 `curl -I` 验证 `immutable`；变体文件名含内容哈希 |
| 与 01 的 nginx 改动互相覆盖 | 合并冲突或缓存规则丢失 | 本稿只新增 `yct-image-variants-cache.conf`；`proxy.ts`、gzip、root locations 主体归 01；include 一行由 01 接入并共同验收 |
| manifest 与源文件/宽度不一致 | 404、回退原图或 `srcSet` 非法 | `--check` 校验哈希与 7 档；URL 用例覆盖缺档、陈旧哈希、basePath、编码；`srcSet` 过滤缺失宽度 |
| 运营继续引用 10MB 新封面 | 问题复发 | 后续在内容发布流程增加像素/体积告警；本 issue 的检查脚本先覆盖首页目录 |

回滚：

1. 还原 `operations-home.tsx:242-250`、`:596-602` 的 `responsiveWidths`/`sizes`；
2. 还原 `progressive-image.tsx` 与 `content-image-variants.ts`；
3. `__variants__` 与 manifest 保留不影响运行，可直接停用；
4. 重新构建后恢复原图请求，无需数据迁移。

## 7. 依赖与顺序

- **运行时依赖**：`sharp@0.34.5` 已在 `apps/web` 依赖中；`serverExternalPackages` 已包含 `sharp`（`apps/web/next.config.mjs:30-31`），无需新增原生依赖。
- **数据依赖**：无。只读 `legacy-assets/data/content_banner`，不改内容 API/数据库。
- **产物交付**：首期把 `__variants__` 与 manifest 入仓，保证 CI/构建机无需重新跑 sharp；若改为发布机构建，必须在 `next build` 前生成并随制品打包，且 `content:images:check` 仍要在 CI 能读到产物。
- **与「字体子集化」的关系**：两项独立，可并行；若串行，建议先合本 issue：首页单点收益最大（28.8MB → ≤250KB），改动集中在首页组件与静态产物，回滚面小。
- **执行顺序**：`legacy:assets:download` → `content:images:variants` → `content:images:check` → `next build`。若部署机不跑下载脚本，至少要在发布流水线执行一次生成并随制品打包。
- **与 01 的 owner 边界**：`proxy.ts`、nginx gzip、`yct-root-locations.conf` 主体归 01；本稿只新增 `deploy/nginx/yct-image-variants-cache.conf`，并请 01 在 root locations 加一行 include。合并前对齐 include 路径与 `/v2` 挂载方式，避免两边同时改同一段 nginx 配置。
- **协作冲突点**：与字体 issue 同时修改 `package.json` 脚本、根 `build` 链与 CI，合并时统一排一次顺序。
- **最终 LCP 验收**：必须在两项都合入后执行，避免把字体带宽占用的收益错误归因给图片。

## 8. 工作量估算

总量级：**M/L，约 5 人日**（不含评审等待）。

| 工作项 | 估算 |
| --- | ---: |
| 变体生成脚本、manifest、幂等/校验、行为用例 | 2.0 人日 |
| `content-image-variants.ts` + `ProgressiveImage` 扩展 | 1.0 人日 |
| 首页两处接入与回退验证 | 0.5 人日 |
| 构建守卫、CI、缓存头、部署流水线接入 | 1.0 人日 |
| 390/1440、DPR1/2/3 视觉与 Network/Lighthouse 验收 | 0.5 人日 |

## 9. 明确不做什么

- 不删除、覆盖、重命名原始封面；原图继续作为回退和其他页面来源。
- 不把 `/_next/image` 作为首页大图主路径；已有 7 秒超时/500 的线上约束。
- 不改首页 hero 的 16:9、信息流封面的 4:3、76px 栅格、裁切方式、文案和交互。
- 不治理文章详情正文图、地图 POI、头像、社交图标、地图瓦片、物料模板图；这些另开 issue，避免一次改动过大。
- 不改 `proxy.ts`、nginx gzip 配置或 `deploy/nginx/yct-root-locations.conf` 主体；这些归 01。本稿只新增独立的 `yct-image-variants-cache.conf` include。
- 不引入 CDN、对象存储、第三方图片服务或新的图片 SaaS。
- 不做全站 PNG/JPG → WebP/AVIF 大迁移；本 issue 只生成首页封面的派生变体。
- 不改内容数据结构、API 契约、后台编辑器；运营侧尺寸/体积告警作为后续独立改进。
- 不修改 `ldpass` / `ldpass-services` 两个仓库。
