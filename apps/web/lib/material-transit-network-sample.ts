import type {
  MaterialTransitNetworkOperators,
  MaterialTransitNetworkSnapshot,
  MaterialTransitNetworkSupplement,
} from '@yct/contracts';
import { getShenyangSampleOperators } from './metro-operator-brand';
import {
  loadOpenMapCityBundle,
  OPENMAP_LICENSE_NAME,
  OPENMAP_LICENSE_URL,
  type OpenMapCityBundle,
} from './openmap-city-source';

/**
 * 默认示例线网：CGo OpenMap 官方源里的沈阳城市项目（server 端构建）。
 *
 * 历史：这里曾是 RMP 画廊的沈阳示例（`railmapgen.org/rmp-gallery/resources/real_world/
 * shenyang.json`，CC BY-NC-SA 4.0），站名靠一张静态兜底表、出口靠另一份 RMP 键的静态 JSON。
 * 本轮按用户需求把**示例线网切到 OpenMap 沈阳**：几何、线路名、出入口、无障碍电梯与
 * 运营单位全部来自 OpenMap 城市数据，RMP 只保留「导入工程」上传入口（`rmp-transit-network.ts`），
 * 不再有 RMP 示例 URL。
 *
 * 返回结构保持客户端既有字段（fileName / name / sourceUrl / licenseName / licenseUrl /
 * snapshot / operators），并新增可选 `supplement`（出入口与障碍电梯等站内资料）。
 */
export const DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_NAME = '沈阳示例线网';
export const DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_FILE_NAME = 'shenyang.json';
/** 许可与来源：CGo OpenMap 官方城市数据（AGPL-3.0 / ODbL）。 */
export const DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_LICENSE_NAME = OPENMAP_LICENSE_NAME;
export const DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_LICENSE_URL = OPENMAP_LICENSE_URL;

export interface MaterialTransitNetworkSample {
  fileName: string;
  name: string;
  /** 实际命中的数据源根地址（OpenMap 官方站或镜像）。 */
  sourceUrl: string;
  licenseName: string;
  licenseUrl: string;
  snapshot: MaterialTransitNetworkSnapshot;
  /** 示例线网的运营单位资料（中英文名 + wordmark/logo）。 */
  operators?: MaterialTransitNetworkOperators;
  /** 站内资料：出入口 + 无障碍电梯等，按 `snapshot.nodes[].id` 键。 */
  supplement?: MaterialTransitNetworkSupplement;
}

/**
 * 沈阳示例线网的运营单位资料。
 *
 * OpenMap 城市源按 `data_lines.js` 的 `company` 生成各分公司/有轨公司的文字字标，
 * 而沈阳地铁的官方 wordmark 在仓库内置品牌里。这里合并两者：
 * 1. 内置「沈阳地铁」品牌 + 把 RMP 时代的 `shenyang:sy1…sy10` 线路绑定按「N号线」同名
 *    改指 OpenMap 线路键（`shenyang:SYM01…`）；
 * 2. 其余已开通线路（例如有轨 5 号线）用 OpenMap 城市源自带的运营单位补绑；
 * 3. 内置品牌缺失时整体回退到 OpenMap 城市源自带的运营单位组。
 */
export function buildShenyangSampleOperators(
  bundle: Pick<OpenMapCityBundle, 'snapshot' | 'operators' | 'lineCompanies'>,
): MaterialTransitNetworkOperators | undefined {
  const bundled = bundle.operators;
  const builtin = getShenyangSampleOperators();
  const operators = [...builtin.operators];
  const operatorIds = new Set(operators.map((operator) => operator.id));
  const lineOperators: Array<{ lineKey: string; operatorIds: string[] }> = [];
  for (const binding of builtin.lineOperators ?? []) {
    const matched = /^shenyang:sy(\d+)$/u.exec(binding.lineKey);
    if (!matched) continue;
    // RMP 时代示例的线路编号与 OpenMap 线路名一一对应（1号线、2号线…）。
    const target = bundle.snapshot.lineNames?.find((line) => line.name === `${matched[1]}号线`);
    if (!target || lineOperators.some((item) => item.lineKey === target.lineKey)) continue;
    const ids = binding.operatorIds.filter((id) => operatorIds.has(id));
    if (ids.length) lineOperators.push({ lineKey: target.lineKey, operatorIds: ids });
  }
  // 未覆盖的已开通线路（有轨电车等）：用 OpenMap 城市源按 company 生成的运营单位补绑。
  for (const lineName of bundle.snapshot.lineNames ?? []) {
    if (lineOperators.some((item) => item.lineKey === lineName.lineKey)) continue;
    const company = bundle.lineCompanies
      .find((item) => item.lineKey === lineName.lineKey)
      ?.company?.trim();
    if (!company) continue;
    const profile = bundled?.operators.find((operator) => operator.name.trim() === company);
    if (!profile) continue;
    if (!operatorIds.has(profile.id)) {
      operatorIds.add(profile.id);
      operators.push(profile);
    }
    lineOperators.push({ lineKey: lineName.lineKey, operatorIds: [profile.id] });
  }
  if (!operators.length) return bundled;
  return {
    operators,
    ...(lineOperators.length ? { lineOperators } : {}),
  };
}

/** 把一个 OpenMap 城市 bundle 投影成「示例线网」响应（纯函数，便于离线测试）。 */
export function createMaterialTransitNetworkSample(
  bundle: OpenMapCityBundle,
): MaterialTransitNetworkSample {
  const operators = buildShenyangSampleOperators(bundle);
  const stations = bundle.supplement?.stations;
  const supplement: MaterialTransitNetworkSupplement | undefined =
    stations?.length || operators
      ? {
          ...(stations?.length ? { stations } : {}),
          ...(operators ? { operators } : {}),
        }
      : undefined;
  return {
    fileName: DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_FILE_NAME,
    name: DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_NAME,
    sourceUrl: bundle.sourceUrl,
    licenseName: DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_LICENSE_NAME,
    licenseUrl: DEFAULT_MATERIAL_TRANSIT_NETWORK_SAMPLE_LICENSE_URL,
    snapshot: bundle.snapshot,
    ...(operators ? { operators } : {}),
    ...(supplement ? { supplement } : {}),
  };
}

/** 加载默认示例线网：CGo OpenMap 官方源 · 沈阳（服务端缓存 1 小时）。 */
export async function loadDefaultMaterialTransitNetworkSample(
  options: { signal?: AbortSignal } = {},
): Promise<MaterialTransitNetworkSample> {
  const bundle = await loadOpenMapCityBundle(
    'shenyang',
    options.signal ? { signal: options.signal } : {},
  );
  return createMaterialTransitNetworkSample(bundle);
}
