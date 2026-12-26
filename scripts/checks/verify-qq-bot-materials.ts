/**
 * 校验 QQ 机器人随机物料出图核心（M1）。
 *
 * 运行：`pnpm exec tsx --test scripts/checks/verify-qq-bot-materials.ts`
 *
 * 覆盖：
 * 1. 22 个系统模板的固定映射（slug / 编号前缀 / 族）与画布尺寸策略；
 * 2. seed 确定性（同 seed + kind 得到同一序列、同模板同编号同像素）；
 * 3. HMAC 签名格式与 ±60 秒时间窗；
 * 4. 进程内限流（全局 60 次/分钟、并发 2）；
 * 5. 错误码口径（invalid_request / source_scope_limited 等）；
 * 6. 逐个模板渲染（server 数据不可用时改 sample；仍不可用则用字段示例验证模板可渲染）；
 * 7. 随机抽样 3 次；
 * 8. 示例线网分支（CGo OpenMap 沈阳：networkLineKey + networkGeometry / networkNodeId）与
 *    AGPL-3.0 / ODbL 许可署名；旧 RMP 线路键 `shenyang:sy*` 保留历史兼容；
 * 9. CGo OpenMap 官方城市数据分支（多城市候选池 / 城市来源 / AGPL-3.0 / ODbL 署名）；
 *    沈阳以外城市只开放本地样式模板（当前＝导视牌），`/地铁` 在没有沈阳时映射为 custom；
 *    混选含沈阳时沈阳仍出全部地铁模板（按城市分别收敛）；sample / server 行为不变；
 * 10. 每个牌面 PNG 非空、长边 ≤1280、尺寸 / 比例与画布一致、≤300 KB。
 * 11. 地铁站对象：导视牌先占 50%，导视牌新版 / 旧版各半；`/地铁` 模板集合包含导视牌。
 *
 * 数据口径：地图服务 / 线网为空或拉取失败只记 SKIP / FIXTURE 并继续，
 * 不把环境问题算成代码失败；invalid_request / render_failed 等代码错误一定失败。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import type { MaterialCanvasConfig, MaterialTemplateVersion } from '@yct/contracts';
import {
  QQ_BOT_MATERIAL_FOOTER,
  QQ_BOT_MATERIAL_SHENYANG_CITY_ID,
  QqBotMaterialError,
  buildQqBotMaterialCode,
  clearQqBotMaterialSampleCache,
  consumeQqBotMaterialRateLimit,
  createQqBotMaterialRandom,
  createQqBotMaterialSignature,
  normalizeQqBotMaterialSeed,
  orderQqBotMaterialCandidates,
  postProcessQqBotMaterialPng,
  previewQqBotMaterialSampling,
  qqBotMaterialTemplateEntries,
  qqBotMaterialTemplateIds,
  renderQqBotMaterial,
  resetQqBotMaterialRateLimit,
  resetQqBotMaterialRenderSlots,
  resolveQqBotMaterialCanvas,
  resolveQqBotMaterialKind,
  resolveQqBotMaterialOpenMapScope,
  resolveQqBotMaterialRequestTemplateScope,
  resolveQqBotMaterialSlug,
  resolveQqBotMaterialTemplate,
  resolveQqBotMaterialTemplateIds,
  resolveQqBotMaterialThemeColor,
  applyQqBotMaterialWayfindingFlip,
  describeQqBotMaterialLocalStyleCities,
  isQqBotMaterialOpenMapCitySupported,
  resolveOpenMapCityLocalStyle,
  resolveShenyangSampleLegacyStyleLineKeys,
  tryAcquireQqBotMaterialRenderSlot,
  verifyQqBotMaterialSignature,
  type QqBotMaterialKind,
  type QqBotMaterialRenderResult,
  type QqBotMaterialResolvedKind,
  type QqBotMaterialTemplateId,
} from '../../apps/web/lib/qq-bot-material';
import { createQqBotReplayGuard } from '../../apps/web/lib/qq-bot-signature';
import {
  BUS_STOP_DETAIL_TEMPLATE_ID,
  BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID,
  BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID,
  BUS_STOP_OVERVIEW_TEMPLATE_ID,
  BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID,
  BUS_STOP_TERMINAL_TEMPLATE_ID,
  BUILDING_ADDRESS_TEMPLATE_ID,
  METRO_DIRECTION_NEW_TEMPLATE_ID,
  METRO_DIRECTION_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_NEW_TEMPLATE_ID,
  METRO_LINE_MAP_OLD_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID,
  METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID,
  METRO_PLATFORM_SIGN_TEMPLATE_ID,
  METRO_STATION_NAME_NEW_TEMPLATE_ID,
  METRO_STATION_NAME_OLD_TEMPLATE_ID,
  NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
  ROAD_NAME_DIRECTION_TEMPLATE_ID,
} from '../../apps/web/lib/material-template-ids';
import {
  renderMaterialTemplateToPng,
  renderMaterialTemplateToSvg,
} from '../../apps/web/lib/material-renderer';
import {
  buildMetroWayfindingTemplateExamples,
  resolveMetroWayfindingExampleStyle,
  type MetroWayfindingExampleStation,
} from '../../apps/web/lib/metro-wayfinding-examples';
import {
  METRO_WAYFINDING_TEMPLATE_ID,
  serializeMetroWayfindingLayout,
  type MetroWayfindingLayout,
} from '../../apps/web/lib/metro-wayfinding';

type CoverageStatus = 'PASS' | 'SKIP' | 'FIXTURE' | 'FAIL';

interface CoverageRow {
  templateId: QqBotMaterialTemplateId;
  kind: QqBotMaterialResolvedKind;
  status: CoverageStatus;
  via: 'server' | 'sample' | 'fixture' | '-';
  detail: string;
}

const maximumPngBytes = 300 * 1024;
const maximumLongSidePx = 1280;
const coverageRows: CoverageRow[] = [];
const failures: string[] = [];
const renderTimings: Array<{ templateId: string; via: string; ms: number }> = [];
const scriptStartedAt = Date.now();

const environmentUnavailableCodes = new Set([
  'no_candidate',
  'source_unavailable',
  'sample_unavailable',
]);

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message || error.name;
  }
  return String(error);
}

function isEnvironmentUnavailable(error: unknown): boolean {
  return error instanceof QqBotMaterialError && environmentUnavailableCodes.has(error.code);
}

// ---------------------------------------------------------------------------
// 字段示例：只在真实数据不可用时验证模板本体可渲染，不代表真实业务数据。
// ---------------------------------------------------------------------------

function createBusStopOverviewFixture(): Record<string, string> {
  const values: Record<string, string> = {
    stationName: '临东火车站',
    stationNamePinyin: 'LINDONGHUOCHEZHAN',
  };
  for (let slot = 1; slot <= 6; slot += 1) {
    values[`route${slot}Number`] = String(slot);
    values[`route${slot}TemporaryStop`] = 'no';
  }
  return values;
}

function createBusStopDetailFixture(): Record<string, string> {
  return {
    routeNumber: '1',
    nextStation: '人民广场',
    routeStationState: 'next_station',
    travelDirection: 'last',
    routeOrigin: '临东火车站',
    routeTerminal: '临东机场',
    routeFirstLast: '06:00-22:30',
    operator: '临东公交',
    routeStations: '临东火车站\n人民广场\n临东机场',
    currentStationIndex: '1',
  };
}

function createMetroLineMapFixture(): Record<string, string> {
  return {
    accentColor: '#F29DB4',
    routeStations: '甲站\n乙站\n丙站',
    currentStationIndex: '1',
    travelDirection: 'last',
    doorDirection: 'left',
    transferLines: '',
  };
}

function createMetroVerticalLineMapFixture(): Record<string, string> {
  return {
    accentColor: '#F29DB4',
    lineLabel: '2',
    routeStations: '甲站\n乙站\n丙站',
    currentStationIndex: '1',
    trackPosition: 'left',
    travelDirection: 'last',
    travelDirectionSecondary: 'first',
    transferLines: '',
  };
}

function createMetroStationNameFixture(): Record<string, string> {
  return {
    accentColor: '#57D33E',
    stationName: '人民广场',
    stationNamePinyin: 'RENMINGUANGCHANG',
  };
}

function createMetroDirectionFixture(): Record<string, string> {
  return {
    accentColor: '#57D33E',
    nextStationName: '人民广场',
    nextStationPinyin: 'RENMINGUANGCHANG',
    terminalName: '临东机场',
    terminalNamePinyin: 'LINDONGJICHANG',
    lineLabel: '2',
    lineEnglishLabel: 'Line 2',
    travelDirection: 'last',
    doorDirection: 'left',
  };
}

/** 导视牌字段示例：一个最小的单行版式（背景 + 一行文字）。 */
function createWayfindingFixture(): Record<string, string> {
  const layout: MetroWayfindingLayout = {
    backgroundColor: '#262626',
    foregroundColor: '#FFFFFF',
    mode: 'single',
    dividerBetweenRows: false,
    rows: [
      [
        {
          id: 'fixture-text',
          type: 'text',
          align: 'left',
          writingMode: 'horizontal',
          rows: [
            {
              id: 'fixture-main',
              kind: 'main',
              segments: [{ kind: 'text', value: '人民广场' }],
            },
            {
              id: 'fixture-secondary',
              kind: 'secondary',
              value: 'RENMINGUANGCHANG',
              bold: false,
            },
          ],
        },
      ],
    ],
  };
  return { layout: serializeMetroWayfindingLayout(layout) };
}

