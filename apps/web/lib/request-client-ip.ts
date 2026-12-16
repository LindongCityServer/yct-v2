import { isIP } from 'node:net';

/** 客户端 IP 的取值来源，用于审计与排查伪造转发头。 */
export type ClientIpSource = 'x-forwarded-for' | 'x-real-ip' | 'forwarded' | 'unknown';

export interface ClientIpResolution {
  ipAddress: string;
  source: ClientIpSource;
  /** 原始转发头，原样保留用于取证（不参与取值判断）。 */
  forwardedForRaw?: string;
  realIpRaw?: string;
}

export interface ResolveClientIpOptions {
  /**
   * 受信反代跳数：链路上有多少层反代会向 `X-Forwarded-For` 追加地址。
   *
   * 默认读取 `YCT_TRUSTED_PROXY_HOPS`（缺省 1，对应仓库内的 Nginx 反代）。
   * 取 0 表示本站直接暴露，任何转发头都不可信。
   */
  trustedProxyHops?: number;
}

const unknownClientIp = '未知 IP';
const maximumTrustedProxyHops = 10;

/**
 * 解析客户端 IP。
 *
 * 旧实现直接取 `x-real-ip` 与 `X-Forwarded-For` 的**首值**，而客户端可以自带这两个头，
 * 攻击者每次换头即可绕过按 IP 的限流、污染审计记录（issue #69）。
 *
 * 现在的规则：
 * 1. 只有存在受信反代（`trustedProxyHops > 0`）时才采信转发头；
 * 2. `X-Forwarded-For` 按跳数从**右往左**取值：最右侧是最后一层反代看到的对端地址，
 *    左侧完全由客户端控制，不能作为来源；
 * 3. 没有 `X-Forwarded-For` 时才退回 `X-Real-IP`（由受信反代用 `$remote_addr` 覆盖写入）；
 * 4. 全部不可用时返回「未知 IP」，而不是采信任意客户端自报值。
 *
 * 多实例部署注意：解析结果只反映当前请求，限流/去重计数仍在各自进程内。
 */
export function resolveClientIp(headers: Headers, options: ResolveClientIpOptions = {}): string {
  return resolveClientIpDetails(headers, options).ipAddress;
}

export function resolveClientIpDetails(
  headers: Headers,
  options: ResolveClientIpOptions = {},
): ClientIpResolution {
  const forwardedForRaw = headers.get('x-forwarded-for')?.trim() || undefined;
  const realIpRaw = headers.get('x-real-ip')?.trim() || undefined;
  const forwardedRaw = headers.get('forwarded')?.trim() || undefined;
  const hops = normalizeTrustedProxyHops(options.trustedProxyHops ?? readTrustedProxyHopsFromEnv());

  if (hops === 0) {
    return { ipAddress: unknownClientIp, source: 'unknown', forwardedForRaw, realIpRaw };
  }

  const fromChain = pickFromRight(splitHeaderValues(forwardedForRaw), hops);
  if (fromChain) {
    return { ipAddress: fromChain, source: 'x-forwarded-for', forwardedForRaw, realIpRaw };
  }

  const fromRealIp = normalizeIp(realIpRaw ?? null);
  if (fromRealIp) {
    return { ipAddress: fromRealIp, source: 'x-real-ip', forwardedForRaw, realIpRaw };
  }

  // RFC 7239 `Forwarded`：同样按跳数从右往左取值。
  const forwardedValues = readForwardedForValues(forwardedRaw);
  const fromForwarded = pickFromRight(forwardedValues, hops);
  if (fromForwarded) {
    return { ipAddress: fromForwarded, source: 'forwarded', forwardedForRaw, realIpRaw };
  }

  return { ipAddress: unknownClientIp, source: 'unknown', forwardedForRaw, realIpRaw };
}

function pickFromRight(values: string[], hops: number): string | undefined {
  // 只取「最后一层反代写入的那一条」，不能退到左侧：左侧完全由客户端控制。
  const index = values.length - hops;
  if (index < 0 || index >= values.length) {
    return undefined;
  }

  return normalizeIp(values[index] ?? null);
}

function splitHeaderValues(value: string | null | undefined): string[] {
  return value?.split(',').map((item) => item.trim()) ?? [];
}

function readForwardedForValues(value: string | null | undefined): string[] {
  return splitHeaderValues(value).flatMap((segment) =>
    segment
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.toLowerCase().startsWith('for='))
      .map((part) => part.slice(part.indexOf('=') + 1)),
  );
}

function normalizeIp(value: string | null): string | undefined {
  let candidate = value?.trim().replace(/^"|"$/g, '');
  if (!candidate || candidate.toLowerCase() === 'unknown' || candidate.startsWith('_')) {
    return undefined;
  }

  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(candidate);
  if (bracketed?.[1]) {
    candidate = bracketed[1];
  }

  const mappedIpv4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(candidate);
  if (mappedIpv4?.[1] && isIP(mappedIpv4[1]) === 4) {
    return mappedIpv4[1];
  }

  if (isIP(candidate)) {
    return candidate;
  }

  const ipv4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(candidate);
  return ipv4WithPort?.[1] && isIP(ipv4WithPort[1]) === 4 ? ipv4WithPort[1] : undefined;
}

function normalizeTrustedProxyHops(value: number): number {
  if (!Number.isFinite(value) || value <= 0) {
    return 0;
  }

  return Math.min(Math.floor(value), maximumTrustedProxyHops);
}

function readTrustedProxyHopsFromEnv(): number {
  const raw = process.env.YCT_TRUSTED_PROXY_HOPS?.trim();
  if (!raw) {
    // 默认 1：仓库内的部署方式就是一层 Nginx → Next，Nginx 负责覆盖写入转发头。
    return 1;
  }

  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 1;
}
