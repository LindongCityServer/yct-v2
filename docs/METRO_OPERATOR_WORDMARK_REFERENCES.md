# CGo OpenMap 城市运营单位官方 wordmark 参考清单

> 用途：为「导视牌城市本地样式」自绘**近似 wordmark** 提供官方参照。
> 状态：2026-12-02 整理；覆盖当前准备度为「完善中」的城市（北京 / 大连 / 长春 / 哈尔滨 / 呼和浩特 / 上海 / 香港 / 南京 / 福州）。
> 沈阳为「标准基线」，仓库已有官方 wordmark（`apps/web/lib/data/shenyang-metro-wordmark.ts`），不在此列。
>
> ⚠️ 这些标志受商标 / 著作权保护，**只作为描制参照，不要直接把官方文件提交进仓库或当成官方素材对外展示**。
> 入库的近似字标按 `docs/METRO_OPERATOR_BRANDS.md` §2.2.2 的口径处理：`currentColor`、记录 `sourceNote`、
> 声明「近似还原、非官方素材」。

## 1. 已用上的免费 SVG（2026-12-02）

不需要等手绘，先把**授权允许的单色图形**用起来：下面这些已按
[`apps/web/lib/data/cgo-city-operator-wordmarks.ts`](../apps/web/lib/data/cgo-city-operator-wordmarks.ts)
入库，由 `composeOperatorWordmarkSvg` 拼上中英文名，生成「官方图形 + 统一版式文字」的近似 wordmark。

| 城市 / 运营方 | 图形来源                                                                            | 授权    | 接入方式                     |
| ------------- | ----------------------------------------------------------------------------------- | ------- | ---------------------------- |
| 北京地铁      | simple-icons `beijingsubway`（上游 zh.wikipedia File:Beijing_Subway_Logo.svg）      | CC0 1.0 | `logoSvg` + 中英文名自动拼版 |
| 上海地铁      | simple-icons `shanghaimetro`（上游 en.wikipedia File:Shanghai_Metro_Full_Logo.svg） | CC0 1.0 | 同上                         |
| 港铁 MTR      | simple-icons `mtr`（上游 Commons File:MTR_(logo_with_text).svg）                    | CC0 1.0 | 同上                         |
| 中国铁路      | simple-icons `chinarailway`（上游 Commons File:China_Railways.svg）                 | CC0 1.0 | 同上，覆盖各铁路局别名       |

> simple-icons 只解决图标文件的著作权，**商标权仍归运营方**；字标仅用于识别运营单位，
> 不宣称官方完整字标，也不单独分发图形素材。Unicode / 字体渲染由本地版式负责，和官方标准字会有差异。

**其余城市**（大连、长春、哈尔滨、呼和浩特、南京、福州）目前 simple-icons 没有对应图标；
维基百科文件多为「非自由授权」的商标 / 著作权文件，**不能直接入库**，只能按本文件第 1 节链接描制。
若用户后续提供官方 SVG（或确认可用），再按种子 `wordmarkSvg` + `wordmarkLogoBox` 接入。

## 2. 总表

