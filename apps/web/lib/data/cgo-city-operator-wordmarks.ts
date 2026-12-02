import type { MetroOperatorBrandSeed } from './metro-operator-brands';

/**
 * CGo OpenMap 官方城市运营单位的**近似 wordmark**（2026-12-02 起预留投放位）。
 *
 * ## 为什么放在雨城通本地，而不是等 CGo OpenMap 上游
 *
 * - CGo OpenMap 的城市数据（`data_lines.js`）只提供 `company` 中文全称，没有公司 logo /
 *   wordmark 字段；要上游支持，需要先设计并评审新的数据字段与资产许可口径，周期不可控。
 * - 本地样式还原本来就是「近似还原、效果会有折损」的口径（见 `metro-wayfinding-city-style.ts`），
 *   运营单位字标先由我们按公开资料描制近似版，能以最小成本上线并随时替换。
 * - 资产放在这里（而不是塞进 `metro-operator-brands.ts` 的服务器线网种子）方便将来上游提供
 *   官方资产时整批迁移或删除；两者共用同一套 `MetroOperatorBrandSeed`，OpenMap 生成运营单位
 *   时用 `findBuiltinOperatorBrand(company)` 自然命中，无需改渲染链路。
 *
 * ## 如何投放一个新的城市运营单位字标
 *
 * 1. 把源 SVG 存档到 `assets/brand/`（例如 `assets/brand/北京地铁wordmark.svg`），保留官方来源与
 *    抓取时间；如果是从公开资料描制，请在提交说明里写清依据（截图 / 官网 URL / 日期）。
 * 2. 在 `apps/web/lib/data/` 下新建内联数据文件（参考 `shenyang-metro-wordmark.ts`：去掉
 *    clipPath / 注释，文字与单色图形用 `currentColor`，品牌色可保留），然后在下面的数组里追加一条。
 * 3. `name` 必须与 OpenMap `data_lines.js` 的 `company` **全称**一致；公司简称或旧名放 `aliases`。
 *    同一城市可能有多家运营公司（如北京地铁 + 京港地铁），按公司分别登记，不要按城市共用一个字标。
 * 4. `wordmarkLogoBox` 填 wordmark 自身 viewBox 坐标下**图形区**的裁剪框，用于生成圆形 logo；
 *    没有图形区就留空，导视牌只使用整枚 wordmark。
 * 5. 运行 `pnpm operator:wordmarks:check` 校验 SVG 结构 / 尺寸 / 裁剪框；再跑
 *    `pnpm openmap:check` 与 `pnpm wayfinding-city-style:check`。
 *
 * ## 口径提醒
 *
 * - 这些字标是**近似还原，不是官方素材**，不得对外宣称是运营方官方文件；牌面/页面里已有的
 *   「本地样式为近似还原」提示同样适用于 wordmark。
 * - 只接受公开可查的标识；涉及商标图形时保持最小必要的近似程度，来源与依据随资产一起留档。
 * - 单枚 SVG ≤ 60 KB（`METRO_OPERATOR_SVG_MAX_LENGTH`），不允许脚本、事件属性、外部引用。
 */
export const cgoCityOperatorWordmarkSeeds: readonly MetroOperatorBrandSeed[] = [
  // 示例（等 SVG 入库后取消注释并替换为真实素材）：
  // {
  //   id: 'openmap-beijing-beijing-metro',
  //   name: '北京市地铁运营有限公司',
  //   aliases: ['北京地铁运营有限公司'],
  //   shortName: '北京地铁',
  //   cityId: 'beijing',
  //   sourceNote: '按北京地铁官网 wordmark 描制近似版，2026-12-02；仅用于本地样式预览。',
  //   wordmarkSvg: beijingMetroWordmarkSvg,
  //   wordmarkLogoBox: { x: 0, y: 0, width: 96, height: 96 },
  // },
];
