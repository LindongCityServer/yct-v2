import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { format, resolveConfig } from 'prettier';
import {
  REPO_ROOT,
  RELEASE_NOTES_PATH,
  calculateNextReleaseVersion,
  createReleaseManifest,
  getSourceFingerprint,
  readReleaseNotesFile,
} from './release-manifest.mjs';

const RELEASEABLE_TYPES = new Set(['feat', 'fix', 'perf', 'style']);
/** 对外版本号必须跟随 release-notes：根包、Web 包与 QQ 机器人包。 */
const VERSIONED_PACKAGES = [
  'package.json',
  'apps/web/package.json',
  'integrations/qq-bot/package.json',
];

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printUsage();
    process.exit(0);
  }
  // --amend 只重签「当前已准备版本」；版本级别在新建发布时确定，两者同时出现必然冲突。
  // 之前 --amend --bump 会先按 bump 算出下一个版本再撞上「不能改版本号」的报错，提示很误导。
  if (options.amend && options.bump) {
    throw new Error(
      '--amend 不能与 --bump 同时使用：--amend 只重签当前已准备版本的源码指纹，版本级别请在新建发布时指定。',
    );
  }

  const releaseNotes = readReleaseNotesFile();
  const currentManifest = createReleaseManifest({ buildId: 'prepare' });
  const latestRelease = releaseNotes.releases[0] ?? null;
  if (options.amend && !latestRelease) {
    throw new Error('没有可供 --amend 修改的已准备版本。');
  }

  // 失败重跑幂等：请求与最新一条准备记录完全一致时复用该版本，不再往上跳号。
  const sameRequest =
    !options.amend &&
    latestRelease !== null &&
    isSamePrepareRequest(latestRelease, {
      themes: options.themes,
      changes: options.changes,
      bump: options.bump,
    });
  const isReusingLatest = options.amend || sameRequest;
  const existingRelease = isReusingLatest ? latestRelease : null;

  const previousReleases = isReusingLatest
    ? currentManifest.releases.slice(1)
    : currentManifest.releases;
  const previousRelease = previousReleases[0];
  const changes = isReusingLatest
    ? [...(existingRelease?.changes ?? []), ...(sameRequest ? [] : options.changes)]
    : options.changes;
  const themes = isReusingLatest
    ? [...new Set([...(existingRelease?.themes ?? []), ...(sameRequest ? [] : options.themes)])]
    : [...new Set(options.themes)];
  // --amend 允许不带主题/变更：用于合并后重签源码指纹（版本与摘要保持不变）。
  // --amend 允许完全不带参数：用于合并后重签源码指纹（版本与摘要保持不变）。
  const resignOnly =
    isReusingLatest && options.themes.length === 0 && options.changes.length === 0;
  if (!resignOnly && themes.length === 0) {
    throw new Error('至少填写一个主题，例如 --theme map 或 --theme map,web。');
  }
  if (!resignOnly && changes.length === 0) {
    throw new Error('至少填写一项用户可感知变更，例如 --change "feat|支持导出路线"。');
  }
  if (resignOnly) {
    console.log(`未提供 --theme / --change：仅重签 ${existingRelease?.version} 的源码指纹并刷新 CHANGELOG。`);
  }

  const bump =
    options.bump ?? existingRelease?.bump ?? (isReusingLatest ? undefined : 'patch');
  if (bump === 'major' && !changes.some((change) => change.breaking)) {
    throw new Error('--bump major 需要至少一项带 ! 的破坏性变更。');
  }
  if (bump && changes.some((change) => change.breaking) && bump !== 'major') {
    throw new Error('包含破坏性变更时必须使用 --bump major。');
  }

  const candidate = {
    version: '0.0.0',
    releasedAt: options.releasedAt ?? existingRelease?.releasedAt ?? new Date().toISOString(),
    sourceFingerprint: getSourceFingerprint(),
    themes,
    changes,
    ...(bump ? { bump } : {}),
  };
  candidate.version = sameRequest
    ? latestRelease.version
    : calculateNextReleaseVersion(previousRelease, candidate, previousReleases);
  if (sameRequest) {
    console.log(
      `检测到与最新准备记录 ${latestRelease.version} 相同的发布请求，复用该版本号（重跑不会跳号）。`,
    );
  }
  if (existingRelease && candidate.version !== existingRelease.version) {
    throw new Error(
      `--amend 不能把已准备版本 ${existingRelease.version} 改为 ${candidate.version}；请新建发布记录或保留原 bump。`,
    );
  }

  const nextReleaseNotes = {
    schemaVersion: releaseNotes.schemaVersion,
    historyCutoffSha: releaseNotes.historyCutoffSha,
    releases: isReusingLatest
      ? [candidate, ...releaseNotes.releases.slice(1)]
      : [candidate, ...releaseNotes.releases],
  };

  if (options.dryRun) {
    console.log(JSON.stringify(candidate, null, 2));
    process.exit(0);
  }

  const writeReleaseNotes = async () => {
    const prettierConfig = (await resolveConfig(RELEASE_NOTES_PATH, { editorconfig: true })) ?? {};
    const formattedReleaseNotes = await format(JSON.stringify(nextReleaseNotes), {
      ...prettierConfig,
      parser: 'json',
      // 仓库统一 LF；不能让 .editorconfig 的 end_of_line 决定，否则整份文件变成 CRLF 假 diff。
      endOfLine: 'lf',
    });
    writeFileSync(RELEASE_NOTES_PATH, formattedReleaseNotes, 'utf8');
  };

  const versionedPaths = VERSIONED_PACKAGES.map((relative) => resolve(REPO_ROOT, relative));
  const rollbackSnapshot = new Map([
    [RELEASE_NOTES_PATH, readFileSync(RELEASE_NOTES_PATH, 'utf8')],
    ...versionedPaths.map((absolute) => [absolute, readFileSync(absolute, 'utf8')]),
  ]);
  const rollback = () => {
    for (const [absolute, content] of rollbackSnapshot) {
      writeFileSync(absolute, content, 'utf8');
    }
  };

  // 先落 release-notes：generate.mjs 要读它才知道新版本的区间。
  await writeReleaseNotes();
  console.log(`已准备版本 ${candidate.version}，变更 ${candidate.changes.length} 项。`);
  console.log(`发布清单：${RELEASE_NOTES_PATH}`);

  // 版本号只以 release-notes 为真源：发版时同步到各包，避免 package.json 落后。
  const synced = await syncPackageVersions(candidate.version);
  if (synced.length > 0) {
    console.log(`已同步包版本号：${synced.join('、')}`);
  }

  // 发版前必须刷新 CHANGELOG，否则 build 末尾的 changelog:check 会因漏收录已合并 PR 而红灯。
  // --strict 已是默认：GitHub 元数据不可用 / 条目降级 / 浅克隆时直接失败。
  // 失败时回滚本次已写入的 release-notes 与 package.json，不留半成品。
  try {
    execFileSync(process.execPath, [resolve(REPO_ROOT, 'scripts/changelog/generate.mjs')], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  } catch (error) {
    rollback();
    throw new Error(
      `CHANGELOG 生成失败，发版未完成（release-notes 与 package.json 已回滚）：${
        error instanceof Error ? error.message : String(error)
      }\n修复 gh 登录 / GH_TOKEN 后重跑同一条 release:prepare 命令即可，版本号不会连跳。`,
    );
  }
  console.log('已刷新 CHANGELOG（scripts/changelog/generate.mjs）。');

  // package.json 与 CHANGELOG 都参与源码指纹：必须在所有写入结束后重算，
  // 否则产物构建 assertLatestReleaseMatchesSource 会因指纹不一致而必然失败。
  const finalFingerprint = getSourceFingerprint();
  if (finalFingerprint !== candidate.sourceFingerprint) {
    candidate.sourceFingerprint = finalFingerprint;
    await writeReleaseNotes();
    console.log(`已按最终工作区重算源码指纹：${finalFingerprint.slice(0, 12)}…`);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

/** 同一次发布请求的重跑：主题、变更与 bump 完全一致时不应再生成新版本号。 */
function isSamePrepareRequest(release, { themes, changes, bump }) {
  const sameThemes =
    JSON.stringify([...(release.themes ?? [])].sort()) === JSON.stringify([...themes].sort());
  const sameChanges = JSON.stringify(release.changes ?? []) === JSON.stringify(changes);
  // 省略 --bump 时默认 patch；只有显式写了别的级别才算不同请求。
  const sameBump = (release.bump ?? 'patch') === (bump ?? 'patch');
  return sameThemes && sameChanges && sameBump;
}

/** 把最新版本号写进对外包，并保持与仓库一致的 prettier 格式。 */
async function syncPackageVersions(version) {
  const changed = [];
  for (const relative of VERSIONED_PACKAGES) {
    const absolute = resolve(REPO_ROOT, relative);
    const pkg = JSON.parse(readFileSync(absolute, 'utf8'));
    if (pkg.version === version) {
      continue;
    }
    pkg.version = version;
    const config = (await resolveConfig(absolute, { editorconfig: true })) ?? {};
    writeFileSync(
      absolute,
      await format(JSON.stringify(pkg), { ...config, parser: 'json', endOfLine: 'lf' }),
      'utf8',
    );
    changed.push(relative);
  }
  return changed;
}

function parseArgs(argv) {
  const options = {
    amend: false,
    changes: [],
    dryRun: false,
    help: false,
    bump: null,
    releasedAt: null,
    themes: [],
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (argument === '--amend') {
      options.amend = true;
      continue;
    }
    if (argument === '--dry-run') {
      options.dryRun = true;
      continue;
    }
    if (argument === '--bump') {
      const value = readNextValue(argv, ++index, '--bump');
      if (!new Set(['major', 'minor', 'patch']).has(value)) {
        throw new Error('--bump 只能是 major、minor 或 patch。');
      }
      options.bump = value;
      continue;
    }
    if (argument === '--theme') {
      options.themes.push(...readNextValue(argv, ++index, '--theme').split(/[,\s]+/u));
      continue;
    }
    if (argument === '--change') {
      options.changes.push(parseChange(readNextValue(argv, ++index, '--change')));
      continue;
    }
    if (argument === '--date') {
      const value = readNextValue(argv, ++index, '--date');
      if (Number.isNaN(Date.parse(value))) {
        throw new Error(`--date 不是有效的日期时间：${value}`);
      }
      options.releasedAt = value;
      continue;
    }
    throw new Error(`未知参数：${argument}。使用 pnpm release:prepare --help 查看用法。`);
  }

  options.themes = [
    ...new Set(options.themes.map((theme) => theme.trim().toLowerCase()).filter(Boolean)),
  ];
  return options;
}

function parseChange(value) {
  const separatorIndex = value.indexOf('|');
  if (separatorIndex <= 0) {
    throw new Error('变更格式必须是 category[!]|用户可感知摘要，例如 feat|支持导出路线。');
  }
  const categoryWithBreaking = value.slice(0, separatorIndex).trim();
  const summary = value.slice(separatorIndex + 1).trim();
  const match = /^(feat|fix|perf|style)(!)?$/u.exec(categoryWithBreaking);
  if (!match || !RELEASEABLE_TYPES.has(match[1]) || !summary) {
    throw new Error('变更类型必须是 feat、fix、perf 或 style，可追加 ! 表示破坏性变更。');
  }
  return {
    category: match[1],
    breaking: Boolean(match[2]),
    summary,
  };
}

function readNextValue(argv, index, flag) {
  const value = argv[index]?.trim();
  if (!value || value.startsWith('--')) {
    throw new Error(`${flag} 需要一个值。`);
  }
  return value;
}

function printUsage() {
  console.log(`用法：
  pnpm release:prepare --theme map,web --change "feat|支持导出路线"

参数：
  --bump <级别>        可选：major、minor、patch；新发布默认 patch，破坏性变更必须 major
  --theme <主题>       一个或多个稳定主题标识，逗号分隔
  --change <变更>      category[!]|用户可感知摘要，可重复
  --date <时间>        可选，ISO 日期时间；默认使用当前时间
  --amend              重签当前已准备版本（可追加 --theme/--change，不能与 --bump 同用）
  --dry-run            只输出候选版本，不写入发布清单
  --help               显示此帮助`);
}
