/**
 * 导航实时位置的状态/新鲜度纯逻辑。
 *
 * 这个文件不依赖 Node 或数据库模块，服务端窄接口、前端轮询与校验脚本共用同一套判定：
 * - ready：在线且 ageMs ≤ staleAfterMs；ageMs 落在 warnAfterMs ~ staleAfterMs 之间只算“警告”，仍为 ready；
 * - stale：在线但 ageMs > staleAfterMs；
 * - offline：玩家当前不在线，可带最后已知坐标；
 * - no_record：位置源正常，但当前账号还没有位置记录；
 * - unavailable：位置源不是 ready、同步失败，或记录缺少可用的 observedAt。
 *
 * 任何旧位置都不会被静默标成 ready；客户端必须以 status 为准决定能否开始/继续实时导航，
 * stale 仅表示“超过 staleAfterMs”这一年龄事实。
 */

export type LiveLocationStatus = 'ready' | 'stale' | 'offline' | 'no_record' | 'unavailable';
export type LiveLocationPresence = 'online' | 'offline';
export type LiveLocationSourceStatus = 'ready' | 'not_configured' | 'unavailable';
/** 前端展示用的新鲜度分档：fresh ≤ warn；warn 仍为 ready；stale > staleAfterMs。 */
export type LiveLocationFreshnessLevel = 'fresh' | 'warn' | 'stale';

export interface LiveLocationFreshness {
  /** 超过该时长开始提示“位置可能不是最新”，但仍是 ready。 */
  warnAfterMs: number;
  /** 超过该时长视为过期（stale），不再用于实时导航。 */
  staleAfterMs: number;
}

export interface LiveLocation {
  status: LiveLocationStatus;
  playerName?: string;
  x?: number;
  z?: number;
  /** Independent player-facing heading. 0 is north, east is -90 degrees. */
  heading?: number;
  rotationRadians?: number;
  presence?: LiveLocationPresence;
  observedAt?: string;
  lastSeenAt?: string;
  /** 服务器评估时刻（checkedAt）减去 observedAt；未来时间戳按 0 处理。 */
  ageMs?: number;
  /** 超过 staleAfterMs；无法读取 observedAt 时保守为 true。 */
  stale?: boolean;
  sourceStatus?: LiveLocationSourceStatus;
  /** 服务器评估时刻（ISO），ageMs 与 freshness 均以此为基准。 */
  checkedAt: string;
  freshness: LiveLocationFreshness;
  /** 非 ready 状态下的人类可读说明；ready 不带 message。 */
  message?: string;
}

export interface LiveLocationResponse {
  live: LiveLocation;
}

/** 只描述本人记录里参与状态判定的字段；玩家位置存储记录可结构化传入。 */
export interface LiveLocationRecordInput {
  playerName: string;
  x: number;
  z: number;
  heading?: number;
  rotationRadians?: number;
  presence: LiveLocationPresence;
  observedAt: string;
  lastSeenAt: string;
}

export interface BuildLiveLocationInput {
  /** 当前登录并验证过的服务器账号名；只会在快照中取这个账号对应的那一条记录。 */
  playerName: string;
  /** 玩家位置快照中的全部记录；本函数只返回本人一条，不暴露其他玩家。 */
  locations: readonly LiveLocationRecordInput[];
  /** 本次实时同步/位置源状态；非 ready 一律返回 unavailable。 */
  sourceStatus: LiveLocationSourceStatus;
  /** 服务器当前时间（毫秒），用于 checkedAt、ageMs 与新鲜度判定。 */
  nowMs: number;
  freshness: LiveLocationFreshness;
}

/** 按“超过 staleAfterMs 才算过期”的口径给出前端展示档位（warn 仍属于 ready）。 */
export function getLiveLocationFreshnessLevel(
  ageMs: number,
  freshness: Pick<LiveLocationFreshness, 'warnAfterMs' | 'staleAfterMs'>,
): LiveLocationFreshnessLevel {
  if (!Number.isFinite(ageMs) || ageMs > freshness.staleAfterMs) {
    return 'stale';
  }
  if (ageMs > freshness.warnAfterMs) {
    return 'warn';
  }
  return 'fresh';
}

/**
 * 由本人位置记录与位置源状态算出窄接口响应里的 `live` 对象。
 * 纯函数：不读配置、不读文件、不写日志，便于服务端/前端/测试复用同一口径。
 */