const fixtureValuesByTemplateId: Record<QqBotMaterialTemplateId, Record<string, string>> = {
  [ROAD_NAME_DIRECTION_TEMPLATE_ID]: {
    signColor: '#004796',
    roadName: '临东大道',
    roadNamePinyin: 'LINDONG DADAO',
    directionMode: 'west_east',
    arrowMode: 'dual_arrow',
  },
  [BUILDING_ADDRESS_TEMPLATE_ID]: {
    roadName: '人民路',
    roadNamePinyin: 'RENMIN LU',
    postalCode: '120000',
    buildingNumber: '66',
    buildingSuffix: '',
  },
  [NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID]: {
    roadName: '人民路',
    buildingNumber: '66',
    buildingSuffix: '',
  },
  [BUS_STOP_TERMINAL_TEMPLATE_ID]: {
    stationName: '临东火车站',
    stationNamePinyin: 'LINDONGHUOCHEZHAN',
    routeNumber: '1',
    routeTemporaryStop: 'no',
    terminalRole: '始发站',
  },
  [BUS_STOP_TERMINAL_REALISTIC_TEMPLATE_ID]: {
    stationName: '临东火车站',
    stationNamePinyin: 'LINDONGHUOCHEZHAN',
    routeNumber: '1',
    routeTemporaryStop: 'no',
    terminalRole: '终点站',
  },
  [BUS_STOP_OVERVIEW_TEMPLATE_ID]: createBusStopOverviewFixture(),
  [BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID]: createBusStopOverviewFixture(),
  [BUS_STOP_DETAIL_TEMPLATE_ID]: createBusStopDetailFixture(),
  [BUS_STOP_HORIZONTAL_DETAIL_TEMPLATE_ID]: {
    ...createBusStopDetailFixture(),
    accentColor: '#26CABA',
    routeSuffix: '路',
    routeServiceTime: '06:00-22:30',
    footerText: '开往 临东机场',
    footerMode: 'destination',
    routeMapData: '',
  },
  [METRO_LINE_MAP_NEW_TEMPLATE_ID]: createMetroLineMapFixture(),
  [METRO_LINE_MAP_OLD_TEMPLATE_ID]: createMetroLineMapFixture(),
  [METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID]: createMetroVerticalLineMapFixture(),
  [METRO_LINE_MAP_VERTICAL_OLD_TEMPLATE_ID]: createMetroVerticalLineMapFixture(),
  [METRO_STATION_NAME_NEW_TEMPLATE_ID]: createMetroStationNameFixture(),
  [METRO_STATION_NAME_OLD_TEMPLATE_ID]: createMetroStationNameFixture(),
  [METRO_DIRECTION_NEW_TEMPLATE_ID]: createMetroDirectionFixture(),
  [METRO_DIRECTION_OLD_TEMPLATE_ID]: createMetroDirectionFixture(),
  [METRO_PLATFORM_SIGN_TEMPLATE_ID]: {
    accentColor: '#EC6941',
    stationName: '人民广场',
    stationNamePinyin: 'RENMINGUANGCHANG',
    nextStationName: '临东机场',
    nextStationPinyin: 'LINDONGJICHANG',
    travelDirection: 'last',
  },
  [METRO_WAYFINDING_TEMPLATE_ID]: createWayfindingFixture(),
};

function filterTemplateFixture(
  template: MaterialTemplateVersion,
  rawFixture: Record<string, string>,
): Record<string, string> {
  return Object.fromEntries(
    template.fields.map((field) => [field.key, rawFixture[field.key] ?? field.defaultValue ?? '']),
  );
}

// ---------------------------------------------------------------------------
// 断言
// ---------------------------------------------------------------------------

function assertPng(input: {
  png: Buffer;
  widthPx: number;
  heightPx: number;
  canvas: MaterialCanvasConfig;
  templateId: QqBotMaterialTemplateId;
  label: string;
}): void {
  const { label } = input;
  assert.ok(Buffer.isBuffer(input.png), `${label}：PNG 必须是 Buffer`);
  assert.ok(input.png.byteLength > 0, `${label}：PNG 不能为空`);
  assert.equal(
    input.png.subarray(0, 8).toString('hex'),
    '89504e470d0a1a0a',
    `${label}：PNG 文件头不正确`,
  );
  assert.ok(
    input.png.byteLength <= maximumPngBytes,
    `${label}：PNG 超过 300KB（实际 ${input.png.byteLength} 字节）`,
  );
  assert.equal(input.canvas.alignToTile, false, `${label}：聊天图必须关闭瓦片对齐`);
  assert.ok(input.canvas.pxPerMeter >= 16, `${label}：pxPerMeter 过低`);

  const longSideM = Math.max(input.canvas.widthM, input.canvas.heightM);
  const shortSideM = Math.min(input.canvas.widthM, input.canvas.heightM);
  const square = Math.abs(longSideM - shortSideM) / longSideM < 0.01;
  const expectedWidthPx = Math.max(1, Math.round(input.canvas.widthM * input.canvas.pxPerMeter));
  const rawExpectedHeightPx = Math.max(
    1,
    Math.round(input.canvas.heightM * input.canvas.pxPerMeter),
  );
  // 路牌：渲染后裁掉上半部空白（牌面在画布下半部），高度减半、比例变 4:1。
  const cropped = input.templateId === ROAD_NAME_DIRECTION_TEMPLATE_ID;
  const expectedHeightPx = cropped
    ? rawExpectedHeightPx - Math.floor(rawExpectedHeightPx / 2)
    : rawExpectedHeightPx;
  assert.equal(input.widthPx, expectedWidthPx, `${label}：宽度与画布不一致`);
  assert.equal(input.heightPx, expectedHeightPx, `${label}：高度与画布不一致`);
  const actualRatio = input.widthPx / input.heightPx;
  const expectedRatio = expectedWidthPx / expectedHeightPx;
  assert.ok(
    Math.abs(actualRatio - expectedRatio) / expectedRatio < 0.01,
    `${label}：比例与预期不一致（${actualRatio.toFixed(4)} vs ${expectedRatio.toFixed(4)}）`,
  );
  const longSidePx = Math.max(input.widthPx, input.heightPx);
  assert.ok(
    longSidePx <= maximumLongSidePx,
    `${label}：长边需要 ≤${maximumLongSidePx}（实际 ${longSidePx}）`,
  );
  if (square) {
    assert.equal(longSidePx, 640, `${label}：1:1 方牌长边应为 640（实际 ${longSidePx}）`);
  } else {
    assert.ok(longSidePx >= 1000, `${label}：非方牌长边应接近 1024（实际 ${longSidePx}）`);
  }
  if (cropped) {
    assert.ok(
      Math.abs(actualRatio - 4) < 0.02,
      `${label}：路牌裁切后应为 4:1（实际 ${actualRatio.toFixed(3)}）`,
    );
    assert.ok(longSidePx === input.widthPx, `${label}：路牌裁切后长边应为宽度`);
  }
}

/** 断言核心返回结构；`via` 表示这一行数据来自 server / sample / openmap / fixture。 */
function assertMaterialContract(input: {
  label: string;
  result: QqBotMaterialRenderResult;
  templateId: QqBotMaterialTemplateId;
  via: 'server' | 'sample' | 'openmap' | 'fixture';
}): void {
  const { label, result, templateId, via } = input;
  const kind = resolveQqBotMaterialKind(templateId);
  assert.equal(result.templateId, templateId, `${label}：templateId`);
  assert.equal(result.kind, kind, `${label}：kind`);
  assert.equal(result.slug, resolveQqBotMaterialSlug(templateId), `${label}：slug`);
  assert.match(result.seed, /^[0-9a-z]{6,64}$/u, `${label}：seed 归一化`);
  assert.equal(
    result.code,
    buildQqBotMaterialCode(templateId, result.seed),
    `${label}：编号应由前缀 + seed 前 4 位组成`,
  );
  assert.match(result.code, /^(?:LD|BL|BS|MS|ML|MW)-[0-9A-F]{4}$/u, `${label}：编号格式`);
  assert.ok(result.templateVersion >= 1, `${label}：模板版本`);
  assert.ok(result.templateTitle.length > 0, `${label}：模板标题`);
  assert.equal(result.card.kind, kind, `${label}：卡片 kind`);
  assert.ok(result.card.title.length > 0, `${label}：卡片标题`);
  assert.ok(result.card.eyebrow.includes('城市物料盲盒'), `${label}：卡片眉题`);
  assert.ok(result.card.headline.length > 0, `${label}：卡片主标题`);
  assert.ok(result.card.subline.length > 0, `${label}：卡片副标题`);
  assert.ok(result.card.meta.length >= 1 && result.card.meta.length <= 4, `${label}：卡片 meta`);
  assert.ok(result.card.meta[0].includes(result.code), `${label}：meta 首行应包含编号`);
  assert.equal(result.card.footer, QQ_BOT_MATERIAL_FOOTER, `${label}：卡片页脚`);
  assert.ok(result.input && typeof result.input === 'object', `${label}：应返回可复用的字段值`);
  assert.ok(Object.keys(result.input).length > 0, `${label}：字段值不能为空`);
  // 线路概览牌一个槽位只写一个编号：套用车站信息后不能再写入重复编号
  //（同一条线路的上下行记录、区间 / 支线等同号线路都只保留第一条）。
  if (
    templateId === BUS_STOP_OVERVIEW_TEMPLATE_ID ||
    templateId === BUS_STOP_OVERVIEW_REALISTIC_TEMPLATE_ID
  ) {
    const routeNumbers = [1, 2, 3, 4, 5, 6]
      .map((slot) => (result.input[`route${slot}Number`] ?? '').trim())
      .filter(Boolean);
    assert.deepEqual(
      [...new Set(routeNumbers)],
      routeNumbers,
      `${label}：线路概览的线路编号不能重复（自动套用需按显示编号去重）`,
    );
  }

  if (via === 'sample') {
    assert.equal(result.source.kind, 'sample', `${label}：示例线网来源`);
    assert.ok(result.source.name.length > 0, `${label}：示例线网名称`);
    assert.ok(result.source.licenseName.length > 0, `${label}：示例线网许可名称`);
    assert.ok(result.source.licenseUrl.length > 0, `${label}：示例线网许可链接`);
    assert.ok(
      result.card.meta[0].includes(result.source.licenseName),
      `${label}：示例线网卡片 meta 必须展示许可`,
    );
  } else if (via === 'openmap') {
    assert.equal(result.source.kind, 'openmap', `${label}：OpenMap 来源`);
    assert.match(
      result.source.name,
      /^CGo OpenMap · /u,
      `${label}：OpenMap 来源名称必须带实际城市`,
    );
    assert.equal(result.source.licenseName, 'AGPL-3.0 / ODbL', `${label}：OpenMap 许可名称`);
    assert.ok(result.source.licenseUrl.includes('CGo-OpenMap'), `${label}：OpenMap 许可链接`);
    assert.ok(
      result.card.meta[0].includes('CGo OpenMap') && result.card.meta[0].includes('centralgo.site'),
      `${label}：OpenMap 卡片 meta 必须展示城市来源与来源站`,
    );
  } else if (via === 'server') {
    assert.equal(result.source.kind, 'server', `${label}：服务器数据来源`);
    assert.equal(result.source.licenseName, '', `${label}：服务器来源不带许可`);
  }

  assertPng({
    png: result.png,
    widthPx: result.widthPx,
    heightPx: result.heightPx,
    canvas: result.canvas,
    templateId,
    label,
  });
}

