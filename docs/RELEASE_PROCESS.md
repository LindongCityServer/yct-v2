# 发布版本流程

部署时间通常早于提交说明最终落盘，因此版本更新记录不能在部署后反推提交标题。截止 `apps/web/release-notes.json` 中 `historyCutoffSha` 的旧版本已经固化在 `apps/web/release-history.json`，普通构建不会重新计算或改写旧版本号。正式构建前先由发布操作者填写本次真正上线的用户可感知变更，再生成不可变发布清单。

## 标准流程

1. 确认本次实际要上线的功能、修复、性能或界面变化。
2. 执行 `pnpm release:prepare --bump <级别> --theme <主题> --change "<类型>|<用户可感知摘要>"`。`--change` 可以重复，类型只能是 `feat`、`fix`、`perf`、`style`，破坏性变更使用 `feat!|...` 等形式。普通发布可省略 `--bump`，默认按 patch 处理；新增核心用户流程、公开 API 或需要单独对外说明的完整能力时显式使用 `--bump minor`。
3. 检查 `apps/web/release-notes.json` 中生成的版本号和摘要。命令会保存源码指纹，确保清单对应本次构建内容。
4. 运行正式发布包构建。`pnpm web:artifact` 会强制要求源码指纹与最新发布清单一致。
5. 如果构建前源码或用户可感知范围发生变化，执行 `pnpm release:prepare --amend --theme <主题> --change "<类型>|<摘要>"`，然后重新构建。`--amend` 只作用于当前已准备版本、保留其版本号，因此**不能与 `--bump` 同用**（同时传入会直接报错）；需要升版本级别时请新建发布记录。

### 不要在功能 PR 里预置发布记录

功能 / 修复 PR 只改代码、测试与 CHANGELOG 的 `Unreleased` 小节，**不要**在 PR 内新增 `release-notes.json` 版本记录或改包版本。发布记录由合并后的 `release:prepare` 生成，提前预置会让 main 上的 `changelog:check` 把后续 PR 判成“未覆盖”。

### 前置条件（缺一不可）

- **合并到 main 后必须先跑一次 `pnpm release:prepare`（或 `--amend`）再构建产物。** 合并本身会改动源码，指纹随之变化；直接 `pnpm web:artifact` 会以 `Source files changed after the latest release was prepared` 失败。这是刻意的门禁，不是环境问题。
- **`gh` 已登录或设置 `GH_TOKEN`**：`changelog:gen` / `prepare` 需要 GitHub API 提供 PR 标题、作者与关联 issue。`prepare` 内部调用 `generate.mjs --strict`，拿不到元数据会直接失败而不是写入 `Merge pull request #N from …` 这类降级标题。
- **完整 git 历史**：`changelog:check` 在浅克隆下会恒判「本区间无 PR」（假绿），因此现在直接报错退出 2。本地先 `git fetch --unshallow`；CI 用 `actions/checkout` 的 `fetch-depth: 0`。
- `pnpm release:prepare` 需要仓库根目录可写：会同时更新 `apps/web/release-notes.json`、三个对外包的 `version` 与 `CHANGELOG.md`。

### 失败与重跑（幂等）

- `release:prepare` 的源码指纹在**所有写入完成后**重算，所以 `prepare → artifact` 指纹天然一致；不需要手工修补清单。
- 命令失败（例如 `gh` 未登录导致 `--strict` 中止）时，`release-notes.json` 与包版本可能已写入。**用完全相同的参数重跑即可**：脚本识别出与最新准备记录相同的主题 / 变更 / bump 时会复用原版本号，不会连跳（日志会打印 `检测到与最新准备记录 X 相同的发布请求`）。
- 需要在同版本上追加变更时用 `--amend`；只有确认要新开一个版本时才改变 `--change` 列表。

### 门禁执行位置

- `pnpm build` 链末尾依次执行 `release:version:check` 与 `changelog:check`（Linux / macOS 也能跑，不依赖 PowerShell）。
- CI 的 `checks` job（P0）依次执行 `release:fingerprint:check`、`release:version:check`、`changelog:check` 与 `release:gates:test`，位置在 `pnpm -r build` 与 `git checkout -- apps/web/next-env.d.ts` 之后；CI 检出使用 `fetch-depth: 0`，并声明 `contents` / `pull-requests` / `issues` 读权限。
- `release:fingerprint:check` 在 PR 上只在本次改动触及 `apps/web/release-notes.json` 时校验（普通功能 PR 的指纹按设计落后于 main，跳过不算失败）；push 到 main 时用 `github.event.before` 作为本次推送区间，避免 `main...HEAD` 恒空而跳过；`--force` 用于打包场景，无条件要求记录指纹等于当前源码。
- 关联 issue 缺失与 PR 缺失一样按失败处理：只告警会让「issue 覆盖」永远全绿（历史「应覆盖 7 / 覆盖 8」即此类假通过）。
- `pnpm web:artifact`（`scripts/web-build-artifact.ps1`）在构建前依次执行 `release:version:check`、`changelog:check` 与 `release:fingerprint:check --force`，再以 `YCT_REQUIRE_PREPARED_RELEASE=true` 调用构建。任一环节失败都不会产出归档。
- **平台限制**：`web:artifact` 依赖 Windows PowerShell 7、robocopy 与 7-Zip，目前没有 Linux 等价打包入口。Linux 侧只覆盖「门禁 + Next.js 构建」（`pnpm build`、`YCT_REQUIRE_PREPARED_RELEASE=true pnpm --filter @yct/web build`），归档与 staging 仍须在 Windows 发布机执行。

