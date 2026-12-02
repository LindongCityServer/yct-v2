import type { MetroOperatorBrandSeed } from './metro-operator-brands';

/**
 * 免费 SVG 图形源（2026-12-02 先用）。
 *
 * 下列图形取自 [simple-icons](https://simpleicons.org/)（图标数据 CC0 1.0 授权，可自由使用），
 * 上游来源见各常量注释；入库时已把填充改成 `currentColor`，由 `composeOperatorWordmarkSvg`
 * 按统一版式拼上中英文名，得到「官方图形 + 统一文字」的近似 wordmark。
 *
 * ⚠️ 图形是运营方商标/标识，CC0 只解决图标文件的著作权，**商标权仍归运营方**；仅用于识别运营单位，
 * 不宣称是运营方官方完整字标，不单独对外分发图形素材。没有免费图形的城市继续走 CGoUI 城市图标
 * + 文字兜底，或等用户描制的近似字标。
 */
const beijingSubwayIconSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor"><path d="M10.729 23.936c-2.182-.257-4.152-1.048-5.948-2.389-.586-.437-1.636-1.465-2.11-2.064-1.11-1.404-1.854-2.957-2.313-4.828-.303-1.232-.41-2.309-.335-3.35.069-.955.409-2.437.811-3.536.371-1.014 1.151-2.382 1.864-3.269a15.51 15.51 0 0 1 1.55-1.593C6.625.878 9.607-.14 12.69.026 15.358.17 17.738 1.1 19.738 2.78c1.904 1.6 3.36 3.801 3.883 5.869.067.263.113.486.104.495-.009.009-.636.022-1.392.03l-1.375.014-.132-.342c-.674-1.738-2.194-3.564-3.948-4.743-.806-.541-1.555-.874-2.296-1.021-2.136-.424-4.15-.276-5.829.428C6.21 4.576 4.078 6.948 3.317 9.559c-.222.761-.274 1.185-.273 2.199.002 1.29.139 2.128.549 3.365.497 1.499 1.083 2.438 2.198 3.525 1.249 1.216 2.839 2.146 4.121 2.407 1.463.299 3.868.029 5.887-.662 1.911-.654 3.511-2.086 4.6-4.116.21-.391.681-1.508.682-1.615 0-.045-.076-.05-.437-.03-.241.014-1.02.025-1.731.025h-1.294l-.017.088c-.01.048-.047.245-.082.438-.103.558-.273 1.029-.615 1.705l-.319.63-9.514.02V6.445h9.488l.203.316c.591.922.914 2.116 1.049 3.885.022.288.04.713.04.944v.42H24v.247c0 .372-.105 1.39-.195 1.887-.529 2.932-1.96 5.434-4.086 7.148-1.853 1.493-3.982 2.387-6.306 2.647-.648.072-2.063.07-2.684-.003zm3.64-8.802c.163-.171.404-.539.537-.82.112-.235.123-.295.123-.632 0-.36-.006-.384-.164-.701-.091-.18-.26-.44-.378-.577l-.214-.25.125-.153c.238-.291.308-.401.459-.711.369-.76.232-1.527-.382-2.131l-.187-.184-2.305-.025-2.306-.026.01 3.13.01 3.129 2.277.02c1.252.011 2.28.024 2.285.029s.054-.039.11-.098z"/></g></svg>';

const shanghaiMetroIconSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor"><path d="M20.383 11.664h-1.716l-3.432-4.487-3.073 3.606L9.31 7.177l-3.513 4.487H3.63c.185-4.464 3.872-8.047 8.383-8.047 3.953 0 7.27 2.748 8.15 6.424h3.687C22.91 4.359 17.96.01 12 .01c-6.632 0-12 5.369-12 12 0 1.102.15 2.169.429 3.177h6.516l2.412-2.55 2.805 3.478 2.945-3.502 1.902 2.61h2.69c-1.287 2.967-4.256 5.495-7.699 5.495-2.84 0-5.357-1.681-6.875-3.942H.997C2.852 21.02 7.072 23.988 12 23.988c6.632 0 12-5.368 12-12 0-.116 0-.231-.012-.347l-3.605.023Z"/></g></svg>';

const mtrIconSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor"><path d="M11.987 1.913c-1.9 0-3.693.321-5.298.883C2.756 4.268 0 7.826 0 12c0 4.147 2.756 7.706 6.689 9.204 1.632.562 3.425.883 5.325.883a16.74 16.74 0 0 0 5.27-.856C21.217 19.759 24 16.174 24 12.027V12c0-4.174-2.783-7.732-6.716-9.204a16.295 16.295 0 0 0-5.297-.883zM10.89 5.257h2.167v3.827c1.525-.402 2.702-1.766 2.782-3.399l2.168.027c-.16 2.73-2.22 4.95-4.897 5.378v1.793c2.676.428 4.736 2.675 4.924 5.404l-2.167.028c-.08-1.633-1.258-2.997-2.783-3.425v3.853h-2.167V14.89a3.775 3.775 0 0 0-2.81 3.425l-2.167-.028a5.868 5.868 0 0 1 4.923-5.404v-1.766C8.187 10.716 6.1 8.468 5.94 5.74l2.167-.027A3.711 3.711 0 0 0 10.89 9.11Z"/></g></svg>';

const chinaRailwayIconSvg =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g fill="currentColor"><path d="M15.642 18.64a8.035 8.035 0 1 0-7.284 0l-1.476 1.932a10.435 10.435 0 0 1 3.136-19.339 1.043 1.043 0 0 1 .939-1.186 11.478 11.478 0 0 1 2.086 0 1.043 1.043 0 0 1 .939 1.186 10.435 10.435 0 0 1 3.136 19.339zm2.805 4.04a.417.417 0 0 1 .336.41V24H5.217v-.91a.417.417 0 0 1 .336-.41l4.438-.887a1.46 1.46 0 0 0 1.174-1.432v-5.934a1.043 1.043 0 0 0-.757-1.003l-2.06-.59V10.94a1.46 1.46 0 0 1 1.345-1.456 29.217 29.217 0 0 1 4.614 0 1.46 1.46 0 0 1 1.345 1.456v1.896l-2.06.589a1.043 1.043 0 0 0-.757 1.003v5.934a1.46 1.46 0 0 0 1.174 1.432z"/></g></svg>';