/** 用字段示例走同一套「画布 → 渲染 → 后处理」路径，验证模板本体可渲染。 */
async function renderTemplateFixture(templateId: QqBotMaterialTemplateId): Promise<{
  png: Buffer;
  widthPx: number;
  heightPx: number;
  canvas: MaterialCanvasConfig;
}> {
  const template = resolveQqBotMaterialTemplate(templateId);
  const canvas = resolveQqBotMaterialCanvas(template);
  const values = filterTemplateFixture(template, fixtureValuesByTemplateId[templateId] ?? {});
  const rendered = await renderMaterialTemplateToPng({
    template,
    values,
    canvas,
    validation: { allowMissingServerDerivedValues: true },
  });
  const final = await postProcessQqBotMaterialPng({
    templateId,
    png: rendered.png,
    widthPx: rendered.widthPx,
    heightPx: rendered.heightPx,
  });
  return { ...final, canvas };
}

/** 示例线网是外部拉取：失败时清缓存重试（外部站点偶发超时不应算代码失败）。 */
async function renderSampleMaterial(input: {
  kind: QqBotMaterialKind;
  templateId?: QqBotMaterialTemplateId;
  seed: string;
}): Promise<QqBotMaterialRenderResult> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await renderQqBotMaterial({ ...input, dataSource: 'sample' });
    } catch (error) {
      lastError = error;
      if (
        attempt < 2 &&
        error instanceof QqBotMaterialError &&
        error.code === 'sample_unavailable'
      ) {
        clearQqBotMaterialSampleCache();
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

function recordCoverage(
  templateId: QqBotMaterialTemplateId,
  status: CoverageStatus,
  via: CoverageRow['via'],
  detail: string,
): void {
  coverageRows.push({
    templateId,
    kind: resolveQqBotMaterialKind(templateId),
    status,
    via,
    detail,
  });
}

function printCoverageMatrix(): void {
  console.log('\n=== 22 个系统模板覆盖矩阵 ===');
  const header = ['模板 ID', 'kind', '数据来源', '状态', '详情'];
  console.log(header.join(' | '));
  for (const row of coverageRows) {
    console.log([row.templateId, row.kind, row.via, row.status, row.detail].join(' | '));
  }
}

// ---------------------------------------------------------------------------
// 测试
// ---------------------------------------------------------------------------

test('22 个系统模板与固定映射完整（slug / 编号前缀 / 族）', () => {
  assert.equal(qqBotMaterialTemplateIds.length, 22, '模板 id 数量应为 22');
  const slugs = new Set<string>();
  const prefixes = new Set(['LD', 'BL', 'BS', 'MS', 'ML', 'MW']);
  const kindCounts = new Map<QqBotMaterialResolvedKind, number>();
  for (const templateId of qqBotMaterialTemplateIds) {
    const template = resolveQqBotMaterialTemplate(templateId);
    const kind = resolveQqBotMaterialKind(templateId);
    assert.ok(template.title.length > 0, `${templateId} 缺标题`);
    assert.ok(template.fields.length > 0, `${templateId} 缺字段`);
    const slug = resolveQqBotMaterialSlug(templateId);
    assert.ok(slug.length > 0, `${templateId} 缺 slug`);
    assert.ok(!slugs.has(slug), `${templateId} 的 slug 重复：${slug}`);
    slugs.add(slug);
    const prefix = buildQqBotMaterialCode(templateId, 'abcd1234').split('-')[0]!;
    assert.ok(prefixes.has(prefix), `${templateId} 的编号前缀不合法：${prefix}`);
    kindCounts.set(kind, (kindCounts.get(kind) ?? 0) + 1);
  }
  assert.equal(kindCounts.get('road_sign'), 1, '路牌模板数量');
  assert.equal(kindCounts.get('address_sign'), 2, '楼牌模板数量');
  assert.equal(kindCounts.get('bus_stop'), 6, '公交站牌模板数量');
  assert.equal(kindCounts.get('metro_line'), 12, '地铁模板数量');
  assert.equal(kindCounts.get('custom'), 1, '导视牌模板数量');
});

test('第一层模板入口覆盖 22 个内部模板且不重叠', () => {
  const entryTemplateIds = qqBotMaterialTemplateEntries.flatMap((entry) => entry.templateIds);
  assert.equal(qqBotMaterialTemplateEntries.length, 8);
  assert.equal(entryTemplateIds.length, 22);
  assert.equal(new Set(entryTemplateIds).size, 22);
  assert.deepEqual(new Set(entryTemplateIds), new Set(qqBotMaterialTemplateIds));
  const busEntry = qqBotMaterialTemplateEntries.find((entry) => entry.id === 'bus_stop');
  assert.equal(busEntry?.templateIds.length, 5);
  const metroEntry = qqBotMaterialTemplateEntries.find((entry) => entry.id === 'metro_line_map');
  assert.equal(metroEntry?.templateIds.length, 8);
});

test('/地铁 的模板集合包含导视牌（与机器人菜单一致）', () => {
  const metroTemplates = resolveQqBotMaterialTemplateIds('metro_line');
  assert.equal(metroTemplates.length, 13, '/地铁 应覆盖 12 个地铁模板 + 导视牌');
  assert.ok(metroTemplates.includes(METRO_WAYFINDING_TEMPLATE_ID), '/地铁 应能抽到导视牌');
  assert.deepEqual(
    resolveQqBotMaterialTemplateIds('custom'),
    [METRO_WAYFINDING_TEMPLATE_ID],
    '/导视牌 指令仍只抽导视牌模板',
  );
  assert.equal(resolveQqBotMaterialTemplateIds('random').length, 22);
});

test('CGo OpenMap 沈阳示例线网：旧版 / 过渡样式只覆盖 1、2 号线历史区段', () => {
  const lineKeys = resolveShenyangSampleLegacyStyleLineKeys([
    {
      lineKey: 'shenyang:SYM01',
      stations: [
        { name: '十三号街' },
        { name: '铁西广场' },
        { name: '青年大街' },
        { name: '黎明广场' },
        { name: '双马' },
      ],
    },
    {
      lineKey: 'shenyang:SYM02',
      stations: [
        { name: '桃仙机场' },
        { name: '全运路' },
        { name: '青年大街' },
        { name: '航空航天大学' },
        { name: '蒲田路' },
      ],
    },
    { lineKey: 'shenyang:SYM03', stations: [{ name: '十三号街' }] },
  ]);

  for (const name of ['十三号街', '铁西广场', '黎明广场']) {
    assert.deepEqual([...(lineKeys.get(name) ?? [])], ['shenyang:SYM01'], name);
  }
  for (const name of ['全运路', '航空航天大学']) {
    assert.deepEqual([...(lineKeys.get(name) ?? [])], ['shenyang:SYM02'], name);
  }
  assert.deepEqual(
    [...(lineKeys.get('青年大街') ?? [])].sort(),
    ['shenyang:SYM01', 'shenyang:SYM02'],
    '1、2 号线换乘站两条历史区段都允许',
  );
  for (const name of ['双马', '桃仙机场', '蒲田路']) {
    assert.equal(lineKeys.has(name), false, `${name} 不应允许旧版 / 过渡样式`);
  }

  // 旧 RMP 线路键（历史项目 / 离线静态资料）仍按同一站名解析，保证旧数据不丢样式。
  const legacyLineKeys = resolveShenyangSampleLegacyStyleLineKeys([
    {
      lineKey: 'shenyang:sy1',
      stations: [{ name: '十三号街' }, { name: '铁西广场' }, { name: '黎明广场' }],
    },
  ]);
  assert.deepEqual([...(legacyLineKeys.get('铁西广场') ?? [])], ['shenyang:sy1']);

  // 区段端点缺失时不猜测整条线，避免数据变更后误放开全部车站。
  const missingBoundary = resolveShenyangSampleLegacyStyleLineKeys([
    { lineKey: 'shenyang:SYM01', stations: [{ name: '十三号街' }] },
  ]);
  assert.equal(missingBoundary.size, 0);
});

test('seed 归一化、编号前缀与画布尺寸策略', () => {
  assert.equal(normalizeQqBotMaterialSeed('7F3A2B'), '7f3a2b');
  assert.match(normalizeQqBotMaterialSeed(), /^[0-9a-f]{6}$/u);
  assert.match(normalizeQqBotMaterialSeed('hello-material'), /^[0-9a-f]{32}$/u);
  assert.throws(
    () => normalizeQqBotMaterialSeed('bad seed'),
    (error: unknown) => error instanceof QqBotMaterialError && error.code === 'invalid_request',
  );
  assert.equal(buildQqBotMaterialCode(ROAD_NAME_DIRECTION_TEMPLATE_ID, '7f3a2b'), 'LD-7F3A');
  assert.equal(buildQqBotMaterialCode(BUILDING_ADDRESS_TEMPLATE_ID, '7f3a2b'), 'BL-7F3A');
  assert.equal(buildQqBotMaterialCode(BUS_STOP_OVERVIEW_TEMPLATE_ID, '7f3a2b'), 'BS-7F3A');
  assert.equal(buildQqBotMaterialCode(METRO_STATION_NAME_NEW_TEMPLATE_ID, '7f3a2b'), 'MS-7F3A');
  assert.equal(buildQqBotMaterialCode(METRO_LINE_MAP_NEW_TEMPLATE_ID, '7f3a2b'), 'ML-7F3A');
  assert.equal(buildQqBotMaterialCode(METRO_PLATFORM_SIGN_TEMPLATE_ID, '7f3a2b'), 'MS-7F3A');
  assert.equal(buildQqBotMaterialCode(METRO_WAYFINDING_TEMPLATE_ID, '7f3a2b'), 'MW-7F3A');

  for (const templateId of qqBotMaterialTemplateIds) {
    const template = resolveQqBotMaterialTemplate(templateId);
    const canvas = resolveQqBotMaterialCanvas(template);
    assert.equal(canvas.alignToTile, false, `${templateId} 聊天图必须 alignToTile=false`);
    const longSideM = Math.max(canvas.widthM, canvas.heightM);
    const shortSideM = Math.min(canvas.widthM, canvas.heightM);
    const square = Math.abs(longSideM - shortSideM) / longSideM < 0.01;
    const longSidePx = Math.max(
      Math.round(canvas.widthM * canvas.pxPerMeter),
      Math.round(canvas.heightM * canvas.pxPerMeter),
    );
    if (square) {
      assert.equal(longSidePx, 640, `${templateId} 方牌长边应为 640（实际 ${longSidePx}）`);
    } else {
      assert.ok(
        longSidePx <= 1280 && longSidePx >= 1000,
        `${templateId} 非方牌长边应在 1000-1280（实际 ${longSidePx}）`,
      );
    }
  }
  // 6:1 横版线路图 / 方向牌：pxPerMeter 约 170-213（1024 / 6 = 170）。
  for (const templateId of [METRO_LINE_MAP_NEW_TEMPLATE_ID, METRO_DIRECTION_OLD_TEMPLATE_ID]) {
    const canvas = resolveQqBotMaterialCanvas(resolveQqBotMaterialTemplate(templateId));
    assert.ok(
      canvas.pxPerMeter >= 170 && canvas.pxPerMeter <= 213,
      `${templateId} 6:1 画布 pxPerMeter=${canvas.pxPerMeter}`,
    );
  }
  // 1:2.5 竖版线路图：约 409 px/m。
  const verticalCanvas = resolveQqBotMaterialCanvas(
    resolveQqBotMaterialTemplate(METRO_LINE_MAP_VERTICAL_NEW_TEMPLATE_ID),
  );
  assert.ok(
    verticalCanvas.pxPerMeter >= 400 && verticalCanvas.pxPerMeter <= 420,
    `竖版线路图 pxPerMeter=${verticalCanvas.pxPerMeter}`,
  );
  // 2:1 路牌：512 px/m，渲染后再裁掉上半部。
  const roadCanvas = resolveQqBotMaterialCanvas(
    resolveQqBotMaterialTemplate(ROAD_NAME_DIRECTION_TEMPLATE_ID),
  );
  assert.equal(roadCanvas.pxPerMeter, 512);
});

test('seed 派生 xorshift：同 seed + kind 可复现', () => {
  const first = createQqBotMaterialRandom('abc123', 'road_sign');
  const second = createQqBotMaterialRandom('abc123', 'road_sign');
  const otherKind = createQqBotMaterialRandom('abc123', 'bus_stop');
  const firstValues = Array.from({ length: 10 }, () => first.nextUint32());
  const secondValues = Array.from({ length: 10 }, () => second.nextUint32());
  assert.deepEqual(firstValues, secondValues, '同 seed + kind 必须得到同一序列');
  const otherValues = Array.from({ length: 10 }, () => otherKind.nextUint32());
  assert.notDeepEqual(firstValues, otherValues, '不同 kind 的序列应不同');
  for (const value of firstValues) {
    assert.ok(value >= 0 && value <= 0xffff_ffff);
  }
  assert.equal(first.nextInt(1), 0);
  assert.throws(() => first.nextInt(0));
});

test('盲盒按对象 → 版式 → 样式等概率，候选数量不影响对象权重', () => {
  interface SampleCandidate {
    id: string;
    objectKey: string;
    layoutKey: string;
    styleKey: string;
  }
  const make = (
    objectKey: string,
    layoutKey: string,
    styleKey: string,
    id: string,
  ): SampleCandidate => ({ id, objectKey, layoutKey, styleKey });

  // 对象 A 有 60 个候选，对象 B 只有 1 个；先抽对象时两者应各约 50%。
  const skewed: SampleCandidate[] = [
    ...Array.from({ length: 60 }, (_, index) => make('road:a', 'road', 'default', `a${index}`)),
    make('road:b', 'road', 'default', 'b'),
  ];
  let objectACount = 0;
  for (let index = 0; index < 600; index += 1) {
    const ordered = orderQqBotMaterialCandidates(
      skewed,
      createQqBotMaterialRandom(`object${index}`, 'random'),
    );
    assert.equal(ordered.length, skewed.length, '排序不应丢失候选');
    assert.equal(new Set(ordered.map((candidate) => candidate.id)).size, skewed.length);
    if (ordered[0]!.objectKey === 'road:a') {
      objectACount += 1;
    }
  }
  assert.ok(
    objectACount >= 240 && objectACount <= 360,
    `两个对象的首次抽取应接近 1:1（实际 A=${objectACount}/600）`,
  );

  // 同一对象有 3 个版式（线路图 2 种样式、站名、方向），各版式应约 1/3。
  const layouts: SampleCandidate[] = [
    make('metro:x', 'line-map', 'new', 'map-new'),
    make('metro:x', 'line-map', 'classic', 'map-classic'),
    make('metro:x', 'station-name', 'new', 'name'),
    make('metro:x', 'direction', 'new', 'direction'),
  ];
  const layoutCounts = new Map<string, number>();
  for (let index = 0; index < 600; index += 1) {
    const ordered = orderQqBotMaterialCandidates(
      layouts,
      createQqBotMaterialRandom(`layout${index}`, 'metro_line'),
    );
    const firstLayout = ordered[0]!.layoutKey;
    layoutCounts.set(firstLayout, (layoutCounts.get(firstLayout) ?? 0) + 1);
  }
  for (const layoutKey of ['line-map', 'station-name', 'direction']) {
    const count = layoutCounts.get(layoutKey) ?? 0;
    assert.ok(
      count >= 140 && count <= 260,
      `版式 ${layoutKey} 首次抽取应接近 1/3（实际 ${count}/600）`,
    );
  }

  // 地铁站对象：导视牌先占 50%，导视牌内部再按新版 / 旧版各半。
  const stationMix: SampleCandidate[] = [
    make('metro:w', 'metro-line-map', 'new', 'map-new'),
    make('metro:w', 'metro-line-map', 'classic', 'map-old'),
    make('metro:w', 'metro-line-map-vertical', 'new', 'vertical'),
    make('metro:w', 'metro-terminus', 'new', 'terminus'),
    make('metro:w', 'metro-station-name', 'new', 'name'),
    make('metro:w', 'metro-direction', 'new', 'direction'),
    make('metro:w', 'metro-platform', 'single', 'platform'),
    make('metro:w', 'metro-wayfinding', 'wayfinding-modern', 'wayfinding-modern'),
    make('metro:w', 'metro-wayfinding', 'wayfinding-classic', 'wayfinding-classic'),
  ];
  let wayfindingFirst = 0;
  let classicFirst = 0;
  for (let index = 0; index < 800; index += 1) {
    const ordered = orderQqBotMaterialCandidates(
      stationMix,
      createQqBotMaterialRandom(`wayfinding${index}`, 'random'),
    );
    const first = ordered[0]!;
    if (first.layoutKey === 'metro-wayfinding') {
      wayfindingFirst += 1;
    }
    if (first.styleKey === 'wayfinding-classic') {
      classicFirst += 1;
    }
  }
  assert.ok(
    wayfindingFirst >= 340 && wayfindingFirst <= 460,
    `导视牌应先占约 50%（实际 ${wayfindingFirst}/800）`,
  );
  assert.ok(
    classicFirst >= 130 && classicFirst <= 270,
    `旧版导视牌应约占 25%（实际 ${classicFirst}/800）`,
  );
});

test('导视牌旧版样式：独立旧版工程与 classic 微调都可用', () => {
  const station: MetroWayfindingExampleStation = {
    name: '测试站',
    lines: [
      {
        id: 'line-1',
        name: '1号线',
        color: '#E4007F',
        terminalStations: [{ name: '甲站' }, { name: '乙站' }],
      },
    ],
  };
  const examples = buildMetroWayfindingTemplateExamples(station, 'line-1');
  assert.ok(examples.length > 0, '示例不应为空');

  const exterior = examples.find((example) => example.classicProject);
  assert.ok(exterior, '站外线路标识应带 1×6 旧版工程');
  const classicExterior = resolveMetroWayfindingExampleStyle(exterior, 'classic');
  assert.equal(classicExterior.project.canvas.widthM, 1);
  assert.equal(classicExterior.project.canvas.heightM, 6);
  const modernExterior = resolveMetroWayfindingExampleStyle(exterior, 'modern');
  assert.equal(modernExterior.project, exterior.project, '新版应原样返回');

  const arrowExample = examples.find((example) =>
    example.project.layout.rows.some((row) => row.some((element) => element.type === 'arrow')),
  );
  assert.ok(arrowExample, '应有带箭头的示例');
  const classicArrow = resolveMetroWayfindingExampleStyle(arrowExample, 'classic');
  assert.ok(
    classicArrow.project.layout.rows.some((row) =>
      row.some((element) => element.type === 'arrow' && element.style === 'classic'),
    ),
    '旧版微调应把箭头切换到 classic',
  );
});

test('物料卡主题色：线路色 → 物料色 → 项目强调色', () => {
  // 线路色（accentColor）优先级最高。
  assert.equal(
    resolveQqBotMaterialThemeColor({
      templateId: METRO_DIRECTION_OLD_TEMPLATE_ID,
      values: { accentColor: '#E4007F' },
    }),
    '#e4007f',
  );
  // 显式传入的线路色高于模板里的颜色字段。
  assert.equal(
    resolveQqBotMaterialThemeColor({
      templateId: METRO_DIRECTION_OLD_TEMPLATE_ID,
      values: { accentColor: '#E4007F' },
      lineColor: '#00AA00',
    }),
    '#00aa00',
  );
  // 路牌使用牌面自己的 signColor。
  assert.equal(
    resolveQqBotMaterialThemeColor({
      templateId: ROAD_NAME_DIRECTION_TEMPLATE_ID,
      values: { signColor: '#004796' },
    }),
    '#004796',
  );
  // 没有颜色字段的模板使用牌面固定底色。
  assert.equal(
    resolveQqBotMaterialThemeColor({
      templateId: NOSTALGIC_BUILDING_ADDRESS_TEMPLATE_ID,
      values: {},
    }),
    '#000099',
  );
  // 都没有时回退项目强调色。
  assert.equal(
    resolveQqBotMaterialThemeColor({
      templateId: METRO_DIRECTION_OLD_TEMPLATE_ID,
      values: {},
    }),
    '#168f78',
  );
});

test('HMAC 签名：格式、时间窗与篡改拒绝', () => {
  const secret = 'verify-secret';
  const body = JSON.stringify({ kind: 'random', templateId: 'x' });
  const nowSeconds = 1_900_000_000;
  const signature = createQqBotMaterialSignature({ secret, body, timestampSeconds: nowSeconds });
  assert.match(signature, /^\d+\.[0-9a-f]{16,64}\.[0-9a-f]{64}$/u);

  assert.equal(
    verifyQqBotMaterialSignature({ secret, signature, body, nowMs: nowSeconds * 1000 }).ok,
    true,
  );
  assert.deepEqual(
    verifyQqBotMaterialSignature({ secret, signature, body: `${body} `, nowMs: nowSeconds * 1000 }),
    { ok: false, reason: 'invalid' },
  );
  assert.deepEqual(
    verifyQqBotMaterialSignature({
      secret: `${secret}-x`,
      signature,
      body,
      nowMs: nowSeconds * 1000,
    }),
    { ok: false, reason: 'invalid' },
  );
  // 时间窗 ±60 秒：61 秒外拒绝，59 秒内接受。
  assert.deepEqual(
    verifyQqBotMaterialSignature({
      secret,
      signature,
      body,
      nowMs: (nowSeconds + 61) * 1000,
    }),
    { ok: false, reason: 'expired' },
  );
  assert.equal(
    verifyQqBotMaterialSignature({
      secret,
      signature,
      body,
      nowMs: (nowSeconds + 59) * 1000,
    }).ok,
    true,
  );
  for (const malformed of [
    '',
    'abc',
    '123.',
    '123.zz',
    '1.2.3',
    '1234.ABCDEF',
    `${nowSeconds}.deadbeef`,
  ]) {
    assert.deepEqual(
      verifyQqBotMaterialSignature({
        secret,
        signature: malformed,
        body,
        nowMs: nowSeconds * 1000,
      }),
      { ok: false, reason: 'malformed' },
      `签名 ${JSON.stringify(malformed)} 应判为 malformed`,
    );
  }
});

test('nonce 重放防护：同一签名在时间窗内只接受一次', () => {
  const secret = 'verify-secret';
  const body = JSON.stringify({ kind: 'random', templateId: 'x' });
  const nowSeconds = 1_900_000_000;
  const guard = createQqBotReplayGuard();
  const signature = createQqBotMaterialSignature({
    secret,
    body,
    timestampSeconds: nowSeconds,
    nonce: '0123456789abcdef0123456789abcdef',
  });
  const verify = () =>
    verifyQqBotMaterialSignature({
      secret,
      signature,
      body,
      nowMs: nowSeconds * 1000,
      replayGuard: guard,
    });

  assert.deepEqual(verify(), {
    ok: true,
    timestampSeconds: nowSeconds,
    nonce: '0123456789abcdef0123456789abcdef',
  });
  assert.deepEqual(verify(), { ok: false, reason: 'replayed' });

  // 不同 nonce 的请求不受影响。
  const fresh = createQqBotMaterialSignature({ secret, body, timestampSeconds: nowSeconds });
  assert.equal(
    verifyQqBotMaterialSignature({
      secret,
      signature: fresh,
      body,
      nowMs: nowSeconds * 1000,
      replayGuard: guard,
    }).ok,
    true,
  );

  // 时间窗过期后缓存条目被清理，同 nonce 重新可用（但此时签名本身也已过期）。
  assert.deepEqual(
    verifyQqBotMaterialSignature({
      secret,
      signature,
      body,
      nowMs: (nowSeconds + 120) * 1000,
      replayGuard: guard,
    }),
    { ok: false, reason: 'expired' },
  );
});

test('进程内限流：全局 60 次/分钟、并发 2', () => {
  resetQqBotMaterialRateLimit();
  const windowStart = 1_900_000_000_000;
  for (let index = 0; index < 60; index += 1) {
    assert.equal(consumeQqBotMaterialRateLimit(windowStart + index).allowed, true);
  }
  const rejected = consumeQqBotMaterialRateLimit(windowStart + 1000);
  assert.equal(rejected.allowed, false);
  assert.ok(rejected.retryAfterSeconds >= 1);
  assert.equal(consumeQqBotMaterialRateLimit(windowStart + 60_000).allowed, true);
  resetQqBotMaterialRateLimit();

  resetQqBotMaterialRenderSlots();
  const releaseFirst = tryAcquireQqBotMaterialRenderSlot();
  const releaseSecond = tryAcquireQqBotMaterialRenderSlot();
  assert.ok(releaseFirst && releaseSecond, '应能占用 2 个并发槽位');
  assert.equal(tryAcquireQqBotMaterialRenderSlot(), undefined, '第 3 个并发请求应被拒绝');
  releaseFirst?.();
  const releaseThird = tryAcquireQqBotMaterialRenderSlot();
  assert.ok(releaseThird, '释放一个槽位后应能再次占用');
  releaseSecond?.();
  releaseThird?.();
  resetQqBotMaterialRenderSlots();
});

test('错误码口径：invalid_request 与 source_scope_limited', async () => {
  const expectCode = async (
    run: () => Promise<unknown>,
    code: QqBotMaterialError['code'],
    status: number,
  ): Promise<void> => {
    await assert.rejects(run, (error: unknown) => {
      assert.ok(
        error instanceof QqBotMaterialError,
        `应抛 QqBotMaterialError，实际 ${String(error)}`,
      );
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      return true;
    });
  };

  await expectCode(
    () => renderQqBotMaterial({ kind: 'road_sign', dataSource: 'sample' }),
    'source_scope_limited',
    400,
  );
  await expectCode(
    () =>
      renderQqBotMaterial({
        kind: 'random',
        templateId: BUS_STOP_OVERVIEW_TEMPLATE_ID,
        dataSource: 'sample',
      }),
    'source_scope_limited',
    400,
  );
  await expectCode(
    () => renderQqBotMaterial({ kind: 'road_sign', templateId: 'system_material_not_exists' }),
    'invalid_request',
    400,
  );
  await expectCode(
    () => renderQqBotMaterial({ kind: 'road_sign', templateId: BUS_STOP_OVERVIEW_TEMPLATE_ID }),
    'invalid_request',
    400,
  );
  await expectCode(() => renderQqBotMaterial({ kind: 'not_a_kind' }), 'invalid_request', 400);
  await expectCode(
    () => renderQqBotMaterial({ kind: 'random', projectId: 'material_network_1' }),
    'invalid_request',
    400,
  );
  await expectCode(
    () => renderQqBotMaterial({ kind: 'random', seed: 'has space' }),
    'invalid_request',
    400,
  );

  // CGo OpenMap 官方城市数据：cities 必填 1..12 个合法 slug，模板范围与示例线网一致。
  await expectCode(
    () => renderQqBotMaterial({ kind: 'random', dataSource: 'openmap' }),
    'invalid_request',
    400,
  );
  await expectCode(
    () => renderQqBotMaterial({ kind: 'random', dataSource: 'openmap', cities: [] }),
    'invalid_request',
    400,
  );
  await expectCode(
    () => renderQqBotMaterial({ kind: 'random', dataSource: 'openmap', cities: ['不合法'] }),
    'invalid_request',
    400,
  );
  await expectCode(
    () =>
      renderQqBotMaterial({
        kind: 'random',
        dataSource: 'openmap',
        cities: Array.from({ length: 13 }, (_item, index) => `city${index}`),
      }),
    'invalid_request',
    400,
  );
  await expectCode(
    () =>
      renderQqBotMaterial({
        kind: 'road_sign',
        dataSource: 'openmap',
        cities: ['dalian'],
      }),
    'source_scope_limited',
    400,
  );
});

test('沈阳以外 OpenMap 数据源：只开放本地样式模板', async () => {
  // 1) scope 判定：城市列表不含沈阳 → 只剩本地样式模板；含沈阳 → 全部地铁模板（按城市分别收敛）。
  const scopeOf = (dataSource: string, cities?: string[]) =>
    resolveQqBotMaterialOpenMapScope({ dataSource, ...(cities ? { cities } : {}) })
      .restrictedToWayfinding;
  assert.equal(scopeOf('openmap', ['beijing']), true, '非沈阳单城');
  assert.equal(scopeOf('openmap', ['suzhou', 'nanjing']), true, '非沈阳多城');
  assert.equal(scopeOf('openmap', ['shenyang']), false, '仅沈阳不限制');
  assert.equal(
    scopeOf('openmap', ['shenyang', 'beijing']),
    false,
    '混选不再整单限制，按城市分别处理',
  );
  assert.equal(scopeOf('sample'), false, 'sample 不限制');
  assert.equal(scopeOf('server'), false, 'server 不限制');
  assert.equal(
    resolveQqBotMaterialOpenMapScope({ cities: [QQ_BOT_MATERIAL_SHENYANG_CITY_ID] })
      .restrictedToWayfinding,
    false,
    '不传 dataSource 时按 openmap 口径判断，仅沈阳不限制',
  );

  // 2) 模板范围：非沈阳 openmap + random / custom / metro_line 都只有导视牌；
  //    /地铁（metro_line）的最终 kind 映射为 custom，保证仍能出导视牌。
  for (const kind of ['random', 'custom', 'metro_line'] as const) {
    const scope = resolveQqBotMaterialRequestTemplateScope({
      kind,
      dataSource: 'openmap',
      cities: ['beijing'],
    });
    assert.deepEqual(scope.templateIds, [METRO_WAYFINDING_TEMPLATE_ID], `${kind} 只能抽导视牌`);
    assert.equal(scope.kind, kind === 'metro_line' ? 'custom' : kind, `${kind} 的最终 kind`);
  }
  // 显式指定导视牌模板仍允许；显式指定非导视牌模板、或路牌 / 楼牌 / 站牌等非地铁族 kind 一律拒绝。
  assert.deepEqual(
    resolveQqBotMaterialRequestTemplateScope({
      kind: 'custom',
      dataSource: 'openmap',
      cities: ['shenyang', 'beijing'],
      templateId: METRO_WAYFINDING_TEMPLATE_ID,
    }).templateIds,
    [METRO_WAYFINDING_TEMPLATE_ID],
  );
  // 混选含沈阳时，显式地铁线路图模板仍可用（沈阳部分负责出图）。
  assert.deepEqual(
    resolveQqBotMaterialRequestTemplateScope({
      kind: 'metro_line',
      dataSource: 'openmap',
      cities: ['shenyang', 'beijing'],
      templateId: METRO_LINE_MAP_NEW_TEMPLATE_ID,
    }).templateIds,
    [METRO_LINE_MAP_NEW_TEMPLATE_ID],
  );
  const expectWayfindingOnly = (
    input: Parameters<typeof resolveQqBotMaterialRequestTemplateScope>[0],
    label: string,
  ): void => {
    assert.throws(
      () => resolveQqBotMaterialRequestTemplateScope(input),
      (error: unknown) => {
        assert.ok(error instanceof QqBotMaterialError, `${label}：应抛 QqBotMaterialError`);
        assert.equal(error.code, 'source_scope_limited', label);
        assert.match(error.message, /只出导视牌/u, `${label}：提示文案应说明只出导视牌`);
        return true;
      },
      label,
    );
  };
  // 混选含沈阳时仍支持地铁线路图 / 导视牌，非地铁族 kind 用通用口径提示。
  assert.throws(
    () =>
      resolveQqBotMaterialRequestTemplateScope({
        kind: 'random',
        dataSource: 'openmap',
        cities: ['shenyang', 'beijing'],
        templateId: BUS_STOP_OVERVIEW_TEMPLATE_ID,
      }),
    (error: unknown) => {
      assert.ok(error instanceof QqBotMaterialError);
      assert.equal(error.code, 'source_scope_limited');
      assert.match(error.message, /只支持地铁线路图与地铁导视牌/u);
      return true;
    },
    '混合城市的显式站牌模板',
  );
  expectWayfindingOnly({ kind: 'road_sign', dataSource: 'openmap', cities: ['beijing'] }, '路牌');
  expectWayfindingOnly(
    {
      kind: 'random',
      dataSource: 'openmap',
      cities: ['beijing'],
      templateId: METRO_LINE_MAP_NEW_TEMPLATE_ID,
    },
    '显式线路图模板',
  );

  // 3) sample / 仅沈阳 openmap / server 行为不变：仍包含地铁线路图与导视牌两类。
  const sampleScope = resolveQqBotMaterialRequestTemplateScope({
    kind: 'random',
    dataSource: 'sample',
  });
  assert.ok(sampleScope.templateIds.includes(METRO_WAYFINDING_TEMPLATE_ID), 'sample 仍含导视牌');
  assert.ok(
    sampleScope.templateIds.includes(METRO_LINE_MAP_NEW_TEMPLATE_ID),
    'sample 仍含地铁线路图',
  );
  const shenyangScope = resolveQqBotMaterialRequestTemplateScope({
    kind: 'random',
    dataSource: 'openmap',
    cities: [QQ_BOT_MATERIAL_SHENYANG_CITY_ID],
  });
  assert.ok(shenyangScope.templateIds.includes(METRO_WAYFINDING_TEMPLATE_ID), '仅沈阳仍含导视牌');
  assert.ok(
    shenyangScope.templateIds.includes(METRO_LINE_MAP_NEW_TEMPLATE_ID),
    '仅沈阳仍含地铁线路图',
  );
  // 混选含沈阳：随机池保留全部地铁模板（非沈阳城市由候选池按城市收敛到本地样式）。
  const mixedScope = resolveQqBotMaterialRequestTemplateScope({
    kind: 'random',
    dataSource: 'openmap',
    cities: ['shenyang', 'beijing'],
  });
  assert.ok(mixedScope.templateIds.includes(METRO_LINE_MAP_NEW_TEMPLATE_ID), '混选仍含线路图');
  assert.ok(mixedScope.templateIds.includes(METRO_WAYFINDING_TEMPLATE_ID), '混选仍含导视牌');
  const serverScope = resolveQqBotMaterialRequestTemplateScope({
    kind: 'random',
    dataSource: 'server',
  });
  assert.deepEqual(serverScope.templateIds, resolveQqBotMaterialTemplateIds('random'));
  assert.ok(serverScope.templateIds.includes(ROAD_NAME_DIRECTION_TEMPLATE_ID), 'server 仍含路牌');

  // 4) 在线数据（可选）：非沈阳 openmap 的预览候选池只能有导视牌；不可用时按环境 SKIP。
  let preview: Awaited<ReturnType<typeof previewQqBotMaterialSampling>>;
  try {
    preview = await previewQqBotMaterialSampling({
      kind: 'random',
      dataSource: 'openmap',
      cities: ['dalian'],
      rounds: 20,
      seedPrefix: 'wfonly',
    });
  } catch (error) {
    if (error instanceof QqBotMaterialError && error.code === 'openmap_unavailable') {
      console.log('SKIP 沈阳以外 OpenMap 数据不可用，跳过候选池在线校验（环境问题，不算代码失败）');
      return;
    }
    throw error;
  }
  assert.deepEqual(
    Object.keys(preview.pool.templateCandidateCounts),
    [METRO_WAYFINDING_TEMPLATE_ID],
    '候选池只能有导视牌模板',
  );
  assert.deepEqual(
    Object.keys(preview.templateCounts),
    [METRO_WAYFINDING_TEMPLATE_ID],
    '随机抽样只能抽到导视牌模板',
  );
  assert.ok(preview.samples.every((sample) => sample.kind === 'custom'));
  assert.ok(
    preview.samples.every((sample) => sample.objectKey.startsWith('metro:dalian:')),
    '候选仍带城市前缀',
  );
});

/** 逐个模板渲染：server → sample → 字段示例（fixture）降级。 */
test('22 个模板逐个渲染 + 随机抽样 3 次', async () => {
  for (const [index, templateId] of qqBotMaterialTemplateIds.entries()) {
    const kind = resolveQqBotMaterialKind(templateId);
    const seed = `verify${index.toString(16).padStart(2, '0')}`;
    const skipReasons: string[] = [];
    let rendered = false;
    for (const via of ['server', 'sample'] as const) {
      if (via === 'sample' && !['metro_line', 'custom'].includes(kind)) {
        continue;
      }
      const startedAt = Date.now();
      try {
        const result =
          via === 'sample'
            ? await renderSampleMaterial({ kind, templateId, seed })
            : await renderQqBotMaterial({ kind, templateId, seed, dataSource: 'server' });
        renderTimings.push({ templateId, via, ms: Date.now() - startedAt });
        try {
          assertMaterialContract({
            label: `${templateId}（${via}）`,
            result,
            templateId,
            via,
          });
          recordCoverage(
            templateId,
            'PASS',
            via,
            `${result.widthPx}×${result.heightPx}，${result.png.byteLength}B，${Date.now() - startedAt}ms`,
          );
        } catch (error) {
          failures.push(`${templateId}：契约断言失败：${describeError(error)}`);
          recordCoverage(templateId, 'FAIL', via, describeError(error));
        }
        rendered = true;
        break;
      } catch (error) {
        if (!isEnvironmentUnavailable(error)) {
          failures.push(`${templateId}：渲染抛出了预期外的错误：${describeError(error)}`);
          recordCoverage(templateId, 'FAIL', via, describeError(error));
          rendered = true;
          break;
        }
        skipReasons.push(`${via}:${(error as QqBotMaterialError).code}`);
      }
    }
    if (rendered) {
      continue;
    }
    // 数据不可用：用字段示例验证模板本体可渲染（矩阵里明确标 FIXTURE）。
    try {
      const fixture = await renderTemplateFixture(templateId);
      assertPng({
        png: fixture.png,
        widthPx: fixture.widthPx,
        heightPx: fixture.heightPx,
        canvas: fixture.canvas,
        templateId,
        label: `${templateId}（fixture）`,
      });
      recordCoverage(
        templateId,
        'FIXTURE',
        'fixture',
        `数据不可用（${skipReasons.join(' / ')}），字段示例 ${fixture.widthPx}×${fixture.heightPx}`,
      );
    } catch (error) {
      failures.push(`${templateId}：字段示例渲染失败：${describeError(error)}`);
      recordCoverage(templateId, 'FAIL', 'fixture', describeError(error));
    }
  }

  // 随机抽样 3 次：server 不可用则改 sample；两边都不可用只记 SKIP（环境问题）。
  const randomResults: QqBotMaterialRenderResult[] = [];
  for (const seed of ['randoma1', 'randomb2', 'randomc3']) {
    const startedAt = Date.now();
    let result: QqBotMaterialRenderResult | undefined;
    for (const via of ['server', 'sample'] as const) {
      try {
        result =
          via === 'sample'
            ? await renderSampleMaterial({ kind: 'random', seed })
            : await renderQqBotMaterial({ kind: 'random', seed, dataSource: 'server' });
        renderTimings.push({ templateId: `random:${seed}`, via, ms: Date.now() - startedAt });
        break;
      } catch (error) {
        if (!isEnvironmentUnavailable(error)) {
          failures.push(`随机 ${seed}：渲染抛出了预期外的错误：${describeError(error)}`);
          break;
        }
      }
    }
    if (!result) {
      console.log(`SKIP 随机抽样 ${seed}：服务器 / 示例线网数据都不可用（环境问题，不算代码失败）`);
      continue;
    }
    try {
      assertMaterialContract({
        label: `随机抽样 ${seed}`,
        result,
        templateId: result.templateId,
        via: result.source.kind === 'sample' ? 'sample' : 'server',
      });
      randomResults.push(result);
    } catch (error) {
      failures.push(`随机抽样 ${seed}：契约断言失败：${describeError(error)}`);
    }
  }
  if (randomResults.length > 0) {
    console.log(
      `随机抽样：${randomResults
        .map((result) => `${result.seed}→${result.code}（${result.templateId}）`)
        .join('、')}`,
    );
  }

  printCoverageMatrix();
  assert.deepEqual(failures, [], `存在 ${failures.length} 项失败：\n${failures.join('\n')}`);
  const missing = qqBotMaterialTemplateIds.filter(
    (templateId) => !coverageRows.some((row) => row.templateId === templateId),
  );
  assert.deepEqual(missing, [], '覆盖矩阵缺少模板');
});

test('示例线网分支：metro_line / custom 且带许可署名', async (t) => {
  const sampleTemplates = [
    METRO_LINE_MAP_OLD_TEMPLATE_ID,
    METRO_PLATFORM_SIGN_TEMPLATE_ID,
    METRO_WAYFINDING_TEMPLATE_ID,
  ] as const;
  let renderedAny = false;
  for (const templateId of sampleTemplates) {
    const kind = resolveQqBotMaterialKind(templateId);
    const startedAt = Date.now();
    try {
      const result = await renderSampleMaterial({
        kind,
        templateId,
        seed: `sample${kind}`,
      });
      renderTimings.push({ templateId, via: 'sample', ms: Date.now() - startedAt });
      assertMaterialContract({
        label: `示例线网 ${templateId}`,
        result,
        templateId,
        via: 'sample',
      });
      renderedAny = true;
    } catch (error) {
      if (isEnvironmentUnavailable(error)) {
        console.log(
          `SKIP 示例线网 ${templateId}：${(error as QqBotMaterialError).code} ${describeError(error)}（环境问题，不算代码失败）`,
        );
        continue;
      }
      assert.fail(`示例线网 ${templateId}：${describeError(error)}`);
    }
  }
  if (!renderedAny) {
    t.skip('示例线网不可用（CGo OpenMap 沈阳数据拉取失败），跳过 sample 分支校验');
  }
});

test('CGo OpenMap 官方城市数据：多城市候选池、城市来源与许可署名', async (t) => {
  const cities = ['dalian', 'shenyang'];
  let preview: Awaited<ReturnType<typeof previewQqBotMaterialSampling>>;
  try {
    preview = await previewQqBotMaterialSampling({
      dataSource: 'openmap',
      cities,
      rounds: 60,
      seedPrefix: 'openmap',
    });
  } catch (error) {
    if (error instanceof QqBotMaterialError && error.code === 'openmap_unavailable') {
      t.skip(
        'CGo OpenMap 官方城市数据不可用（centralgo.site / jsDelivr 拉取失败），跳过 openmap 校验',
      );
      return;
    }
    throw error;
  }
  assert.equal(preview.dataSource, 'openmap');
  assert.ok(preview.pool.candidateCount > 0, 'openmap 候选池不能为空');
  assert.equal(preview.pool.objectTypeCounts.metro, preview.pool.objectCount, '只应有地铁站对象');
  // 混选含沈阳：沈阳城市出全部地铁模板，大连（沈阳以外）只出本地样式导视牌。
  assert.ok(
    preview.pool.templateCandidateCounts[METRO_WAYFINDING_TEMPLATE_ID] > 0,
    '候选池应含导视牌',
  );
  assert.ok(
    preview.pool.templateCandidateCounts[METRO_LINE_MAP_NEW_TEMPLATE_ID] > 0,
    '候选池应含沈阳的线路图模板',
  );
  // 非沈阳城市的导视牌必须走「本地样式」候选（styleKey=wayfinding-local）。
  assert.ok(
    preview.pool.styleCandidateCounts['wayfinding-local'] > 0,
    '非沈阳城市应产生本地样式候选',
  );
  // 多城市候选 objectKey 必须保留城市前缀，且仍然以 metro: 开头（50% 导视牌逻辑依赖）。
  assert.ok(preview.samples.length > 0, '应至少抽到一轮样本');
  for (const sample of preview.samples) {
    assert.match(
      sample.objectKey,
      /^metro:(?:dalian|shenyang):/u,
      `objectKey 必须带城市前缀：${sample.objectKey}`,
    );
    if (sample.objectKey.startsWith('metro:dalian:')) {
      assert.equal(sample.kind, 'custom', `沈阳以外城市只能抽导视牌：${sample.kind}`);
    }
  }

  // 沈阳以外城市 + 显式非导视牌模板：normalize 阶段直接 400 source_scope_limited（不触发网络）。
  await assert.rejects(
    renderQqBotMaterial({
      kind: 'metro_line',
      templateId: METRO_LINE_MAP_NEW_TEMPLATE_ID,
      dataSource: 'openmap',
      cities: ['dalian'],
      seed: 'openmapsdalian01',
    }),
    (error: unknown) => {
      assert.ok(error instanceof QqBotMaterialError, '应抛 QqBotMaterialError');
      assert.equal(error.code, 'source_scope_limited');
      assert.match(error.message, /只出导视牌/u);
      return true;
    },
  );

  // 单城市实际出图（仅沈阳的线路图 / 沈阳以外的导视牌）：source 必须是抽中城市的 CGo OpenMap 描述。
  const renderCases = [
    {
      city: 'shenyang',
      templateId: METRO_PLATFORM_SIGN_TEMPLATE_ID,
      kind: 'metro_line' as const,
      seed: 'openmapshenyang01',
      expectedCity: '沈阳',
    },
    {
      city: 'dalian',
      templateId: METRO_WAYFINDING_TEMPLATE_ID,
      kind: 'custom' as const,
      seed: 'openmapsdalianwf',
      expectedCity: '大连',
    },
  ] as const;
  for (const item of renderCases) {
    const startedAt = Date.now();
    let result: QqBotMaterialRenderResult;
    try {
      result = await renderQqBotMaterial({
        kind: item.kind,
        templateId: item.templateId,
        dataSource: 'openmap',
        cities: [item.city],
        seed: item.seed,
      });
    } catch (error) {
      if (error instanceof QqBotMaterialError && error.code === 'openmap_unavailable') {
        t.skip('CGo OpenMap 官方城市数据不可用，跳过单城市出图校验');
        return;
      }
      throw error;
    }
    renderTimings.push({
      templateId: item.templateId,
      via: `openmap:${item.city}`,
      ms: Date.now() - startedAt,
    });
    assertMaterialContract({
      label: `OpenMap ${item.expectedCity} ${item.templateId}`,
      result,
      templateId: item.templateId,
      via: 'openmap',
    });
    assert.equal(
      result.source.name,
      `CGo OpenMap · ${item.expectedCity}`,
      `${item.city}：来源城市必须与抽中候选一致`,
    );
    if (item.city !== 'shenyang') {
      assert.match(
        result.card.subline ?? '',
        /本地样式/u,
        `${item.city}：非沈阳城市导视牌应标注本地样式`,
      );
    }
  }
});

test('同 seed 可复现：同一模板 + seed 的编号与像素一致', async (t) => {
  const templateId = METRO_PLATFORM_SIGN_TEMPLATE_ID;
  const seed = 'reproducible01';
  const renderTwice = async (
    dataSource: 'server' | 'sample',
  ): Promise<[QqBotMaterialRenderResult, QqBotMaterialRenderResult] | undefined> => {
    try {
      const render =
        dataSource === 'sample'
          ? () => renderSampleMaterial({ kind: 'metro_line', templateId, seed })
          : () =>
              renderQqBotMaterial({
                kind: 'metro_line',
                templateId,
                seed,
                dataSource: 'server',
              });
      const first = await render();
      const second = await render();
      return [first, second];
    } catch (error) {
      if (isEnvironmentUnavailable(error)) {
        return undefined;
      }
      throw error;
    }
  };
  const pair = (await renderTwice('server')) ?? (await renderTwice('sample'));
  if (!pair) {
    t.skip('服务器与示例线网数据都不可用，跳过可复现性校验');
    return;
  }
  const [first, second] = pair;
  assert.equal(first.templateId, second.templateId);
  assert.equal(first.seed, second.seed);
  assert.equal(first.code, second.code);
  assert.equal(first.widthPx, second.widthPx);
  assert.equal(first.heightPx, second.heightPx);
  assert.equal(
    createHash('sha256').update(first.png).digest('hex'),
    createHash('sha256').update(second.png).digest('hex'),
    '同一 seed 的牌面 PNG 应完全一致',
  );
});

/** 渲染接口（进程内直接调用 route handler）：验签、错误码与响应契约。 */
test('渲染接口：HMAC 验签、错误码与响应契约', async () => {
  interface RouteJson {
    ok?: boolean;
    error?: string;
    pngBase64?: string;
    card?: { meta?: string[]; footer?: string };
    source?: { kind?: string };
    template?: { id?: string; slug?: string };
    shareId?: unknown;
    shareUrl?: unknown;
  }
  const secret = 'verify-route-secret';
  const previousSecret = process.env.YCT_QQ_MATERIAL_SECRET;
  process.env.YCT_QQ_MATERIAL_SECRET = secret;
  try {
    const { POST } = await import('../../apps/web/app/api/qq-bot/materials/render/route');
    const call = async (
      body: string,
      signature?: string,
    ): Promise<{ status: number; json: RouteJson }> => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (signature !== undefined) {
        headers['x-yct-bot-signature'] = signature;
      }
      const requestUrl = 'http://localhost/api/qq-bot/materials/render';
      const request = new Request(requestUrl, {
        method: 'POST',
        headers,
        body,
      });
      // 路由已改为 NextRequest（分享 URL 需要 nextUrl.origin）；校验脚本没有 Next 运行时，
      // 这里补上 NextRequest 里用到的 nextUrl 字段，其余行为与普通 Request 一致。
      Object.defineProperty(request, 'nextUrl', { value: new URL(requestUrl) });
      const response = await POST(request as never);
      return { status: response.status, json: (await response.json()) as RouteJson };
    };
    const body = JSON.stringify({
      kind: 'metro_line',
      templateId: METRO_PLATFORM_SIGN_TEMPLATE_ID,
      seed: 'route01',
    });
    const signature = createQqBotMaterialSignature({ secret, body });

    // 1) 合法签名：成功响应；分享链路接入后应返回 shareId / shareUrl。
    const valid = await call(body, signature);
    if (valid.status === 200) {
      assert.equal(valid.json.ok, true);
      assert.equal(typeof valid.json.pngBase64, 'string');
      assert.ok(Buffer.from(valid.json.pngBase64!, 'base64').byteLength > 0, 'PNG base64 非空');
      assert.equal(valid.json.template?.id, METRO_PLATFORM_SIGN_TEMPLATE_ID);
      assert.equal(valid.json.source?.kind, 'server');
      assert.ok((valid.json.card?.meta?.length ?? 0) >= 1);
      assert.equal(valid.json.card?.footer, QQ_BOT_MATERIAL_FOOTER);
      assert.equal(typeof valid.json.shareId, 'string', '分享记录接入后应返回 shareId');
      assert.ok((valid.json.shareId as string).length > 0);
      assert.equal(typeof valid.json.shareUrl, 'string', '分享记录接入后应返回 shareUrl');
      assert.ok(
        (valid.json.shareUrl as string).includes(`/m/${valid.json.template?.slug ?? ''}/`),
        'shareUrl 应指向 /m/<slug>/<shareId>',
      );
    } else if (valid.status === 404 || valid.status === 503) {
      // 环境问题：只验证错误码口径，不把数据不可用算成失败。
      console.log(`SKIP 渲染接口成功分支：数据不可用（${valid.status} ${valid.json.error ?? ''}）`);
    } else {
      assert.fail(`渲染接口成功分支异常：${valid.status} ${JSON.stringify(valid.json)}`);
    }

    // 2) 签名错误 / 篡改 / 过期 → 403 invalid_signature。
    const wrongSecret = await call(
      body,
      createQqBotMaterialSignature({ secret: `${secret}-x`, body }),
    );
    assert.equal(wrongSecret.status, 403);
    assert.equal(wrongSecret.json.error, 'invalid_signature');
    const tampered = await call(`${body} `, signature);
    assert.equal(tampered.status, 403);
    const stale = await call(
      body,
      createQqBotMaterialSignature({
        secret,
        body,
        timestampSeconds: Math.floor(Date.now() / 1000) - 120,
      }),
    );
    assert.equal(stale.status, 403);
    const missing = await call(body);
    assert.equal(missing.status, 403);

    // 3) 合法签名 + 坏 JSON / 超大请求体 → 400 invalid_request。
    const badJsonBody = '{not json';
    const badJson = await call(
      badJsonBody,
      createQqBotMaterialSignature({ secret, body: badJsonBody }),
    );
    assert.equal(badJson.status, 400);
    assert.equal(badJson.json.error, 'invalid_request');
    const largeBody = JSON.stringify({ kind: 'random', padding: 'x'.repeat(9000) });
    const large = await call(largeBody, createQqBotMaterialSignature({ secret, body: largeBody }));
    assert.equal(large.status, 400);

    // 3.1) 路由必须把 cities / dataSource=openmap 透传给渲染核心：
    //      openmap 缺 cities → 400 invalid_request；非地铁族 → 400 source_scope_limited（不触发网络加载）。
    const openmapMissingBody = JSON.stringify({ kind: 'random', dataSource: 'openmap' });
    const openmapMissing = await call(
      openmapMissingBody,
      createQqBotMaterialSignature({ secret, body: openmapMissingBody }),
    );
    assert.equal(openmapMissing.status, 400);
    assert.equal(openmapMissing.json.error, 'invalid_request');
    const openmapScopeBody = JSON.stringify({
      kind: 'road_sign',
      dataSource: 'openmap',
      cities: ['dalian'],
    });
    const openmapScope = await call(
      openmapScopeBody,
      createQqBotMaterialSignature({ secret, body: openmapScopeBody }),
    );
    assert.equal(openmapScope.status, 400);
    assert.equal(openmapScope.json.error, 'source_scope_limited');

    // 4) 未配置 secret 时 fail-closed（403）。
    delete process.env.YCT_QQ_MATERIAL_SECRET;
    const noSecret = await call(body, signature);
    assert.equal(noSecret.status, 403);
    assert.equal(noSecret.json.error, 'invalid_signature');
  } finally {
    if (previousSecret === undefined) {
      delete process.env.YCT_QQ_MATERIAL_SECRET;
    } else {
      process.env.YCT_QQ_MATERIAL_SECRET = previousSecret;
    }
  }
});

test('旧版地铁方向牌的长站名不会画出画布右缘', () => {
  const template = resolveQqBotMaterialTemplate(METRO_DIRECTION_OLD_TEMPLATE_ID);
  const canvas = resolveQqBotMaterialCanvas(template);
  const values = filterTemplateFixture(template, {
    ...createMetroDirectionFixture(),
    nextStationName: '中科院金属研究所',
    nextStationPinyin: 'ZHONGKEYUANJINSHUYANJIUSUO',
    doorDirection: 'left',
  });
  const rendered = renderMaterialTemplateToSvg({
    template,
    values,
    canvas,
    validation: { allowMissingServerDerivedValues: true },
  });
  assert.equal(rendered.widthPx, 1020);

  const readText = (content: string): { x: number; fontSize: number; spacing: number } => {
    const tag = new RegExp(
      `<text\\b([^>]*)>${content.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}</text>`,
      'u',
    ).exec(rendered.svg)?.[1];
    assert.ok(tag, `SVG 里应包含 ${content}`);
    return {
      x: Number(/\bx="([^"]+)"/u.exec(tag)?.[1] ?? 0),
      fontSize: Number(/\bfont-size="([^"]+)"/u.exec(tag)?.[1] ?? 0),
      spacing: Number(/\bletter-spacing="([^"]+)"/u.exec(tag)?.[1] ?? 0),
    };
  };

  const station = readText('中科院金属研究所');
  const stationWidth =
    Array.from('中科院金属研究所').length * station.fontSize +
    (Array.from('中科院金属研究所').length - 1) * station.spacing;
  assert.ok(
    station.x + stationWidth <= rendered.widthPx - 1,
    `站名右缘 ${station.x + stationWidth} 超出画布 ${rendered.widthPx}`,
  );

  const pinyin = readText('ZHONGKEYUANJINSHUYANJIUSUO');
  const pinyinWidth = Array.from('ZHONGKEYUANJINSHUYANJIUSUO').length * pinyin.fontSize * 0.62;
  assert.ok(
    pinyin.x + pinyinWidth <= rendered.widthPx - 1,
    `拼音右缘 ${pinyin.x + pinyinWidth} 超出画布 ${rendered.widthPx}`,
  );
});

