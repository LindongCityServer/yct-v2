import type {
  MetroWayfindingElement,
  MetroWayfindingLayout,
  MetroWayfindingLayoutMode,
} from './metro-wayfinding';
import type { MetroWayfindingOperatorBrand } from './metro-operator-brand';
import type {
  MetroWayfindingImportPreview,
  MetroWayfindingImportSource,
  MetroWayfindingImportWarning,
} from './metro-wayfinding-import';

export const metroWayfindingCompositionChangedEventName =
  'yct:metro-wayfinding-composition-changed';

export type MetroWayfindingElementAction =
  | { type: 'add'; element: MetroWayfindingElement }
  | {
      type: 'duplicate';
      elementId: string;
      element: MetroWayfindingElement;
    }
  | { type: 'update'; elementId: string; patch: Partial<MetroWayfindingElement> }
  | {
      type: 'changeType';
      elementId: string;
      elementType: MetroWayfindingElement['type'];
    }
  | { type: 'remove'; elementId: string }
  | { type: 'move'; elementId: string; direction: 'up' | 'down' }
  | {
      type: 'combination-child-add';
      elementId: string;
      child: MetroWayfindingElement;
    }
  | {
      type: 'combination-child-update';
      elementId: string;
      childId: string;
      patch: Partial<MetroWayfindingElement>;
    }
  | {
      type: 'combination-child-duplicate';
      elementId: string;
      childId: string;
      child: MetroWayfindingElement;
    }
  | {
      type: 'combination-child-move';
      elementId: string;
      childId: string;
      direction: 'up' | 'down';
    }
  | {
      type: 'combination-child-remove';
      elementId: string;
      childId: string;
    }
  | {
      type: 'reorder';
      elementId: string;
      targetElementId: string;
      placement: 'before' | 'after';
    };

export type MetroWayfindingCompositionAction =
  | (MetroWayfindingElementAction & { rowIndex: number })
  | { type: 'reverse' }
  | { type: 'replace'; layout: MetroWayfindingLayout }
  /** 工作台左树 / 画布发起的选中同步；不修改版式。 */
  | { type: 'select'; rowIndex: number; elementId: string };

export interface MetroWayfindingCompositionChangedPayload {
  editorId: string;
  action: MetroWayfindingCompositionAction;
}

export interface ExternalWayfindingProjectSelectedPayload {
  editorId: string;
  files: Array<{ name: string; size: number }>;
}

export interface ExternalWayfindingProjectParsedPayload {
  editorId: string;
  preview: MetroWayfindingImportPreview;
}

export interface ExternalWayfindingConversionWarningsRaisedPayload {
  editorId: string;
  source: MetroWayfindingImportSource;
  warnings: MetroWayfindingImportWarning[];
}

export interface MetroWayfindingProjectImportedPayload {
  editorId: string;
  preview: MetroWayfindingImportPreview;
}

export interface ExternalWayfindingImportFailedPayload {
  editorId: string;
  message: string;
}

export type MetroWayfindingImportLifecycleEvent =
  | {
      type: 'ExternalWayfindingProjectSelected';
      payload: ExternalWayfindingProjectSelectedPayload;
    }
  | {
      type: 'ExternalWayfindingProjectParsed';
      payload: ExternalWayfindingProjectParsedPayload;
    }
  | {
      type: 'ExternalWayfindingConversionWarningsRaised';
      payload: ExternalWayfindingConversionWarningsRaisedPayload;
    }
  | {
      type: 'MetroWayfindingProjectImported';
      payload: MetroWayfindingProjectImportedPayload;
    }
  | {
      type: 'ExternalWayfindingImportFailed';
      payload: ExternalWayfindingImportFailedPayload;
    };

export const metroWayfindingImportLifecycleEventName = 'yct:metro-wayfinding-import-lifecycle';

/**
 * 编辑器只读快照：用于把「插入建议」「宽度警告」等面板抽离到编辑器之外的宿主容器渲染。
 *
 * 为什么需要它：宽屏布局下这些面板要显示在页面右侧的预览面板下方，而预览面板是编辑器组件的
 * 兄弟节点，无法通过 props 拿到编辑器内部 state。这里沿用事件总线解耦——编辑器只负责广播快照，
 * 宿主只负责渲染，编辑器主代码无需感知宿主存在。
 */
