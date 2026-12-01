/**
 * 港铁实时班次 → 站台编号（2026-12-01 用户指出站台编号来自「加载的数据」）。
 *
 * 香港本地样式的「双向线路标识」要把开往侧的车头标换成圆形大文本写站台编号。
 * CGo OpenMap 的香港静态数据**没有**站台编号字段；OpenMap 香港页面用的是港铁
 * 「下一班列车」开放数据 API（`rt.data.gov.hk`，支持跨域），这里按同样的口径
 * 现取现用：
 * - 入参：线路代码（TWL / KTL / ISL …）+ 车站代码（MOK / CEN …）；
 * - 返回：`终点站代码 → 站台编号`（如 `{ CEN: '2', TSW: '1' }`），拿不到时返回空对象；
 * - 缓存 10 分钟：站台编号是物理属性，短时间内不会变，避免模板库反复请求；
 * - **不把失败当错误**：网络不可用时返回空对象，样式层会留空圆形占位。
 */
const MTR_SCHEDULE_API = 'https://rt.data.gov.hk/v1/transport/mtr/getSchedule.php';
const MTR_PLATFORM_CACHE_TTL_MS = 10 * 60 * 1000;
const MTR_PLATFORM_FETCH_TIMEOUT_MS = 6 * 1000;

const platformCache = new Map<string, { at: number; value: Record<string, string> }>();

export function clearMtrPlatformNumberCache(): void {
  platformCache.clear();
}

/** 解析港铁 `getSchedule` 返回：每个方向取最近一班车的 `plat` 与终点站代码。 */
export function parseMtrSchedulePlatformNumbers(
  payload: unknown,
  lineCode: string,
  stationCode: string,
): Record<string, string> {
  const root = payload as {
    data?: Record<string, { UP?: unknown; DOWN?: unknown }>;
  } | null;
  if (!root?.data) return {};
  const entry = root.data[`${lineCode}-${stationCode}`.toUpperCase()];
  if (!entry) return {};
  const result: Record<string, string> = {};
  for (const direction of ['UP', 'DOWN'] as const) {
    const trains = entry[direction];
    if (!Array.isArray(trains)) continue;
    for (const train of trains) {
      const record = train as { dest?: unknown; plat?: unknown };
      const dest = typeof record.dest === 'string' ? record.dest.trim().toUpperCase() : '';
      const plat = typeof record.plat === 'string' ? record.plat.trim() : '';
      if (dest && plat && !(dest in result)) {
        result[dest] = plat;
        break;
      }
    }
  }
  return result;
}

/**
 * 拉取某站某线的「终点站 → 站台编号」。失败 / 超时返回空对象（不影响样式留空）。
 */
export async function fetchMtrPlatformNumbers(input: {
  lineCode: string;
  stationCode: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
}): Promise<Record<string, string>> {
  const lineCode = input.lineCode.trim().toUpperCase();
  const stationCode = input.stationCode.trim().toUpperCase();
  if (!lineCode || !stationCode) return {};
  const key = `${lineCode}|${stationCode}`;
  const now = input.now?.() ?? Date.now();
  const cached = platformCache.get(key);
  if (cached && now - cached.at < MTR_PLATFORM_CACHE_TTL_MS) {
    return cached.value;
  }
  const fetchImpl = input.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MTR_PLATFORM_FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(
      `${MTR_SCHEDULE_API}?line=${encodeURIComponent(lineCode)}&sta=${encodeURIComponent(
        stationCode,
      )}&lang=TC`,
      { cache: 'no-store', signal: controller.signal },
    );
    if (!response.ok) return {};
    const value = parseMtrSchedulePlatformNumbers(await response.json(), lineCode, stationCode);
    platformCache.set(key, { at: now, value });
    return value;
  } catch {
    return {};
  } finally {
    clearTimeout(timer);
  }
}
