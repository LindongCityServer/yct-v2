import { LIVE_NAVIGATION_CONFIG } from './live-config';

/**
 * 自动重新规划的纯策略函数（冷却 / 5 分钟次数 / 重算中 / 失败退避）。
 *
 * 设计依据：docs/MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md（v3）§3.4。
 * 状态只含数组与数字/布尔，可序列化，可直接放在 ref / state 里：
 *   const next = recordLiveReplanAttempt(state, nowMs);
 *   ... 请求结束：recordLiveReplanSuccess / recordLiveReplanFailure
 * 触发顺序建议（由 stage 编排）：
 *   已到达 → 不重算；偏航且位置新鲜 → canTriggerLiveReplan → 若 allowed 则 recordLiveReplanAttempt
 *   → 发请求 → 成功 recordLiveReplanSuccess / 失败 recordLiveReplanFailure。
 * 「到达优先」「位置过期/离线/暂停不重算」「重算请求超时按失败」由调用方在调用本模块前后保证。
 * 手动「重新规划」不经过本策略，始终可用。
 */

export interface LiveReplanState {
  /** 已记录的自动重算尝试时间戳（ms，升序）；用于滑动窗口次数限制，不做裁剪。 */
  attempts: number[];
  /** 最近一次尝试时间（ms），用于冷却。 */
  lastAttemptAt?: number;
  /** 最近一次失败时间（ms），用于失败退避；成功后清空。 */
  lastFailureAt?: number;
  /** 最近一次成功时间（ms），仅作记录。 */
  lastSuccessAt?: number;
  /** 是否有自动重算在途（在途期间不重复触发）。 */
  replanning: boolean;
}

export type LiveReplanBlockReason = 'replanning' | 'cooldown' | 'attemptLimit' | 'failureBackoff';

export interface LiveReplanGateOptions {
  /** 当前时间（ms）。 */
  nowMs: number;
  /** 覆盖冷却（ms）；默认取 live-config。 */
  cooldownMs?: number;
  /** 覆盖窗口内最多次数；默认取 live-config。 */
  maxAttempts?: number;
  /** 覆盖滑动窗口长度（ms）；默认取 live-config。 */
  windowMs?: number;
  /** 覆盖失败退避（ms）；默认取 live-config。 */
  failureBackoffMs?: number;
  /** 覆盖 state.replanning（例如调用方另有在途标记）；未传时取 state.replanning。 */
  replanning?: boolean;
}