export interface MetroWayfindingInspectorSnapshot {
  editorId: string;
  layout: MetroWayfindingLayout;
  /** 当前选中元素所在行（vertical 恒为 0）。 */
  rowIndex: number;
  selectedElementId: string;
  canvasWidth: number;
  canvasHeight: number;
  disabled: boolean;
  lineColorOptions: Array<{ value: string; label: string; aliases?: string[] }>;
  /**
   * 当前线路的运营单位品牌（wordmark / logo）。可选：
   * - 没有运营单位数据时缺省，Inspector 不渲染「运营单位标志」插入区；
   * - 宿主用它渲染插入建议时无需再单独取一遍数据。
   */
  operatorBrand?: MetroWayfindingOperatorBrand;
}

export const metroWayfindingInspectorSnapshotEventName = 'yct:metro-wayfinding-inspector-snapshot';

/*
  按 editorId 留存最近一次快照。

  为什么需要：这个通道是一次性的 window 事件，而 Inspector 会在断点切换时**换宿主重挂载**
  （预览轨道 ↔ 编辑器内部）。重挂载后它重新订阅，但编辑器只在自身 state 变化时才广播，
  而「Inspector 换了位置」并不属于编辑器的 state 变化——于是 Inspector 会一直收不到快照，
  整块消失，直到用户下次编辑才重新出现（表现为「变换布局时面板消失」而不是就地更新）。

  留存最近一份快照并在订阅时立即补发，重挂载后即可当场恢复。
  顺带也消除了挂载顺序的敏感性：首次加载时编辑器可能先广播完、Inspector 才开始订阅。
*/
const latestInspectorSnapshots = new Map<string, MetroWayfindingInspectorSnapshot>();

export function publishMetroWayfindingInspectorSnapshot(
  snapshot: MetroWayfindingInspectorSnapshot,
): void {
  latestInspectorSnapshots.set(snapshot.editorId, snapshot);
  window.dispatchEvent(
    new CustomEvent<MetroWayfindingInspectorSnapshot>(metroWayfindingInspectorSnapshotEventName, {
      detail: snapshot,
    }),
  );
}

export function subscribeMetroWayfindingInspectorSnapshot(
  editorId: string,
  listener: (snapshot: MetroWayfindingInspectorSnapshot) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const detail = (event as CustomEvent<MetroWayfindingInspectorSnapshot>).detail;
    if (detail?.editorId === editorId) {
      listener(detail);
    }
  };
  // 补发：让晚于广播才订阅的一方（重挂载 / 挂载顺序靠后）也能拿到当前快照。
  const latest = latestInspectorSnapshots.get(editorId);
  if (latest) listener(latest);
  window.addEventListener(metroWayfindingInspectorSnapshotEventName, handleEvent);
  return () => window.removeEventListener(metroWayfindingInspectorSnapshotEventName, handleEvent);
}

export function dispatchMetroWayfindingCompositionAction(
  payload: MetroWayfindingCompositionChangedPayload,
): void {
  window.dispatchEvent(
    new CustomEvent<MetroWayfindingCompositionChangedPayload>(
      metroWayfindingCompositionChangedEventName,
      { detail: payload },
    ),
  );
}

export function subscribeMetroWayfindingCompositionActions(
  editorId: string,
  listener: (action: MetroWayfindingCompositionAction) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const detail = (event as CustomEvent<MetroWayfindingCompositionChangedPayload>).detail;
    if (detail?.editorId === editorId) {
      listener(detail.action);
    }
  };
  window.addEventListener(metroWayfindingCompositionChangedEventName, handleEvent);
  return () => window.removeEventListener(metroWayfindingCompositionChangedEventName, handleEvent);
}

export function publishMetroWayfindingImportLifecycleEvent(
  event: MetroWayfindingImportLifecycleEvent,
): void {
  window.dispatchEvent(
    new CustomEvent<MetroWayfindingImportLifecycleEvent>(metroWayfindingImportLifecycleEventName, {
      detail: event,
    }),
  );
}

export function subscribeMetroWayfindingImportLifecycleEvents(
  editorId: string,
  listener: (event: MetroWayfindingImportLifecycleEvent) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const detail = (event as CustomEvent<MetroWayfindingImportLifecycleEvent>).detail;
    if (detail?.payload.editorId === editorId) {
      listener(detail);
    }
  };
  window.addEventListener(metroWayfindingImportLifecycleEventName, handleEvent);
  return () => window.removeEventListener(metroWayfindingImportLifecycleEventName, handleEvent);
}

/**
 * 工作台命令：工具栏与全局属性需要驱动编辑器内部动作（打开模板库、清空元素、切换版式），
 * 但这些动作依赖编辑器内部状态，不能由宿主直接改写 layout。沿用事件总线，保持编辑器不变。
 */
