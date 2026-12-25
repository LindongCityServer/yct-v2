import { randomUUID } from 'node:crypto';
import { BdslmMarkerProvider } from '@yct/adapters';
import type { MapMarkerSnapshot } from '@yct/contracts';
import { publishDomainEvent } from './app-event-bus';
import { readBedrockServerStatus } from './bedrock-server-status';
import {
  mergePlayerLocationObservation,
  readPlayerLocationSnapshot,
  recordPlayerLocationAttempt,
  type PlayerLocationObservation,
  type PlayerLocationSnapshot,
  type PlayerLocationMergeResult,
} from './player-location-store';
import { readRuntimeConfig } from './runtime-config';
import { createTimedCache } from './server-cache';

const playerLocationSyncCache = createTimedCache<PlayerLocationSyncResult>(8_000);

let livePlayerLocationSyncCache:
  | {
      ttlMs: number;
      cache: ReturnType<typeof createTimedCache<LivePlayerLocationSyncResult>>;
    }
  | undefined;

export interface PlayerLocationSyncResult {
  status: 'ready' | 'not_configured' | 'unavailable';
  checkedAt: string;
  latencyMs?: number;
  onlineCount: number;
  changed: boolean;
  message: string;
  snapshot: PlayerLocationSnapshot;
}

/**
 * 导航实时位置专用同步结果。与地图/采集器共用的 PlayerLocationSyncResult 不同：
 * 它只请求 BDSLM 位置，不执行 MCBE 外网探测，也不读取 8s 地图缓存。
 */
export interface LivePlayerLocationSyncResult {
  status: 'ready' | 'not_configured' | 'unavailable';
  checkedAt: string;
  latencyMs?: number;
  onlineCount: number;
  message: string;
  snapshot: PlayerLocationSnapshot;
}

/**
 * 导航本人位置与地图实时图层共用短缓存同步（默认 750ms，single-flight）。
 *
 * - 只走 BDSLM 玩家位置请求，不等待外部 Bedrock/MCBE 可达性探测；
 * - 仍会把成功结果合并进玩家位置存储，保留离线最后已知位置；
 * - 与 `syncPlayerLocations` 的 8s 缓存完全分离，普通查询与后台采集器保留原行为；
 * - 其他同步路径已确认的“外网离线”确认窗仍生效：确认窗内不把玩家重新标为在线。
 */
export async function syncLivePlayerLocations(): Promise<LivePlayerLocationSyncResult> {
  const config = readRuntimeConfig();
  const ttlMs = config.liveNavigationCacheMs;
  const key = JSON.stringify([
    config.markerBdslmBaseUrl,
    config.markerBdslmTimeoutMs,
    config.bedrockStatusEnabled,
    config.bedrockOfflineHoldMs,
    config.playerLocationStorePath,
  ]);
  return getLivePlayerLocationSyncCache(ttlMs).read(key, () =>
    performLivePlayerLocationSync(config),
  );
}

function getLivePlayerLocationSyncCache(ttlMs: number) {
  if (!livePlayerLocationSyncCache || livePlayerLocationSyncCache.ttlMs !== ttlMs) {
    livePlayerLocationSyncCache = {
      ttlMs,
      cache: createTimedCache<LivePlayerLocationSyncResult>(ttlMs),
    };
  }
  return livePlayerLocationSyncCache.cache;
}