// OpenMap 城市本地样式：北京经典 / 大连 · 长春 · 哈尔滨 · 呼和浩特 · 上海各有专属样式 id。
assert.equal(resolveOpenMapCityLocalStyle('beijing'), 'beijing-classic');
assert.equal(resolveOpenMapCityLocalStyle('dalian'), 'dalian', '大连已有专属本地样式');
assert.equal(resolveOpenMapCityLocalStyle('changchun'), 'changchun', '长春已有专属本地样式');
assert.equal(resolveOpenMapCityLocalStyle('harbin'), 'harbin');
assert.equal(resolveOpenMapCityLocalStyle('hohhot'), 'hohhot');
assert.equal(resolveOpenMapCityLocalStyle('shanghai'), 'shanghai', '上海首轮本地样式已落地');
assert.equal(resolveOpenMapCityLocalStyle('hongkong'), 'hongkong', '香港首轮本地样式已落地');
assert.equal(resolveOpenMapCityLocalStyle('nanjing'), 'nanjing', '南京首轮本地样式已落地');
assert.equal(resolveOpenMapCityLocalStyle('fuzhou'), 'fuzhou', '福州样式已注册（模板库可预览）');
assert.equal(resolveOpenMapCityLocalStyle('shenyang'), null);
console.log(
  '✅ OpenMap 城市本地样式：北京经典 / 大连 · 长春 · 哈尔滨 · 呼和浩特 · 上海 · 香港 · 南京 · 福州各有专属 / 沈阳不还原',
);

