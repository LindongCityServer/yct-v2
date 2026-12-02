'use client';

import type { ChangeEvent, ComponentProps } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  MaterialTransitNetworkOperators,
  MaterialTransitNetworkProject,
  MaterialTransitNetworkSnapshot,
  MaterialTransitNetworkSupplement,
  MaterialTransitStationProfile,
} from '@yct/contracts';
import { appPath } from '../lib/app-paths';
import {
  inferRestoredTransitProjectOrigin,
  inferRestoredTransitSourceCity,
} from '../lib/client-material-offline-drafts';
import { publishLoginRequiredForResponse } from '../lib/client-auth-events';
import {
  publishTransitNetworkImportFailed,
  publishTransitNetworkImportSucceeded,
  publishTransitNetworkOperatorsChanged,
  publishTransitNetworkProfilesChanged,
  publishTransitNetworkProjectSnapshotChanged,
  publishTransitNetworkSourceChanged,
  subscribeTransitNetworkLineNameEditorRequested,
  type TransitNetworkProjectOrigin,
  type TransitNetworkSourceKind,
} from '../lib/client-transit-network-events';
import {
  listMaterialTransitNetworkPalette,
  listMaterialTransitNetworkLines,
  listMaterialTransitNetworkLineStations,
  listMaterialTransitNetworkNearbyStationNames,
  parseRmpTransitNetworkProject,
  RMP_TRANSIT_NETWORK_MAX_FILE_SIZE,
  resolveMaterialTransitNetworkLineNames,
} from '../lib/rmp-transit-network';
import {
  filterMaterialTransitNetworkSnapshotByLineKeys,
  resolveDefaultMaterialTransitLineKeys,
  resolveMaterialTransitLineMode,
  type MaterialTransitLineMode,
} from '../lib/material-transit-line-mode';
import {
  OPENMAP_TRANSIT_NETWORK_MAX_FILE_SIZE,
  parseOpenMapProjectSource,
  sniffTransitNetworkProjectFormat,
} from '../lib/openmap-transit-network';
import { deriveMetroWayfindingLineIdentity } from '../lib/metro-wayfinding-line-source';
import {
  METRO_WAYFINDING_SHENYANG_CITY_ID,
  METRO_WAYFINDING_SHENYANG_CITY_NAME,
} from '../lib/metro-wayfinding-city-style';
import {
  hasUnopenedTransitNetworkTopology,
  summarizeUnopenedTransitNetworkTopology,
} from '../lib/material-transit-network-view';
import { buildShenyangSamplePanelProfiles } from '../lib/shenyang-sample-station-exits';
import { useI18n } from '../lib/client-i18n';
import { EditorDialogPortal } from './editor/editor-dialog-portal';
import { SegmentedControl } from './segmented-control';
import { TransitNetworkOperatorPanel } from './transit-network-operator-panel';
import { TransitNetworkProfilePanel } from './transit-network-profile-panel';
import { Modal } from './ui/modal';
import { Button, IconButton } from './ui/button';
import { CheckboxRow } from './ui/checkbox-row';

type Translate = ReturnType<typeof useI18n>['t'];

/**
 * CGo OpenMap 官方源展示信息（与服务端 openmap-city-source.ts 的常量一致）。
 * 客户端只用于弹窗中的来源/许可链接，不直接拉官方站（服务端有缓存与镜像回落）。
 */
const OPENMAP_OFFICIAL_SITE_URL = 'https://centralgo.site/dev/openmap/';
const OPENMAP_LICENSE_NAME = 'AGPL-3.0 / ODbL';
const OPENMAP_LICENSE_URL = 'https://github.com/CGo-Project/CGo-OpenMap/blob/main/LICENSE';

/**
 * 名称编辑弹窗必须投送到 body：数据来源弹窗（advanced 材质）带 backdrop-filter，
 * 会成为 fixed 后代的包含块，嵌套 modal 会被困在面板里。
 */
function PortaledModal(props: ComponentProps<typeof Modal>) {
  return (
    <EditorDialogPortal>
      <Modal {...props} backdropClassName="transit-network-editor-backdrop" />
    </EditorDialogPortal>
  );
}

interface TransitNetworkLineNameDraft {
  name: string;
  secondaryName: string;
}

interface TransitNetworkStationNameDraft {
  name: string;
  secondaryName: string;
}

interface TransitNetworkSampleResponse {
  fileName: string;
  name: string;
  sourceUrl: string;
  licenseName: string;
  licenseUrl: string;
  snapshot: MaterialTransitNetworkSnapshot;
  /** 示例线网随快照下发的运营单位资料（沈阳地铁）。 */
  operators?: MaterialTransitNetworkOperators;
  /**
   * 示例线网随快照下发的站内资料：OpenMap 沈阳的出入口 + 无障碍电梯等，按 `nodeId` 键。
   * 旧版 RMP 示例没有这项数据（由静态兼容资料兜底）。
   */
  supplement?: MaterialTransitNetworkSupplement;
}

/** OpenMap 数据源类型：本地管理员联调时服务端会返回 `local-admin`（字段可选，缺省按官方源处理）。 */
type OpenMapSourceKind = 'official' | 'local-admin';

/** `GET /api/materials/openmap-cities` 的城市目录条目。 */
interface OpenMapCityListItem {
  id: string;
  name: string;
  status?: string;
  stationCount?: number;
  themeColor?: string;
  officialMapUrl?: string;
  available: boolean;
  /** 机器人随机物料白名单（已有本地样式且允许机器人抽取）。 */
  localStyleSupported?: boolean;
  localStyleId?: string | null;
  /** 样式准备程度（2026-12-01 用户要求：chip 要能反映）。 */
  localStyleReadiness?: 'baseline' | 'implemented' | 'pending-evidence' | 'fallback';
}

/** 「加载城市」第二步：按线路勾选后过滤快照。 */
interface OpenMapLineChoice {
  lineKey: string;
  label: string;
  secondaryLabel?: string;
  color: string;
  mode: MaterialTransitLineMode;
  stationCount: number;
}

/** `GET /api/materials/openmap-cities/[cityId]` 的只读城市线网。 */
interface OpenMapCityBundleResponse {
  city: { id: string; name: string; status?: string };
  snapshot: MaterialTransitNetworkSnapshot;
  operators?: MaterialTransitNetworkOperators;
  /** 站内资料：OpenMap 城市出入口 + 无障碍电梯推导，按 `nodeId` 键。 */
  supplement?: MaterialTransitNetworkSupplement;
  /** 数据源类型：本地管理员联调时是 `local-admin`；字段可选，缺省按 official 处理。 */
  sourceKind?: OpenMapSourceKind;
  lineCompanies: Array<{ lineKey: string; company?: string }>;
  skippedStationCount: number;
  licenseName: string;
  licenseUrl: string;
  sourceUrl: string;
  fetchedAt: string;
}

async function fetchDefaultTransitNetworkSample(
  t: Translate,
): Promise<TransitNetworkSampleResponse> {
  const response = await fetch(appPath('/api/materials/transit-network-projects/sample'), {
    cache: 'no-store',
  });
  const data =
    (await readJsonResponse<
      Partial<TransitNetworkSampleResponse> & {
        message?: string;
      }
    >(response)) ?? {};
  if (
    !response.ok ||
    !data.fileName ||
    !data.name ||
    !data.sourceUrl ||
    !data.licenseName ||
    !data.licenseUrl ||
    !data.snapshot
  ) {
    throw new Error(data.message ?? t('transitNetworkSource.error.sampleLoadFailed'));
  }
  return data as TransitNetworkSampleResponse;
}

/**
 * 旧版 RMP 沈阳项目的兼容兜底：示例线网已切到 OpenMap 沈阳（nodeId 是 OpenMap 车站 id），
 * 不再命中这张静态表；只有当项目/草稿的节点 ID 仍是 RMP 时代 ID（历史项目另存/导入）时，
 * 才用静态沈阳出口资料补齐项目自身没有资料的节点。新路径一律走 supplement.stations。
 * 只补项目里没有资料的节点，已有项目资料优先。
 */
function mergeLegacyShenyangSampleProfiles(
  snapshot: MaterialTransitNetworkSnapshot,
  profiles: MaterialTransitStationProfile[],
): MaterialTransitStationProfile[] {
  const sampleById = new Map(
    buildShenyangSamplePanelProfiles().map((profile) => [profile.nodeId, profile] as const),
  );
  const stationIds = snapshot.nodes
    .filter((node) => node.kind === 'station')
    .map((node) => node.id);
  if (!stationIds.some((id) => sampleById.has(id))) return profiles;
  const byId = new Map(profiles.map((profile) => [profile.nodeId, profile] as const));
  return stationIds.flatMap((id) => {
    const profile = byId.get(id) ?? sampleById.get(id);
    return profile ? [profile] : [];
  });
}