async function performLivePlayerLocationSync(
  config: ReturnType<typeof readRuntimeConfig>,
): Promise<LivePlayerLocationSyncResult> {
  const checkedAt = new Date().toISOString();
  if (!config.markerBdslmBaseUrl) {
    const snapshot = await readPlayerLocationSnapshot();
    return {
      status: 'not_configured',
      checkedAt,
      onlineCount: 0,
      message: 'BDSLM 玩家位置源尚未配置。',
      snapshot,
    };
  }

  // 实时路径不探测外部 Bedrock，但必须尊重地图/采集器仍在生效的外网离线确认窗，
  // 否则会在确认期内把玩家重新标成在线；确认窗过期后按 BDSLM 结果恢复。
  if (config.bedrockStatusEnabled) {
    const previous = await readPlayerLocationSnapshot();
    if (previous.unavailableReason === 'external_offline') {
      const confirmedAt = previous.externalOfflineConfirmedAt ?? previous.lastAttemptAt;
      const confirmedTime = Date.parse(confirmedAt ?? '');
      const age = Date.now() - confirmedTime;
      if (Number.isFinite(age) && age >= -5_000 && age < config.bedrockOfflineHoldMs) {
        return {
          status: 'unavailable',
          checkedAt,
          onlineCount: 0,
          message: 'MCBE 服务器此前检测为外网离线，实时位置暂不可用；等待在线确认。',
          snapshot: previous,
        };
      }
    }
  }

  const provider = new BdslmMarkerProvider({
    id: 'bdslm-player-markers',
    name: 'BDSLM 实时玩家位置',
    baseUrl: config.markerBdslmBaseUrl,
    fetchTimeoutMs: config.markerBdslmTimeoutMs,
  });

  const requestStartedAt = Date.now();
  let providerSnapshot: MapMarkerSnapshot;
  try {
    providerSnapshot = await provider.fetchMarkers('default');
  } catch {
    const latencyMs = Date.now() - requestStartedAt;
    // 位置源失败只代表“未知”：记录 sourceStatus=unavailable 并保留玩家在线状态与最后位置，
    // 不能据此把玩家判成离线；下一次成功同步会覆盖，离线落盘仍由地图/采集器路径负责。
    const result = await recordPlayerLocationAttempt({
      attemptedAt: new Date().toISOString(),
      sourceStatus: 'unavailable',
      latencyMs,
      unavailableReason: 'map_unavailable',
      preservePresence: true,
    });
    return {
      status: 'unavailable',
      checkedAt,
      latencyMs,
      onlineCount: result.snapshot.locations.filter((location) => location.presence === 'online')
        .length,
      message: '玩家位置源暂不可用，已保留最后已知位置。',
      snapshot: result.snapshot,
    };
  }

  const latencyMs = Date.now() - requestStartedAt;
  const observedAt = providerSnapshot.fetchedAt || checkedAt;
  const mergeResult = await mergePlayerLocationObservation({
    observedAt,
    latencyMs,
    locations: collectPlayerLocationObservations(providerSnapshot),
    metadataWriteIntervalMs: 5_000,
  });
  const actor = { type: 'adapter' as const, id: provider.id };
  await publishLocationChanges(mergeResult, observedAt, actor);
  const onlineCount = mergeResult.snapshot.locations.filter(
    (location) => location.presence === 'online',
  ).length;
  if (mergeResult.previousSourceStatus !== 'ready') {
    await publishObservationEvent({
      eventId: `event_${randomUUID()}`,
      type: 'ServerStatusObserved',
      occurredAt: observedAt,
      actor,
      payload: {
        sourceId: provider.id,
        observedAt,
        availability: 'online',
        latencyMs,
        onlineCount,
      },
    });
  }
  return {
    status: 'ready',
    checkedAt,
    latencyMs,
    onlineCount,
    message: `已同步 ${onlineCount} 个在线玩家位置。`,
    snapshot: mergeResult.snapshot,
  };
}

export async function syncPlayerLocations(
  input: {
    actorId?: string;
    actorType?: 'system' | 'adapter';
  } = {},
): Promise<PlayerLocationSyncResult> {
  const config = readRuntimeConfig();
  const key = JSON.stringify([
    config.markerBdslmBaseUrl,
    config.markerBdslmTimeoutMs,
    config.bedrockServerAddress,
    config.bedrockStatusTimeoutMs,
    config.bedrockStatusEnabled,
    config.bedrockOfflineHoldMs,
    config.bedrockProviders,
    config.bedrockProviderRetries,
    config.bedrockProviderBackoffMs,
    config.bedrockProviderFailureThreshold,
    config.bedrockProviderCooldownMs,
    config.bedrockOfflineConfirmMs,
    config.playerLocationStorePath,
  ]);
  return playerLocationSyncCache.read(key, () => performPlayerLocationSync(config, input));
}