| 城市     | OpenMap `company` 字段（wordmark 种子 `name` / `aliases` 必须按这些字符串匹配）                                                                                  | 官方运营主体（中 / 英）                                                                         | 官网（页眉可见完整 wordmark）                                                                 | 标志文件参考（icon / 完整字标）                                                                                                                                                                                                                                       | 造型与配色要点                                                                                                                                                                                               |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 北京     | `北京地铁`、`京港地铁`、`京城地铁`、`京投轨道运营`、`北京公交有轨电车`、`中国铁路北京局`                                                                         | 北京市地铁运营有限公司 / Beijing Subway；北京京港地铁有限公司 / Beijing MTR                     | <https://www.bjsubway.com/>、<https://www.mtr.bj.cn/>                                         | Commons：[Beijing Subway simplified logo.svg](https://commons.wikimedia.org/wiki/File:Beijing_Subway_simplified_logo.svg)；zh：[Beijing Subway Logo.svg](https://zh.wikipedia.org/wiki/File:Beijing_Subway_Logo.svg)。京港 icon：<https://www.mtr.bj.cn/mtr-logo.png> | 「B/D/G」三字母由内向外组成，标准蓝约 `#004A9D`（第三方 simple-icons 口径，待官方 VI 核实）；站内常见「北京地铁 Beijing Subway」横排，图形在左                                                               |
| 大连     | `大连交通集团`、`大连交通集团大连地铁公司一号线/二号线/三号线/十二号线/十三号线分公司`、`大连地铁四号线项目公司`、`中铁大连地铁五号线有限公司`、`中国铁路沈阳局` | 大连地铁运营有限公司 / Dalian Metro                                                             | <http://www.dlsubway.com.cn/>（本次抓取 DNS 失败，可参考维基 / 存档）                         | zh：[Dalian Metro Logo Image Only.svg](https://zh.wikipedia.org/wiki/File:Dalian_Metro_Logo_Image_Only.svg)                                                                                                                                                           | 圆环代表隧道洞体，字母「D」= 大连拼音首字母并形似列车，「D」上 Z 形曲线 = 「连」首字母异形兼轨道；wordmark「大连地铁 Dalian Metro」                                                                          |
| 长春     | `长春公共交通集团`、`长春市轨道交通集团有限公司`、`中国铁路沈阳局`                                                                                               | 长春市轨道交通集团有限公司 / Changchun Rail Transit                                             | <http://www.ccqg.com/>                                                                        | 官网完整字标：<http://www.ccqg.com/tpl/index/pc/default/static/images/logo.png>；zh：[长春轨道交通集团标志.png](https://zh.wikipedia.org/wiki/File:%E9%95%BF%E6%98%A5%E8%BD%A8%E9%81%93%E4%BA%A4%E9%80%9A%E9%9B%86%E5%9B%A2%E6%A0%87%E5%BF%97.png)                    | 「长春」拼音首字母 CC 变形为飞驰的轨道列车，圆环代表城市，红色；官方字标是「长春市轨道交通集团有限公司 + CHANGCHUN RAILWAY TRAFFIC GROUP CO.,LTD.」横排，导视牌可缩为「长春轨道交通 Changchun Rail Transit」 |
| 哈尔滨   | `哈尔滨地铁集团有限公司`、`中国铁路哈尔滨局集团有限公司`                                                                                                         | 哈尔滨地铁集团有限公司 / Harbin Metro                                                           | <http://www.harbin-metro.com/>                                                                | en：[Harbin Metro logo.svg](https://en.wikipedia.org/wiki/File:Harbin_Metro_logo.svg)（icon，316×316）；zh：[Harbin Metro logo with text.png](https://zh.wikipedia.org/wiki/File:Harbin_Metro_logo_with_text.png)（带文字 wordmark）                                  | 标识由 Harbin Metro 首字母缩写 + 欧式圆形房顶 / 隧道意象组成；wordmark「哈尔滨地铁 Harbin Metro」，配色以官方为准（待核）                                                                                    |
| 呼和浩特 | `呼和浩特城市交通投资建设集团有限公司`、`中国铁路呼和浩特局集团有限公司`                                                                                         | 呼和浩特市地铁运营有限公司 / Hohhot Metro（投资建设单位：呼和浩特城市交通投资建设集团有限公司） | <http://www.hhhtmetro.com/>（标志来源页 `/org/platform`）                                     | zh：[Hohhot Metro Logo v1.png](https://zh.wikipedia.org/wiki/File:Hohhot_Metro_Logo_v1.png)（259×52，带文字横版 wordmark，来源 hhhtmetro.com）                                                                                                                        | 横版「呼和浩特地铁 HOHHOT METRO」字标；配色以官方为准（待核）                                                                                                                                                |
| 上海     | `上海轨道交通`、`上海地铁第三运营有限公司`、`上海磁浮交通发展有限公司`、`上海申铁投资有限公司`、`苏州市轨道交通集团`                                             | 上海申通地铁集团有限公司 / Shanghai Shentong Metro Group（品牌：上海地铁）                      | <https://www.shmetro.com/>、[企业信息](https://www.shmetro.com/p1/enterpriseinformation.html) | zh：[Shanghai Metro Full Logo.svg](https://zh.wikipedia.org/wiki/File:Shanghai_Metro_Full_Logo.svg)（完整字标）；en：[Shanghai Metro logo.svg](https://en.wikipedia.org/wiki/File:Shanghai_Metro_logo.svg)（icon，源官网顶部）                                        | 「S/M」组成圆形：S 形似隧道、M 象征相向列车；标准红约 `#EC1C24`（第三方口径，待官方 VI 核实）；标准字「上海地铁」+ 英文 Shanghai Metro                                                                       |
| 香港     | `港鐵公司`                                                                                                                                                       | 香港鐵路有限公司 / MTR Corporation Limited                                                      | <https://www.mtr.com.hk/>                                                                     | zh：[HK MTR logo.svg](https://zh.wikipedia.org/wiki/File:HK_MTR_logo.svg)（1996 版港铁标志，icon）                                                                                                                                                                    | MTR 字标本身就是标志（红色），wordmark 常用「MTR 港鐵」；品牌规范可参考 [MTR Brand Guidelines 分析](https://madegooddesigns.com/mtr-brand-guidelines/)                                                       |
| 南京     | `南京轨道交通`、`宁马城际`                                                                                                                                       | 南京地铁集团有限公司 / Nanjing Metro                                                            | <https://www.njmetro.com.cn/>                                                                 | 官网完整字标 PNG：<https://www.njmetro.com.cn/njdtweb/dtweb/images/logo.png>（红梅 icon + 南京地铁 + Nanjing Metro）；zh：[Nanjing Metro Logo.svg](https://zh.wikipedia.org/wiki/File:Nanjing_Metro_Logo.svg)（icon，源官网）                                         | 红色梅花（南京市花）+ 变形「M」花蕊，「M」出头一点像「市」；wordmark「南京地铁 Nanjing Metro」                                                                                                               |
| 福州     | `福州地铁`                                                                                                                                                       | 福州地铁集团有限公司 / Fuzhou Metro                                                             | <https://www.fzmtr.com/>                                                                      | 官网 icon PNG：<https://www.fzmtr.com/images/logo.png>；官网 footer 完整字标：<https://www.fzmtr.com/images/footer-logo.png>（白色透明底）；en：[Fuzhou Metro logo.svg](https://en.wikipedia.org/wiki/File:Fuzhou_Metro_logo.svg)（icon，源官网顶部）                 | 榕树为设计元素，加入「三山一水」（于山、乌山、屏山、闽江）意象；标准色「榕城绿」；wordmark「福州地铁 Fuzhou Metro」                                                                                          |