export interface LiveReplanGateResult {
  allowed: boolean;
  /** 不允许时的原因；allowed=true 时缺省。 */
  reason?: LiveReplanBlockReason;
  /** 当前滑动窗口内已记录的尝试次数（不含尚未记录的新尝试）。 */
  attemptsInWindow: number;
  /** 冷却/失败退避/次数窗口剩余等待时间（ms）；允许时为 0。 */
  remainingMs: number;
  /** 下次允许自动重算的最早时间（ms）；允许时等于 nowMs。 */
  retryAtMs: number;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function normalizeNow(nowMs: number | undefined): number {
  return isFiniteNumber(nowMs) ? nowMs : Date.now();
}

/** 归一化状态：补齐缺省字段、丢弃非法时间戳、attempts 升序；不修改入参。 */
function normalizeReplanState(state: LiveReplanState | undefined): LiveReplanState {
  if (!state) return createLiveReplanState();
  const attempts = Array.isArray(state.attempts)
    ? state.attempts.filter((value) => isFiniteNumber(value)).sort((left, right) => left - right)
    : [];
  const normalized: LiveReplanState = {
    attempts,
    replanning: state.replanning === true,
  };
  // 缺省的可选字段不落 undefined key，保证 JSON 往返后对象形状稳定。
  if (isFiniteNumber(state.lastAttemptAt)) normalized.lastAttemptAt = state.lastAttemptAt;
  if (isFiniteNumber(state.lastFailureAt)) normalized.lastFailureAt = state.lastFailureAt;
  if (isFiniteNumber(state.lastSuccessAt)) normalized.lastSuccessAt = state.lastSuccessAt;
  return normalized;
}

/** 初始自动重算状态（可直接作为 ref 初值，也可把 state 传 undefined）。 */
export function createLiveReplanState(): LiveReplanState {
  return {
    attempts: [],
    replanning: false,
  };
}

/** 当前滑动窗口内的尝试时间戳（升序）。 */
export function getLiveReplanAttemptsInWindow(
  state: LiveReplanState | undefined,
  nowMs: number,
  windowMs: number = LIVE_NAVIGATION_CONFIG.replan.windowMs,
): number[] {
  const current = normalizeReplanState(state);
  const now = normalizeNow(nowMs);
  const window = isFiniteNumber(windowMs)
    ? Math.max(0, windowMs)
    : LIVE_NAVIGATION_CONFIG.replan.windowMs;
  return current.attempts.filter((attempt) => now - attempt < window);
}

/**
 * 判断此刻能否触发自动重新规划。
 * 依次检查：在途（replanning）→ 冷却（cooldown）→ 失败退避（failureBackoff）→ 窗口次数（attemptLimit）。
 * 多项同时阻塞时返回“等待最久”的那一项，`retryAtMs` 为所有约束都满足的最早时间。
 */
export function canTriggerLiveReplan(
  state: LiveReplanState | undefined,
  options: LiveReplanGateOptions,
): LiveReplanGateResult {
  const config = LIVE_NAVIGATION_CONFIG.replan;
  const current = normalizeReplanState(state);
  const nowMs = normalizeNow(options.nowMs);
  const cooldownMs = isFiniteNumber(options.cooldownMs)
    ? Math.max(0, options.cooldownMs)
    : config.cooldownMs;
  const windowMs = isFiniteNumber(options.windowMs)
    ? Math.max(0, options.windowMs)
    : config.windowMs;
  const maxAttempts = isFiniteNumber(options.maxAttempts)
    ? Math.max(1, Math.floor(options.maxAttempts))
    : config.maxAttempts;
  const failureBackoffMs = isFiniteNumber(options.failureBackoffMs)
    ? Math.max(0, options.failureBackoffMs)
    : config.failureBackoffMs;
  const replanning = options.replanning ?? current.replanning;
  const attemptsInWindow = getLiveReplanAttemptsInWindow(current, nowMs, windowMs);

  if (replanning) {
    return {
      allowed: false,
      reason: 'replanning',
      attemptsInWindow: attemptsInWindow.length,
      remainingMs: 0,
      retryAtMs: nowMs,
    };
  }

  const blockers: Array<{ reason: LiveReplanBlockReason; retryAtMs: number }> = [];
  if (current.lastAttemptAt !== undefined) {
    const retryAtMs = current.lastAttemptAt + cooldownMs;
    if (nowMs < retryAtMs) blockers.push({ reason: 'cooldown', retryAtMs });
  }
  if (current.lastFailureAt !== undefined && failureBackoffMs > 0) {
    const retryAtMs = current.lastFailureAt + failureBackoffMs;
    if (nowMs < retryAtMs) blockers.push({ reason: 'failureBackoff', retryAtMs });
  }
  if (attemptsInWindow.length >= maxAttempts) {
    const oldestAttempt = attemptsInWindow[0]!;
    blockers.push({ reason: 'attemptLimit', retryAtMs: oldestAttempt + windowMs });
  }

  if (blockers.length > 0) {
    // 多项同时阻塞：取等待最久的一项（并列时保持检查顺序 cooldown → failureBackoff → attemptLimit）。
    const chosen = blockers.reduce((selected, blocker) =>
      blocker.retryAtMs > selected.retryAtMs ? blocker : selected,
    );
    return {
      allowed: false,
      reason: chosen.reason,
      attemptsInWindow: attemptsInWindow.length,
      remainingMs: Math.max(0, chosen.retryAtMs - nowMs),
      retryAtMs: chosen.retryAtMs,
    };
  }

  return {
    allowed: true,
    attemptsInWindow: attemptsInWindow.length,
    remainingMs: 0,
    retryAtMs: nowMs,
  };
}

/**
 * 记录一次自动重算尝试（在发出请求/触发时调用）：写入尝试时间、冷却起点，并标记 replanning=true。
 * 返回新状态，不修改入参。
 */
export function recordLiveReplanAttempt(
  state: LiveReplanState | undefined,
  nowMs: number,
): LiveReplanState {
  const current = normalizeReplanState(state);
  const attemptedAt = normalizeNow(nowMs);
  return {
    ...current,
    attempts: [...current.attempts, attemptedAt].sort((left, right) => left - right),
    lastAttemptAt: attemptedAt,
    replanning: true,
  };
}

/** 单独设置/清除“重算在途”标记（例如手动重算、取消在途请求时）。返回新状态。 */
export function setLiveReplanning(
  state: LiveReplanState | undefined,
  replanning: boolean,
): LiveReplanState {
  return {
    ...normalizeReplanState(state),
    replanning: replanning === true,
  };
}

/**
 * 记录自动重算失败：清除在途标记，写入失败时间以触发更长的失败退避（默认 60s）。
 * 失败的那次尝试已由 recordLiveReplanAttempt 计入 5 分钟次数上限。返回新状态。
 */
export function recordLiveReplanFailure(
  state: LiveReplanState | undefined,
  nowMs: number,
): LiveReplanState {
  const current = normalizeReplanState(state);
  return {
    ...current,
    replanning: false,
    lastFailureAt: normalizeNow(nowMs),
  };
}

/**
 * 记录重算成功：清除在途标记、失败退避与滑动窗口内的尝试次数，写入成功时间。
 * 成功后的偏航属于新的导航过程，不应消耗 5 分钟自动重算预算，否则驾驶中会退化成手动重算。
 */
export function recordLiveReplanSuccess(
  state: LiveReplanState | undefined,
  nowMs: number,
): LiveReplanState {
  // 用解构而非 lastFailureAt: undefined，避免序列化后多出 undefined key。
  const { lastFailureAt: _clearedFailure, ...current } = normalizeReplanState(state);
  return {
    ...current,
    attempts: [],
    replanning: false,
    lastSuccessAt: normalizeNow(nowMs),
  };
}

/** 重算 mode 选择与触发策略同属自动重算；从 live-progress 再导出，方便调用方只引一个模块。 */
export { pickLiveReplanMode } from './live-progress';
