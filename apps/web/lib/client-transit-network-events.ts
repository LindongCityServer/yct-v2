import type {
  MaterialTransitNetworkOperators,
  MaterialTransitNetworkSnapshot,
  MaterialTransitStationProfile,
} from '@yct/contracts';

export type TransitNetworkSourceKind = 'server' | 'rmp';
export type TransitNetworkSourceChangeReason =
  'initialization' | 'selection' | 'project-import' | 'project-removal' | 'openmap-load';

/**
 * 自定义线网的来源：
 * - `sample` 是画廊示例线网（RMP 沈阳）；
 * - `imported` 是用户自己导入的 RMP / OpenMap 文件；
 * - `openmap` 是从 CGo OpenMap 官方源加载的城市（只读快照，不写用户项目）。
 * 线路选项需要按它区分不同来源，避免不同来源的线路混在一起。
 */
export type TransitNetworkProjectOrigin = 'none' | 'sample' | 'imported' | 'openmap';

export interface TransitNetworkSourceChangedPayload {
  studioId: string;
  source: TransitNetworkSourceKind;
  reason: TransitNetworkSourceChangeReason;
  snapshot?: MaterialTransitNetworkSnapshot;
  clearSnapshot?: boolean;
  projectOrigin?: TransitNetworkProjectOrigin;
  /** 随线网一起就位的运营单位资料（示例线网 / 官方城市 / 已存项目）。 */
  operators?: MaterialTransitNetworkOperators;
  /**
   * 当前线网对应的城市（仅示例线网与 CGo OpenMap 官方城市有值）：
   * - 示例线网固定是沈阳（`shenyang`）；
   * - 官方城市是城市目录 id / 中文名（加载城市时由来源面板下发）；
   * - 用户导入工程 / 服务器线网没有城市概念，字段缺省。
   *
   * 物料工作台据此判断「沈阳以外」：非导视牌模板要提示暂不支持还原当地样式，
   * 导视牌模板库据此提供本地样式还原选项（默认北京经典）。
   */
  cityId?: string;
  cityName?: string;
}

export interface TransitNetworkImportSucceededPayload {
  studioId: string;
  fileName: string;
  snapshot: MaterialTransitNetworkSnapshot;
}

export interface TransitNetworkImportFailedPayload {
  studioId: string;
  fileName: string;
  message: string;
}

export interface TransitNetworkProjectSnapshotChangedPayload {
  studioId: string;
  snapshot: MaterialTransitNetworkSnapshot;
  /** 快照保存后顺带同步的运营单位资料（未修改时等于当前值）。 */
  operators?: MaterialTransitNetworkOperators;
}

/** 自定义线网的运营单位资料保存后广播；导视牌编辑器据此刷新可选品牌。 */
export interface TransitNetworkOperatorsChangedPayload {
  studioId: string;
  operators: MaterialTransitNetworkOperators;
}

export interface TransitNetworkLineNameEditorRequestedPayload {
  studioId: string;
}

/** 车站资料（出口/结构）保存后广播；物料工作台据此重算模板空位。 */
export interface TransitNetworkProfilesChangedPayload {
  studioId: string;
  stationProfiles: MaterialTransitStationProfile[];
}

const sourceChangedEventName = 'yct:transit-network-source-changed';
const importSucceededEventName = 'yct:transit-network-import-succeeded';
const importFailedEventName = 'yct:transit-network-import-failed';
const projectSnapshotChangedEventName = 'yct:transit-network-project-snapshot-changed';
const operatorsChangedEventName = 'yct:transit-network-operators-changed';
const lineNameEditorRequestedEventName = 'yct:transit-network-line-name-editor-requested';
const profilesChangedEventName = 'yct:transit-network-profiles-changed';

export function publishTransitNetworkSourceChanged(
  payload: TransitNetworkSourceChangedPayload,
): void {
  window.dispatchEvent(new CustomEvent(sourceChangedEventName, { detail: payload }));
}

export function publishTransitNetworkImportSucceeded(
  payload: TransitNetworkImportSucceededPayload,
): void {
  window.dispatchEvent(new CustomEvent(importSucceededEventName, { detail: payload }));
}

export function publishTransitNetworkImportFailed(
  payload: TransitNetworkImportFailedPayload,
): void {
  window.dispatchEvent(new CustomEvent(importFailedEventName, { detail: payload }));
}

export function publishTransitNetworkProjectSnapshotChanged(
  payload: TransitNetworkProjectSnapshotChangedPayload,
): void {
  window.dispatchEvent(new CustomEvent(projectSnapshotChangedEventName, { detail: payload }));
}

export function publishTransitNetworkOperatorsChanged(
  payload: TransitNetworkOperatorsChangedPayload,
): void {
  window.dispatchEvent(new CustomEvent(operatorsChangedEventName, { detail: payload }));
}

export function publishTransitNetworkLineNameEditorRequested(
  payload: TransitNetworkLineNameEditorRequestedPayload,
): void {
  window.dispatchEvent(new CustomEvent(lineNameEditorRequestedEventName, { detail: payload }));
}

export function publishTransitNetworkProfilesChanged(
  payload: TransitNetworkProfilesChangedPayload,
): void {
  window.dispatchEvent(new CustomEvent(profilesChangedEventName, { detail: payload }));
}

export function subscribeTransitNetworkSourceChanged(
  studioId: string,
  listener: (payload: TransitNetworkSourceChangedPayload) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const payload = (event as CustomEvent<TransitNetworkSourceChangedPayload>).detail;
    if (payload?.studioId === studioId) listener(payload);
  };
  window.addEventListener(sourceChangedEventName, handleEvent);
  return () => window.removeEventListener(sourceChangedEventName, handleEvent);
}

export function subscribeTransitNetworkProjectSnapshotChanged(
  studioId: string,
  listener: (payload: TransitNetworkProjectSnapshotChangedPayload) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const payload = (event as CustomEvent<TransitNetworkProjectSnapshotChangedPayload>).detail;
    if (payload?.studioId === studioId) listener(payload);
  };
  window.addEventListener(projectSnapshotChangedEventName, handleEvent);
  return () => window.removeEventListener(projectSnapshotChangedEventName, handleEvent);
}

export function subscribeTransitNetworkOperatorsChanged(
  studioId: string,
  listener: (payload: TransitNetworkOperatorsChangedPayload) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const payload = (event as CustomEvent<TransitNetworkOperatorsChangedPayload>).detail;
    if (payload?.studioId === studioId) listener(payload);
  };
  window.addEventListener(operatorsChangedEventName, handleEvent);
  return () => window.removeEventListener(operatorsChangedEventName, handleEvent);
}

export function subscribeTransitNetworkLineNameEditorRequested(
  studioId: string,
  listener: () => void,
): () => void {
  const handleEvent = (event: Event) => {
    const payload = (event as CustomEvent<TransitNetworkLineNameEditorRequestedPayload>).detail;
    if (payload?.studioId === studioId) listener();
  };
  window.addEventListener(lineNameEditorRequestedEventName, handleEvent);
  return () => window.removeEventListener(lineNameEditorRequestedEventName, handleEvent);
}

export function subscribeTransitNetworkProfilesChanged(
  studioId: string,
  listener: (payload: TransitNetworkProfilesChangedPayload) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const payload = (event as CustomEvent<TransitNetworkProfilesChangedPayload>).detail;
    if (payload?.studioId === studioId) listener(payload);
  };
  window.addEventListener(profilesChangedEventName, handleEvent);
  return () => window.removeEventListener(profilesChangedEventName, handleEvent);
}