export type MetroWayfindingWorkspaceCommand =
  | { type: 'open-project-dialog'; view?: 'examples' | 'import' }
  | { type: 'close-project-dialog' }
  | { type: 'clear-layout' }
  | { type: 'set-layout-mode'; mode: MetroWayfindingLayoutMode }
  /** 模板库工具条：切换工作台数据来源（服务器线网 ↔ 自定义项目）。 */
  | { type: 'toggle-transit-source' }
  /** 模板库工具条：打开工作台的数据来源设置弹窗。 */
  | { type: 'open-data-source-dialog' };

export interface MetroWayfindingWorkspaceCommandPayload {
  editorId: string;
  command: MetroWayfindingWorkspaceCommand;
}

export const metroWayfindingWorkspaceCommandEventName = 'yct:metro-wayfinding-workspace-command';

export function dispatchMetroWayfindingWorkspaceCommand(
  payload: MetroWayfindingWorkspaceCommandPayload,
): void {
  window.dispatchEvent(
    new CustomEvent<MetroWayfindingWorkspaceCommandPayload>(
      metroWayfindingWorkspaceCommandEventName,
      { detail: payload },
    ),
  );
}

export function subscribeMetroWayfindingWorkspaceCommands(
  editorId: string,
  listener: (command: MetroWayfindingWorkspaceCommand) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const detail = (event as CustomEvent<MetroWayfindingWorkspaceCommandPayload>).detail;
    if (detail?.editorId === editorId) {
      listener(detail.command);
    }
  };
  window.addEventListener(metroWayfindingWorkspaceCommandEventName, handleEvent);
  return () => window.removeEventListener(metroWayfindingWorkspaceCommandEventName, handleEvent);
}

/**
 * 工作台数据来源上下文：模板库工具条（位于编辑器内核）需要显示「当前来源 + 点击切换」，
 * 但数据来源状态只存在于宿主（工作台 / 物料工作室），且编辑器内核由宿主创建后再作为 children
 * 交给工作台渲染，两者没有直接的 props 通道。
 *
 * 沿用与 Inspector 快照相同的事件总线方案：工作台发布「留存快照 + 订阅补发」，
 * 编辑器内核只读不写，数据来源状态不会因此塞进编辑器 props。
 */
export type MetroWayfindingTransitSource = 'server' | 'rmp';
export type MetroWayfindingTransitSourceOrigin = 'none' | 'sample' | 'imported' | 'openmap';

export interface MetroWayfindingDataSourceContext {
  editorId: string;
  /** 服务器线网 / 自定义项目。 */
  transitSource: MetroWayfindingTransitSource;
  /** 自定义项目的具体来源；服务器线网时恒为 none。 */
  transitSourceOrigin: MetroWayfindingTransitSourceOrigin;
  /**
   * 当前线网对应的城市（仅示例线网 / CGo OpenMap 官方城市有值）。
   * 模板库据此提供「本地样式还原」：沈阳以外城市默认按北京经典样式还原。
   */
  cityId?: string;
  cityName?: string;
  /** 宿主是否提供切换回调；没有时模板库里的切换入口禁用。 */
  canToggle: boolean;
}

export const metroWayfindingDataSourceContextEventName = 'yct:metro-wayfinding-data-source-context';

const latestDataSourceContexts = new Map<string, MetroWayfindingDataSourceContext>();

export function publishMetroWayfindingDataSourceContext(
  context: MetroWayfindingDataSourceContext,
): void {
  latestDataSourceContexts.set(context.editorId, context);
  window.dispatchEvent(
    new CustomEvent<MetroWayfindingDataSourceContext>(metroWayfindingDataSourceContextEventName, {
      detail: context,
    }),
  );
}

export function subscribeMetroWayfindingDataSourceContext(
  editorId: string,
  listener: (context: MetroWayfindingDataSourceContext) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const detail = (event as CustomEvent<MetroWayfindingDataSourceContext>).detail;
    if (detail?.editorId === editorId) {
      listener(detail);
    }
  };
  // 补发最近一次上下文：模板库弹窗晚于工作台挂载时也能立即拿到当前数据来源。
  const latest = latestDataSourceContexts.get(editorId);
  if (latest) listener(latest);
  window.addEventListener(metroWayfindingDataSourceContextEventName, handleEvent);
  return () => window.removeEventListener(metroWayfindingDataSourceContextEventName, handleEvent);
}