// 2026-12-01 需求 2：机器人随机物料的 OpenMap 数据源只从「已有本地样式 / 已确认可复用」的城市抽取。
assert.equal(resolveOpenMapCityLocalStyle('suzhou'), null, '苏州尚无已实现本地样式');
assert.equal(resolveOpenMapCityLocalStyle('chengdu'), null, '成都尚无已实现本地样式');
assert.equal(isQqBotMaterialOpenMapCitySupported('beijing'), true);
assert.equal(isQqBotMaterialOpenMapCitySupported('dalian'), true);
assert.equal(isQqBotMaterialOpenMapCitySupported('shanghai'), true);
assert.equal(isQqBotMaterialOpenMapCitySupported('hongkong'), true);
assert.equal(isQqBotMaterialOpenMapCitySupported('nanjing'), true);
assert.equal(
  isQqBotMaterialOpenMapCitySupported('fuzhou'),
  true,
  '福州 2026-12-02 升级为「完善中」，机器人随机物料开始抽取',
);
assert.equal(isQqBotMaterialOpenMapCitySupported('shenyang'), true, '沈阳走示例线网口径');
assert.equal(isQqBotMaterialOpenMapCitySupported('suzhou'), false);
assert.equal(isQqBotMaterialOpenMapCitySupported(''), false);
assert.match(
  describeQqBotMaterialLocalStyleCities(),
  /北京.*大连.*长春.*哈尔滨.*呼和浩特.*上海.*香港.*南京.*福州/u,
);
console.log('✅ OpenMap 随机物料城市白名单：已登记本地样式的城市均可抽（苏州 / 成都仍不参与）');