## 3. 按城市补充说明

### 北京：一家城市、多家运营公司

- `北京地铁`（北京市地铁运营有限公司）是主要运营方，标识为 B/D/G 三字母；京港地铁、京城地铁、京投轨道运营各自有独立公司标志，**不要共用同一个 wordmark**。
- 京港地铁风格接近港铁 MTR，官方站点图标：<https://www.mtr.bj.cn/mtr-logo.png>。
- 北京公交有轨电车、中国铁路北京局属于其它运营方，建议先用统一版式文字字标，不强行套用「北京地铁」官方字标。

### 大连：OpenMap 的 company 是多个分公司/项目公司

- 地铁 1/2/3/12/13 号线分别是「大连交通集团大连地铁公司 XX 号线分公司」，4 号线是「大连地铁四号线项目公司」，
  5 号线是「中铁大连地铁五号线有限公司」，另有 `大连交通集团` 与国铁。做种子时建议先按 `大连交通集团` 作为主名称、
  再把各分公司字符串放入 `aliases`（或后续加「城市默认字标」兜底），否则大部分线路匹配不到官方字标。

### 长春 / 哈尔滨 / 呼和浩特：公司全称或简称与运营者略有差异

- 长春 OpenMap 同时出现「长春公共交通集团」（有轨/公交）与「长春市轨道交通集团有限公司」（地铁），
  字标主名称建议用后者，前者作为 alias；导视牌简称可用「长春轨道交通 Changchun Rail Transit」。
- 哈尔滨 / 呼和浩特的 company 基本就是运营集团全称，可直接匹配；呼和浩特横版字标较短，适合直接描制。

### 上海：多个运营子公司

- OpenMap 的 company 有「上海轨道交通」「上海地铁第三运营有限公司」「上海磁浮」「上海申铁」「苏州市轨道交通集团」等；
  品牌层面统一是「上海地铁 Shanghai Metro」，建议以「上海轨道交通」为主名称，其余作为 aliases。
- 磁浮 / 申铁属于关联业务，若强制共用主品牌字标会失真，可在文档中标注「近似 / 待确认」。

### 香港：OpenMap 的 company 是「港鐵公司」

