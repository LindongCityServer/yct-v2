/**
 * CGo OpenMap 运营单位的「显示名称」覆盖表（2026-12-02 补名称 + 英文）。
 *
 * 背景：`buildOpenMapCityOperators()` 自动拼版 wordmark 时，中文名原来靠
 * `resolveOpenMapOperatorShortName()` 从公司名推导，会得到「上海轨道交通」「南京轨道交通」
 * 「呼和浩特轨道交通」「大连交通」这类和官方品牌不一致的名字，而且**完全没有英文**。
 *
 * 现在的解析顺序：
 * 1. 先查本文件的**公司级覆盖**（京港地铁、磁浮、中国铁路各局等特殊运营方）；
 * 2. 没有覆盖时，**默认使用报站线网名表** `metro-announcement-networks.ts` 的中文 / 英文线网名
 *    （例如「上海轨道交通」→「上海地铁 / Shanghai Metro」，「南京轨道交通」→「南京地铁 / Nanjing Metro」，
 *    「大连交通集团」→「大连地铁 / Dalian Metro」）；
 * 3. 连城市线网名都没有时，才退回原来的短名推导（只用于未登记城市）。
 *
 * 维护口径：
 * - `nameZh` 用运营方品牌 / 导视习惯名，不印工商全称；
 * - `nameEn` 优先官方英文名；拿不到官方名的用参考译名，并在 `sourceNote` 里注明「参考译名」；
 * - 多运营公司城市（北京 / 上海 / 大连 / 长春等）按公司分别登记，避免都套主品牌；
 * - 本表只影响 OpenMap 自动拼版的**显示名**，不改变公司工商全称（`name` 字段仍保留原字符串）。
 */
export interface OpenMapOperatorDisplayNameOverride {
  cityId: string;
  /** OpenMap `data_lines.js` 的 company 字符串（按去掉空白 / 零宽字符后匹配）。 */
  company: string;
  nameZh: string;
  nameEn?: string;
  sourceNote: string;
}

export const openMapOperatorDisplayNameOverrides: readonly OpenMapOperatorDisplayNameOverride[] = [
  // 北京：多家运营公司，不共用「北京地铁」品牌。
  {
    cityId: 'beijing',
    company: '京港地铁',
    nameZh: '京港地铁',
    nameEn: 'Beijing MTR',
    sourceNote: '京港地铁官网 / 港交所披露：Beijing MTR Corporation Limited；品牌写 Beijing MTR。',
  },
  {
    cityId: 'beijing',
    company: '京城地铁',
    nameZh: '京城地铁',
    nameEn: 'CAPITAL METRO',
    sourceNote: '维基百科：北京京城地铁有限公司英文名 CAPITAL METRO。',
  },
  {
    cityId: 'beijing',
    company: '京投轨道运营',
    nameZh: '京投轨道运营',
    nameEn: 'Beijing Rail Operation',
    sourceNote: '京投体系轨道交通运营公司；英文为参考译名，待官方 VI 核对。',
  },
  {
    cityId: 'beijing',
    company: '北京公交有轨电车',
    nameZh: '北京公交有轨电车',
    nameEn: 'Beijing Public Transport Trams',
    sourceNote: '北京公交有轨电车运营主体；英文为参考译名，待官方核对。',
  },
  {
    cityId: 'beijing',
    company: '中国铁路北京局',
    nameZh: '中国铁路北京局',
    nameEn: 'China Railway Beijing Group',
    sourceNote: '中国铁路北京局集团有限公司；英文按国铁集团英文口径。',
  },
  // 上海：主品牌默认「上海地铁 / Shanghai Metro」，关联业务单独登记。
  {
    cityId: 'shanghai',
    company: '上海磁浮交通发展有限公司',
    nameZh: '上海磁浮',
    nameEn: 'Shanghai Maglev',
    sourceNote: '上海磁浮交通发展有限公司（SMTDC）官网；品牌写 Shanghai Maglev。',
  },
  {
    cityId: 'shanghai',
    company: '上海申铁投资有限公司',
    nameZh: '上海申铁',
    nameEn: 'Shanghai Shentie',
    sourceNote:
      '上海申铁投资有限公司；英文 Shanghai Shentie Investment Co.,Ltd.，品牌简写 Shentie。',
  },
  {
    cityId: 'shanghai',
    company: '苏州市轨道交通集团',
    nameZh: '苏州轨道交通',
    nameEn: 'Suzhou Rail Transit',
    sourceNote: '苏州市轨道交通集团（上海 OpenMap 数据里出现的跨市线路运营方）。',
  },
  // 长春：有轨/公交与地铁分开。
  {
    cityId: 'changchun',
    company: '长春公共交通集团',
    nameZh: '长春公共交通',
    nameEn: 'Changchun Bus Transportation Group',
    sourceNote: '长春公交集团；英文按长春市政府英文站 Changchun Bus Transportation Group。',
  },
  // 南京：宁马城际与南京地铁主品牌分开。
  {
    cityId: 'nanjing',
    company: '宁马城际',
    nameZh: '宁马城际',
    nameEn: 'Ningma Intercity',
    sourceNote: '南京—马鞍山城际（宁马线）运营主体；英文参考维基百科 Ningma Intercity Railway。',
  },
  // 中国铁路各局：各城市数据里的国铁线路，按城市局分别登记。
  {
    cityId: 'dalian',
    company: '中国铁路沈阳局',
    nameZh: '中国铁路沈阳局',
    nameEn: 'China Railway Shenyang Group',
    sourceNote: '中国铁路沈阳局集团有限公司；英文按国铁集团英文口径。',
  },
  {
    cityId: 'changchun',
    company: '中国铁路沈阳局',
    nameZh: '中国铁路沈阳局',
    nameEn: 'China Railway Shenyang Group',
    sourceNote: '中国铁路沈阳局集团有限公司；英文按国铁集团英文口径。',
  },
  {
    cityId: 'harbin',
    company: '中国铁路哈尔滨局集团有限公司',
    nameZh: '中国铁路哈尔滨局',
    nameEn: 'China Railway Harbin Group',
    sourceNote: '中国铁路哈尔滨局集团有限公司；英文按国铁集团英文口径。',
  },
  {
    cityId: 'hohhot',
    company: '中国铁路呼和浩特局集团有限公司',
    nameZh: '中国铁路呼和浩特局',
    nameEn: 'China Railway Hohhot Group',
    sourceNote: '中国铁路呼和浩特局集团有限公司；英文按国铁集团英文口径。',
  },
];

function normalizeCompanyForMatch(value: string): string {
  return String(value ?? '')
    .replace(/[\u200B-\u200D\uFEFF]/gu, '')
    .replace(/\s+/gu, '')
    .trim();
}

const overrideByCityAndCompany = new Map(
  openMapOperatorDisplayNameOverrides.map((override) => [
    `${override.cityId}::${normalizeCompanyForMatch(override.company)}`,
    override,
  ]),
);

/** 查公司级显示名覆盖；没有时返回 undefined，由调用方回落到报站线网名。 */
export function findOpenMapOperatorDisplayNameOverride(
  cityId: string,
  company: string,
): OpenMapOperatorDisplayNameOverride | undefined {
  const normalizedCityId = String(cityId ?? '')
    .trim()
    .toLowerCase();
  return overrideByCityAndCompany.get(`${normalizedCityId}::${normalizeCompanyForMatch(company)}`);
}