/**
 * 示例线网 / 官方城市的站内资料统一从服务端 `supplement.stations` 取：
 * 示例线网现在是 OpenMap 沈阳，出入口、无障碍电梯、线网分组都随 supplement 动态下发。
 */
function resolveSupplementStationProfiles(
  supplement: MaterialTransitNetworkSupplement | undefined,
): MaterialTransitStationProfile[] {
  return supplement?.stations ?? [];
}

/** 示例线网的运营单位：优先响应顶层的 `operators`，兼容只写在 supplement 里的版本。 */
function resolveSampleOperators(
  sample: Pick<TransitNetworkSampleResponse, 'operators' | 'supplement'>,
): MaterialTransitNetworkOperators | undefined {
  return sample.operators ?? sample.supplement?.operators;
}

/**
 * 安全读取 JSON：401/重定向可能返回 HTML，直接 `json()` 会抛
 * `Unexpected token '<'`。非 JSON 响应统一当作空对象处理。
 */
async function readJsonResponse<T>(response: Response): Promise<T | undefined> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.toLowerCase().includes('application/json')) {
    return undefined;
  }
  try {
    return (await response.json()) as T;
  } catch {
    return undefined;
  }
}

/**
 * 旧草稿只推断出城市 id（线路键前缀）时，从官方城市目录补一次中文名；
 * 失败就返回 undefined，由调用方回退为用 id 显示，不阻断草稿恢复。
 */
async function resolveOpenMapCityDisplayName(
  cityId: string,
): Promise<{ id: string; name: string } | undefined> {
  try {
    const response = await fetch(appPath('/api/materials/openmap-cities'), { cache: 'no-store' });
    const data = (await readJsonResponse<{ items?: OpenMapCityListItem[] }>(response)) ?? {};
    const item = data.items?.find((city) => city.id === cityId);
    return item ? { id: item.id, name: item.name } : undefined;
  } catch {
    return undefined;
  }
}

