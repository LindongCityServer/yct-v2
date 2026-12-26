#!/usr/bin/env node
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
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
const publicDirectory = path.join(root, 'apps/web/public');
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
// 同时验收 ASCII 与中文封面：中文名最容易在编码/反代解码上出问题，
// 必须覆盖「200 长缓存」与「缺失 404 + no-store」两种语义。
const targets = buildTargets(manifest);
const errors = [];

for (const target of targets) {
  const entry = manifest.sources[target.sourceKey];
  const width = preferredWidths.find((candidate) => entry.variants[String(candidate)]);
  if (!width) {
    errors.push(`[${target.label}] ${target.sourceKey} 没有可用于验收的变体宽度`);
    continue;
  }

  const variantPath = entry.variants[String(width)];
  // 缺 404 的路径保留原文件名（含中文），确保中文名的 404 语义也被覆盖。
  const missingPath = variantPath.endsWith('.webp')
    ? `${variantPath.slice(0, -'.webp'.length)}.__missing__.webp`
    : `${variantPath}.__missing__`;
  const variantUrl = buildUrl(options.baseUrl, options.basePath, variantPath);
  const missingUrl = buildUrl(options.baseUrl, options.basePath, missingPath);

  console.log('');
  console.log(`[${target.label}] 验收站点：${options.baseUrl}${options.basePath || '/'}`);
  console.log(`[${target.label}] 存在变体：${variantUrl}`);
  console.log(`[${target.label}] 缺失变体：${missingUrl}`);

  let existing;
  let missing;
  try {
    existing = await head(variantUrl);
    missing = await head(missingUrl);
  } catch (error) {
    errors.push(`[${target.label}] 无法访问变体：${error.message}`);
    continue;
  }

  const variantCacheControl = existing.headers['cache-control'] ?? '';
  const variantExpires = existing.headers.expires ?? '';
  if (existing.status !== 200) {
    errors.push(`[${target.label}] 存在变体应返回 200，实际 ${existing.status}`);
  }
  if (!/max-age=31536000/i.test(variantCacheControl)) {
    errors.push(
      `[${target.label}] 存在变体缺少 max-age=31536000：${variantCacheControl || '(无 Cache-Control)'}`,
    );
  }
  if (!/immutable/i.test(variantCacheControl)) {
    errors.push(
      `[${target.label}] 存在变体缺少 immutable：${variantCacheControl || '(无 Cache-Control)'}`,
    );
  }
  if (/no-store/i.test(variantCacheControl)) {
    errors.push(`[${target.label}] 存在变体不应带 no-store：${variantCacheControl}`);
  }
  if (variantExpires) {
    errors.push(`[${target.label}] 存在变体不应带 Expires（已移除 expires 1y）：${variantExpires}`);
  }

  const missingCacheControl = missing.headers['cache-control'] ?? '';
  if (missing.status !== 404) {
    errors.push(`[${target.label}] 缺失变体应返回 404，实际 ${missing.status}`);
  }
  if (!/no-store/i.test(missingCacheControl)) {
    errors.push(
      `[${target.label}] 缺失变体缺少 no-store：${missingCacheControl || '(无 Cache-Control)'}`,
    );
  }
  if (/max-age=31536000|immutable/i.test(missingCacheControl)) {
    errors.push(`[${target.label}] 缺失变体不应带长缓存：${missingCacheControl}`);
  }

  // alias 校验：200 变体的字节必须与本次部署根里的工件完全一致。
  // 若 nginx alias 指向了其他目录，常见表现是 200 + 另一份内容（或 HTML），
  // 仅看状态码/缓存头会假通过，因此这里比对 Content-Type、WebP 魔数与 SHA-256。
  if (existing.status === 200) {
    const localVariantFile = path.join(publicDirectory, variantPath.slice(1));
    let localBytes;
    try {
      localBytes = await readFile(localVariantFile);
    } catch {
      errors.push(`[${target.label}] 本地缺少变体工件，无法校验 alias 部署根：${localVariantFile}`);
    }

    const contentType = existing.headers['content-type'] ?? '';
    if (contentType && !/image\/webp/i.test(contentType)) {
      errors.push(`[${target.label}] 变体 Content-Type 不是 image/webp：${contentType || '(无)'}`);
    }

    let remoteBytes;
    try {
      remoteBytes = await fetchBody(variantUrl);
    } catch (error) {
      errors.push(`[${target.label}] 无法下载变体内容：${error.message}`);
    }

    if (remoteBytes && !isWebp(remoteBytes)) {
      errors.push(
        `[${target.label}] 变体内容不是合法 WebP（疑似 alias 指向错误目录或返回 HTML）`,
      );
    }
    if (remoteBytes && localBytes && sha256(remoteBytes) !== sha256(localBytes)) {
      errors.push(
        `[${target.label}] 线上变体字节与本地工件不一致（疑似 alias 指向错误部署根或部署陈旧）`,
      );
    }
  }

  console.log(
    `[${target.label}] 200 检查：status=${existing.status} cache-control=${variantCacheControl || '(无)'} expires=${variantExpires || '(无)'}`,
  );
  console.log(
    `[${target.label}] 404 检查：status=${missing.status} cache-control=${missingCacheControl || '(无)'}`,
  );
}

if (errors.length > 0) {
  console.error('');
  console.error('验收失败：');
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log('');
console.log('验收通过：ASCII 与中文封面的变体 200 长缓存正确、字节与部署根工件一致，缺失变体 404 且 no-store。');

/** 同时验收一个 ASCII 封面与一个中文封面，中文名用于覆盖百分号编码链路。 */
function buildTargets(manifestSources) {
  const asciiSource = manifestSources.sources[preferredSource]
    ? preferredSource
    : Object.keys(manifestSources.sources).find((key) => !/[\u3400-\u9fff]/.test(key));
  const chineseSource = Object.keys(manifestSources.sources).find((key) =>
    /[\u3400-\u9fff]/.test(key),
  );

  const targets = [];
  if (asciiSource) {
    targets.push({ sourceKey: asciiSource, label: 'ASCII 封面' });
  }
  if (chineseSource && chineseSource !== asciiSource) {
    targets.push({ sourceKey: chineseSource, label: '中文封面' });
  }
  if (targets.length === 0) {
    throw new Error('manifest 中没有任何可验收的封面。');
  }

  return targets;
}

/** 下载变体原始字节，用于和部署根工件做逐字节比对。 */
async function fetchBody(url) {
  const { stdout } = await execFileAsync('curl', ['-sS', '--max-time', '30', url], {
    encoding: 'buffer',
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

function isWebp(buffer) {
  return (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  );
}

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
