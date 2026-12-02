/**
 * 校验 OpenMap 运营单位 wordmark 的「显示名 + 英文」解析。
 *
 * 规则：公司级覆盖 → 报站线网名（默认）→ 原短名推导。
 * 运行：pnpm operator:display-names:check
 */
import { cgoCityLogoPaths } from '../../apps/web/lib/data/cgo-city-logo-paths';
import { findMetroAnnouncementNetwork } from '../../apps/web/lib/data/metro-announcement-networks';
import { openMapOperatorDisplayNameOverrides } from '../../apps/web/lib/data/openmap-operator-display-names';
import { buildOpenMapCityOperators } from '../../apps/web/lib/metro-operator-brand';

let passed = 0;
let failed = 0;

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const CJK_PATTERN = /[\u3400-\u9FFF\uF900-\uFAFF]/u;
const CITY_NAMES: Readonly<Record<string, string>> = {
  beijing: '北京',
  dalian: '大连',
  changchun: '长春',
  harbin: '哈尔滨',
  hohhot: '呼和浩特',
  shanghai: '上海',
  hongkong: '香港',
  nanjing: '南京',
  fuzhou: '福州',
};

interface OperatorFixture {
  cityId: string;
  company: string;
  nameZh: string;
  nameEn: string;
}

const fixtures: readonly OperatorFixture[] = [
  // 默认：报站线网名
  { cityId: 'beijing', company: '北京地铁', nameZh: '北京地铁', nameEn: 'Beijing Subway' },
  { cityId: 'dalian', company: '大连交通集团', nameZh: '大连地铁', nameEn: 'Dalian Metro' },
  {
    cityId: 'dalian',
    company: '大连交通集团大连地铁公司一号线分公司',
    nameZh: '大连地铁',
    nameEn: 'Dalian Metro',
  },
  {
    cityId: 'dalian',
    company: '中铁大连地铁五号线有限公司‌',
    nameZh: '大连地铁',
    nameEn: 'Dalian Metro',
  },
  {
    cityId: 'changchun',
    company: '长春市轨道交通集团有限公司',
    nameZh: '长春轨道交通',
    nameEn: 'Changchun Rail Transit',
  },
  {
    cityId: 'harbin',
    company: '哈尔滨地铁集团有限公司',
    nameZh: '哈尔滨地铁',
    nameEn: 'Harbin Metro',
  },
  {
    cityId: 'hohhot',
    company: '呼和浩特城市交通投资建设集团有限公司',
    nameZh: '呼和浩特地铁',
    nameEn: 'Hohhot Metro',
  },
  { cityId: 'shanghai', company: '上海轨道交通', nameZh: '上海地铁', nameEn: 'Shanghai Metro' },
  {
    cityId: 'shanghai',
    company: '上海地铁第三运营有限公司',
    nameZh: '上海地铁',
    nameEn: 'Shanghai Metro',
  },
  { cityId: 'hongkong', company: '港鐵公司', nameZh: '港铁', nameEn: 'MTR' },
  { cityId: 'nanjing', company: '南京轨道交通', nameZh: '南京地铁', nameEn: 'Nanjing Metro' },
  { cityId: 'fuzhou', company: '福州地铁', nameZh: '福州地铁', nameEn: 'Fuzhou Metro' },
  // 公司级覆盖
  { cityId: 'beijing', company: '京港地铁', nameZh: '京港地铁', nameEn: 'Beijing MTR' },
  { cityId: 'beijing', company: '京城地铁', nameZh: '京城地铁', nameEn: 'CAPITAL METRO' },
  {
    cityId: 'beijing',
    company: '京投轨道运营',
    nameZh: '京投轨道运营',
    nameEn: 'Beijing Rail Operation',
  },
  {
    cityId: 'beijing',
    company: '北京公交有轨电车',
    nameZh: '北京公交有轨电车',
    nameEn: 'Beijing Public Transport Trams',
  },
  {
    cityId: 'beijing',
    company: '中国铁路北京局',
    nameZh: '中国铁路北京局',
    nameEn: 'China Railway Beijing Group',
  },
  {
    cityId: 'dalian',
    company: '中国铁路沈阳局',
    nameZh: '中国铁路沈阳局',
    nameEn: 'China Railway Shenyang Group',
  },
  {
    cityId: 'changchun',
    company: '长春公共交通集团',
    nameZh: '长春公共交通',
    nameEn: 'Changchun Bus Transportation Group',
  },
  {
    cityId: 'shanghai',
    company: '上海磁浮交通发展有限公司',
    nameZh: '上海磁浮',
    nameEn: 'Shanghai Maglev',
  },
  {
    cityId: 'shanghai',
    company: '上海申铁投资有限公司',
    nameZh: '上海申铁',
    nameEn: 'Shanghai Shentie',
  },
  {
    cityId: 'shanghai',
    company: '苏州市轨道交通集团',
    nameZh: '苏州轨道交通',
    nameEn: 'Suzhou Rail Transit',
  },
  { cityId: 'nanjing', company: '宁马城际', nameZh: '宁马城际', nameEn: 'Ningma Intercity' },
  {
    cityId: 'hohhot',
    company: '中国铁路呼和浩特局集团有限公司',
    nameZh: '中国铁路呼和浩特局',
    nameEn: 'China Railway Hohhot Group',
  },
];