test('OpenMap 随机物料：不支持的城市在装载数据前就给出可读错误', async () => {
  await assert.rejects(
    () =>
      previewQqBotMaterialSampling({
        kind: 'random',
        dataSource: 'openmap',
        cities: ['suzhou'],
        rounds: 1,
      }),
    (error: unknown) => {
      assert.ok(error instanceof QqBotMaterialError, '必须抛出 QqBotMaterialError');
      assert.equal(error.code, 'openmap_city_unsupported');
      assert.equal(error.status, 400);
      assert.match(error.message, /suzhou/u, '错误提示要包含用户选的城市');
      assert.match(error.message, /北京/u, '错误提示要列出可抽取城市');
      return true;
    },
  );
});

test('需求3：站台设施牌 50% 反转只作用于 flipEligible 示例', () => {
  const facilityStation: MetroWayfindingExampleStation = {
    name: '青年大街',
    lines: [
      {
        id: 'L1',
        name: '1号线',
        secondaryName: 'Line 1',
        color: '#009B4C',
        terminalStations: [{ name: '十三号街' }, { name: '双马' }],
      },
    ],
    exits: [{ code: 'A', description: '青年大街 路东' }],
    facilities: [
      { type: 'escalator_up', locations: ['站台层 开往双马方向车头位置'] },
      { type: 'toilet', locations: ['站台层 开往双马方向车头位置'] },
    ],
  };
  const examples = buildMetroWayfindingTemplateExamples(facilityStation, 'L1');
  const facilitySign = examples.find((example) => example.flipEligible);
  assert.ok(facilitySign, '站台设施牌必须带 flipEligible');
  assert.equal(
    applyQqBotMaterialWayfindingFlip(facilitySign, false),
    facilitySign,
    '未掷中 50% 时不能改牌',
  );
  const flipped = applyQqBotMaterialWayfindingFlip(facilitySign, true);
  const flippedRow = flipped.project.layout.rows[0] ?? [];
  assert.ok(
    flippedRow.some((element) => element.type === 'arrow' && element.iconId === 'east'),
    '反转后向西箭头必须变成向东',
  );
  const normalSign = examples.find(
    (example) => !example.flipEligible && example.source.category === 'exit',
  );
  if (normalSign) {
    assert.equal(
      applyQqBotMaterialWayfindingFlip(normalSign, true),
      normalSign,
      '普通模板不参与反转',
    );
  }
});

process.on('exit', () => {
  const elapsedMs = Date.now() - scriptStartedAt;
  const countByStatus = (status: CoverageStatus): number =>
    coverageRows.filter((row) => row.status === status).length;
  const timings = renderTimings.map((timing) => timing.ms);
  const averageMs = timings.length
    ? Math.round(timings.reduce((sum, value) => sum + value, 0) / timings.length)
    : 0;
  const maximumMs = timings.length ? Math.max(...timings) : 0;
  console.log(
    `\n=== 汇总 === 覆盖 ${coverageRows.length}/22 个模板：PASS ${countByStatus('PASS')}、` +
      `FIXTURE ${countByStatus('FIXTURE')}、FAIL ${countByStatus('FAIL')}；` +
      `渲染 ${renderTimings.length} 次（平均 ${averageMs}ms，最慢 ${maximumMs}ms），` +
      `脚本耗时 ${(elapsedMs / 1000).toFixed(1)}s。`,
  );
});
