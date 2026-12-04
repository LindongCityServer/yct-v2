# 雨城通 v2

雨城通 v2（Yuchengtong，YCT）是面向临东市服务器玩家、游客、运营人员和管理员的公共交通与生活服务 Web 应用。项目由独立的临东市服务器门户（`apps/portal`）和 Next.js 主应用（`apps/web`）组成，将运营信息、地图探索、出行、工具服务和账号设置整合到统一界面，并为线路、站点、地图兴趣点和公共交通导视物料提供后台维护、审核与发布能力。

## 当前能力

- 运营信息：公告、提醒、内容流和服务器常用入口。
- 地图探索：uNmINeD 瓦片、地图标记、线路详情、附近搜索与路线估算。
- 出行服务：线路与站点查询、客运班次、提醒、票务草稿和历史记录。
- 数据维护：线路、站点、POI、分类图标和投稿审核。
- 公共交通导视：内置结构化编辑器、实时预览和导出；公交站牌将始发终点、线路概览和线路详情合并为同一入口的版式切换，地铁线路图入口提供线路图、站名和方向三种版式，并各有新版和旧版样式；另有方形站台站名标志。地铁导视牌支持插入运营单位的 wordmark / logo（logo 可从 wordmark 裁剪），并跟随牌面前景色单色绘制；大文本元素外框为「无 / 矩形 / 圆形」，矩形支持动态宽度与宽高比（细长编号可关动态宽度并设 0.66 等比例）；组合框（线路标）同样支持动态宽度与宽高比（关闭动态宽度 + 宽高比 1 = 固定正方形），其描边宽度与圆角参照图标边框。模板库的「版式模板」在沈阳以外的 CGo OpenMap 城市数据源下，把「本地样式」（按城市已实现样式；未实现城市以北京经典兜底）作为「样式」选择器的**第一项**（默认选中）：画布切 NaL 主题 A 深蓝底（**大连 / 长春 / 哈尔滨为北京经典版式变体，哈尔滨 / 呼和浩特 / 上海 / 香港为专属样式**）；线路标改线路色组合框；**车头标替换地铁标**（同一侧多条线路合并为一个无填充带框车头标，分割线两侧各一个）；出口直接沿用沈阳旧版绿色出口字标并去掉重复的「出口 / EXIT」文本；箭头用旧版八方向。**本地样式为近似还原，效果会有折损**（与当地正式物料存在差异）。选「新版 / 旧版」即回到沈阳标准（不还原）；换乘相关模板与「站外线路标识」在本地样式下不提供。导视牌以外的模板在沈阳以外城市下会提示暂不支持还原当地样式。沈阳以外城市的运营单位会按「城市 + 业务」推导导视牌简称（如「北京市地铁运营有限公司」→「北京地铁」），工商全称仍保留在运营单位资料里。
- 线网数据来源：服务器线网、**CGo OpenMap 沈阳示例线网**、自定义 RMP / CGo OpenMap 工程；支持从 [CGo OpenMap](https://github.com/CGo-Project/CGo-OpenMap) 官方源加载城市项目（含沈阳/大连/长春/哈尔滨/呼和浩特），三种来源都带运营单位资料（中英文名 + SVG 徽标）。示例线网已从 RMP 画廊切到 CGo OpenMap 沈阳（RMP 只保留「导入工程」上传入口）：出入口与车站设施随快照下发，导视牌出口模板可直接使用沈阳的出入口编号、出口描述与「无障碍电梯」资料；快照会额外保存未开通车站的完整拓扑，模板库勾选「计入未开通区段」后可以为未开通线路及车站提前制作物料，**关闭时不会载入未开通、已关闭/拆除或仅用于动态沿革演示的线路与车站**。本地管理员登录后，OpenMap 城市数据可切到本机 `localhost:3000` 的 OpenMap dev server 联调（`YCT_OPENMAP_LOCAL_BASE_URL`）。
- 物料导出与审计：服务器线网、导入的 RMP 项目数据和未修改文本的地铁导视不需要物料审核，登录并验证服务器账号后可直接下载无水印图片；手动输入的自定义物料仍需提交审核。每次预览和下载都会写入审计记录，后台可按用户、模板、内容摘要、IP 属地或图片 ID 检索。
- 多语言：固定界面（含地图、出行、后台、运营详情和物料工作台）与常见问题支持简体中文、繁體中文和 English；业务实体译名继续由正式数据维护。
- 嵌入与集成：支持在 FluentOS、KJ OS 等网页桌面中作为应用打开，登录、提示消息和返回导航可由宿主承接；另提供 LiteLoader 乘车网关集成。
- QQ 机器人：问一问可接入 QQ 官方机器人，群聊 @ 或单聊提问时按聊天语境返回简短回答；另支持随机数、算式、中文电码、GB2312、天气、IP 属地、历史上的今天、铁路查询（车站档案、车次时刻与车底交路、车组）、CGo OpenMap 城市地铁查询（车站与线路站序，大连/长春/呼和浩特含首末班，含直通/共线提示）、可选的铁路漫游小游戏、签到与发言统计、今日运势等快捷指令，除签到/帮助/关于/新对话外的本地指令会附一张地图分享卡风格的图片卡片；一条消息可以用换行或分号发多条指令并合并回复。群主和群管理员可以在群里用 `/模块` 按群关闭指令或问一问的内容范围（支持一次开关多个模块、`/模块 全关`/`全开`；问一问拆成临东服资料、现实查询和通用问答，新群默认只开现实查询与通用问答），用 `/数据源` 在服务器线网、沈阳示例线网与 CGo OpenMap 官方城市（可同时选 1..12 个城市）之间切换随机物料来源；玩家进出、服务器消息默认关闭、按群开启，雨城通/临东通/机器人更新提醒改为私聊机器人管理员。部署方式见 [QQ 机器人接入](docs/QQ_BOT.md)，指令说明见 [快捷指令](docs/QQ_BOT_COMMANDS.md)，按群开关见 [按群功能模块](docs/QQ_BOT_GROUP_MODULES.md)，更新提醒见 [运维提醒](docs/QQ_BOT_OPS_REMINDER.md)。
- 电报体验：电报纸填写、中文电码转换、资费计算、拍发与收报流程，以及发报纸、收报纸和音频等素材下载。

RMP 在线应用的正式名称为“地铁线路图绘制器 / 地鐵線路圖繪製器 / Rail Map Painter”。导入后的项目作为只读线网快照使用，不支持在雨城通内修改文件固有的站点、站序、站名或拓扑；需要调整时，应回到 RMP 编辑并重新导入。CGo OpenMap 城市数据同样按只读快照使用，数据许可为 AGPL-3.0 / ODbL（出口与设施部分数据著作权归高德与各城市地铁官方，展示时标注来源）。

## 技术栈

- Monorepo：pnpm workspace（pnpm 11.7，Node.js 20.9 或更高版本）
- Web：Next.js、React、TypeScript
- 契约与校验：`packages/contracts`、`packages/schemas`
- 领域与基础设施：`packages/domain`、`packages/adapters`、`packages/event-bus`、`packages/design-tokens`、`packages/legacy-import`
- 质量检查：TypeScript、Prettier、界面控件清单与地铁导视工作台校验脚本

## 仓库结构

```text
apps/web/           Web 应用、API 路由与运行时仓储
apps/portal/        临东市服务器静态门户（无需 Node.js 服务）
packages/           契约、Schema、领域规则、事件总线、适配器与设计令牌
integrations/       FluentOS / KJ OS 嵌入应用、LiteLoader 乘车网关与 QQ 机器人
deploy/             反向代理等部署配置
docs/               需求、目标、设计、部署和专项说明
scripts/            构建、部署、发布与运维脚本
```

## 本地准备

环境要求：Node.js 20.9 或更高版本、pnpm 11.7。

```powershell
pnpm install
Copy-Item .env.example .env.local
pnpm typecheck
```

开发和构建脚本可在根目录 `package.json` 中查看。仓库不提供模拟业务数据；本地运行前应按 `.env.example` 配置真实数据源或可复现的本地仓储。

## 数据与事件边界

- 业务模块通过 `packages/contracts/src/events.ts` 中的事件契约解耦；Service 完成核心持久化后发布事件，监听方负责后续副作用。
- RMP 项目文件会转换为受限、可校验的线网快照，并按当前登录用户保存草稿；默认仓储位于 `.yct-data`，生产多实例环境应迁移到共享持久化存储。
- 线路停靠位置可按正向、反向或本线路默认位置关联地图标记。读取时优先使用方向专属位置，其次回退到默认位置和普通站点标记。
- 物料预览与下载都会写入审计记录，并以 `kind` 区分预览和下载；记录操作者、IP 属地和模板内容摘要，便于后台追溯。免审核导出只比较地铁导视的文本签名，调整尺寸、箭头或图标不影响判断。
- 默认 JSON 仓储适合单机验证；多实例部署前应迁移到共享存储，并补齐并发写入、版本互斥和容量治理。

## 文档入口

- [需求与架构边界](docs/REQUIREMENTS.md)
- [阶段目标](docs/GOALS.md)
- [视觉与交互设计](DESIGN.md)
- [事件契约](docs/EVENT_SCHEMA.md)
- [统计与功能度量方案](docs/ANALYTICS_PLAN.md)
- [地图接入](docs/MAP_INTEGRATION.md)
- [物料模板与线网来源](docs/MATERIAL_TEMPLATE_SOURCE.md)
- [运营单位品牌（wordmark / logo）](docs/METRO_OPERATOR_BRANDS.md)
- [CGo OpenMap 城市数据源](docs/OPENMAP_DATA_SOURCE.md)
- [城市模板差异清单（首轮：北京经典样式）](docs/METRO_WAYFINDING_CITY_TEMPLATES.md)
- [多语言方案](docs/I18N_PLAN.md)
- [界面控件清单](docs/UI_CONTROLS.md)
- [发布流程](docs/RELEASE_PROCESS.md)
- [部署说明](docs/DEPLOYMENT.md)
- [数据迁移](docs/DATA_MIGRATION.md)
- [AI 接入基线](docs/AI_ACCESS.md)
- [QQ 机器人接入](docs/QQ_BOT.md)
- [QQ 机器人快捷指令](docs/QQ_BOT_COMMANDS.md)
- [QQ 机器人菜单配置](docs/QQ_BOT_MENU.md)
- [QQ 机器人按群功能模块](docs/QQ_BOT_GROUP_MODULES.md)
- [QQ 机器人运维提醒](docs/QQ_BOT_OPS_REMINDER.md)
- [问一问信息覆盖缺口](docs/ASK_COVERAGE_GAPS.md)
- [门户部署与旧链接兼容](apps/portal/README.md)

## 提交前检查

```powershell
pnpm typecheck
pnpm format:check
git diff --check
```

源文件统一使用 UTF-8 无 BOM。不要提交本地环境变量、`.yct-data`、运行时素材、构建产物或调试日志。