async function performPlayerLocationSync(
  config: ReturnType<typeof readRuntimeConfig>,
  input: {
    actorId?: string;
    actorType?: 'system' | 'adapter';
  },
): Promise<PlayerLocationSyncResult> {
  const checkedAt = new Date().toISOString();
  if (!config.markerBdslmBaseUrl) {
    const snapshot = await readPlayerLocationSnapshot();
    return {
      status: 'not_configured',
      checkedAt,
      onlineCount: 0,
      changed: false,
      message: 'BDSLM 玩家位置源尚未配置。',
      snapshot,
    };
  }

  const provider = new BdslmMarkerProvider({
    id: 'bdslm-player-markers',
    name: 'BDSLM 实时玩家位置',
    baseUrl: config.markerBdslmBaseUrl,
    fetchTimeoutMs: config.markerBdslmTimeoutMs,
  });

  const requestStartedAt = Date.now();
  let providerSnapshot: Awaited<ReturnType<typeof provider.fetchMarkers>>;
  try {
    providerSnapshot = await provider.fetchMarkers('default');
  } catch {
    return recordUnavailable(
      'map_unavailable',
      '网页地图服务暂不可用，服务器状态未知；玩家状态保留最后已知数据，可能已过期。',
      undefined,
      true,
    );
  }

  const latencyMs = Date.now() - requestStartedAt;
  // The map HTTP endpoint is the primary probe. Only after it succeeds do we
  // confirm the configured MCBE UDP address from an external observation point.
  const external = config.bedrockStatusEnabled
    ? await readBedrockServerStatus(config.bedrockServerAddress, config.bedrockStatusTimeoutMs)
    : { availability: 'unknown' as const, observedAt: undefined };
  let externalHoldExpired = false;
  if (external.availability === 'offline') {
    return recordUnavailable(
      'external_offline',
      '网页地图在线，但 MCBE 服务器外网离线，不可访问；所有玩家已标为离线，保留最后位置。',
      external.observedAt,
    );
  }
  if (config.bedrockStatusEnabled && external.availability === 'unknown') {
    const previous = await readPlayerLocationSnapshot();
    if (previous.unavailableReason === 'external_offline') {
      // Older snapshots did not persist a detector timestamp. Anchor once to
      // their last attempt, then persist it so unknown probes cannot renew it.
      const confirmedAt = previous.externalOfflineConfirmedAt ?? previous.lastAttemptAt;
      const confirmedTime = Date.parse(confirmedAt ?? '');
      const age = Date.now() - confirmedTime;
      if (Number.isFinite(age) && age >= -5_000 && age < config.bedrockOfflineHoldMs) {
        return recordUnavailable(
          'external_offline',
          'MCBE 服务器此前检测为外网离线，不可访问；第三方检测暂不可用，等待在线确认，玩家保持离线。',
          confirmedAt,
        );
      }
      externalHoldExpired = true;
    }
  }
  const observedAt = providerSnapshot.fetchedAt || checkedAt;
  const mergeResult = await mergePlayerLocationObservation({
    observedAt,
    latencyMs,
    locations: collectPlayerLocationObservations(providerSnapshot),
  });

  await publishLocationChanges(mergeResult, observedAt, {
    type: input.actorType ?? 'adapter',
    id: input.actorId?.trim() || provider.id,
  });

  const onlineCount = mergeResult.snapshot.locations.filter(
    (location) => location.presence === 'online',
  ).length;
  if (mergeResult.previousSourceStatus !== 'ready') {
    await publishObservationEvent({
      eventId: `event_${randomUUID()}`,
      type: 'ServerStatusObserved',
      occurredAt: observedAt,
      actor: {
        type: input.actorType ?? 'adapter',
        id: input.actorId?.trim() || provider.id,
      },
      payload: {
        sourceId: provider.id,
        observedAt,
        availability: 'online',
        latencyMs,
        onlineCount,
      },
    });
  }
  return {
    status: 'ready',
    checkedAt,
    latencyMs,
    onlineCount,
    changed: mergeResult.changed,
    message: !config.bedrockStatusEnabled
      ? `网页地图在线，已记录 ${onlineCount} 个在线玩家位置；第三方 MCBE 判定已关闭。`
      : externalHoldExpired
        ? `网页地图在线，已记录 ${onlineCount} 个在线玩家位置；此前外网离线确认已过期，暂以地图结果为准，尚未完成外网确认。`
        : external.availability === 'unknown'
          ? `网页地图在线，已记录 ${onlineCount} 个在线玩家位置；第三方 MCBE 检测暂不可用，尚未完成外网确认。`
          : `已记录 ${onlineCount} 个在线玩家位置。`,
    snapshot: mergeResult.snapshot,
  };

  async function recordUnavailable(
    reason: NonNullable<PlayerLocationSnapshot['unavailableReason']>,
    message: string,
    externalOfflineConfirmedAt?: string,
    preservePresence = false,
  ): Promise<PlayerLocationSyncResult> {
    const observedAt = new Date().toISOString();
    const latencyMs = Date.now() - requestStartedAt;
    const result = await recordPlayerLocationAttempt({
      attemptedAt: observedAt,
      sourceStatus: 'unavailable',
      latencyMs,
      unavailableReason: reason,
      externalOfflineConfirmedAt,
      preservePresence,
    });
    const actor = {
      type: input.actorType ?? 'adapter',
      id: input.actorId?.trim() || provider.id,
    } as const;
    await publishLocationChanges(result, observedAt, actor);
    const onlineCount = result.snapshot.locations.filter(
      (location) => location.presence === 'online',
    ).length;
    // 地图故障只代表“未知”，不能对外发布 offline 事件，也不能清零在线数。
    if (!preservePresence && result.previousSourceStatus !== 'unavailable') {
      await publishObservationEvent({
        eventId: `event_${randomUUID()}`,
        type: 'ServerStatusObserved',
        occurredAt: observedAt,
        actor,
        payload: {
          sourceId: provider.id,
          observedAt,
          availability: 'offline',
          latencyMs,
          onlineCount: 0,
        },
      });
    }
    return {
      status: 'unavailable',
      checkedAt: observedAt,
      latencyMs,
      onlineCount: preservePresence ? onlineCount : 0,
      changed: result.changed,
      message,
      snapshot: result.snapshot,
    };
  }
}