function build(cityId: string, company: string) {
  const operators = buildOpenMapCityOperators({
    cityId,
    cityName: CITY_NAMES[cityId] ?? cityId,
    cityLogoPath: cgoCityLogoPaths[cityId],
    lines: [{ lineKey: `${cityId}:fixture`, company }],
  });
  return operators?.operators[0];
}

function main() {
  console.log('── OpenMap 运营单位显示名 / 英文 ─────────────');

  check(
    '覆盖表非空且 cityId 均为已登记城市',
    openMapOperatorDisplayNameOverrides.length > 0 &&
      openMapOperatorDisplayNameOverrides.every((override) => Boolean(CITY_NAMES[override.cityId])),
  );

  const overrideKeys = new Set<string>();
  for (const override of openMapOperatorDisplayNameOverrides) {
    const key = `${override.cityId}::${override.company}`;
    check(`${key}：覆盖唯一`, !overrideKeys.has(key));
    overrideKeys.add(key);
    check(
      `${key}：中英文显示名完整`,
      Boolean(override.nameZh.trim()) && Boolean(override.nameEn?.trim()),
    );
    check(`${key}：英文不含中文`, !CJK_PATTERN.test(override.nameEn ?? ''));
    check(`${key}：来源说明已填写`, override.sourceNote.trim().length > 0);
  }

  for (const fixture of fixtures) {
    const profile = build(fixture.cityId, fixture.company);
    const label = `${fixture.cityId} / ${fixture.company}`;
    check(`${label}：生成运营单位`, Boolean(profile));
    if (!profile) continue;
    // 显示名与公司字符串相同时不重复写 shortName（沿用既有语义）。
    check(
      `${label}：shortName / 中文显示名 = ${fixture.nameZh}`,
      profile.shortName === fixture.nameZh ||
        (profile.shortName === undefined && fixture.nameZh === fixture.company),
      `实际 ${profile.shortName}`,
    );
    check(
      `${label}：nameEn = ${fixture.nameEn}`,
      profile.nameEn === fixture.nameEn,
      `实际 ${profile.nameEn}`,
    );
    check(`${label}：wordmark 含中文名`, Boolean(profile.wordmark?.svg?.includes(fixture.nameZh)));
    check(
      `${label}：wordmark 含英文名（大写）`,
      Boolean(profile.wordmark?.svg?.includes(fixture.nameEn.toUpperCase())),
    );
    check(`${label}：wordmark 不再印工商全称`, !profile.wordmark?.svg?.includes('有限公司'));
  }

  // 每个城市的默认值确实来自报站线网名表。
  for (const [cityId, cityName] of Object.entries(CITY_NAMES)) {
    const network = findMetroAnnouncementNetwork(cityId);
    check(`${cityName}：报站线网名已登记`, Boolean(network));
    if (!network) continue;
    const profile = build(cityId, network.networkNameZh);
    check(
      `${cityName}：默认 wordmark 使用报站线网名`,
      Boolean(profile?.wordmark?.svg?.includes(network.networkNameZh)) &&
        Boolean(profile?.wordmark?.svg?.includes(network.networkNameEn.toUpperCase())),
    );
  }

  // 未登记城市退回短名推导，不硬套某个城市线网名。
  const unknown = buildOpenMapCityOperators({
    cityId: 'atlantis',
    cityName: '亚特兰蒂斯',
    lines: [{ lineKey: 'atlantis:x', company: '亚特兰蒂斯轨道交通有限公司' }],
  })?.operators[0];
  check(
    '未登记城市：退回短名推导且不填英文',
    unknown?.shortName === '亚特兰蒂斯轨道交通' && unknown?.nameEn === undefined,
    `实际 shortName=${unknown?.shortName} nameEn=${unknown?.nameEn}`,
  );

  // 多家公司不共用主品牌：北京地铁 vs 京港地铁。
  const beijingMetro = build('beijing', '北京地铁');
  const beijingMtr = build('beijing', '京港地铁');
  check(
    '北京：北京地铁与京港地铁的显示名 / 英文不同',
    Boolean(beijingMetro?.wordmark?.svg?.includes('北京地铁')) &&
      Boolean(beijingMetro?.wordmark?.svg?.includes('BEIJING SUBWAY')) &&
      beijingMetro?.nameEn === 'Beijing Subway' &&
      Boolean(beijingMtr?.wordmark?.svg?.includes('京港地铁')) &&
      Boolean(beijingMtr?.wordmark?.svg?.includes('BEIJING MTR')) &&
      beijingMtr?.nameEn === 'Beijing MTR',
  );

  console.log('');
  console.log(
    `通过 ${passed}，失败 ${failed}（覆盖 ${openMapOperatorDisplayNameOverrides.length} 条，用例 ${fixtures.length} 条）`,
  );
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main();
