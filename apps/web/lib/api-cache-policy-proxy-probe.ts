import { NextRequest } from 'next/server';
import { proxy } from '../proxy';

/**
 * 仅供 scripts/checks/verify-api-cache-policy.ts 使用。
 *
 * 直接调用真实的 proxy.ts，验证策略表与代理行为一致；不要用源码正则代替行为断言。
 */
export function readProxyCacheControl(method: string, pathname: string): string | null {
  const request = new NextRequest(new URL(`https://yct.invalid${pathname}`), { method });
  const response = proxy(request);
  return response.headers.get('Cache-Control');
}
