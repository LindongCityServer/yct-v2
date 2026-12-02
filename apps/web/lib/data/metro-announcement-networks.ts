/**
 * 报站用「地铁线网名」维护表（2026-12-02 建立）。
 *
 * 用途：为地铁报站（欢迎语、换乘提示、线路播报等）提供**线网 / 系统名称**的中文、英文，
 * 呼和浩特额外提供传统蒙古文；城市名也一并维护，避免报站文案里出现「北京地铁」但城市名写成拼音等不一致。
 *
 * 目前只是数据底座，还没有页面 / 机器人功能读取它；接入报站功能后直接调用
 * `resolveMetroAnnouncementNetworkName(cityId, locale)` 即可。
 *
 * 维护口径：
 * - 以运营方官网 / 官方线网图 / 官方英文名称为准；英文名统一使用运营方在官网或线网图上使用的品牌英文名
 *   （例如 Changchun Rail Transit，而不是直译 Changchun Metro）。
 * - 香港同时维护简体「港铁」与繁体「港鐵」，`zh-Hant` 优先取 `networkNameZhHant`。
 * - 呼和浩特报站为汉 / 蒙 / 英三语（车站站名、线网图、温馨提示均已确认三语）；线网名蒙古文按
 *   维基百科转写「Xöxexota yin mëtro / Хөх хотын метро」复原为 ᠬᠥᠬᠡᠬᠣᠲᠠ ᠶᠢᠨ ᠮᠧᠲ᠋ᠷᠣ᠋，
 *   接入前需再对照官方导视牌 / 报站录音核对。线路级的蒙文名 CGo OpenMap 已在
 *   `city/hohhot/data_lines.js` 提供 `mn` 字段（如 1 号线 ᠳ᠋ᠦᠭᠡᠷ ᠱᠤᠭᠤᠮ），报站功能可直接复用。
 * - 新增城市时同时补 `verify-metro-announcement-networks.ts` 的覆盖断言与本文档。
 *
 * 注意：这里维护的是**线网名**，不是线路名。线路名（1 号线 / Line 1、八通线 / Batong Line 等）
 * 仍以 CGo OpenMap `data_lines.js` 的 `name` 为准；如果报站需要英文线路名，再另建线路级覆盖表。
 */
export interface MetroAnnouncementNetwork {
  /** CGo OpenMap 城市 id（与 `metro-wayfinding-city-style.ts` 一致）。 */
  cityId: string;
  cityNameZh: string;
  /** 繁体城市名（仅与简体不同的城市需要，如香港）。 */
  cityNameZhHant?: string;
  cityNameEn: string;
  /** 中文线网名 / 品牌名，例如「北京地铁」。 */
  networkNameZh: string;
  /** 繁体线网名（仅与简体不同的城市需要，如香港「港鐵」）。 */
  networkNameZhHant?: string;
  /** 运营方在官方资料里使用的英文线网名，例如 Beijing Subway、MTR。 */
  networkNameEn: string;
  /**
   * 传统蒙古文线网名（目前仅呼和浩特）。
   * 线路级蒙文名见 CGo OpenMap `city/hohhot/data_lines.js` 的 `mn` 字段。
   */
  networkNameMn?: string;
  /** 中文运营主体（资料展示 / 报站版权页用，不是线网名）。 */
  operatorNameZh?: string;
  /** 名称来源与核对状态。 */
  sourceNote: string;
}

