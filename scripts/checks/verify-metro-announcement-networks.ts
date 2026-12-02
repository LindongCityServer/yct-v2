/**
 * 校验报站用「地铁线网名」维护表。
 *
 * 覆盖：沈阳（标准基线）+ 9 个「完善中」城市；呼和浩特必须带蒙文线网名。
 * 运行：pnpm announcement:networks:check
 */
import { listMetroWayfindingCityLocalStyles } from '../../apps/web/lib/metro-wayfinding-city-style';
import {
  findMetroAnnouncementNetwork,
  listMetroAnnouncementNetworks,
  resolveMetroAnnouncementNetworkName,
} from '../../apps/web/lib/data/metro-announcement-networks';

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
const MONGOLIAN_PATTERN = /[\u1800-\u18AF]/u;

function main() {
  console.log('── 报站线网名维护表 ─────────────────────────');

  const networks = listMetroAnnouncementNetworks();
  check('线网名表可读且非空', networks.length > 0);

  const seen = new Set<string>();
  for (const network of networks) {
    const label = network.cityId || '(缺少 cityId)';
    check(
      `${label}：cityId 合法且唯一`,
      /^[a-z][a-z0-9-]*$/u.test(network.cityId) && !seen.has(network.cityId),
    );
    seen.add(network.cityId);
    check(
      `${label}：中文城市名 / 线网名非空`,
      Boolean(network.cityNameZh.trim()) && Boolean(network.networkNameZh.trim()),
    );
    check(
      `${label}：英文城市名 / 线网名非空`,
      Boolean(network.cityNameEn.trim()) && Boolean(network.networkNameEn.trim()),
    );
    check(
      `${label}：英文名不含中文`,
      !CJK_PATTERN.test(network.cityNameEn) && !CJK_PATTERN.test(network.networkNameEn),
    );
    check(`${label}：来源说明已填写`, network.sourceNote.trim().length > 0);
    check(
      `${label}：每个语种都能解析出线网名`,
      Boolean(resolveMetroAnnouncementNetworkName(network.cityId, 'zh-CN')) &&
        Boolean(resolveMetroAnnouncementNetworkName(network.cityId, 'zh-Hant')) &&
        Boolean(resolveMetroAnnouncementNetworkName(network.cityId, 'en')),
    );
  }

  // 覆盖：9 个「完善中」城市 + 沈阳（标准基线）。
  const implementedCityIds = listMetroWayfindingCityLocalStyles().map((style) => style.cityId);
  check(
    `覆盖全部「完善中」城市（${implementedCityIds.length} 个）`,
    implementedCityIds.every((cityId) => Boolean(findMetroAnnouncementNetwork(cityId))),
    implementedCityIds.filter((cityId) => !findMetroAnnouncementNetwork(cityId)).join('、'),
  );
  check('覆盖沈阳（标准基线）', Boolean(findMetroAnnouncementNetwork('shenyang')));

  // 香港简繁差异。
  check(
    '香港：简体「港铁」/ 繁体「港鐵」',
    resolveMetroAnnouncementNetworkName('hongkong', 'zh-CN') === '港铁' &&
      resolveMetroAnnouncementNetworkName('hongkong', 'zh-Hant') === '港鐵' &&
      resolveMetroAnnouncementNetworkName('hongkong', 'en') === 'MTR',
  );

  // 呼和浩特三语（蒙文必须有；其它城市不强制）。
  const hohhot = findMetroAnnouncementNetwork('hohhot');
  check(
    '呼和浩特：汉 / 蒙 / 英三语线网名齐全',
    hohhot?.networkNameZh === '呼和浩特地铁' &&
      hohhot?.networkNameEn === 'Hohhot Metro' &&
      Boolean(hohhot?.networkNameMn && MONGOLIAN_PATTERN.test(hohhot.networkNameMn)),
  );
  check(
    '呼和浩特：蒙文线网名在 mn 语种下可解析',
    (resolveMetroAnnouncementNetworkName('hohhot', 'mn') ?? '').length > 0,
  );
  check(
    '其它城市不强制蒙文，但 mn 语种应返回 undefined',
    resolveMetroAnnouncementNetworkName('beijing', 'mn') === undefined,
  );

  // 未知城市 / 大小写与空格容错。
  check(
    '未知城市返回 undefined',
    resolveMetroAnnouncementNetworkName('atlantis', 'zh-CN') === undefined,
  );
  check(
    'cityId 大小写与空格容错',
    resolveMetroAnnouncementNetworkName('  HongKong  ', 'en') === 'MTR',
  );

  console.log('');
  console.log(`通过 ${passed}，失败 ${failed}（线网 ${networks.length} 条）`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main();
