#!/usr/bin/env node
/**
 * 从 apps/web/lib/api-cache-policy.ts 的公开 JSON 前缀生成 nginx gzip include。
 *
 * 用法：
 *   pnpm exec tsx scripts/generate-nginx-cache-policy.mjs
 *   pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check
 *
 * 说明：
 * - 只读取策略表，不在本脚本维护第二份路径列表。
 * - 生成物是独立的 location 片段，不修改现有 vhost。
 * - basePath 通过 NEXT_PUBLIC_YCT_BASE_PATH / YCT_BASE_PATH 注入；默认空。
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { listNginxGzipApiPrefixes } from '../apps/web/lib/api-cache-policy.ts';

const outputUrl = new URL('../deploy/nginx/yct-api-cache-locations.conf', import.meta.url);
const outputPath = fileURLToPath(outputUrl);
const checkOnly = process.argv.includes('--check');
const basePath = normalizeBasePath(
  process.env.NEXT_PUBLIC_YCT_BASE_PATH ?? process.env.YCT_BASE_PATH ?? '',
);
const prefixes = listNginxGzipApiPrefixes().map((path) => `${basePath}${path}`);

if (prefixes.length === 0) {
  throw new Error('策略表没有返回任何公开 JSON gzip 前缀。');
}

for (const prefix of prefixes) {
  if (!/^\/[A-Za-z0-9/_-]+$/u.test(prefix)) {
    throw new Error(`不支持的公开 API 路径，无法安全写入 nginx 正则：${prefix}`);
  }
}

const expected = buildConfig({
  basePath,
  prefixes,
});

if (checkOnly) {
  const actual = readFileSync(outputPath, 'utf8');
  if (actual !== expected) {
    console.error(
      'nginx 公开 JSON gzip include 与策略表或 basePath 不一致。请用与部署相同的 ' +
        'NEXT_PUBLIC_YCT_BASE_PATH 重新生成：\n' +
        `  当前 basePath: ${basePath || '(空)'}\n` +
        '  pnpm exec tsx scripts/generate-nginx-cache-policy.mjs\n' +
        '然后提交 deploy/nginx/yct-api-cache-locations.conf。',
    );
    process.exit(1);
  }
  console.log(
    `nginx gzip include 已同步（${prefixes.length} 个公开 JSON 前缀，basePath: ${
      basePath || '(空)'
    }）。`,
  );
} else {
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, expected, 'utf8');
  console.log(
    `已生成 ${outputPath}（${prefixes.length} 个公开 JSON 前缀，basePath: ${
      basePath || '(空)'
    }）。`,
  );
}

function buildConfig({ basePath: currentBasePath, prefixes: currentPrefixes }) {
  const locationPattern = `^(?:${currentPrefixes.join('|')})(?:/|$)`;
  return `# AUTO-GENERATED FILE. DO NOT EDIT.
# Source: apps/web/lib/api-cache-policy.ts
# Regenerate: pnpm exec tsx scripts/generate-nginx-cache-policy.mjs
# Check:      pnpm exec tsx scripts/generate-nginx-cache-policy.mjs --check
#
# 只对公开只读 JSON 前缀开启 gzip；私有 JSON（/api/admin、/api/account、/api/auth 等）
# 不匹配该 location，因此不会在这里被压缩。
# 本文件是独立 include 片段：请放进 server { } 内，或放入主配置已 include 的目录。
# /v2 部署必须在 server { } 中显式 include 本文件，并放在 location ~ ^/v2... 之前；
# 不要依赖目录 glob 的字典序来保证顺序；文件名没有顺序含义。
# 注意：location 级 proxy_set_header 会关闭 server 级的转发头继承；
# 若生产 server 级还有 Upgrade/Connection/自定义头，请按
# docs/API_JSON_GZIP_NGINX.md 的「只覆盖必要头」写法调整。
# 当前部署 basePath: ${currentBasePath ? `"${currentBasePath}"` : '(空)'}

location ~ ${locationPattern} {
    proxy_pass http://127.0.0.1:3300;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-Port $server_port;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;

    gzip on;
    gzip_comp_level 5;
    gzip_proxied any;
    gzip_vary on;
    gzip_types application/json;
}
`;
}

function normalizeBasePath(value) {
  const trimmed = value.trim().replace(/\/+$/u, '');
  if (!trimmed || trimmed === '/') {
    return '';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}