## 版本规则

- 首个历史用户版本从 `2.0.0` 开始；已经固化到 `release-history.json` 的历史版本号保持不变。
- 新的人工发布默认升 patch。小型新增、已有流程增强、修复、性能和样式调整都可以归入 patch，不再因为第一次出现某个主题或跨过发布会话而自动升 minor。
- 新增独立核心流程、公开 API、重要数据契约或需要单独对外宣布的完整能力时，由发布操作者显式指定 `--bump minor`。
- 包含破坏性变更时必须使用 `--bump major`，并至少存在一项带 `!` 的变更；没有破坏性变更时禁止误升 major。
- `themes` 只用于更新日志归类和检索，不再决定版本级别。
- 旧的准备记录如果没有 `bump` 字段，仍按原来的主题、发布会话和自然日规则校验，仅用于兼容既有发布清单；所有新记录都会保存明确的 `bump`。

### 版本号机制决议（2026-12-01）

- 版本号继续使用三段式 `major.minor.patch`，**不引入第四段**。部署级唯一性由发布清单里的 `buildId` 与 `sourceFingerprint` 承担；四段号并不能降低版本字串的更新频率，还会破坏 semver 兼容（`integrations/qq-bot/package.json` 存的就是发版版本号，npm / pnpm 只接受三段）。
- `minor` 收敛为**版本里程碑**：一次集中对外公告的完整能力批次（通常覆盖多个主题、至少包含一个独立核心流程）。同一里程碑内后续的连续部署继续用 `patch`（如 2.30.1、2.30.2…），不再因为「出现了新主题」或「又一次部署」升 minor。
- 日常迭代、修复、样式与小型增强一律 patch；破坏性变更仍按 semver 升 major。目标是把 minor 压到里程碑节奏（原则上每月不超过一次），让版本号增长速度与部署次数解耦。
- 2.30.0 是该规则下的首个里程碑：问一问站点默认模型与语音输入、导视牌城市本地样式扩充、公交横版走向图、QQ 机器人铁路漫游四块能力合并发布；之后同一里程碑内的迭代先按 patch 发。

页面只展示用户可感知摘要，不展示 commit hash、内部 scope 或源码指纹。

`2.0.0` 是例外的人工策划版本：其更新记录依据旧版 [`LindongCityServer/yct`](https://github.com/LindongCityServer/yct) 的真实页面与功能，对照 v2 首批实现描述迁移差异，不直接显示“初始化雨城通 v2 实现”这一条技术提交标题。

`pnpm release:freeze-history` 默认拒绝覆盖现有快照。只有在明确决定重写全部历史版本时，才允许执行 `pnpm release:freeze-history --force`；这会改变既有版本号，不能作为日常发布步骤。

## 变更日志与覆盖率校验

根目录 `CHANGELOG.md` 记录每个版本区间内**经 PR 合并**的改动，条目含 PR 号、标题、作者与关联 issue。本日志只收录经 PR 合并的改动；直接推送到 main 的提交不在此列，脚本也不会为其补条目。

- 生成：`pnpm changelog:gen`，等价于 `node scripts/changelog/generate.mjs`。默认区间为 `apps/web/release-notes.json` 最新版本的 `releasedAt` 到当前时间，也可用 `--from` / `--to` 指定 git 引用或日期。脚本只重写标记之间的自动区段，重复运行结果一致。
- 校验：`pnpm changelog:check`，等价于 `node scripts/changelog/check.mjs`。以区间内**已合并 PR 与关联 issue** 为基准，缺失时退出码为 1 并打印编号差集；日志中出现区间外的 PR 只提示，不算失败。`--section <版本号>` 会自动取该版本的区间（前一个版本的 `releasedAt` → 该版本 `releasedAt`），因此历史版本也能真正复核，而不是恒判「本区间无 PR」。浅克隆直接退出 2（避免假通过）。
- 关闭但未合并的 PR **不计入应覆盖**：这类列表里既有经 release 分支合入的真实改动，也有被后续 PR 替代关闭的废弃请求（例如 #65 被 #66 替代）。确实需要排除某个编号时，在 `CHANGELOG.md` 里写 `<!-- changelog:ignore #65 被 #66 替代 -->`，脚本会跳过并在日志中列出声明。
- 依赖：`gh` / `GH_TOKEN` 用于取 PR 标题、作者与关联 issue（GraphQL `closingIssuesReferences`，CI 需 `issues: read`）。默认即严格模式：gh 不可用或标题降级时 `changelog:check` 直接失败（退出 2），避免关联 issue 漏检的假通过；只有显式 `--allow-degraded` 才降级为「仅用 git 合并提交标题」。生成与校验都要求完整 git 历史（`git fetch --unshallow`，CI 用 `fetch-depth: 0`）。
- 若 `CHANGELOG.md` 里某版本已有手写标题但没有 `<!-- changelog:release:X:start -->` 标记，生成脚本会报错而不是再插一段重复版本号；补标记或删除手写段后重跑。
- 发布时先刷新 `Unreleased` 并校验通过，再用 `pnpm release:prepare` 填写用户可感知摘要，两份记录同时保留：`release-notes.json` 面向用户，`CHANGELOG.md` 面向可核查的 PR/issue 追溯。
- `2.16.0` 之前的版本没有 PR 记录，在 `CHANGELOG.md` 中标记为「历史区间未回溯」，内容以 `apps/web/release-notes.json` 的人工摘要为准。
- 若将来需要覆盖直推提交，可在提交信息中写入 `Refs #<issue>` 作为扩展点。
