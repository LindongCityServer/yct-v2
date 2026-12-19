interface TimedCacheEntry<T> {
  key: string;
  value?: T;
  expiresAt: number;
  promise?: Promise<T>;
}

export function createTimedCache<T>(ttlMs: number) {
  let entry: TimedCacheEntry<T> | undefined;

  return {
    read(key: string, loader: () => Promise<T>): Promise<T> {
      const now = Date.now();
      if (entry?.key === key && entry.value !== undefined && entry.expiresAt > now) {
        return Promise.resolve(entry.value);
      }

      if (entry?.key === key && entry.promise) {
        return entry.promise;
      }

      const previous = entry?.key === key ? entry : undefined;
      const promise = loader()
        .then((value) => {
          entry = {
            key,
            value,
            expiresAt: Date.now() + ttlMs,
          };
          return value;
        })
        .catch((error) => {
          entry = previous;
          throw error;
        });

      entry = {
        key,
        value: previous?.value,
        expiresAt: previous?.expiresAt ?? 0,
        promise,
      };

      return promise;
    },
    clear(): void {
      entry = undefined;
    },
  };
}

interface SwrEntry<T> {
  key: string;
  value: T;
  freshUntil: number;
  staleUntil: number;
}

interface SwrInflightLoad<T> {
  key: string;
  promise: Promise<T>;
}

/**
 * 单 key 的 stale-while-revalidate 缓存。
 *
 * - 新鲜期内直接返回缓存值；
 * - 过期后仍在 stale 窗口内时立即返回旧值，并在后台复用唯一在途 Promise 刷新；
 * - 同一 key 的并发加载只真正执行一次；
 * - `clear()` 递增 generation 并清空在途槽，加载期间发生的失效会丢弃旧结果，
 *   避免失效之后旧加载把过期数据写回缓存。
 *
 * 该缓存只服务一个固定 key；若需要多 key，必须把 entry/inflight 改成 Map。
 */
export function createStaleWhileRevalidateCache<T>(ttlMs: number, staleMs: number) {
  let entry: SwrEntry<T> | undefined;
  let inflight: SwrInflightLoad<T> | undefined;
  let generation = 0;

  const startLoad = (key: string, loader: () => Promise<T>): Promise<T> => {
    if (inflight?.key === key) {
      return inflight.promise;
    }

    const startedGeneration = generation;
    let promise: Promise<T>;
    promise = loader()
      .then((value) => {
        if (startedGeneration === generation) {
          const now = Date.now();
          entry = {
            key,
            value,
            freshUntil: now + ttlMs,
            staleUntil: now + ttlMs + staleMs,
          };
        }
        return value;
      })
      .finally(() => {
        if (inflight?.promise === promise) {
          inflight = undefined;
        }
      });

    inflight = { key, promise };
    return promise;
  };

  return {
    read(key: string, loader: () => Promise<T>): Promise<T> {
      const now = Date.now();

      if (entry?.key === key) {
        if (entry.freshUntil > now) {
          return Promise.resolve(entry.value);
        }
        if (entry.staleUntil > now) {
          void startLoad(key, loader).catch((error) => {
            console.warn('[server-cache] 后台刷新失败，继续使用旧值。', error);
          });
          return Promise.resolve(entry.value);
        }
      }

      return startLoad(key, loader);
    },

    clear(): void {
      generation += 1;
      entry = undefined;
      inflight = undefined;
    },
  };
}

export function createTimedKeyedCache<T>(ttlMs: number, maxEntries = 128) {
  const entries = new Map<string, Omit<TimedCacheEntry<T>, 'key'>>();

  const trim = () => {
    while (entries.size > maxEntries) {
      const oldestKey = entries.keys().next().value as string | undefined;
      if (!oldestKey) {
        return;
      }
      entries.delete(oldestKey);
    }
  };

  return {
    read(key: string, loader: () => Promise<T>): Promise<T> {
      const now = Date.now();
      const entry = entries.get(key);
      if (entry?.value !== undefined && entry.expiresAt > now) {
        entries.delete(key);
        entries.set(key, entry);
        return Promise.resolve(entry.value);
      }

      if (entry?.promise) {
        return entry.promise;
      }

      const previous = entry;
      const promise = loader()
        .then((value) => {
          entries.delete(key);
          entries.set(key, {
            value,
            expiresAt: Date.now() + ttlMs,
          });
          trim();
          return value;
        })
        .catch((error) => {
          if (previous) {
            entries.set(key, previous);
          } else {
            entries.delete(key);
          }
          throw error;
        });

      entries.set(key, {
        value: previous?.value,
        expiresAt: previous?.expiresAt ?? 0,
        promise,
      });
      trim();
      return promise;
    },
    clear(key?: string): void {
      if (key) {
        entries.delete(key);
      } else {
        entries.clear();
      }
    },
  };
}