export function buildLiveLocation(input: BuildLiveLocationInput): LiveLocation {
  const checkedAt = new Date(input.nowMs).toISOString();
  const freshness: LiveLocationFreshness = {
    warnAfterMs: input.freshness.warnAfterMs,
    staleAfterMs: input.freshness.staleAfterMs,
  };
  const base = {
    checkedAt,
    freshness,
    sourceStatus: input.sourceStatus,
  } satisfies Pick<LiveLocation, 'checkedAt' | 'freshness' | 'sourceStatus'>;
  const accountName = input.playerName.trim();
  const playerKey = normalizeLiveLocationPlayerKey(input.playerName);
  const record = input.locations.find(
    (item) => normalizeLiveLocationPlayerKey(item.playerName) === playerKey,
  );

  if (input.sourceStatus !== 'ready') {
    const sourceMessage =
      input.sourceStatus === 'not_configured'
        ? '玩家位置源尚未配置，无法读取实时位置。'
        : '玩家位置源暂不可用，无法确认当前位置。';
    if (!record) {
      return {
        ...base,
        status: 'unavailable',
        playerName: accountName,
        message: sourceMessage,
      };
    }
    return {
      ...base,
      status: 'unavailable',
      ...describeRecord(record, input.nowMs, freshness),
      message: `${sourceMessage}返回的是最后已知位置。`,
    };
  }

  if (!record) {
    return {
      ...base,
      status: 'no_record',
      playerName: accountName,
      message: '当前账号还没有玩家位置记录；请确认已上线并等待位置同步。',
    };
  }

  if (record.presence === 'offline') {
    return {
      ...base,
      status: 'offline',
      ...describeRecord(record, input.nowMs, freshness),
      message: '玩家当前不在线，显示的是最后已知位置。',
    };
  }

  const observedMs = parseLiveLocationTimestamp(record.observedAt);
  if (observedMs === undefined) {
    // 在线但缺少可用时间戳时不能判断是否新鲜：按 unavailable 处理并保守标记 stale。
    return {
      ...base,
      status: 'unavailable',
      ...describeRecord(record, input.nowMs, freshness),
      message: '位置记录缺少有效的时间戳，无法确认是否实时。',
    };
  }

  const ageMs = Math.max(0, input.nowMs - observedMs);
  const stale = ageMs > freshness.staleAfterMs;
  return {
    ...base,
    status: stale ? 'stale' : 'ready',
    ...describeRecord(record, input.nowMs, freshness),
    ageMs,
    stale,
    ...(!stale && Number.isFinite(record.heading) ? { heading: record.heading } : {}),
    ...(!stale && Number.isFinite(record.rotationRadians)
      ? { rotationRadians: record.rotationRadians }
      : {}),
    ...(stale ? { message: '位置已过期，请等待新的位置更新。' } : {}),
  };
}

function describeRecord(
  record: LiveLocationRecordInput,
  nowMs: number,
  freshness: LiveLocationFreshness,
): Pick<
  LiveLocation,
  'playerName' | 'x' | 'z' | 'presence' | 'observedAt' | 'lastSeenAt' | 'ageMs' | 'stale'
> {
  const result: Pick<
    LiveLocation,
    'playerName' | 'x' | 'z' | 'presence' | 'observedAt' | 'lastSeenAt' | 'ageMs' | 'stale'
  > = {
    playerName: record.playerName,
    x: record.x,
    z: record.z,
    presence: record.presence,
  };
  const observedMs = parseLiveLocationTimestamp(record.observedAt);
  if (observedMs !== undefined) {
    result.observedAt = record.observedAt;
    result.ageMs = Math.max(0, nowMs - observedMs);
    result.stale = result.ageMs > freshness.staleAfterMs;
  } else {
    // 没有可信的 observedAt 时无法计算年龄，只能保守视为不新鲜。
    result.stale = true;
  }
  if (parseLiveLocationTimestamp(record.lastSeenAt) !== undefined) {
    result.lastSeenAt = record.lastSeenAt;
  }
  return result;
}

function parseLiveLocationTimestamp(value: string | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** 与 player-location-store 的 normalizePlayerKey 保持一致（不引入服务端模块）。 */
function normalizeLiveLocationPlayerKey(playerName: string): string {
  return playerName.trim().toLocaleLowerCase();
}
