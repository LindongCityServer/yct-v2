import { transitLineDraftSchema, type TransitLineDraftInput } from '@yct/schemas';
import { formatTransitLineDraftError } from './transit-line-draft-error';

// 仅在当前标签页把表单交给地图工作台。正式保存仍校验至少两站。
const mapDraftSchema = transitLineDraftSchema.extend({
  stationSourceIds: transitLineDraftSchema.shape.stationSourceIds.element.array().max(256),
  routeNodes: transitLineDraftSchema.shape.routeNodes.unwrap().element.array().max(512).optional(),
});

function draftKey(revisionId: string) {
  return `yct.transit.new-line.v1:${revisionId}`;
}

export function storeNewTransitLine(revisionId: string, draft: unknown): string | null {
  const parsed = mapDraftSchema.safeParse(draft);
  if (!parsed.success) return formatTransitLineDraftError(parsed.error, 'create');
  try {
    window.sessionStorage.setItem(draftKey(revisionId), JSON.stringify(parsed.data));
    return null;
  } catch {
    return '无法暂存线路，请允许此页面使用会话存储后重试。';
  }
}

export function readNewTransitLine(revisionId: string): TransitLineDraftInput | undefined {
  try {
    const raw = window.sessionStorage.getItem(draftKey(revisionId));
    return raw ? mapDraftSchema.safeParse(JSON.parse(raw)).data : undefined;
  } catch {
    return undefined;
  }
}

export function clearNewTransitLine(revisionId: string): void {
  try {
    window.sessionStorage.removeItem(draftKey(revisionId));
  } catch {
    // 已完成的服务端保存不依赖浏览器清理成功。
  }
}
