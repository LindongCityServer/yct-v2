# PR #168 生产检查报告

PR：perf(home): 首页封面按展示尺寸下发 WebP 响应式变体（#149）
仓库：LindongCityServer/yct-v2　分支：`origin/pr-168`（head `7548657`）　基线：`origin/main` `acb49b9`
检查环境：Linux 沙箱，Node v22.23.4 / pnpm 11.7.0，`pnpm install --frozen-lockfile`（typescript 6.0.3、sharp 0.35.2）

## 一、结论

**当前状态不可发布（阻断）。** 变体生成本身可复现、体积达标、运行时行为正确，但仓库的 UI 控件清单门禁是红的，`pnpm -r build` 会在 `next build` 之前直接失败；本 PR 因为改了 `progressive-image.tsx` 让清单行号再漂移 38 行，属新增失败项。修掉这一项后，其余检查（类型、变体、首屏预算、构建、其它门禁）均通过。

另外有两个需要在发布前处理的生产风险：变体文件名的哈希不覆盖编码参数（immutable 一年，改参数会留下不可撤回的旧字节），以及 srcset 宽度描述符与实际像素不符（8 档）。

| 级别 | 问题 | 位置 |
| --- | --- | --- |
| 阻断 | 控件清单与源码不一致，`pnpm build` / `pnpm -r build` 失败 | `scripts/ui-controls-inventory.mjs:293-297`、`apps/web/app/dev/controls/controls-inventory.json` |
| 高 | 变体名哈希只取源图字节，不含 quality/effort/sharp 版本；改参数后文件名不变、字节变化，而响应头是 `immutable` 一年 | `scripts/generate-content-image-variants.mjs:59,66,84` |
| 中 | srcset 宽度描述符与真实像素宽不符（865/900/1280 宽的源被声明为 1080w/1440w，共 8 档） | `scripts/generate-content-image-variants.mjs:66-90` |
| 中 | nginx 配置靠人工安装、alias 硬编码 `C:/wwwroot/yct-v2`；未安装时变体静默回落到 Node，无长缓存 | `deploy/nginx/yct-image-variants-cache.conf:5-16`、`docs/DEPLOYMENT.md:270` |
| 中 | location 内 `add_header` 会取消 server 级 `add_header` 继承，变体响应丢失 HSTS 等安全头 | `deploy/nginx/yct-image-variants-cache.conf:12-15` |
| 中 | 线上验收（缓存头 + SHA 比对）只能人工跑，未进入部署流程或 CI | `scripts/checks/verify-image-variant-cache.mjs`、`package.json:91` |
| 低 | 生产目录旧变体永不清理（部署时 legacy-assets 合并，生成器的 `--prune` 只在本地跑） | `scripts/web-build-artifact.ps1:1406`（DEPLOYMENT.txt 文案） |
| 低 | `content:images:check` 只校验存在/命名/体积，不校验变体字节或可解码性 | `scripts/checks/verify-content-image-variants.mjs` |
| 低 | 250KB 首屏预算只剩 11KB 余量（实测 239.0KB），换一张稍大的封面就会让 CI 变红 | `scripts/checks/verify-content-image-variants.mjs` 预算断言 |
| 低 | 变体清单（16.8KB / gzip 1.4KB）随 `app-shell` 打进全站共享客户端 chunk | `apps/web/lib/content-image-variants.ts:2,34` |
| 低 | `/v2` BasePath 分支不完整：`next.config` 的 headers 规则无前缀（未配置 `basePath`，只有 `assetPrefix`），nginx `/v2` 段被注释 | `apps/web/next.config.mjs:66-76`、`deploy/nginx/yct-image-variants-cache.conf:21-29` |
| 低 | `content:images:check` 在根 `build` 与 `apps/web` build 里各跑一次 | `package.json:10`、`apps/web/package.json:8` |

## 二、阻断项证据

```
$ pnpm --filter @yct/web build
ok 12 - 32px 仅用于 LQIP，不进入前景 srcSet
...
Error: 控件清单与源码不一致，请运行 pnpm ui:controls:sync 并检查新增控件的预览状态
    at file:///.../scripts/ui-controls-inventory.mjs:296:11
[ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL] @yct/web@2.34.3 build: Exit status 1
```

差异定位（重新生成清单后与提交版本比对，共 4 个文件）：

- `apps/web/components/progressive-image.tsx`：`img` 293 → 331、`span` 341 → 380、`span` 342 → 381（本 PR 改了组件行数但没重跑 `ui:controls:sync`；最后一次同步在 `5691fcd`）
- `apps/web/components/map-3d-scene.tsx`、`map-navigation-stage.tsx`、`map-stage.tsx`：**main 上已经失真**（在 `origin/main` 独立工作树复核 `node scripts/ui-controls-inventory.mjs --check` 同样失败）

即：CI 的 `UI controls inventory` 与 `Build` 两步都会红；其中 3 个地图文件是既有问题，`progressive-image.tsx` 是本 PR 新增。

修复：在 PR 分支执行 `pnpm ui:controls:sync` 并提交清单（或还原组件行号变动），随后确认 `pnpm build` 全绿。

## 三、已验证通过的部分

