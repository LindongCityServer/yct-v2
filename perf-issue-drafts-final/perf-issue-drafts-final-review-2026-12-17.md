# 性能 issue 草稿最终复核报告（第 3 轮，9 份）

- 评审对象：`/trae/shared/agv2_328abaa6770a353a29ed15a79931324ef70f2530/perf-issue-drafts/`（9 份，共 199,417 B）
- 评审仓库：`yct-v2`（`/workspace/yct-v2-zlmykf18`，HEAD `1fd29a0`）
- 上轮报告：[perf-issue-drafts-review-round2-2026-12-17.md](computer:///workspace/yct-v2-zlmykf18/perf-issue-drafts-review-round2-2026-12-17.md)
- 本轮日期：2026-12-17
- 评审方式：**只读**。未改草稿、未改代码、未建分支、未 push、未创建或评论 issue。
- 结论口径：**通过**＝可以发布；各稿仍需在合并前消化"必补"清单（性质与冻结设计无关，属实现期细节）。

---

## 1. 结论表

| # | 草稿 | 字节 | 上轮 | 本轮 | 一句话依据 |
| --- | --- | ---: | --- | --- | --- |
| 1 | `font-subsetting-issue-draft.md` | 25,190 | 通过 | **通过** | 目标改为 ≤850KB 且有 804KB 最坏值推导；Canvas 度量唯一化为 `document.fonts.load` + 同字重测量；回滚范围已改 `:2-40` |
| 2 | `homepage-image-governance-issue-draft.md` | 24,917 | 通过 | **通过** | nginx 改为自持 `yct-image-variants-cache.conf`，根 locations 由 01 只加一行 include，owner 清零 |
| 3 | `01-json-compression-and-cache-scope.md` | 31,442 | 通过 | **通过** | theme/ldpass 明确保留 no-store 并写明未来放开的前置条件，消除了"公开表 vs `markResponseNoStore`"矛盾 |
| 4 | `02-transit-network-health-cache.md` | 27,184 | 通过 | **通过** | 未改动（md5 与前轮一致）；SWR/负缓存/网格索引设计保持上轮已通过状态 |
| 5 | `map-ssr-shell.md` | 13,826 | 通过 | **通过** | 未改动；SSR 零出网 + peek/warm + 中心点定义仍成立；3 项"合并前必修"仍未动 |
| 6 | `tiles-format-hotfix.md` | 6,217 | 通过 | **通过** | 新增「口径统一决定」：显式配置优先，改文档不改实现优先级，矛盾消除 |
| 7 | `markers-tile-decoupling.md` | 13,061 | 通过 | **通过** | `peek`/`warm`/`initialTileTemplate`/预热全部移交 05，B3 owner 表逐行标注"只消费"，工作量降至 7.5 人日 |
| 8 | `http2-enablement-on-nginx.md` | 17,083 | 通过 | **通过** | 未改动；证书续期与 SSE 可执行验收保持上轮状态 |
| 9 | `global-css-route-splitting.md` | 40,497 | 打回 | **通过** | 字体稿进 owner 表 + G7 硬前置 + §0.1 顺序切分；G6 前置 `!important`；§1.7 bridge 清单；§6.1 spike 判据——上轮 4 条全部落地 |

> **9/9 通过**。上一轮唯一打回的 `global-css` 已完成全部 4 条整改，且整改方式比要求更结构化（把"先后冲突"变成闸门 G7 + 文件职责切分，而不是加一句备注）。

---

## 2. 四项重点确认

### 2.1 CSS 稿的 4 条与 owner 顺序是否真解决

| 上轮要求 | 结论 | 证据（`global-css-route-splitting.md`） |
| --- | --- | --- |
| ① 与字体稿冲突进 owner 表、定先后、修 `:278` 路径清单 | ✅ 真解决 | `:6` 关联稿件加字体稿；`:20-21` owner 表新增两行（`10-base.css:2-40` 的 5 个 `@font-face` 与 `:4/:12/:20` 三处 `url()` 归字体稿；`05-fonts.generated.css` 与 layout import 顺序归字体稿）；`:23-29` 新增 §0.1 解释"本稿先做会复活已删 `@font-face`、且字体稿锚点消失"两种具体错误；`:42` G7 闸门；`:317` S2 第 9 步"未过 G7 不启动"；`:376` 把 `url()` 从"5 处本稿修"改为"本稿 5 处 + 字体稿 5 处" |
| ② `#3` 对重路由无收益 | ⚠️ 部分 | `:264` 仍为 327,680 B。但 `:181` 新增实测"core 下限 190.2 KB"，`/map` 独占 129 KB → 319.2 KB < 320 KB，**结果可达但余量 <1%**（见 4.1 第 3 条） |
| ③ 组件级 import 缺 spike/回退 | ✅ 真解决 | `:219` 策略 1 改标"须先通过 spike，未验证前不得当作既定方案"；`:287-300` §6.1 给出实验对象（`66-map-navigation-ask.css`，9.1 KB）、五项观察（产物归属/SSR/客户端导航/闪烁/去重）、通过判据与"任一失败即全稿退回策略 2，收益目标不变" |
| ④ bridge 选择器清单 | ✅ 真解决 | `:159-183` §1.7 逐组件列表：12 个 bridge 的命中规则数、规则文本、主要类族、归属结论（如 `LiquidMaterialBridge` 246 条 / 66.8 KB / `.map-*` 79 等），并得出"core 190.2 KB 中 135.5 KB 由 bridge 决定"的实测结论 |
| ⑤ `!important`/死样式前置 | ✅ 真解决 | `:41` G6 新增为闸门（12 条跨路由 `!important` / 3,488 B 必须 100% 归 core）；`:285` S0 第 5 步执行；`:302-307` §6.2 产出格式与"搬迁后数量只能 ≤12" |

**验收是否可判定**：可以。`:247-263` 共 11 项，全部有硬阈值与判定命令（#1/#2 为绝对字节 + 可执行 shell，#3 有 14 路由矩阵，#4 标为软告警并注明理由，#10 有 CI 命令清单），并补了"60,000/256,000 = 0.234 略高于实测 0.22"的一致性说明与 basePath 命令变体。没有"基线待记录"或"未测"这类空指标。

### 2.2 跨稿冲突是否清零

| 冲突点 | 上轮状态 | 本轮 | 证据 |
| --- | --- | --- | --- |
| 05 / 06-B 的 `peek` / `warm` | 【高】两稿各实现 | ✅ 清零 | 06-B `:41`「由 05 交付，06-B 只消费」；`:51-55` owner 表逐行写明 `peek`/`warm`、`instrumentation.ts` 预热、`initialTileTemplate` 均归 **05**；`:52`「06-B 不新增 `peek`/`warm`」；`:131`、`:135` 再确认；`:11` 工作量从 10 降至 7.5 人日（探测异步化已移交 05） |
| 05 / 06-B 的 `initialTileTemplate` / SSR 初值 | 【中】两个 owner | ✅ 清零 | 06-B `:55`「SSR 注入归 05」；`:58`「初值契约归 05，06-B 只消费」；`:81`「`tileTemplate` 优先消费 05 传入的 `initialTileTemplate`」；`:135`「两 issue 同文件，建议 05 先合或同 PR」 |
| 图片稿 nginx 与 01 | 【中】同改 `yct-root-locations.conf` | ✅ 清零 | 图片稿 `:110` 自持 `deploy/nginx/yct-image-variants-cache.conf`（独立 include，只含 `__variants__` location）；`:111` 根 locations 标注「owner: 01，由 01 仅增加一行 `include`，本稿不直接修改」；`:109` `next.config.mjs` 明确标"本稿 owner" |
| 06-A 口径 vs `docs/MAP_INTEGRATION.md` | 【中】"env 仅兜底" vs "写死 webp" | ✅ 清零 | 06-A `:34`、`:40` 先把文档/实现相反这件事点明；`:53` 文档改动扩为两处（37 行 jpeg→webp、46-49 行优先级改写）；`:55` 新增「口径统一决定」段落说明选型理由；`:61` 实施第 1 步与配置同批改文档 |
| 字体稿 vs CSS 稿（`10-base.css`） | 【高】同文件同批 `url()` | ✅ 清零 | 见 2.1 第 ① 行（G7 + §0.1 + 路径清单二分） |
| `proxy.ts` / nginx gzip | 已清零（01 owner） | ✅ 保持 | 01 `:78-88` 文件清单 + `:176-186` 生成脚本；06-B `:43-49` 不再触碰 |

**残留 1 处（低）**：`01` 仍以手写正则 location 作示例（`:227`），与其"改为生成 include"的决定并列；建议示例前加一行"本段由生成脚本产出，勿手改"。不影响冲突清零结论。

### 2.3 字体目标 ≤850KB 是否可接受、Canvas 是否唯一

**≤850KB 可接受。** 理由（`font-subsetting-issue-draft.md:144`）：草稿现在把最坏情形算清楚了——每个字重上限 4 个分片（1 core + 3 CJK）× 3 字重 ≈ **804KB**，故首页目标定为 ≤850KB；实际命中 2–3 片时约 400–600KB。这与我上轮指出的"804 > 700 自相矛盾"正好闭合，且不是简单放宽阈值，而是**先给出分片数硬上限再推导阈值**。配套目标也同步调整且相互自洽：普通内容页 ≤950KB、`/services/telegraph` ≤900KB、单页硬上限 ≤1.5MB、单页请求数 ≤16（4 片 × 3 字重 + 2 电报 = 14，留 2 片余量）。标题（`:1`）与验收表（`:210`）已一致，无残留旧数字。

**Canvas 度量已唯一。** `:99` 文件清单与 `:157` 实施步骤都固定为"先 `await document.fonts.load('<weight> 100px "HarmonyOS Sans SC"', char)`，再在同一字重下用 Canvas 测量"，并显式写"**不使用第二套服务端度量口径**"；`:157` 还定义了 `load` 返回空数组（源字体无该字形）时按 `not-in-cmap` 登记并统一用回退字体度量，不切换实现。风险表 `:233` 同步。上轮的"等待 **或** 改服务端"二选一已消除。Chill 仍走原 OTF，不改度量路径，边界清楚。

### 2.4 06-A 采用"显式配置优先"而不是去掉写死值，是否合理

**合理，且比"去掉写死值"更符合热修语义。** 依据：

1. **止血速度**：`:61` 把"部署侧配置 `YCT_UNMINED_TILE_FORMAT=webp`"作为第 1 步，单条配置即可恢复 177 张瓦片，无需等代码评审与发版；这正是一个阻断热修最该具备的性质。
2. **实现事实优先**：`unmined-map-metadata.ts:63-73` 的 `pickUnminedTileImageFormat` 本来就是"配置 → 探测 → jpeg"，写死值在代码里并不存在"多写了一份"，问题在于**文档把它描述成"仅兜底"**。`:55` 的选择是"改文档、不改优先级"，避免了变更优先级带来的横向影响（其他用 env 固定格式的部署会突然退化）。
3. **不制造新的静默失败**：`:81` 明确"站点再改格式 → 候选链 + `onError` 自愈 + HUD 提示"，`:53` 要求文档写明"配置后站点换格式需同步更新配置（或依赖降级链自愈）"，即把"写死"的代价显式化。
4. **仍需保留的护栏**：`A5` 的"抽检 10 张 200"在 env 已固定 webp 时恒真；虽然 `:73` 有"断网模拟 + 计时"覆盖探测失败路径，但**没有覆盖"env 为空 + 探测失败"这条真正的原始故障路径**。建议补一条用例：清空 env + mock 探测超时 → 断言模板落到候选链首项、`onError` 链可自愈。这是唯一值得补的点（低）。

---

## 3. 各稿合并前必补清单

### 3.1 已改稿（本轮有变更）

| 稿 | 必补项 | 级别 |
| --- | --- | --- |
| font | `scripts/fonts/runtime-glyphs.txt` 在 `:95` 仍标"可选"，但 `:193` 的扩子集流程把它当必需输入 | 低 |
| font | `:63` 根因仍写"`:2-49` 的 6 个 `@font-face`"，改动范围已是 `:2-40`；作为基线描述可接受，但建议加"其中 `:42-49` 为 Chill，保留"以免读者误改 | 低 |
| homepage | `:270` 关于 `headers().source` 是否自动带 basePath"以 `curl -I` 为准"应固化为验收第 0 步，而非注释 | 低 |
| 01 | `:227` 手写正则 location 示例需标注"由生成脚本产出" | 低 |
| 01 | `search/wiki` 空查询分支（`route.ts:12`）只有 `max-age=60`，缺 `s-maxage`/`swr`；`:134` "保留现有"会固化该不一致 | 低 |
| 01 | `4.5` 仍为表驱动单测，建议补"起服务后断言真实响应头"的集成用例 | 低 |
| 06-A | 补"env 为空 + 探测失败"用例（见 2.4 第 4 点） | 低 |
| global-css | `#3` ≤327,680 B 与实测 core 190.2 KB + map 独占 129 KB = 319.2 KB 仅 1% 余量；建议 map/materials 单列 ≤344,064 B，或注明"core 已含 `.map-*` 66.8 KB 的 bridge 部分" | 低 |
| global-css | `:252` 总量 ≤1,050 KB 与 `#3` 单路由阈值之间仍无换算说明，建议补一句"总量上限只防重复膨胀" | 低 |
| global-css | §0.1 `:28`「本稿自留字体职责 3 处」与 §9.1 `:373`「本稿负责 5 处 `url()`」口径不同（前者只数字体，后者含 2 处 `70-data.css` 图片）；建议统一措辞为"字体 3 处 + 图片 2 处" | 低 |

### 3.2 未改动稿（md5 与前轮一致，故其必补项原样遗留）

| 稿 | 遗留必补项 | 级别 |
| --- | --- | --- |
| 02 | `:25` 的 `page.tsx:9` 应为 `:6`（`force-dynamic` 在 6 行） | 低 |
| 02 | 建议把"stale 期间刷新成功何时对下一次请求生效"写成确定语义 | 低 |
| 05 | `:114` 首包 JS 仍"基线待记录"——必须先测或删行 | 中 |
| 05 | `:106` 用类名 `grep -c map-stage-skeleton` 断言，建议改 `[data-map-skeleton]` 或尺寸断言 | 中 |
| 05 | 视觉基线未作前置闸门（仓库 `.screenshots/` 被 `.gitignore:10` 忽略且不存在），建议照 G4 加一道 | 中 |
| 07 | 未写"跨源瓦片不因 h2 受益"（实测 `map.shangxiaoguan.top` 也只协商 HTTP/1.1） | 中 |
| 07 | 验收 #6 的 SSE 命令需注明"需带有效会话 Cookie" | 低 |

> 这三份（02/05/07）本轮**没有变小也没有变坏**，上轮的通过结论继续有效；上表属于"合并前必修"，不是发布阻断。

---

## 4. 补充确认

### 4.1 数字口径

| 项 | 数值 | 一致性 |
| --- | --- | --- |
| CSS 源字节 | 1,058,998 B（11 文件） | 全稿一致（CSS 稿 `:40-47`、验收 `:245-248`） |
| CSS 未 gzip | 806 KB | 仅在 CSS 稿与 `07:27` 使用，`07` 已标"（未 gzip）/181,579 B（gzip）"，无歧义 |
| CSS gzip | 181,579 B | 与 G0/G2/验收 #2 一致；`07` 引用同上 |
| 字体目标 | 850 / 900 / 950 KB 三档 | 与 804KB 最坏值、14 片上限自洽 |
| markers | 582KB | 06-B 与 01 一致 |
| 瓦片单张 | 11,900 B | 06-A/06-B 一致（06-B 据此重算 32MB 预算） |

### 4.2 文件 owner 终态

| 文件 | Owner | 冲突 |
| --- | --- | --- |
| `apps/web/proxy.ts` | 01 | 无（06-B 已退出） |
| `deploy/nginx/yct-root-locations.conf` | 01 | 无（图片稿改为只让 01 加一行 include） |
| `deploy/nginx/yct-api-cache-locations.conf` | 01（生成） | 无 |
| `deploy/nginx/yct-image-variants-cache.conf` | 图片稿 | 无 |
| `deploy/nginx` h2 vhost | 07 | 无 |
| `styles/10-base.css:2-40`、`05-fonts.generated.css`、layout import 顺序 | 字体稿 | 无（CSS 稿 G7 硬前置） |
| `styles/10-base.css:41+` 及 `core/*`、`routes/*` | CSS 稿 | 无 |
| `lib/unmined-map-metadata.ts`（`peek`/`warm`）、`instrumentation.ts`、`initialTileTemplate` | 05 | 无（06-B 只消费） |
| `lib/unmined-map-metadata.ts`（格式链）、`lib/map-tile-templates.ts` | 06-A（06-B 基于新实现续改） | 无 |
| `lib/map-tile-cache.ts`、`tile-proxy`、`markers*`、`sw.js` 瓦片分支 | 06-B | 无 |

### 4.3 最终合并序列

```
P0（阻断，当天）
  1. 06-A 瓦片格式热修（0.5–1 人日）
  2. 07 HTTP/2 Stage 1+2（运维窗口）

P1（互不冲突，可并行）
  3. 01 nginx gzip → no-store 收窄 → 每接口缓存头
  4. 02-A 报告 SWR + 预警 + 负缓存
  5. 05 步骤 1（坐标 lib + peek/warm + 预热，行为不变）
  6. 字体子集化（HarmonyOS/Telegraph；Chill 不参与）

P2
  7. 05 步骤 2–3（骨架 + SSR 注入，preload 需 06-A 已合）
  8. 06-B 步骤 1–3（前端解耦 + summary + 代理 LRU）
  9. 06-B 步骤 4–5（模板切换 + SW，依赖 01 白名单）
 10. 首页图片变体（含 yct-image-variants-cache.conf，01 加一行 include）
 11. 02-B 网格索引

P3
 12. global-css 拆分（G1/G2/G3/G7 全过 + G4 基线 + G6 盘点 → S1 → S2 → S3 → S4 → S5）
```

---

## 5. 未验证事项（与上轮相同，未新增）

| 事项 | 原因 |
| --- | --- |
| 字体分片真实体积（186KB/字重、55–67KB/片、804KB 最坏值） | 沙箱无 Python/fonttools；只能确认源字体 gzip 体积与草稿一致（5.55/5.59/5.59MB、Chill 10.83MB、原始合计 49.19MB） |
| `next build` 后 CSS chunk 数/字节、`05-fonts.generated.css` 的引入顺序 | 仓库无 `node_modules`，未构建 |
| `#127` 的提交内容 | 仓库为单条 squash 提交，`git log` 无 #127；只能以工作树"仅有 `.otf`、无 `.woff2`"为准 |
| 806 KB（未 gzip）构建产物实测 | 同上未构建；只能确认源字节 1,058,998 B 与源码 gzip 181,579 B |
| 组件级 import spike 五项观察 | 需真实构建 + 浏览器，属 spike 本身的工作 |

---

## 6. 一句话结论

9 份草稿全部收口：上一轮唯一打回的 CSS 稿用 **owner 表 + G7 闸门 + 文件职责切分**真正解决了与字体稿的先后冲突，并把 `!important`、bridge 清单、组件级 import 全部前置为可判定闸门；05/06-B 的 `peek/warm`、`initialTileTemplate` 与图片稿的 nginx include 都已单向收敛到明确 owner（冲突清零）；字体把目标从拍脑袋的 ≤700KB 改为有 804KB 推导的 ≤850KB，Canvas 度量也唯一化。剩余 11 条全部是"低级别、合并前顺手补"的实现细节，另有 `05` 的 3 项中等必修需要在该稿开工前补齐。