export const metroAnnouncementNetworks: readonly MetroAnnouncementNetwork[] = [
  {
    cityId: 'shenyang',
    cityNameZh: '沈阳',
    cityNameEn: 'Shenyang',
    networkNameZh: '沈阳地铁',
    networkNameEn: 'Shenyang Metro',
    operatorNameZh: '沈阳地铁集团有限公司',
    sourceNote: '线网名按沈阳地铁官网 / 官方线网图；英文名按官方英文标识 Shenyang Metro。',
  },
  {
    cityId: 'beijing',
    cityNameZh: '北京',
    cityNameEn: 'Beijing',
    networkNameZh: '北京地铁',
    networkNameEn: 'Beijing Subway',
    operatorNameZh: '北京市地铁运营有限公司',
    sourceNote:
      '线网名按北京地铁官网 / 官方线网图；英文名按官方英文标识 Beijing Subway（京港地铁等其它运营方不在本表）。',
  },
  {
    cityId: 'dalian',
    cityNameZh: '大连',
    cityNameEn: 'Dalian',
    networkNameZh: '大连地铁',
    networkNameEn: 'Dalian Metro',
    operatorNameZh: '大连地铁运营有限公司',
    sourceNote: '线网名按大连地铁官网 / 官方线网图；英文名使用官方英文 Dalian Metro。',
  },
  {
    cityId: 'changchun',
    cityNameZh: '长春',
    cityNameEn: 'Changchun',
    networkNameZh: '长春轨道交通',
    networkNameEn: 'Changchun Rail Transit',
    operatorNameZh: '长春市轨道交通集团有限公司',
    sourceNote:
      '线网名按长春市轨道交通集团官网（www.ccqg.com）；英文名按官方英文 Changchun Rail Transit，不用直译 Changchun Metro。',
  },
  {
    cityId: 'harbin',
    cityNameZh: '哈尔滨',
    cityNameEn: 'Harbin',
    networkNameZh: '哈尔滨地铁',
    networkNameEn: 'Harbin Metro',
    operatorNameZh: '哈尔滨地铁集团有限公司',
    sourceNote: '线网名按哈尔滨地铁官网 / 官方线网图；英文名按官方英文 Harbin Metro。',
  },
  {
    cityId: 'hohhot',
    cityNameZh: '呼和浩特',
    cityNameEn: 'Hohhot',
    networkNameZh: '呼和浩特地铁',
    networkNameEn: 'Hohhot Metro',
    networkNameMn: 'ᠬᠥᠬᠡᠬᠣᠲᠠ ᠶᠢᠨ ᠮᠧᠲ᠋ᠷᠣ᠋',
    operatorNameZh: '呼和浩特市地铁运营有限公司',
    sourceNote:
      '线网名 / 英文名按呼和浩特地铁官方线网图；蒙文名按维基百科转写（Xöxexota yin mëtro / Хөх хотын метро）复原，待官方导视 / 报站核对；车站与线网图已确认汉蒙英三语。',
  },
  {
    cityId: 'shanghai',
    cityNameZh: '上海',
    cityNameEn: 'Shanghai',
    networkNameZh: '上海地铁',
    networkNameEn: 'Shanghai Metro',
    operatorNameZh: '上海申通地铁集团有限公司',
    sourceNote: '线网名按上海地铁官网 / 企业信息页；英文名按官方英文 Shanghai Metro。',
  },
  {
    cityId: 'hongkong',
    cityNameZh: '香港',
    cityNameZhHant: '香港',
    cityNameEn: 'Hong Kong',
    networkNameZh: '港铁',
    networkNameZhHant: '港鐵',
    networkNameEn: 'MTR',
    operatorNameZh: '香港铁路有限公司',
    sourceNote: '线网名按港铁官网 / 官方品牌；简体写「港铁」、繁体写「港鐵」，英文为 MTR。',
  },
  {
    cityId: 'nanjing',
    cityNameZh: '南京',
    cityNameEn: 'Nanjing',
    networkNameZh: '南京地铁',
    networkNameEn: 'Nanjing Metro',
    operatorNameZh: '南京地铁集团有限公司',
    sourceNote: '线网名按南京地铁官网 / 官方线网图；英文名按官方英文 Nanjing Metro。',
  },
  {
    cityId: 'fuzhou',
    cityNameZh: '福州',
    cityNameEn: 'Fuzhou',
    networkNameZh: '福州地铁',
    networkNameEn: 'Fuzhou Metro',
    operatorNameZh: '福州地铁集团有限公司',
    sourceNote: '线网名按福州地铁官网 / 官方线网图；英文名按官方英文 Fuzhou Metro。',
  },
];

export type MetroAnnouncementLocale = 'zh-CN' | 'zh-Hant' | 'en' | 'mn';

const announcementNetworkByCityId = new Map(
  metroAnnouncementNetworks.map((network) => [network.cityId, network]),
);

export function listMetroAnnouncementNetworks(): readonly MetroAnnouncementNetwork[] {
  return metroAnnouncementNetworks;
}

export function findMetroAnnouncementNetwork(cityId: string): MetroAnnouncementNetwork | undefined {
  return announcementNetworkByCityId.get(
    String(cityId ?? '')
      .trim()
      .toLowerCase(),
  );
}

/** 报站文案取线网名：简中 / 繁中 / 英文 / 蒙文；没有对应语种时返回 undefined，由调用方兜底。 */
export function resolveMetroAnnouncementNetworkName(
  cityId: string,
  locale: MetroAnnouncementLocale,
): string | undefined {
  const network = findMetroAnnouncementNetwork(cityId);
  if (!network) return undefined;
  switch (locale) {
    case 'zh-CN':
      return network.networkNameZh;
    case 'zh-Hant':
      return network.networkNameZhHant ?? network.networkNameZh;
    case 'en':
      return network.networkNameEn;
    case 'mn':
      return network.networkNameMn;
  }
}