export function TransitNetworkSourceControl({
  studioId,
  initialSource,
  initialSnapshot,
  initialStationProfiles,
  initialProjectOrigin,
  initialSourceCity,
  initialStateReady,
  includeUnopenedSegments,
  onIncludeUnopenedSegmentsChange,
}: Readonly<{
  studioId: string;
  initialSource?: TransitNetworkSourceKind;
  initialSnapshot?: MaterialTransitNetworkSnapshot;
  initialStationProfiles?: MaterialTransitStationProfile[];
  /** 本机草稿记录的来源细分；缺省时由 `inferRestoredTransitProjectOrigin` 按快照推断。 */
  initialProjectOrigin?: 'none' | 'sample' | 'imported' | 'openmap';
  /** 本机草稿记录的城市（示例线网 = 沈阳；官方城市 = 城市目录 id / 中文名）。 */
  initialSourceCity?: { id: string; name: string };
  /**
   * 父级是否已读完本机草稿。草稿未就绪前**不要做来源初始化**，否则会先按「无草稿」
   * 回落到服务器项目 / 示例线网（沈阳）；等草稿就绪后的来源事件又会被「仅首次初始化生效」
   * 的守卫丢掉，表现为「本地草稿被默认当成沈阳线网」。
   */
  initialStateReady?: boolean;
  /** 「计入未开通区段」开关：状态由父组件持有，弹窗关闭后不丢。 */
  includeUnopenedSegments?: boolean;
  onIncludeUnopenedSegmentsChange?: (next: boolean) => void;
}>) {
  const { locale, t } = useI18n();
  const inputRef = useRef<HTMLInputElement>(null);
  const projectLoadRevisionRef = useRef(0);
  const sourceRef = useRef<TransitNetworkSourceKind>(initialSource ?? 'rmp');
  const hasUserSelectedSourceRef = useRef(false);
  const [source, setSource] = useState<TransitNetworkSourceKind>(sourceRef.current);
  const [snapshot, setSnapshot] = useState<MaterialTransitNetworkSnapshot>();
  const [projectId, setProjectId] = useState('');
  const [operators, setOperators] = useState<MaterialTransitNetworkOperators>();
  const [stationProfiles, setStationProfiles] = useState<MaterialTransitStationProfile[]>([]);
  const [isProfilePanelOpen, setIsProfilePanelOpen] = useState(false);
  const [isOperatorPanelOpen, setIsOperatorPanelOpen] = useState(false);
  const [isOpenMapDialogOpen, setIsOpenMapDialogOpen] = useState(false);
  const [openMapCities, setOpenMapCities] = useState<OpenMapCityListItem[]>([]);
  const [isOpenMapCitiesLoading, setIsOpenMapCitiesLoading] = useState(false);
  const [openMapDialogError, setOpenMapDialogError] = useState('');
  const [selectedOpenMapCityId, setSelectedOpenMapCityId] = useState('');
  const [isOpenMapCityLoading, setIsOpenMapCityLoading] = useState(false);
  /** 已取回但还没应用的官方城市 bundle：等用户勾选线路后再应用。 */
  const [openMapPendingBundle, setOpenMapPendingBundle] = useState<
    OpenMapCityBundleResponse | undefined
  >();
  const [openMapLineChoices, setOpenMapLineChoices] = useState<OpenMapLineChoice[]>([]);
  const [openMapSelectedLineKeys, setOpenMapSelectedLineKeys] = useState<string[]>([]);
  /** 当前官方城市的数据源类型（本地管理员联调时是 local-admin）；示例线网没有该字段。 */
  const [openMapSourceKind, setOpenMapSourceKind] = useState<OpenMapSourceKind>();
  /** 城市目录接口返回的数据源类型，供弹窗内标注「本地联调源」。 */
  const [openMapListSourceKind, setOpenMapListSourceKind] = useState<OpenMapSourceKind>();
  const [projectOrigin, setProjectOrigin] = useState<TransitNetworkProjectOrigin>('none');
  /**
   * 当前加载的 CGo OpenMap 官方城市（id + 中文名）。
   * 物料工作台据此判定「沈阳以外城市」：非导视牌模板提示暂不支持还原当地样式，
   * 导视牌模板库据此提供本地样式还原（默认北京经典）。
   */
  const [activeOpenMapCity, setActiveOpenMapCity] = useState<
    { id: string; name: string } | undefined
  >();
  const activeOpenMapCityRef = useRef<{ id: string; name: string } | undefined>(undefined);
  useEffect(() => {
    activeOpenMapCityRef.current = activeOpenMapCity;
  }, [activeOpenMapCity]);
  /** 生成来源事件里的城市字段：示例线网固定沈阳，官方城市取已加载城市，其它来源没有城市。 */
  const resolveSourceCityPayload = (
    origin: TransitNetworkProjectOrigin,
    loadedCity?: { id: string; name: string },
  ): { cityId?: string; cityName?: string } => {
    if (origin === 'sample') {
      return {
        cityId: METRO_WAYFINDING_SHENYANG_CITY_ID,
        cityName: METRO_WAYFINDING_SHENYANG_CITY_NAME,
      };
    }
    if (origin === 'openmap') {
      const city = loadedCity ?? activeOpenMapCityRef.current;
      return city ? { cityId: city.id, cityName: city.name } : {};
    }
    return {};
  };
  useEffect(() => {
    if (projectId || !initialStationProfiles?.length) return;
    setStationProfiles(initialStationProfiles);
    publishTransitNetworkProfilesChanged({
      studioId,
      stationProfiles: initialStationProfiles,
    });
  }, [initialStationProfiles, projectId, studioId]);
  // 事件回调里要读最新的 origin（避免闭包拿到旧值）。
  const projectOriginRef = useRef<TransitNetworkProjectOrigin>('none');
  useEffect(() => {
    projectOriginRef.current = projectOrigin;
  }, [projectOrigin]);
  const [fileName, setFileName] = useState('');
  const [sampleName, setSampleName] = useState('');
  const [sampleSourceUrl, setSampleSourceUrl] = useState('');
  const [sampleLicenseName, setSampleLicenseName] = useState('');
  const [sampleLicenseUrl, setSampleLicenseUrl] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [isPersisting, setIsPersisting] = useState(false);
  const [isProjectLoading, setIsProjectLoading] = useState(true);
  const [isLineNameEditorOpen, setIsLineNameEditorOpen] = useState(false);
  const [isStationNameEditorOpen, setIsStationNameEditorOpen] = useState(false);
  const [lineNameDraft, setLineNameDraft] = useState<Record<string, TransitNetworkLineNameDraft>>(
    {},
  );
  const [stationNameDraft, setStationNameDraft] = useState<
    Record<string, TransitNetworkStationNameDraft>
  >({});
  const setActiveSource = useCallback((nextSource: TransitNetworkSourceKind): void => {
    sourceRef.current = nextSource;
    setSource(nextSource);
  }, []);
  const palette = snapshot ? listMaterialTransitNetworkPalette(snapshot) : [];
  const projectLines = useMemo(
    () => (snapshot ? listMaterialTransitNetworkLines(snapshot) : []),
    [snapshot],
  );
  const stationCount = snapshot?.nodes.filter((node) => node.kind === 'station').length ?? 0;
  /** 只有真正暂存为项目的自定义线网才能编辑运营单位；示例 / 官方城市为只读快照。 */
  const canEditOperators = projectOrigin === 'imported' && Boolean(projectId);
  const operatorLineOptions = useMemo(
    () =>
      projectLines.map((line) => ({
        lineKey: line.lineKey,
        label: line.label,
        color: line.color,
      })),
    [projectLines],
  );
  const unnamedStations = useMemo(
    () =>
      snapshot?.nodes.filter((node) => node.kind === 'station' && node.names.length === 0) ?? [],
    [snapshot],
  );
  /** 「计入未开通区段」摘要：完整拓扑里暂缓开通的车站数与涉及线路数。 */
  const unopenedSummary = useMemo(
    () =>
      snapshot ? summarizeUnopenedTransitNetworkTopology(snapshot) : { stations: 0, lines: 0 },
    [snapshot],
  );

  const selectSource = (nextSource: TransitNetworkSourceKind, nextSnapshot = snapshot): void => {
    if (nextSource === 'rmp' && !nextSnapshot) return;
    hasUserSelectedSourceRef.current = true;
    setActiveSource(nextSource);
    publishTransitNetworkSourceChanged({
      studioId,
      source: nextSource,
      reason: 'selection',
      snapshot: nextSource === 'rmp' ? nextSnapshot : undefined,
      projectOrigin: projectOriginRef.current,
      operators: nextSource === 'rmp' ? operators : undefined,
      ...(nextSource === 'rmp' ? resolveSourceCityPayload(projectOriginRef.current) : {}),
    });
  };

  const importProject = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;
    try {
      if (
        file.size >
        Math.max(RMP_TRANSIT_NETWORK_MAX_FILE_SIZE, OPENMAP_TRANSIT_NETWORK_MAX_FILE_SIZE)
      ) {
        throw new Error(t('transitNetworkSource.error.fileTooLarge'));
      }
      const sourceText = await file.text();
      // 同一上传入口同时接受 RMP 工程与 OpenMap 工程：先嗅探格式再走各自解析器。
      const format = sniffTransitNetworkProjectFormat(sourceText);
      if (!format) {
        throw new Error(
          locale === 'en'
            ? 'Unrecognized network JSON: only RMP projects and OpenMap projects are supported.'
            : '无法识别的线网 JSON：仅支持 RMP 工程或 OpenMap 工程文件。',
        );
      }
      let nextSnapshot: MaterialTransitNetworkSnapshot;
      try {
        nextSnapshot =
          format === 'openmap'
            ? parseOpenMapProjectSource(sourceText)
            : parseRmpTransitNetworkProject(sourceText);
      } catch (error) {
        const detail =
          error instanceof Error ? error.message : t('transitNetworkSource.error.readFailed');
        throw new Error(`${format === 'openmap' ? 'OpenMap' : 'RMP'} · ${detail}`);
      }
      projectLoadRevisionRef.current += 1;
      setSnapshot(nextSnapshot);
      setFileName(file.name);
      setProjectOrigin('imported');
      setOperators(undefined);
      setOpenMapSourceKind(undefined);
      setActiveOpenMapCity(undefined);
      setSampleName('');
      setSampleSourceUrl('');
      setSampleLicenseName('');
      setSampleLicenseUrl('');
      setErrorMessage('');
      setIsProjectLoading(false);
      setIsLineNameEditorOpen(false);
      setIsStationNameEditorOpen(false);
      hasUserSelectedSourceRef.current = true;
      setActiveSource('rmp');
      publishTransitNetworkImportSucceeded({
        studioId,
        fileName: file.name,
        snapshot: nextSnapshot,
      });
      publishTransitNetworkSourceChanged({
        studioId,
        source: 'rmp',
        reason: 'project-import',
        snapshot: nextSnapshot,
        projectOrigin: 'imported',
      });
      // 导入的工程自身不带运营单位（OpenMap 工程 JSON 没有 company 字段）；
      // 先广播空组清掉上一个线网的品牌，持久化成功后若有服务端保留的资料再补发。
      publishTransitNetworkOperatorsChanged({ studioId, operators: { operators: [] } });

      setIsPersisting(true);
      try {
        const response = await fetch(appPath('/api/materials/transit-network-projects'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fileName: file.name, snapshot: nextSnapshot }),
        });
        const data = ((await readJsonResponse<MaterialTransitNetworkProject & { message?: string }>(
          response,
        )) ?? {}) as Partial<MaterialTransitNetworkProject> & { message?: string };
        if (response.status === 401) {
          setProjectId('');
          setErrorMessage(t('transitNetworkSource.error.notSignedIn'));
          return;
        }
        if (publishLoginRequiredForResponse(response)) {
          setProjectId('');
          return;
        }
        if (!response.ok)
          throw new Error(data.message ?? t('transitNetworkSource.error.persistFailed'));
        setProjectId(data.id!);
        setSnapshot(data.snapshot!);
        // 重新导入同一线网时服务端会保留原有资料层（含运营单位）。
        const savedOperators = data.supplement?.operators;
        setOperators(savedOperators);
        if (savedOperators) {
          publishTransitNetworkOperatorsChanged({ studioId, operators: savedOperators });
        }
        // 项目自己的资料层优先；旧 RMP 项目（RMP 节点 ID）才用静态沈阳资料兜底。
        const profiles = mergeLegacyShenyangSampleProfiles(
          data.snapshot!,
          data.supplement?.stations ?? [],
        );
        setStationProfiles(profiles);
        publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
      } catch (error) {
        setProjectId('');
        setErrorMessage(
          t('transitNetworkSource.error.persistFailedLocalOnly', {
            message:
              error instanceof Error
                ? error.message
                : t('transitNetworkSource.error.persistFailed'),
          }),
        );
      } finally {
        setIsPersisting(false);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : t('transitNetworkSource.error.readFailed');
      setErrorMessage(message);
      publishTransitNetworkImportFailed({ studioId, fileName: file.name, message });
    }
  };

  /** 打开「从官方源加载城市」弹窗：进入时拉城市目录（服务端缓存 1 小时）。 */
  const openOpenMapCityDialog = async (): Promise<void> => {
    setIsOpenMapDialogOpen(true);
    setOpenMapDialogError('');
    if (openMapCities.length) return;
    setIsOpenMapCitiesLoading(true);
    try {
      const response = await fetch(appPath('/api/materials/openmap-cities'), { cache: 'no-store' });
      const data =
        (await readJsonResponse<{
          items?: OpenMapCityListItem[];
          sourceKind?: OpenMapSourceKind;
          message?: string;
        }>(response)) ?? {};
      if (!response.ok || !data.items) {
        throw new Error(data.message ?? t('transitNetworkSource.error.openmapLoadFailed'));
      }
      setOpenMapCities(data.items);
      setOpenMapListSourceKind(data.sourceKind);
      setSelectedOpenMapCityId((current) => current || data.items?.[0]?.id || '');
    } catch (error) {
      setOpenMapDialogError(
        error instanceof Error ? error.message : t('transitNetworkSource.error.openmapLoadFailed'),
      );
    } finally {
      setIsOpenMapCitiesLoading(false);
    }
  };

  /**
   * 加载官方城市：只取快照 + 运营单位，不写用户项目（与示例线网一样是只读快照）。
   * 成功后清空 projectId，避免“管理运营单位 / 车站资料”误以为官方城市可写。
   */
  const applyOpenMapBundle = (
    data: OpenMapCityBundleResponse,
    snapshot: MaterialTransitNetworkSnapshot,
    lineCompanies: OpenMapCityBundleResponse['lineCompanies'],
  ): void => {
    projectLoadRevisionRef.current += 1;
    setSnapshot(snapshot);
    setProjectId('');
    setProjectOrigin('openmap');
    // 官方城市的运营单位与站内资料都随 bundle 下发（supplement.stations 按键与快照 nodeId 一致）。
    const openMapOperators = data.operators ?? data.supplement?.operators;
    const openMapProfiles = resolveSupplementStationProfiles(data.supplement);
    const cityId = data.city?.id ?? '';
    const loadedCity = { id: cityId, name: data.city?.name ?? cityId };
    setActiveOpenMapCity(loadedCity);
    setOperators(openMapOperators);
    setStationProfiles(openMapProfiles);
    setOpenMapSourceKind(data.sourceKind);
    if (data.sourceKind) setOpenMapListSourceKind(data.sourceKind);
    setFileName(`${cityId || 'openmap'}.json`);
    setSampleName(data.city?.name ?? cityId);
    setSampleSourceUrl(data.sourceUrl ?? '');
    setSampleLicenseName(data.licenseName);
    setSampleLicenseUrl(data.licenseUrl);
    setErrorMessage('');
    setIsProjectLoading(false);
    setIsLineNameEditorOpen(false);
    setIsStationNameEditorOpen(false);
    hasUserSelectedSourceRef.current = true;
    setActiveSource('rmp');
    publishTransitNetworkProfilesChanged({ studioId, stationProfiles: openMapProfiles });
    publishTransitNetworkSourceChanged({
      studioId,
      source: 'rmp',
      reason: 'openmap-load',
      snapshot,
      projectOrigin: 'openmap',
      operators: openMapOperators,
      ...resolveSourceCityPayload('openmap', loadedCity),
    });
    setIsOpenMapDialogOpen(false);
  };

  const buildOpenMapLineChoices = (snapshot: MaterialTransitNetworkSnapshot): OpenMapLineChoice[] =>
    listMaterialTransitNetworkLines(snapshot).map((line) => ({
      lineKey: line.lineKey,
      label: line.label,
      secondaryLabel: line.secondaryLabel,
      color: line.color,
      mode: resolveMaterialTransitLineMode(line.label, line.secondaryLabel),
      stationCount: listMaterialTransitNetworkLineStations(snapshot, line.lineKey).length,
    }));

  /**
   * 加载官方城市：先取 bundle，再让用户勾选要加载的线路（默认只勾地铁，若只有有轨则勾有轨），
   * 确认后才应用过滤后的快照。只取快照 + 运营单位，不写用户项目（与示例线网一样是只读快照）。
   */
  const loadOpenMapCity = async (cityId: string): Promise<void> => {
    if (!cityId || isOpenMapCityLoading) return;
    setIsOpenMapCityLoading(true);
    setOpenMapDialogError('');
    try {
      const response = await fetch(
        appPath(`/api/materials/openmap-cities/${encodeURIComponent(cityId)}`),
        { cache: 'no-store' },
      );
      const data = ((await readJsonResponse<OpenMapCityBundleResponse & { message?: string }>(
        response,
      )) ?? {}) as OpenMapCityBundleResponse & { message?: string };
      if (!response.ok || !data.snapshot) {
        throw new Error(data.message ?? t('transitNetworkSource.error.openmapLoadFailed'));
      }
      const choices = buildOpenMapLineChoices(data.snapshot);
      if (!choices.length) {
        applyOpenMapBundle(data, data.snapshot, data.lineCompanies ?? []);
        return;
      }
      setOpenMapPendingBundle(data);
      setOpenMapLineChoices(choices);
      setOpenMapSelectedLineKeys(resolveDefaultMaterialTransitLineKeys(choices));
    } catch (error) {
      setOpenMapDialogError(
        error instanceof Error ? error.message : t('transitNetworkSource.error.openmapLoadFailed'),
      );
    } finally {
      setIsOpenMapCityLoading(false);
    }
  };

  const confirmOpenMapLineSelection = (): void => {
    const data = openMapPendingBundle;
    if (!data?.snapshot || !openMapSelectedLineKeys.length) return;
    const selected = new Set(openMapSelectedLineKeys);
    const filteredSnapshot = filterMaterialTransitNetworkSnapshotByLineKeys(
      data.snapshot,
      openMapSelectedLineKeys,
    );
    const filteredCompanies = (data.lineCompanies ?? []).filter((item) =>
      selected.has(item.lineKey),
    );
    applyOpenMapBundle(data, filteredSnapshot, filteredCompanies);
    setOpenMapPendingBundle(undefined);
    setOpenMapLineChoices([]);
    setOpenMapSelectedLineKeys([]);
  };

  const cancelOpenMapLineSelection = (): void => {
    setOpenMapPendingBundle(undefined);
    setOpenMapLineChoices([]);
    setOpenMapSelectedLineKeys([]);
    setOpenMapDialogError('');
  };

  useEffect(() => {
    if (isOpenMapDialogOpen) return;
    setOpenMapPendingBundle(undefined);
    setOpenMapLineChoices([]);
    setOpenMapSelectedLineKeys([]);
  }, [isOpenMapDialogOpen]);

  const removeProject = async (): Promise<void> => {
    const loadRevision = ++projectLoadRevisionRef.current;
    if (projectId) {
      setIsPersisting(true);
      try {
        const response = await fetch(
          appPath(`/api/materials/transit-network-projects/${projectId}`),
          { method: 'DELETE' },
        );
        if (publishLoginRequiredForResponse(response)) {
          setIsPersisting(false);
          return;
        }
        if (!response.ok) {
          const data = (await readJsonResponse<{ message?: string }>(response)) ?? {};
          throw new Error(data.message ?? t('transitNetworkSource.error.deleteFailed'));
        }
      } catch (error) {
        setErrorMessage(
          error instanceof Error ? error.message : t('transitNetworkSource.error.deleteFailed'),
        );
        setIsPersisting(false);
        return;
      }
    }
    if (projectLoadRevisionRef.current !== loadRevision) return;
    setSnapshot(undefined);
    setProjectId('');
    setProjectOrigin('none');
    setOperators(undefined);
    setOpenMapSourceKind(undefined);
    setActiveOpenMapCity(undefined);
    setStationProfiles([]);
    setFileName('');
    setSampleName('');
    setSampleSourceUrl('');
    setSampleLicenseName('');
    setSampleLicenseUrl('');
    setErrorMessage('');
    setIsLineNameEditorOpen(false);
    setIsStationNameEditorOpen(false);
    hasUserSelectedSourceRef.current = true;
    setActiveSource('rmp');
    publishTransitNetworkSourceChanged({
      studioId,
      source: 'rmp',
      reason: 'project-removal',
      clearSnapshot: true,
      projectOrigin: 'none',
    });
    publishTransitNetworkProfilesChanged({ studioId, stationProfiles: [] });
    publishTransitNetworkOperatorsChanged({ studioId, operators: { operators: [] } });
    setIsPersisting(false);
    setIsProjectLoading(true);
    try {
      const sample = await fetchDefaultTransitNetworkSample(t);
      if (projectLoadRevisionRef.current !== loadRevision) return;
      const sampleOperators = resolveSampleOperators(sample);
      const profiles = resolveSupplementStationProfiles(sample.supplement);
      setSnapshot(sample.snapshot);
      setProjectOrigin('sample');
      setFileName(sample.fileName);
      setSampleName(sample.name);
      setSampleSourceUrl(sample.sourceUrl);
      setSampleLicenseName(sample.licenseName);
      setSampleLicenseUrl(sample.licenseUrl);
      setOperators(sampleOperators);
      setActiveSource('rmp');
      publishTransitNetworkSourceChanged({
        studioId,
        source: 'rmp',
        reason: 'project-removal',
        snapshot: sample.snapshot,
        projectOrigin: 'sample',
        operators: sampleOperators,
        ...resolveSourceCityPayload('sample'),
      });
      // 示例线网的站内资料来自 OpenMap supplement（旧版 RMP 示例没有它是正常的）。
      setStationProfiles(profiles);
      publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
    } catch (error) {
      if (projectLoadRevisionRef.current !== loadRevision) return;
      setErrorMessage(
        t('transitNetworkSource.error.sampleLoadFailedHint', {
          message:
            error instanceof Error
              ? error.message
              : t('transitNetworkSource.error.sampleLoadFailed'),
        }),
      );
    } finally {
      if (projectLoadRevisionRef.current === loadRevision) setIsProjectLoading(false);
    }
  };

  const openLineNameEditor = useCallback((): void => {
    setLineNameDraft(
      Object.fromEntries(
        projectLines.map((line) => {
          const names = snapshot
            ? resolveMaterialTransitNetworkLineNames(snapshot, line.lineKey)
            : undefined;
          if (names?.name) {
            return [
              line.id,
              { name: names.name, secondaryName: names.secondaryName ?? '' },
            ] as const;
          }
          // 未配置名称时预填**从线路键推导**的默认名（`sh2` → `2号线`）：
          // RMP 存档不含线路名，但线路键的字母前缀是城市代号、数字部分就是编号。
          // 预填只是给出起点，用户仍需确认或改成正式名称。
          const derived = deriveMetroWayfindingLineIdentity(line.lineKey);
          return [
            line.id,
            {
              name: derived.suggestedName,
              secondaryName: derived.lineNumber ? `Line ${derived.lineNumber}` : '',
            },
          ] as const;
        }),
      ),
    );
    setIsLineNameEditorOpen(true);
  }, [projectLines, snapshot]);

  const saveLineNames = async (): Promise<void> => {
    if (!snapshot) return;
    const lineNames = projectLines.flatMap((line) => {
      const name = lineNameDraft[line.id]?.name.trim();
      const secondaryName = lineNameDraft[line.id]?.secondaryName.trim();
      return name
        ? [{ lineKey: line.lineKey, name, secondaryName: secondaryName || undefined }]
        : [];
    });
    const nextSnapshot: MaterialTransitNetworkSnapshot = {
      ...snapshot,
      lineNames: lineNames.length ? lineNames : undefined,
    };
    setIsPersisting(true);
    try {
      let savedSnapshot = nextSnapshot;
      if (projectId) {
        const response = await fetch(
          appPath(`/api/materials/transit-network-projects/${projectId}`),
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ lineNames }),
          },
        );
        const data = ((await readJsonResponse<MaterialTransitNetworkProject & { message?: string }>(
          response,
        )) ?? {}) as Partial<MaterialTransitNetworkProject> & { message?: string };
        if (publishLoginRequiredForResponse(response)) {
          return;
        }
        if (!response.ok)
          throw new Error(data.message ?? t('transitNetworkSource.error.saveLineNamesFailed'));
        savedSnapshot = data.snapshot!;
      }
      setSnapshot(savedSnapshot);
      setErrorMessage(
        projectId
          ? ''
          : projectOrigin === 'sample'
            ? t('transitNetworkSource.notice.lineNamesSampleLocalOnly')
            : t('transitNetworkSource.notice.lineNamesPendingPersist'),
      );
      setIsLineNameEditorOpen(false);
      publishTransitNetworkProjectSnapshotChanged({
        studioId,
        snapshot: savedSnapshot,
        operators,
      });
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : t('transitNetworkSource.error.saveLineNamesFailed'),
      );
    } finally {
      setIsPersisting(false);
    }
  };

  const openStationNameEditor = (): void => {
    if (!unnamedStations.length) return;
    setStationNameDraft(
      Object.fromEntries(
        unnamedStations.map((station) => [
          station.id,
          { name: station.names[0] ?? '', secondaryName: station.names[1] ?? '' },
        ]),
      ),
    );
    setIsStationNameEditorOpen(true);
  };

  const saveStationNames = async (): Promise<void> => {
    if (!snapshot) return;
    const stationNames = unnamedStations.flatMap((station) => {
      const name = stationNameDraft[station.id]?.name.trim();
      const secondaryName = stationNameDraft[station.id]?.secondaryName.trim();
      return name
        ? [{ nodeId: station.id, names: [name, ...(secondaryName ? [secondaryName] : [])] }]
        : [];
    });
    if (!stationNames.length) {
      setIsStationNameEditorOpen(false);
      return;
    }
    const stationNamesByNodeId = new Map(
      stationNames.map((station) => [station.nodeId, station.names] as const),
    );
    const nextSnapshot: MaterialTransitNetworkSnapshot = {
      ...snapshot,
      nodes: snapshot.nodes.map((node) => {
        const names = stationNamesByNodeId.get(node.id);
        return names ? { ...node, names } : node;
      }),
    };
    setIsPersisting(true);
    try {
      let savedSnapshot = nextSnapshot;
      if (projectId) {
        const response = await fetch(
          appPath(`/api/materials/transit-network-projects/${projectId}`),
          {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ stationNames }),
          },
        );
        const data = ((await readJsonResponse<MaterialTransitNetworkProject & { message?: string }>(
          response,
        )) ?? {}) as Partial<MaterialTransitNetworkProject> & { message?: string };
        if (publishLoginRequiredForResponse(response)) return;
        if (!response.ok)
          throw new Error(data.message ?? t('transitNetworkSource.error.saveStationNamesFailed'));
        savedSnapshot = data.snapshot!;
      }
      setSnapshot(savedSnapshot);
      setErrorMessage(
        projectId
          ? ''
          : projectOrigin === 'sample'
            ? t('transitNetworkSource.notice.stationNamesSampleLocalOnly')
            : t('transitNetworkSource.notice.stationNamesPendingPersist'),
      );
      setIsStationNameEditorOpen(false);
      publishTransitNetworkProjectSnapshotChanged({
        studioId,
        snapshot: savedSnapshot,
        operators,
      });
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : t('transitNetworkSource.error.saveStationNamesFailed'),
      );
    } finally {
      setIsPersisting(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    /**
     * 用户已经显式选过来源（导入工程 / 从官方源加载城市 / 手动选服务器/示例 / 移除项目）后，
     * 本 effect 因父级 props 变化重跑时**不得再把来源初始化回去**。
     *
     * 触发场景：刚加载完官方城市，面板自动保存的本机草稿随后就绪（initialSnapshot /
     * initialSource props 变化）会让本 effect 重跑，把刚加载的城市覆盖回「本机草稿线网」。
     * 初始化只应在「还没有用户选择」时进行。
     */
    if (hasUserSelectedSourceRef.current) {
      return;
    }
    // 本机草稿还没读完：先不初始化。否则会先按「无草稿」回落到示例线网（沈阳），
    // 草稿随后恢复时再发来的来源事件会被父级的「仅首次初始化生效」守卫丢掉。
    if (initialStateReady === false) {
      return;
    }
    const loadRevision = ++projectLoadRevisionRef.current;
    if (!hasUserSelectedSourceRef.current) {
      setActiveSource(initialSource ?? 'rmp');
    }
    const loadInitialProject = async (): Promise<void> => {
      if (initialSource === 'rmp' && initialSnapshot) {
        setSnapshot(initialSnapshot);
        // 本机草稿恢复：示例线网 / 用户导入项目 / 官方城市都要保留真实来源细分与城市，
        // 否则模板库 / 工具条会把来源判错（官方城市被当成沈阳示例线网时不出现本地样式）。
        const restoredOrigin =
          initialProjectOrigin && initialProjectOrigin !== 'none'
            ? initialProjectOrigin
            : inferRestoredTransitProjectOrigin(initialSnapshot);
        let restoredCity = initialSourceCity ?? inferRestoredTransitSourceCity(initialSnapshot);
        if (restoredOrigin === 'openmap' && restoredCity && !restoredCity.name) {
          // 旧草稿只推断出城市 id：从官方城市目录补中文名（失败就先用 id）。
          restoredCity = (await resolveOpenMapCityDisplayName(restoredCity.id)) ?? restoredCity;
        }
        if (restoredOrigin === 'openmap' && restoredCity) {
          setActiveOpenMapCity(restoredCity);
          activeOpenMapCityRef.current = restoredCity;
        } else if (restoredOrigin !== 'openmap') {
          setActiveOpenMapCity(undefined);
          activeOpenMapCityRef.current = undefined;
        }
        setProjectOrigin(restoredOrigin);
        setProjectId('');
        setFileName(t('transitNetworkSource.localDraftName'));
        setIsProjectLoading(false);
        const draftProfiles = initialStationProfiles ?? [];
        if (draftProfiles.length) {
          setStationProfiles(draftProfiles);
          publishTransitNetworkProfilesChanged({ studioId, stationProfiles: draftProfiles });
        }
        if (sourceRef.current === 'rmp') {
          publishTransitNetworkSourceChanged({
            studioId,
            source: 'rmp',
            reason: 'initialization',
            snapshot: initialSnapshot,
            projectOrigin: restoredOrigin,
            ...resolveSourceCityPayload(restoredOrigin, restoredCity),
          });
        }
        // 本地草稿只存了几何快照；车站资料仍从服务器项目补一次，否则刷新后出口会“消失”。
        void fetch(appPath('/api/materials/transit-network-projects'), { cache: 'no-store' })
          .then(async (response) => {
            if (!response.ok) return undefined;
            const data =
              (await readJsonResponse<{ items?: MaterialTransitNetworkProject[] }>(response)) ?? {};
            return data.items?.[0];
          })
          .then((project) => {
            if (cancelled || projectLoadRevisionRef.current !== loadRevision) return;
            if (!project) {
              const profiles = mergeLegacyShenyangSampleProfiles(
                initialSnapshot,
                initialStationProfiles ?? [],
              );
              setStationProfiles(profiles);
              publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
              return;
            }
            setProjectId(project.id);
            // 本地草稿只存了几何快照；资料层的运营单位要从服务器项目补一次。
            const draftOperators = project.supplement?.operators;
            setOperators(draftOperators);
            if (draftOperators) {
              publishTransitNetworkOperatorsChanged({ studioId, operators: draftOperators });
            }
            const profiles = mergeLegacyShenyangSampleProfiles(
              project.snapshot,
              project.supplement?.stations ?? [],
            );
            setStationProfiles(profiles);
            publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
          })
          .catch(() => undefined);
        return;
      }
      let project: MaterialTransitNetworkProject | undefined;
      let projectReadRequiresLogin = false;
      try {
        const response = await fetch(appPath('/api/materials/transit-network-projects'), {
          cache: 'no-store',
        });
        if (response.ok) {
          const data = (await readJsonResponse<{ items?: MaterialTransitNetworkProject[] }>(
            response,
          )) ?? { items: [] };
          project = data.items?.[0];
        } else if (response.status === 401) {
          projectReadRequiresLogin = true;
        }
      } catch {
        project = undefined;
      }
      if (cancelled || projectLoadRevisionRef.current !== loadRevision) return;
      if (projectReadRequiresLogin) {
        // 未登录时项目线网接口返回 401：给出稳定提示，不读取响应体更不会触发 JSON 解析异常。
        setErrorMessage(t('transitNetworkSource.notice.loginToReadProjects'));
      }
      if (project) {
        setProjectId(project.id);
        setProjectOrigin('imported');
        setSnapshot(project.snapshot);
        setFileName(project.fileName);
        const projectOperators = project.supplement?.operators;
        setOperators(projectOperators);
        const profiles = mergeLegacyShenyangSampleProfiles(
          project.snapshot,
          project.supplement?.stations ?? [],
        );
        setStationProfiles(profiles);
        setIsProjectLoading(false);
        if (sourceRef.current === 'rmp') {
          publishTransitNetworkSourceChanged({
            studioId,
            source: 'rmp',
            reason: 'initialization',
            snapshot: project.snapshot,
            projectOrigin: 'imported',
            operators: projectOperators,
          });
          publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
        }
        return;
      }
      try {
        const sample = await fetchDefaultTransitNetworkSample(t);
        if (cancelled || projectLoadRevisionRef.current !== loadRevision) return;
        // 示例线网现在是 CGo OpenMap 沈阳：站内资料（出入口/无障碍电梯）随 supplement 下发。
        const sampleOperators = resolveSampleOperators(sample);
        const profiles = resolveSupplementStationProfiles(sample.supplement);
        setProjectOrigin('sample');
        setSnapshot(sample.snapshot);
        setFileName(sample.fileName);
        setSampleName(sample.name);
        setSampleSourceUrl(sample.sourceUrl);
        setSampleLicenseName(sample.licenseName);
        setSampleLicenseUrl(sample.licenseUrl);
        setOperators(sampleOperators);
        setStationProfiles(profiles);
        if (sourceRef.current === 'rmp') {
          publishTransitNetworkSourceChanged({
            studioId,
            source: 'rmp',
            reason: 'initialization',
            snapshot: sample.snapshot,
            projectOrigin: 'sample',
            operators: sampleOperators,
            ...resolveSourceCityPayload('sample'),
          });
          publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
        }
      } catch (error) {
        if (cancelled || projectLoadRevisionRef.current !== loadRevision) return;
        setErrorMessage(
          t('transitNetworkSource.error.sampleLoadFailedHint', {
            message:
              error instanceof Error
                ? error.message
                : t('transitNetworkSource.error.sampleLoadFailed'),
          }),
        );
      } finally {
        if (!cancelled && projectLoadRevisionRef.current === loadRevision) {
          setIsProjectLoading(false);
        }
      }
    };
    void loadInitialProject();
    return () => {
      cancelled = true;
    };
  }, [
    initialProjectOrigin,
    initialSourceCity,
    initialStateReady,
    initialSnapshot,
    initialSource,
    setActiveSource,
    studioId,
  ]);

  useEffect(() => {
    if (!isLineNameEditorOpen && !isStationNameEditorOpen && !isOpenMapDialogOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setIsLineNameEditorOpen(false);
      setIsStationNameEditorOpen(false);
      setIsOpenMapDialogOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isLineNameEditorOpen, isStationNameEditorOpen, isOpenMapDialogOpen]);

  useEffect(
    () => subscribeTransitNetworkLineNameEditorRequested(studioId, openLineNameEditor),
    [openLineNameEditor, studioId],
  );

  return (
    <section
      className="transit-network-source"
      aria-labelledby={`${studioId}-network-source-title`}
    >
      <div className="transit-network-source-heading">
        <div>
          <h2 id={`${studioId}-network-source-title`}>{t('transitNetworkSource.title')}</h2>
          <span>
            {source === 'rmp'
              ? projectOrigin === 'openmap'
                ? t('transitNetworkSource.origin.openmap')
                : projectOrigin === 'sample'
                  ? t('transitNetworkSource.origin.sample')
                  : t('transitNetworkSource.origin.rmp')
              : t('transitNetworkSource.origin.server')}
          </span>
        </div>
        <input
          ref={inputRef}
          className="sr-only"
          type="file"
          accept="application/json,.json"
          onChange={(event) => void importProject(event)}
        />
      </div>

      <SegmentedControl
        wrapperClassName=""
        ariaLabel={t('transitNetworkSource.sourceAria')}
        className="transit-visual-segmented"
        value={source}
        options={[
          {
            value: 'server',
            label: t('transitNetworkSource.source.server'),
          },
          {
            value: 'rmp',
            label: isProjectLoading
              ? t('transitNetworkSource.source.loading')
              : projectOrigin === 'openmap'
                ? t('transitNetworkSource.origin.openmap')
                : projectOrigin === 'sample'
                  ? t('transitNetworkSource.source.sample')
                  : t('transitNetworkSource.source.imported'),
            disabled: !snapshot,
          },
        ]}
        onChange={(nextSource) => selectSource(nextSource)}
      />

      {snapshot ? (
        <div className="transit-network-import-summary">
          <div>
            {projectOrigin === 'openmap' ? (
              <strong title={sampleSourceUrl}>{sampleName}</strong>
            ) : projectOrigin === 'sample' ? (
              <a href={sampleSourceUrl} target="_blank" rel="noreferrer" title={sampleSourceUrl}>
                <strong>{sampleName}</strong>
              </a>
            ) : (
              <strong title={fileName}>{fileName}</strong>
            )}
            <span>
              {snapshot.format === 'openmap' ? 'OpenMap' : 'RMP'} v{snapshot.version} ·{' '}
              {t('transitNetworkSource.summary.stationCount', { count: stationCount })} ·{' '}
              {unnamedStations.length
                ? t('transitNetworkSource.summary.stationsUnnamed', {
                    count: unnamedStations.length,
                  })
                : t('transitNetworkSource.summary.stationsNamed')}{' '}
              · {t('transitNetworkSource.summary.lineCount', { count: projectLines.length })} ·{' '}
              {t('transitNetworkSource.summary.edgeCount', { count: snapshot.edges.length })} ·{' '}
              {isPersisting
                ? t('transitNetworkSource.status.persisting')
                : projectId
                  ? t('transitNetworkSource.status.persisted')
                  : projectOrigin === 'sample'
                    ? t('transitNetworkSource.status.gallerySample')
                    : projectOrigin === 'openmap'
                      ? t('transitNetworkSource.status.openmapReadOnly')
                      : t('transitNetworkSource.status.localOnly')}
            </span>
            {projectOrigin === 'sample' ? (
              <span>
                {t('transitNetworkSource.summary.source')}{' '}
                <a href={sampleLicenseUrl} target="_blank" rel="noreferrer">
                  {sampleLicenseName}
                </a>
              </span>
            ) : projectOrigin === 'openmap' ? (
              <span>
                {t('transitNetworkSource.openmap.license')}{' '}
                <a href={sampleLicenseUrl} target="_blank" rel="noreferrer">
                  {sampleLicenseName}
                </a>
                {' · '}
                <a href={sampleSourceUrl} target="_blank" rel="noreferrer" title={sampleSourceUrl}>
                  {t('transitNetworkSource.openmap.sourceLink')}
                </a>
                {/* 本地管理员联调时服务端返回 sourceKind='local-admin'，明确标注避免误当成官方数据。 */}
                {openMapSourceKind === 'local-admin' ? (
                  <>
                    {' · '}
                    <em className="transit-network-openmap-source-kind">
                      {t('transitNetworkSource.openmap.localAdminSource')}
                    </em>
                  </>
                ) : null}
              </span>
            ) : null}
          </div>
          <div
            className="transit-network-palette"
            aria-label={t('transitNetworkSource.palette.aria', { count: palette.length })}
          >
            {palette.slice(0, 8).map((option) => (
              <span
                key={option.value}
                title={option.label}
                style={{ backgroundColor: option.value }}
              />
            ))}
            {palette.length > 8 ? <small>+{palette.length - 8}</small> : null}
          </div>
          {/*
            线网数据的全部操作统一收在这一行：外壳统一用标准按钮原语（图标 + 文本），
            窄容器（侧栏 / 移动端）里自动换行，不再把导入、加载城市等散布在标题行。
          */}
          <div
            className="transit-network-import-actions"
            role="group"
            aria-label={t('transitNetworkSource.actionsAria')}
          >
            <Button
              variant="secondary"
              icon="public"
              aria-label={t('transitNetworkSource.openmap.load')}
              title={t('transitNetworkSource.openmap.load')}
              onClick={() => void openOpenMapCityDialog()}
            >
              {t('transitNetworkSource.openmap.loadShort')}
            </Button>
            <Button
              variant="secondary"
              icon="upload_file"
              aria-label={
                projectOrigin === 'sample'
                  ? t('transitNetworkSource.import.own')
                  : t('transitNetworkSource.import.default')
              }
              title={
                projectOrigin === 'sample'
                  ? t('transitNetworkSource.import.own')
                  : t('transitNetworkSource.import.default')
              }
              onClick={() => inputRef.current?.click()}
            >
              {t('transitNetworkSource.import.shortLabel')}
            </Button>
            {projectOrigin !== 'none' ? (
              <Button
                variant="secondary"
                icon="edit_note"
                title={
                  projectId
                    ? t('transitNetworkSource.action.manageStationProfiles')
                    : t('transitNetworkSource.action.viewStationProfiles')
                }
                disabled={isPersisting}
                onClick={() => setIsProfilePanelOpen(true)}
              >
                {projectId
                  ? t('transitNetworkSource.action.manageStationProfiles')
                  : t('transitNetworkSource.action.viewStationProfiles')}
              </Button>
            ) : null}
            {projectOrigin !== 'none' ? (
              <Button
                variant="secondary"
                icon="badge"
                title={
                  canEditOperators
                    ? t('transitNetworkSource.operator.manage')
                    : t('transitNetworkSource.operator.readOnly')
                }
                aria-label={t('transitNetworkSource.operator.manage')}
                disabled={isPersisting}
                onClick={() => setIsOperatorPanelOpen(true)}
              >
                {t('transitNetworkSource.operator.manage')}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              icon="edit"
              aria-label={t('transitNetworkSource.action.configureLineNames')}
              title={t('transitNetworkSource.action.configureLineNames')}
              onClick={openLineNameEditor}
            >
              {t('transitNetworkSource.action.configureLineNamesShort')}
            </Button>
            {unnamedStations.length ? (
              <Button
                variant="secondary"
                icon="edit_location_alt"
                aria-label={t('transitNetworkSource.action.fillStationNamesAria', {
                  count: unnamedStations.length,
                })}
                title={t('transitNetworkSource.action.fillStationNamesAria', {
                  count: unnamedStations.length,
                })}
                disabled={isPersisting}
                onClick={openStationNameEditor}
              >
                {t('transitNetworkSource.action.fillStationNames', {
                  count: unnamedStations.length,
                })}
              </Button>
            ) : null}
            {projectOrigin === 'imported' ? (
              <Button
                variant="secondary"
                icon="close"
                aria-label={t('transitNetworkSource.action.removeImported')}
                title={t('transitNetworkSource.action.removeImported')}
                disabled={isPersisting}
                onClick={() => void removeProject()}
              >
                {t('transitNetworkSource.action.removeImportedShort')}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <Button
          variant="secondary"
          icon="upload_file"
          className="transit-network-import-button"
          onClick={() => inputRef.current?.click()}
        >
          {t('transitNetworkSource.import.project')}
        </Button>
      )}

      {source === 'rmp' && snapshot && hasUnopenedTransitNetworkTopology(snapshot) ? (
        <div className="transit-network-unopened-toggle">
          <CheckboxRow
            variant="material"
            checked={Boolean(includeUnopenedSegments)}
            onChange={(event) => onIncludeUnopenedSegmentsChange?.(event.currentTarget.checked)}
            label={t('materialStudio.includeUnopenedSegments')}
          />
          <p className="muted">
            {t('materialStudio.unopenedTopologySummary', {
              stations: unopenedSummary.stations,
              lines: unopenedSummary.lines,
            })}
          </p>
          <p className="muted">{t('materialStudio.includeUnopenedSegmentsHint')}</p>
        </div>
      ) : null}

      {errorMessage ? (
        <p className="transit-network-import-error" role="alert">
          {errorMessage}
        </p>
      ) : null}

      {isLineNameEditorOpen && snapshot ? (
        <PortaledModal
          className="transit-network-line-name-dialog"
          as="form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveLineNames();
          }}
          onBackdropClick={() => setIsLineNameEditorOpen(false)}
        >
          <div className="section-heading">
            <h2 id={`${studioId}-line-name-dialog-title`}>
              {t('transitNetworkSource.lineName.title')}
            </h2>
            <IconButton
              variant="icon"
              icon="close"
              label={t('transitNetworkSource.action.close')}
              title={t('transitNetworkSource.action.close')}
              onClick={() => setIsLineNameEditorOpen(false)}
            />
          </div>
          <p className="transit-network-line-name-hint">
            {t('transitNetworkSource.lineName.hintPart1')}
            <code>sh2</code>
            {t('transitNetworkSource.lineName.hintPart2')}
            <code>bj1</code>
            {t('transitNetworkSource.lineName.hintPart3')}
            <code>sh2</code>
            {t('transitNetworkSource.lineName.hintPart4')}
          </p>
          <div className="transit-network-line-name-list">
            {projectLines.map((line, index) => (
              <label key={line.id}>
                <span>
                  <i style={{ backgroundColor: line.color }} aria-hidden="true" />
                  <strong>{line.lineKey}</strong>
                </span>
                <input
                  autoFocus={index === 0}
                  value={lineNameDraft[line.id]?.name ?? ''}
                  maxLength={120}
                  required={Boolean(lineNameDraft[line.id]?.secondaryName.trim())}
                  aria-label={t('transitNetworkSource.lineName.primaryAria', {
                    key: line.lineKey,
                  })}
                  placeholder={t('transitNetworkSource.lineName.primaryPlaceholder')}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setLineNameDraft((current) => ({
                      ...current,
                      [line.id]: {
                        name: value,
                        secondaryName: current[line.id]?.secondaryName ?? '',
                      },
                    }));
                  }}
                />
                <input
                  value={lineNameDraft[line.id]?.secondaryName ?? ''}
                  maxLength={120}
                  aria-label={t('transitNetworkSource.lineName.secondaryAria', {
                    key: line.lineKey,
                  })}
                  placeholder={t('transitNetworkSource.lineName.secondaryPlaceholder')}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setLineNameDraft((current) => ({
                      ...current,
                      [line.id]: {
                        name: current[line.id]?.name ?? '',
                        secondaryName: value,
                      },
                    }));
                  }}
                />
              </label>
            ))}
          </div>
          <div className="material-action-row">
            <button type="button" onClick={() => setIsLineNameEditorOpen(false)}>
              {t('transitNetworkSource.action.cancel')}
            </button>
            <Button type="submit" loading={isPersisting}>
              {isPersisting
                ? t('transitNetworkSource.action.saving')
                : t('transitNetworkSource.lineName.save')}
            </Button>
          </div>
        </PortaledModal>
      ) : null}

      {isStationNameEditorOpen && snapshot ? (
        <PortaledModal
          className="transit-network-station-name-dialog"
          as="form"
          onSubmit={(event) => {
            event.preventDefault();
            void saveStationNames();
          }}
          onBackdropClick={() => setIsStationNameEditorOpen(false)}
        >
          <div className="section-heading">
            <h2 id={`${studioId}-station-name-dialog-title`}>
              {t('transitNetworkSource.stationName.title')}
            </h2>
            <IconButton
              variant="icon"
              icon="close"
              label={t('transitNetworkSource.action.close')}
              title={t('transitNetworkSource.action.close')}
              onClick={() => setIsStationNameEditorOpen(false)}
            />
          </div>
          <div className="transit-network-station-name-list">
            {unnamedStations.map((station, index) => {
              const nearbyStationNames = listMaterialTransitNetworkNearbyStationNames(
                snapshot,
                station.id,
              );
              return (
                <div key={station.id} className="transit-network-station-name-row">
                  <div>
                    <strong>{station.id}</strong>
                    <span>
                      {nearbyStationNames.length
                        ? t('transitNetworkSource.stationName.nearby', {
                            names: nearbyStationNames.join(locale === 'en' ? ', ' : '、'),
                          })
                        : t('transitNetworkSource.stationName.nearbyUnavailable')}
                    </span>
                  </div>
                  <input
                    autoFocus={index === 0}
                    value={stationNameDraft[station.id]?.name ?? ''}
                    maxLength={160}
                    required={Boolean(stationNameDraft[station.id]?.secondaryName.trim())}
                    aria-label={t('transitNetworkSource.stationName.primaryAria', {
                      id: station.id,
                    })}
                    placeholder={t('transitNetworkSource.stationName.primaryPlaceholder')}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setStationNameDraft((current) => ({
                        ...current,
                        [station.id]: {
                          name: value,
                          secondaryName: current[station.id]?.secondaryName ?? '',
                        },
                      }));
                    }}
                  />
                  <input
                    value={stationNameDraft[station.id]?.secondaryName ?? ''}
                    maxLength={160}
                    aria-label={t('transitNetworkSource.stationName.secondaryAria', {
                      id: station.id,
                    })}
                    placeholder={t('transitNetworkSource.stationName.secondaryPlaceholder')}
                    onChange={(event) => {
                      const value = event.currentTarget.value;
                      setStationNameDraft((current) => ({
                        ...current,
                        [station.id]: {
                          name: current[station.id]?.name ?? '',
                          secondaryName: value,
                        },
                      }));
                    }}
                  />
                </div>
              );
            })}
          </div>
          <div className="material-action-row">
            <button type="button" onClick={() => setIsStationNameEditorOpen(false)}>
              {t('transitNetworkSource.action.cancel')}
            </button>
            <Button type="submit" loading={isPersisting}>
              {isPersisting
                ? t('transitNetworkSource.action.saving')
                : t('transitNetworkSource.stationName.save')}
            </Button>
          </div>
        </PortaledModal>
      ) : null}

      {isOpenMapDialogOpen ? (
        <PortaledModal
          className="transit-network-openmap-dialog"
          labelledBy={`${studioId}-openmap-dialog-title`}
          onBackdropClick={() => setIsOpenMapDialogOpen(false)}
        >
          <div className="section-heading">
            <h2 id={`${studioId}-openmap-dialog-title`}>
              {t('transitNetworkSource.openmap.title')}
            </h2>
            <IconButton
              variant="icon"
              icon="close"
              label={t('transitNetworkSource.action.close')}
              title={t('transitNetworkSource.action.close')}
              onClick={() => setIsOpenMapDialogOpen(false)}
            />
          </div>
          <p className="transit-network-openmap-hint">
            {t('transitNetworkSource.openmap.description')}
          </p>
          {isOpenMapCitiesLoading ? (
            <p className="transit-network-openmap-status" role="status">
              {t('transitNetworkSource.openmap.loading')}
            </p>
          ) : null}
          {openMapDialogError ? (
            <p className="transit-network-import-error" role="alert">
              {openMapDialogError}
            </p>
          ) : null}
          {openMapPendingBundle ? (
            <div className="transit-network-openmap-lines">
              <h3 className="transit-network-openmap-lines-title">
                {openMapPendingBundle.city?.name ?? openMapPendingBundle.city?.id} ·{' '}
                {t('transitNetworkSource.openmap.lineTitle')}
              </h3>
              <p className="transit-network-openmap-hint">
                {t('transitNetworkSource.openmap.lineHint')}
              </p>
              <fieldset className="transit-network-openmap-line-list">
                <legend className="transit-network-openmap-line-legend">
                  {t('transitNetworkSource.openmap.lineTitle')}
                </legend>
                {openMapLineChoices.map((line) => {
                  const checked = openMapSelectedLineKeys.includes(line.lineKey);
                  const modeLabel = t(
                    line.mode === 'metro'
                      ? 'transitNetworkSource.openmap.lineMode.metro'
                      : line.mode === 'tram'
                        ? 'transitNetworkSource.openmap.lineMode.tram'
                        : 'transitNetworkSource.openmap.lineMode.other',
                  );
                  return (
                    <label key={line.lineKey} className="transit-network-openmap-line">
                      <input
                        checked={checked}
                        disabled={isOpenMapCityLoading}
                        type="checkbox"
                        onChange={() =>
                          setOpenMapSelectedLineKeys((current) =>
                            checked
                              ? current.filter((lineKey) => lineKey !== line.lineKey)
                              : [...current, line.lineKey],
                          )
                        }
                      />
                      <span
                        aria-hidden="true"
                        className="transit-network-openmap-line-color"
                        style={{ background: line.color }}
                      />
                      <span className="transit-network-openmap-line-label">
                        <strong>{line.label}</strong>
                        {line.secondaryLabel ? <small>{line.secondaryLabel}</small> : null}
                      </span>
                      <em
                        className={`transit-network-openmap-line-mode is-${line.mode}`}
                        title={modeLabel}
                      >
                        {modeLabel}
                      </em>
                      <span className="transit-network-openmap-line-count">
                        {t('transitNetworkSource.summary.stationCount', {
                          count: line.stationCount,
                        })}
                      </span>
                    </label>
                  );
                })}
              </fieldset>
              <p className="transit-network-openmap-status" role="status">
                {openMapSelectedLineKeys.length
                  ? t('transitNetworkSource.openmap.lineSelectedCount', {
                      count: openMapSelectedLineKeys.length,
                    })
                  : t('transitNetworkSource.openmap.lineEmpty')}
              </p>
              <div className="material-action-row">
                <button type="button" onClick={cancelOpenMapLineSelection}>
                  {t('transitNetworkSource.openmap.lineBack')}
                </button>
                <Button
                  type="button"
                  loading={isOpenMapCityLoading}
                  disabled={!openMapSelectedLineKeys.length}
                  onClick={confirmOpenMapLineSelection}
                >
                  {isOpenMapCityLoading
                    ? t('transitNetworkSource.openmap.loading')
                    : t('transitNetworkSource.openmap.lineConfirm')}
                </Button>
              </div>
            </div>
          ) : null}
          {!openMapPendingBundle && openMapCities.length ? (
            <>
              <p className="transit-network-openmap-status">
                {t('transitNetworkSource.openmap.available', {
                  count: openMapCities.length,
                })}
                {/* 本地管理员联调：服务端目录接口返回 sourceKind='local-admin' 时标注数据来自本地源。 */}
                {openMapListSourceKind === 'local-admin' ? (
                  <>
                    {' · '}
                    <em className="transit-network-openmap-source-kind">
                      {t('transitNetworkSource.openmap.localAdminSource')}
                    </em>
                  </>
                ) : null}
              </p>
              <div
                className="transit-network-openmap-list"
                role="listbox"
                aria-label={t('transitNetworkSource.openmap.cityLabel')}
              >
                {openMapCities.map((city) => {
                  // 城市 chip 语义化：标准基线 / 完善中 / 待实拍 / 北京经典兜底各有一枚状态标记，
                  // 不再展示无意义的城市 id。
                  const readiness = city.localStyleReadiness ?? 'fallback';
                  const readinessLabel = t(
                    readiness === 'baseline'
                      ? 'transitNetworkSource.openmap.styleReadiness.baseline'
                      : readiness === 'implemented'
                        ? 'transitNetworkSource.openmap.styleReadiness.implemented'
                        : readiness === 'pending-evidence'
                          ? 'transitNetworkSource.openmap.styleReadiness.pending'
                          : 'transitNetworkSource.openmap.styleReadiness.fallback',
                  );
                  return (
                    <button
                      key={city.id}
                      type="button"
                      role="option"
                      aria-label={`${city.name} · ${readinessLabel}`}
                      aria-selected={city.id === selectedOpenMapCityId}
                      className={
                        city.id === selectedOpenMapCityId
                          ? 'transit-network-openmap-city is-active'
                          : 'transit-network-openmap-city'
                      }
                      disabled={isOpenMapCityLoading || !city.available}
                      onClick={() => setSelectedOpenMapCityId(city.id)}
                    >
                      <span className="transit-network-openmap-city-main">
                        <strong>{city.name}</strong>
                        <span className={`transit-network-openmap-city-style is-${readiness}`}>
                          {readinessLabel}
                        </span>
                      </span>
                      <span className="transit-network-openmap-city-meta">
                        {typeof city.stationCount === 'number'
                          ? t('transitNetworkSource.summary.stationCount', {
                              count: city.stationCount,
                            })
                          : null}
                        {city.status ? <em>{city.status}</em> : null}
                      </span>
                    </button>
                  );
                })}
              </div>
              <p className="transit-network-openmap-meta">
                {t('transitNetworkSource.openmap.license')} · {OPENMAP_LICENSE_NAME}
                {' · '}
                <a href={OPENMAP_LICENSE_URL} target="_blank" rel="noreferrer">
                  {OPENMAP_LICENSE_NAME}
                </a>
                {' · '}
                <a href={OPENMAP_OFFICIAL_SITE_URL} target="_blank" rel="noreferrer">
                  {t('transitNetworkSource.openmap.sourceLink')}
                </a>
              </p>
            </>
          ) : null}
          {!openMapPendingBundle ? (
            <div className="material-action-row">
              <button type="button" onClick={() => setIsOpenMapDialogOpen(false)}>
                {t('transitNetworkSource.action.cancel')}
              </button>
              <Button
                type="button"
                loading={isOpenMapCityLoading}
                disabled={!selectedOpenMapCityId}
                onClick={() => void loadOpenMapCity(selectedOpenMapCityId)}
              >
                {isOpenMapCityLoading
                  ? t('transitNetworkSource.openmap.loading')
                  : t('transitNetworkSource.openmap.confirm')}
              </Button>
            </div>
          ) : null}
        </PortaledModal>
      ) : null}

      {isOperatorPanelOpen && snapshot ? (
        <TransitNetworkOperatorPanel
          studioId={studioId}
          projectId={projectId}
          operators={operators}
          lineOptions={operatorLineOptions}
          readOnly={!canEditOperators}
          onClose={() => setIsOperatorPanelOpen(false)}
          onSave={(nextOperators) => setOperators(nextOperators)}
        />
      ) : null}

      {isProfilePanelOpen && snapshot ? (
        <TransitNetworkProfilePanel
          studioId={studioId}
          snapshot={snapshot}
          projectId={projectId}
          initialProfiles={stationProfiles}
          onClose={() => setIsProfilePanelOpen(false)}
          onSaved={(profiles) => {
            setStationProfiles(profiles);
            publishTransitNetworkProfilesChanged({ studioId, stationProfiles: profiles });
          }}
        />
      ) : null}
    </section>
  );
}
