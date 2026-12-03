/**
 * 共享查询包的最小 HTTP 封装：超时、JSON 解析、URL 拼装。
 * 不依赖第三方库；机器人、网页、MCP 共用。
 */

export const UPSTREAM_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36';

export function textValue(value) {
  if (typeof value === 'string') {
    return value.trim();
  }
  return value == null ? '' : String(value).trim();
}

export function nullableNumber(value) {
  const raw = textValue(value);
  if (!raw) {
    return null;
  }
  const numeric = Number(raw);
  return Number.isFinite(numeric) ? numeric : null;
}

export function pad2(value) {
  return String(value).padStart(2, '0');
}

/** 时刻归一化：930 → 09:30，09:30 → 09:30，---- → 空串。 */
export function formatClock(value) {
  const raw = textValue(value);
  if (!raw) {
    return '';
  }
  const colon = /^(\d{1,2}):(\d{2})$/u.exec(raw);
  if (colon) {
    return `${pad2(Number(colon[1]))}:${colon[2]}`;
  }
  const digits = raw.replace(/\D/gu, '');
  if (digits.length === 3) {
    return `${pad2(Number(digits.slice(0, 1)))}:${digits.slice(1)}`;
  }
  if (digits.length === 4 || digits.length === 6) {
    return `${digits.slice(0, 2)}:${digits.slice(2, 4)}`;
  }
  return '';
}

export function buildUrl(base, path, params = {}) {
  const url = new URL(`${String(base).replace(/\/+$/u, '')}${path}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '') {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

/** 上游根地址归一化：空值回退到默认值，去掉结尾斜杠。 */
export function resolveBaseUrl(value, fallback) {
  const raw = textValue(value).replace(/\/+$/u, '');
  return raw || fallback;
}

export async function fetchJson(
  url,
  { init, timeoutMs = 8_000, fetchImpl = fetch, accept = 'application/json' } = {},
) {
  const timeout = Math.max(1_000, Math.min(Number(timeoutMs) || 8_000, 30_000));
  const response = await fetchImpl(url, {
    ...(init ?? {}),
    headers: {
      'User-Agent': UPSTREAM_USER_AGENT,
      Accept: accept,
      ...(init?.headers ?? {}),
    },
    signal: AbortSignal.timeout(timeout),
  });
  if (!response?.ok) {
    throw new Error(`上游返回 HTTP ${response?.status ?? '错误'}`);
  }
  return response.json();
}

/** 进程内 TTL 缓存 + 单飞；查询失败不缓存。 */
const cache = new Map();
const inflight = new Map();

export async function cachedValue(key, ttlMs, load) {
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expiresAt > now) {
    return hit.value;
  }
  if (inflight.has(key)) {
    return inflight.get(key);
  }
  const task = (async () => {
    try {
      const value = await load();
      cache.set(key, { expiresAt: Date.now() + Math.max(1_000, ttlMs), value });
      return value;
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, task);
  return task;
}

export function clearRailwayQueryCache() {
  cache.clear();
  inflight.clear();
}
