import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import {
  jsonApiError,
  readApiJsonBody,
  resolveApiRequestId,
  withApiHandler,
} from '../../apps/web/lib/api-response.ts';
import * as apiNotFoundRoute from '../../apps/web/app/api/[...notFound]/route.ts';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function jsonRequest(url: string, body: string, headers: Record<string, string> = {}): Request {
  return new Request(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body,
  });
}

test('requestId 复用合法请求头，非法值改用随机 UUID', () => {
  const valid = jsonRequest('https://yct.example/api/x', '{}', {
    'x-request-id': 'gateway-01:abc_123',
  });
  assert.equal(resolveApiRequestId(valid), 'gateway-01:abc_123');

  const invalid = jsonRequest('https://yct.example/api/x', '{}', {
    'x-request-id': 'bad value with spaces',
  });
  const resolved = resolveApiRequestId(invalid);
  assert.notEqual(resolved, 'bad value with spaces');
  assert.match(resolved, /^[0-9a-f-]{36}$/);
});

test('readApiJsonBody 对非法 JSON 返回 400 JSON 错误体，而不是抛异常', async () => {
  const result = await readApiJsonBody(jsonRequest('https://yct.example/api/x', '{invalid'));
  assert.equal(result.ok, false);
  if (result.ok) {
    return;
  }
  assert.equal(result.response.status, 400);
  assert.equal(result.response.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(result.response.headers.get('cache-control'), 'no-store');
  const body = (await result.response.json()) as Record<string, unknown>;
  assert.equal(body.error, 'invalid_json');
  assert.equal(typeof body.message, 'string');
  assert.equal(typeof body.requestId, 'string');
});

test('readApiJsonBody 正常解析合法 JSON', async () => {
  const result = await readApiJsonBody<{ name: string }>(
    jsonRequest('https://yct.example/api/x', '{"name":"临东"}'),
  );
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.data, { name: '临东' });
  }
});

test('jsonApiError 统一错误体与请求头', async () => {
  const response = jsonApiError(
    jsonRequest('https://yct.example/api/x', '{}'),
    422,
    'invalid_input',
    '参数不符合要求。',
    { issues: [{ path: ['name'] }] },
  );
  assert.equal(response.status, 422);
  assert.match(response.headers.get('x-request-id') ?? '', /^[0-9a-f-]{36}$/);
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.error, 'invalid_input');
  assert.equal(body.message, '参数不符合要求。');
  assert.deepEqual(body.issues, [{ path: ['name'] }]);
});

test('withApiHandler 把未捕获异常转为 500 JSON', async () => {
  const handler = withApiHandler(async () => {
    throw new Error('boom');
  });
  const originalError = console.error;
  console.error = () => undefined;
  try {
    const response = await handler(jsonRequest('https://yct.example/api/x', '{}'), undefined);
    assert.equal(response.status, 500);
    const body = (await response.json()) as Record<string, unknown>;
    assert.equal(body.error, 'internal_error');
    assert.equal(typeof body.requestId, 'string');
  } finally {
    console.error = originalError;
  }
});

test('未匹配的 /api/* 兜底返回 JSON 404', async () => {
  const response = await apiNotFoundRoute.GET(new Request('https://yct.example/api/not-exists'));
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('content-type'), 'application/json; charset=utf-8');
  const body = (await response.json()) as Record<string, unknown>;
  assert.equal(body.error, 'api_not_found');
  assert.equal(typeof body.requestId, 'string');
});

test('Route Handler 不再在 try/catch 之外裸调用 request.json()', async () => {
  const violations: string[] = [];
  for (const file of await listRouteFiles(path.join(repositoryRoot, 'apps/web/app/api'))) {
    const lines = (await readFile(file, 'utf8')).split('\n');
    lines.forEach((line, index) => {
      if (!line.includes('await request.json()') || line.includes('.catch(')) {
        return;
      }
      const previous = lines.slice(Math.max(0, index - 8), index).join('\n');
      if (!previous.includes('try {')) {
        violations.push(`${path.relative(repositoryRoot, file)}:${index + 1}`);
      }
    });
  }
  assert.deepEqual(violations, []);
});

async function listRouteFiles(directory: string): Promise<string[]> {
  const { readdir } = await import('node:fs/promises');
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listRouteFiles(entryPath)));
    } else if (entry.name === 'route.ts') {
      files.push(entryPath);
    }
  }
  return files;
}
