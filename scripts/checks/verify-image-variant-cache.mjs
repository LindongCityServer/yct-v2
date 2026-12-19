#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

// 生产环境验收：变体 200 必须带 immutable，缺失变体必须 404 + no-store。
//
// 用法：
//   node scripts/checks/verify-image-variant-cache.mjs --base-url https://yct.shangxiaoguan.top
//   node scripts/checks/verify-image-variant-cache.mjs --base-url https://yct.shangxiaoguan.top --base-path /v2
//   node scripts/checks/verify-image-variant-cache.mjs --base-url http://127.0.0.1:3300
const execFileAsync = promisify(execFile);
const root = path.resolve(import.meta.dirname, '../..');
const manifestPath = path.join(root, 'apps/web/lib/data/content-image-variants.json');
const preferredSource = '/legacy-assets/data/content_banner/yct-v2.jpg';
const preferredWidths = [720, 768, 1440, 390];

const options = parseArgs(process.argv.slice(2));
if (options.help) {
  console.log(`用法：node scripts/checks/verify-image-variant-cache.mjs [--base-url <url>] [--base-path <path>]

  --base-url   站点地址，默认 http://127.0.0.1:3300
  --base-path  站点 basePath，例如 /v2；根路径部署留空
`);
  process.exit(0);
}

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
const sourceKey = manifest.sources[preferredSource]
  ? preferredSource
  : Object.keys(manifest.sources)[0];
const entry = manifest.sources[sourceKey];
const width = preferredWidths.find((candidate) => entry.variants[String(candidate)]);
if (!width) {
  throw new Error(`${sourceKey} 没有可用于验收的变体宽度。`);
}

const variantPath = entry.variants[String(width)];
const missingPath = variantPath.replace(/[^/]+$/, '__missing__.webp');
const variantUrl = buildUrl(options.baseUrl, options.basePath, variantPath);
const missingUrl = buildUrl(options.baseUrl, options.basePath, missingPath);

console.log(`验收站点：${options.baseUrl}${options.basePath || '/'}`);
console.log(`存在变体：${variantUrl}`);
console.log(`缺失变体：${missingUrl}`);

const errors = [];
let existing;
let missing;
try {
  existing = await head(variantUrl);
  missing = await head(missingUrl);
} catch (error) {
  console.error('');
  console.error(`验收失败：${error.message}`);
  process.exit(1);
}

const variantCacheControl = existing.headers['cache-control'] ?? '';
const variantExpires = existing.headers.expires ?? '';
if (existing.status !== 200) {
  errors.push(`存在变体应返回 200，实际 ${existing.status}`);
}
if (!/max-age=31536000/i.test(variantCacheControl)) {
  errors.push(`存在变体缺少 max-age=31536000：${variantCacheControl || '(无 Cache-Control)'}`);
}
if (!/immutable/i.test(variantCacheControl)) {
  errors.push(`存在变体缺少 immutable：${variantCacheControl || '(无 Cache-Control)'}`);
}
if (/no-store/i.test(variantCacheControl)) {
  errors.push(`存在变体不应带 no-store：${variantCacheControl}`);
}
if (variantExpires) {
  errors.push(`存在变体不应带 Expires（已移除 expires 1y）：${variantExpires}`);
}

const missingCacheControl = missing.headers['cache-control'] ?? '';
if (missing.status !== 404) {
  errors.push(`缺失变体应返回 404，实际 ${missing.status}`);
}
if (!/no-store/i.test(missingCacheControl)) {
  errors.push(`缺失变体缺少 no-store：${missingCacheControl || '(无 Cache-Control)'}`);
}
if (/max-age=31536000|immutable/i.test(missingCacheControl)) {
  errors.push(`缺失变体不应带长缓存：${missingCacheControl}`);
}

console.log('');
console.log(
  `200 检查：status=${existing.status} cache-control=${variantCacheControl || '(无)'} expires=${variantExpires || '(无)'}`,
);
console.log(`404 检查：status=${missing.status} cache-control=${missingCacheControl || '(无)'}`);

if (errors.length > 0) {
  console.error('');
  console.error('验收失败：');
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log('');
console.log('验收通过：变体 200 长缓存正确，缺失变体 404 且 no-store。');

function parseArgs(args) {
  const parsed = { baseUrl: 'http://127.0.0.1:3300', basePath: '', help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') {
      parsed.help = true;
    } else if (arg === '--base-url') {
      parsed.baseUrl = normalizeBaseUrl(args[++index]);
    } else if (arg === '--base-path') {
      parsed.basePath = normalizeBasePath(args[++index]);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return parsed;
}

function normalizeBaseUrl(value) {
  if (!value) {
    throw new Error('--base-url 不能为空。');
  }
  return value.replace(/\/+$/, '');
}

function normalizeBasePath(value) {
  const trimmed = (value ?? '').trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') {
    return '';
  }
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function buildUrl(baseUrl, basePath, variantPath) {
  const encoded = variantPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${baseUrl}${basePath}${encoded.startsWith('/') ? encoded : `/${encoded}`}`;
}

async function head(url) {
  let stdout;
  try {
    ({ stdout } = await execFileAsync('curl', ['-sS', '--max-time', '15', '-I', url], {
      encoding: 'utf8',
    }));
  } catch (error) {
    const detail = String(error.stderr ?? error.message).trim();
    throw new Error(
      `无法访问 ${url}（curl 退出码 ${error.code ?? '未知'}）：${detail || '无输出'}`,
    );
  }

  return parseHeaders(stdout);
}

function parseHeaders(text) {
  const lines = text.split(/\r?\n/);
  const statusLine = lines.find((line) => /^HTTP\//i.test(line));
  if (!statusLine) {
    throw new Error(`无法解析 curl 响应：${text.slice(0, 300)}`);
  }

  const status = Number(statusLine.split(/\s+/)[1]);
  const headers = {};
  for (const line of lines) {
    const separator = line.indexOf(':');
    if (separator <= 0) {
      continue;
    }
    const name = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  }

  return { status, headers };
}