| 检查 | 命令 | 结果 |
| --- | --- | --- |
| 依赖与类型 | `pnpm install --frozen-lockfile`、`pnpm -r typecheck` | 通过（12 个 workspace） |
| 变体门禁 | `pnpm content:images:check` | 12/12 通过 |
| 生产构建 | `pnpm --filter @yct/web build`（同步清单后） | 通过，生成 `.next/BUILD_ID` 与 standalone |
| 设计系统门禁 | `ui:plan:check`、`portal:tokens:check`、`ui:breakpoints:check` | 通过 |
| 其它回归 | `map:measure:check`、`ui:primitives:test` | 7/7、58/58 通过 |
| 版本门禁 | `node scripts/checks/verify-release-version.mjs` | 通过（2.34.3 三处一致） |
| 变体可复现性 | 用 sharp 0.35.2 按 q62/effort4 重新编码 126 个变体 | **0 个字节差异**，126 = 14 源 × 9 档，总体积 2.85MB |
| 源码哈希 | manifest `hash` 与源文件 sha256(8) 比对 | 14/14 一致，无冗余变体文件 |
| 首屏预算（独立复算） | 按 390 视口 DPR2/DPR3 | DPR2 131.5KB、DPR3 239.0KB，LQIP 合计 3.4KB，均 ≤250KB |
| 运行时（本地 `next start`） | `curl -I /legacy-assets/__variants__/720/...yct-v2.jpg.8e963357.webp` | `200`、`Cache-Control: public, max-age=31536000, immutable`、`image/webp` |
| 中文文件名 | 请求 `155路3月时刻表.jpg.76cf9ef4.webp`（390 档） | `200`、`image/webp`、12054B |
| 缺失变体 | 请求 `nope.webp` | `404`、`Cache-Control: private, no-cache, no-store, ...` |

## 四、生产基线（线上实测）

```
$ curl -sS -D - -o /tmp/b.png 'https://yct.shangxiaoguan.top/legacy-assets/data/content_banner/北联轨交展展厅.png'
HTTP/1.1 200 OK
Content-Type: image/png
Content-Length: 2657381          # 2.66MB
Cache-Control: public, max-age=0
```

- 线上当前首页封面是 2.66MB PNG 且 `max-age=0`（每次都要回源校验）；变体发布后同一封面 720 档为 31.8KB、1080 档 62.0KB，收益真实存在。
- 变体路径当前不存在（`/legacy-assets/__variants__/720/...`），符合"尚未发布"。
- `pnpm content:images:cache:check --base-url https://yct.shangxiaoguan.top` 现在必然失败（14 条断言），属预期；**该命令只能在 nginx 配置安装、变体部署完成后执行**。
- 观察：线上旧构建对缺失路径的 `HEAD` 返回 `200` + HTML（`GET` 才是 404），所以验收脚本在 nginx `alias` 缺失时不会假通过，但报错信息会表现为"缺失变体应返回 404，实际 200"。

## 五、发布前必须做的事

1. 修阻断项：`pnpm ui:controls:sync` 并提交，确认 `pnpm build` 全绿（同时建议顺手修掉 main 上 3 个地图文件的既有失真）。
2. 处理 immutable 语义缺口：把 quality/effort/sharp 版本纳入变体文件名（如 `...q62.webp`），或改为按变体字节哈希命名。否则以后调压缩参数或升级 sharp，用户会继续用最长一年的旧图，且 CI 发现不了。
3. 让 srcset 描述符等于真实像素宽：源宽小于某档时不要声明该档（manifest 已存 `width`，可直接裁剪）；否则 865/900/1280 宽的封面在高 DPR 桌面会被判成"足够清晰"而实际偏软。
4. 部署时确认：根路径部署、`alias` 指向本次部署根、把 `vhost\extension\yct.shangxiaoguan.top\` 下两份 conf 覆盖到宝塔扩展目录（不要同时在 server 级 include，否则 `duplicate location`）；若仍是 `/v2` 部署，需启用第二段并补 `next.config` 的 `/v2` 前缀。
5. 部署后验收：`pnpm content:images:cache:check --base-url https://yct.shangxiaoguan.top` + 服务器上 `check-yct-web-smoke.ps1`（二者都做 WebP 魔数与 SHA-256 比对，可识别 alias 指错目录）。
6. 观察项：首页 LCP 图片字节应从 2.66MB 降到 30–60KB 量级；同时抽查 `/services` 等非首页路由的首屏 JS（清单进包约 +1.4KB gzip）。

## 六、未能验证的项

- `changelog:check`：沙箱为浅克隆且无 `GH_TOKEN`，脚本要求 `fetch-depth: 0` 与 PR 元数据；本 PR 未改版本号/`release-notes.json`，需以 CI 结果为准。
- `scripts/web-build-artifact.ps1`、`scripts/check-web-deployment-smoke.ps1`、`scripts/package-qq-bot.ps1`：PowerShell + Windows 路径/`curl.exe`/`NUL`，Linux 沙箱无法执行，仅做静态审阅（配置打包、清单复制、SHA 比对逻辑均已阅读，未见路径错误）。
- nginx 配置未做 `nginx -t` 与真实 `alias` 行为验证（沙箱无 nginx、无 Windows 文件系统），中文文件名的 alias 解析需在服务器上由烟雾检查覆盖。
- 首页 SSR 输出（真实 `srcset`/`sizes`）未能端到端验证：本地无内容数据，首页渲染为空，仅验证了变体 URL 的响应语义。