- 港铁标志本身就是「MTR」字标（红色），没有独立图形 + 文字组合；wordmark 可做成「MTR」+「港鐵」横排或上下排。
- 参考：[HK MTR logo.svg](https://zh.wikipedia.org/wiki/File:HK_MTR_logo.svg)。

### 南京 / 福州

- 两城官网都提供**完整横版字标**（图形 + 中文 + 英文），是最理想的描制参照：
  南京 `https://www.njmetro.com.cn/njdtweb/dtweb/images/logo.png`、福州 `https://www.fzmtr.com/images/footer-logo.png`。
- 福州标准色是「榕城绿」，南京以红色梅花为主色；具体色值建议以官网 / VI 手册取色，不要直接抄第三方近似值。

## 4. 本地参考素材（未入库）

已抓取到 `tmp/operator-wordmark-refs/`（`tmp/` 在 `.gitignore` 中，不随仓库提交，仅供本次描制参考）：

| 文件                     | 来源                                                              | 说明                                          |
| ------------------------ | ----------------------------------------------------------------- | --------------------------------------------- |
| `nanjing-logo.png`       | <https://www.njmetro.com.cn/njdtweb/dtweb/images/logo.png>        | 完整横版字标：红梅 + 南京地铁 + Nanjing Metro |
| `fuzhou-logo.png`        | <https://www.fzmtr.com/images/logo.png>                           | 榕树图标（绿色）                              |
| `fuzhou-footer-logo.png` | <https://www.fzmtr.com/images/footer-logo.png>                    | 白字透明底完整字标                            |
| `changchun-logo.png`     | <http://www.ccqg.com/tpl/index/pc/default/static/images/logo.png> | 完整横版字标：红圆 + 公司全称 + 英文          |
| `jinggang-logo.png`      | <https://www.mtr.bj.cn/mtr-logo.png>                              | 北京京港地铁图标（MTR 风格）                  |

其余城市（北京地铁、大连、哈尔滨、上海、港铁、呼和浩特）本次受网络限制未能直接下载官方图片，
上表已给出官网 / 维基文件页链接，可直接点开截图或下载描制。

## 5. 入库与命名口径

- `name` 必须与 OpenMap `data_lines.js` 的 `company` 字符串**完全一致**（当前值见本文件总表第一列）；
  公司简称 / 子公司 / 旧名放 `aliases`。
- `id` 建议 `openmap-<cityId>-<slug>`，例如 `openmap-beijing-beijing-metro`、`openmap-shanghai-metro`。
- `wordmarkSvg` 中文字与单色图形用 `currentColor`，品牌色可保留；`wordmarkLogoBox` 填图形区裁剪框；
  单枚 ≤ 60 KB；`sourceNote` 写清「按 XX 官网 / 维基文件 + 日期描制，近似非官方」。
- 入库后运行 `pnpm operator:wordmarks:check`，再跑 `pnpm openmap:check` / `pnpm wayfinding-city-style:check`。
- 如果同一城市有多家公司且都需要字标，可以：
  1. 每家公司单独一条种子（最准确）；或
  2. 主品牌一条 + 其余公司共用一条（适合都是同一运营集团子公司的城市，如大连），并在 `sourceNote` 注明近似范围。

## 6. 来源

- 各城市官网（见上表）
- 维基百科 / 维基共享资源文件页（见上表）
- 城轨企业 Logo 汇总与释义：[兰州市轨道交通有限公司转载《我国 44 座城市地铁标志（logo）及含义新解》](https://www.lzgdjt.com/lzgd/detail.jsp?contentId=43300)
- 北京地铁公司标识说明：[百度百科·北京市地铁运营有限公司](https://baike.baidu.com/item/%E5%8C%97%E4%BA%AC%E5%B8%82%E5%9C%B0%E9%93%81%E8%BF%90%E8%90%A5%E6%9C%89%E9%99%90%E5%85%AC%E5%8F%B8/6551685)
- 上海地铁 Logo 构成与设计释义：[搜狐·地铁 logo 全家福](https://m.sohu.com/coo/sg/209817168_249521)
- 南京地铁标识释义：[澎湃·关于南京地铁的这些冷知识](https://m.thepaper.cn/newsDetail_forward_3468135)
- 福州地铁标识释义：[百度百科·福州地铁](https://baike.baidu.com/item/%E7%A6%8F%E5%B7%9E%E5%9C%B0%E9%93%81/8703868)
- 长春轨道交通标识释义：[百度百科（英文）·Changchun Rail Transit](https://baike.baidu.com/en/item/Changchun%20Rail%20Transit/997978)
- 呼和浩特地铁标志文件来源：[维基文件说明](https://zh.wikipedia.org/w/index.php?oldid=58593853)
- 港铁品牌规范讨论：[MTR Brand Guidelines](https://madegooddesigns.com/mtr-brand-guidelines/)
