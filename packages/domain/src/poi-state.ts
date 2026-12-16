import type { PoiSubmissionStatus } from '@yct/contracts';
import type { StateTransitionResult } from './content-state';

const poiSubmissionTransitions: Record<PoiSubmissionStatus, PoiSubmissionStatus[]> = {
  draft: ['pending_review', 'archived'],
  pending_review: ['approved', 'rejected', 'archived'],
  approved: ['published', 'archived'],
  rejected: ['draft', 'archived'],
  published: ['archived'],
  archived: [],
};

export function transitionPoiSubmissionStatus(
  current: PoiSubmissionStatus,
  next: PoiSubmissionStatus,
): StateTransitionResult<PoiSubmissionStatus> {
  if (!isPoiSubmissionStatus(current)) {
    return {
      ok: false,
      status: current,
      reason: `POI 投稿状态不合法：${String(current)}`,
    };
  }

  if (current === next) {
    return { ok: true, status: next };
  }

  if (!poiSubmissionTransitions[current].includes(next)) {
    return {
      ok: false,
      status: current,
      reason: `POI 投稿不能从 ${current} 转换到 ${next}`,
    };
  }

  return { ok: true, status: next };
}

function isPoiSubmissionStatus(value: unknown): value is PoiSubmissionStatus {
  return typeof value === 'string' && Object.hasOwn(poiSubmissionTransitions, value);
}