function collectPlayerLocationObservations(
  providerSnapshot: MapMarkerSnapshot,
): PlayerLocationObservation[] {
  return providerSnapshot.markers.flatMap((marker) => {
    if (marker.geometry.type !== 'Point' || !marker.playerLocation) {
      return [];
    }
    return [
      {
        playerName: marker.playerLocation.serverAccountName,
        x: marker.geometry.coordinates[0],
        z: marker.geometry.coordinates[1],
        rotationRadians: marker.playerLocation.rotationRadians,
        heading: marker.playerLocation.heading,
      },
    ];
  });
}

async function publishLocationChanges(
  result: PlayerLocationMergeResult,
  observedAt: string,
  actor: { type: 'system' | 'adapter'; id: string },
): Promise<void> {
  if (result.changed) {
    await publishObservationEvent({
      eventId: `event_${randomUUID()}`,
      type: 'PlayerLocationsObserved',
      occurredAt: observedAt,
      actor,
      payload: {
        sourceId: result.snapshot.sourceId,
        observedAt,
        onlinePlayerNames: result.snapshot.locations
          .filter((location) => location.presence === 'online')
          .map((location) => location.playerName),
        onlineCount: result.snapshot.locations.filter((location) => location.presence === 'online')
          .length,
      },
    });
  }

  for (const change of result.presenceChanges) {
    await publishObservationEvent({
      eventId: `event_${randomUUID()}`,
      type: 'PlayerLocationPresenceChanged',
      occurredAt: observedAt,
      actor,
      payload: {
        playerName: change.current.playerName,
        previousPresence: change.previousPresence,
        presence: change.current.presence,
        x: change.current.x,
        z: change.current.z,
        observedAt,
        lastSeenAt: change.current.lastSeenAt,
      },
    });
  }
}

type ObservationEventInput = Parameters<typeof publishDomainEvent>[0];

async function publishObservationEvent(input: ObservationEventInput): Promise<void> {
  try {
    await publishDomainEvent(input);
  } catch {
    // 事件投递失败不改变观测事实；成功进入 Outbox 的记录会由重放任务继续派发。
  }
}