/**
 * CGo OpenMap 官方城市运营单位的**近似 wordmark**（2026-12-02 起投放）。
 *
 * ## 为什么放在雨城通本地，而不是等 CGo OpenMap 上游
 *
 * - CGo OpenMap 的城市数据（`data_lines.js`）只提供 `company` 中文全称，没有公司 logo /
 *   wordmark 字段；要上游支持，需要先设计并评审新的数据字段与资产许可口径，周期不可控。
 * - 本地样式还原本来就是「近似还原、效果会有折损」的口径（见 `metro-wayfinding-city-style.ts`），
 *   运营单位字标先按公开资料还原，能以最小成本上线并随时替换。
 * - 资产放在这里（而不是塞进 `metro-operator-brands.ts` 的服务器线网种子）方便将来上游提供
 *   官方资产时整批迁移或删除；两者共用同一套 `MetroOperatorBrandSeed`，OpenMap 生成运营单位
 *   时用 `findBuiltinOperatorBrand(company)` 自然命中，无需改渲染链路。
 *
 * ## 如何投放新的城市运营单位字标
 *
 * 1. 把源 SVG 存档到 `assets/brand/`（例如 `assets/brand/北京地铁wordmark.svg`），保留官方来源与
 *    抓取时间；如果是从公开资料描制，请在提交说明里写清依据（截图 / 官网 URL / 日期）。
 * 2. 在 `apps/web/lib/data/` 下新建内联数据文件（参考 `shenyang-metro-wordmark.ts`：去掉
 *    clipPath / 注释，文字与单色图形用 `currentColor`，品牌色可保留），然后在下面的数组里追加一条。
 * 3. `name` 必须与 OpenMap `data_lines.js` 的 `company` **全称**一致；公司简称或旧名放 `aliases`。
 *    同一城市可能有多家运营公司（如北京地铁 + 京港地铁），按公司分别登记，不要按城市共用一个字标。
 * 4. 已有免费单色图形（如 simple-icons）时，可以只填 `logoSvg` + `wordmarkName` / `wordmarkNameEn`，
 *    由 `composeOperatorWordmarkSvg` 按统一版式拼出「图形 + 中英文名」；有运营方完整字标时再填
 *    `wordmarkSvg` + `wordmarkLogoBox` 直接使用。
 * 5. `wordmarkLogoBox` 填 wordmark 自身 viewBox 坐标下**图形区**的裁剪框，用于生成圆形 logo；
 *    没有图形区就留空，导视牌只使用整枚 wordmark。
 * 6. 运行 `pnpm operator:wordmarks:check` 校验 SVG 结构 / 尺寸 / 裁剪框；再跑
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
  {
    // 图形：simple-icons `beijingsubway`（CC0，上游为北京地铁官方标识）。
    // OpenMap company 为「北京地铁」，直接命中；其它北京运营公司（京港/京城/京投等）不共用。
    id: 'openmap-beijing-beijing-metro',
    name: '北京地铁',
    nameEn: 'Beijing Subway',
    cityId: 'beijing',
    logoSvg: beijingSubwayIconSvg,
    wordmarkName: '北京地铁',
    wordmarkNameEn: 'Beijing Subway',
    sourceNote:
      '图形取自 simple-icons beijingsubway（CC0 1.0，上游来源 zh.wikipedia File:Beijing_Subway_Logo.svg）；文字按统一版式拼版，2026-12-02 入库；仅用于识别运营单位，商标归北京地铁所有。',
  },
  {
    // 图形：simple-icons `shanghaimetro`（CC0，上游为上海地铁完整标志中的 S/M 图形）。
    id: 'openmap-shanghai-shanghai-metro',
    name: '上海轨道交通',
    nameEn: 'Shanghai Metro',
    aliases: ['上海地铁', '上海地铁第三运营有限公司', '上海申通地铁集团有限公司'],
    cityId: 'shanghai',
    logoSvg: shanghaiMetroIconSvg,
    wordmarkName: '上海地铁',
    wordmarkNameEn: 'Shanghai Metro',
    sourceNote:
      '图形取自 simple-icons shanghaimetro（CC0 1.0，上游来源 en.wikipedia File:Shanghai_Metro_Full_Logo.svg）；文字按统一版式拼版，2026-12-02 入库；仅用于识别运营单位，商标归上海申通地铁集团所有。',
  },
  {
    // 图形：simple-icons `mtr`（CC0，上游为 MTR (logo with text) 图形部分）。
    id: 'openmap-hongkong-mtr',
    name: '港鐵公司',
    nameEn: 'MTR',
    aliases: ['港铁公司', '香港铁路有限公司', 'MTR Corporation'],
    cityId: 'hongkong',
    logoSvg: mtrIconSvg,
    wordmarkName: '港鐵',
    wordmarkNameEn: 'MTR',
    sourceNote:
      '图形取自 simple-icons mtr（CC0 1.0，上游来源 commons File:MTR_(logo_with_text).svg）；文字按统一版式拼版，2026-12-02 入库；仅用于识别运营单位，商标归香港铁路有限公司所有。',
  },
  {
    // 中国铁路：各城市线网里的国铁线路共用；company 为「中国铁路XX局」时由别名命中。
    id: 'china-railway',
    name: '中国铁路',
    nameEn: 'China Railway',
    aliases: ['中国铁路北京局', '中国铁路沈阳局', '中国铁路哈尔滨局', '中国铁路呼和浩特局'],
    logoSvg: chinaRailwayIconSvg,
    wordmarkName: '中国铁路',
    wordmarkNameEn: 'China Railway',
    sourceNote:
      '图形取自 simple-icons chinarailway（CC0 1.0，上游来源 commons File:China_Railways.svg）；文字按统一版式拼版，2026-12-02 入库；仅用于识别铁路运营方，商标归中国国家铁路集团所有。',
  },
];
