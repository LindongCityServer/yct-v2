/**
 * #84 公开站点 origin 只信任显式配置，转发头不得污染登录回跳。
 *
 * 运行：pnpm public:origin:check
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import type { NextRequest } from 'next/server';
import {
  isSameOriginDocumentRequest,
  resolvePublicSiteOrigin,
} from '../../apps/web/lib/request-site-url';

const configuredSiteUrl = 'https://yct.example.com/v2';

test('配置了公网 origin 后，伪造的转发头与 Host 不再参与取值', () => {
  const request = createRequest('http://127.0.0.1:3300/v2/api/auth/ldpass/start', {
    host: 'evil.example.net',
    'x-forwarded-host': 'evil.example.net',
    'x-forwarded-proto': 'https',
  });

  assert.equal(resolvePublicSiteOrigin(request, configuredSiteUrl), 'https://yct.example.com');
  assert.equal(resolvePublicSiteOrigin(request, undefined), 'https://evil.example.net');
});

test('未配置公网地址时才回退到请求推导（本地开发）', () => {
  const request = createRequest('http://127.0.0.1:3300/v2/api/map', {
    'x-forwarded-host': 'dev.example.test:8443',
    'x-forwarded-proto': 'https',
    'x-forwarded-port': '8443',
  });

  assert.equal(
    resolvePublicSiteOrigin(request, 'http://localhost:3000'),
    'https://dev.example.test:8443',
  );
});

test('同源文档校验在配置公网 origin 后不接受外部 Origin', () => {
  const request = createRequest('http://127.0.0.1:3300/v2/api/account/ride-code', {
    origin: 'https://evil.example.net',
    referer: 'https://evil.example.net/phish',
    'x-forwarded-host': 'evil.example.net',
    'x-forwarded-proto': 'https',
  });

  assert.equal(isSameOriginDocumentRequest(request, configuredSiteUrl), false);
});

test('同源文档校验接受配置 origin、本站 Origin/Referer 与 same-origin 标记', () => {
  const originRequest = createRequest('http://127.0.0.1:3300/v2/api/account/ride-code', {
    origin: 'https://yct.example.com',
  });
  assert.equal(isSameOriginDocumentRequest(originRequest, configuredSiteUrl), true);

  const refererRequest = createRequest('http://127.0.0.1:3300/v2/api/account/ride-code', {
    referer: 'https://yct.example.com/v2/account',
  });
  assert.equal(isSameOriginDocumentRequest(refererRequest, configuredSiteUrl), true);

  const sameOriginRequest = createRequest('http://127.0.0.1:3300/v2/api/account/ride-code', {
    'sec-fetch-site': 'same-origin',
  });
  assert.equal(isSameOriginDocumentRequest(sameOriginRequest, configuredSiteUrl), true);
});

test('未配置公网 origin 的本地开发仍允许转发头推导出的同源请求', () => {
  const request = createRequest('http://127.0.0.1:3300/v2/api/account/ride-code', {
    origin: 'https://dev.example.test:8443',
    'x-forwarded-host': 'dev.example.test:8443',
    'x-forwarded-proto': 'https',
  });

  assert.equal(isSameOriginDocumentRequest(request, 'http://localhost:3000'), true);
});

function createRequest(url: string, headers: Record<string, string>): NextRequest {
  // 只依赖 resolvePublicSiteOrigin / isSameOriginDocumentRequest 用到的字段，
  // 避免在 node:test 里启动 Next 运行时。
  return {
    headers: new Headers(headers),
    nextUrl: new URL(url),
  } as unknown as NextRequest;
}
