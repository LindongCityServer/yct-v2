import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SCRIPT_ROOT = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(SCRIPT_ROOT, '..', '..');
export const RELEASE_NOTES_PATH = resolve(REPO_ROOT, 'apps/web/release-notes.json');
export const CHANGELOG_PATH = resolve(REPO_ROOT, 'CHANGELOG.md');
export const REPO_SLUG = 'LindongCityServer/yct-v2';

const GIT_CANDIDATES = [
  'C:\\Program Files\\Git\\cmd\\git.exe',
  'C:\\Program Files (x86)\\Git\\cmd\\git.exe',
];
const GH_CANDIDATES = [
  'C:\\Program Files\\GitHub CLI\\gh.exe',
  'C:\\Program Files (x86)\\GitHub CLI\\gh.exe',
];

function resolveTool(envName, candidates, command) {
  const fromEnv = process.env[envName];
  if (fromEnv && existsSync(fromEnv)) {
    return fromEnv;
  }
  try {
    const output = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', [command], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    const first = output.split(/\r?\n/u)[0];
    if (first) {
      return first;
    }
  } catch {
    // 继续查找常见安装路径。
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error(`找不到 ${command}，请安装后加入 PATH，或设置 ${envName}。`);
}

export function resolveGitExe() {
  return resolveTool('YCT_GIT_EXE', GIT_CANDIDATES, 'git');
}

export function resolveGhExe() {
  return resolveTool('YCT_GH_EXE', GH_CANDIDATES, 'gh');
}

function toolEnvironment(gitExe) {
  const gitDirectory = dirname(gitExe);
  const current = process.env.PATH ?? '';
  const hasGitDirectory = current.split(delimiter).includes(gitDirectory);
  return {
    ...process.env,
    PATH: hasGitDirectory ? current : `${gitDirectory}${delimiter}${current}`,
  };
}

export function runGit(args, { allowFailure = false } = {}) {
  const gitExe = resolveGitExe();
  try {
    return execFileSync(gitExe, args, {
      cwd: REPO_ROOT,
      encoding: 'utf8',
      env: toolEnvironment(gitExe),
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    if (allowFailure) {
      return null;
    }
    const stderr = error?.stderr?.toString().trim();
    throw new Error(stderr || `git 执行失败：git ${args.join(' ')}`);
  }
}

export function runGhJson(args) {
  const ghExe = resolveGhExe();
  const gitExe = resolveGitExe();
  const output = execFileSync(ghExe, args, {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: toolEnvironment(gitExe),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const text = output.trim();
  return text ? JSON.parse(text) : [];
}

export function readReleaseNotes() {
  return JSON.parse(readFileSync(RELEASE_NOTES_PATH, 'utf8'));
}

export function latestRelease(notes = readReleaseNotes()) {
  const releases = Array.isArray(notes.releases) ? notes.releases : [];
  if (releases.length === 0 || !releases[0].releasedAt) {
    throw new Error('apps/web/release-notes.json 中没有可用的 releasedAt。');
  }
  return releases[0];
}

export function resolveBoundary(value) {
  if (!value) {
    return null;
  }
  const commit = runGit(['rev-parse', '--verify', '--quiet', `${value}^{commit}`], {
    allowFailure: true,
  });
  if (commit) {
    const dateText = runGit(['show', '-s', '--format=%cI', value]);
    return { ref: value, date: new Date(dateText), label: `${value}（${dateText}）` };
  }
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    throw new Error(
      `无法把 "${value}" 识别为 git 引用或日期。示例：--from 111f8be 或 --from 2026-11-02T12:23:26Z`,
    );
  }
  return { ref: null, date: new Date(timestamp), label: value };
}

const pullRequestNumberPattern = /\(#(\d+)\)\s*$/u;
const mergeCommitPullRequestPattern = /^Merge pull request #(\d+)\s+from\s+/u;
const closingIssuePattern = /(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s+#(\d+)/giu;
let cachedRepoSlug = null;

export function parsePullRequestNumber(subject) {
  const text = String(subject ?? '');
  const match = pullRequestNumberPattern.exec(text) ?? mergeCommitPullRequestPattern.exec(text);
  return match ? Number(match[1]) : null;
}

/** 从远端地址解析 owner/repo，避免脚本依赖硬编码 slug。 */
export function resolveRepoSlug() {
  if (cachedRepoSlug) {
    return cachedRepoSlug;
  }
  const remote = runGit(['remote', 'get-url', 'origin'], { allowFailure: true });
  const match = /github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/u.exec(remote ?? '');
  if (!match) {
    console.warn(
      `⚠ 无法从 origin（${remote ?? '未配置'}）解析 GitHub owner/repo，回退到 ${REPO_SLUG}；日志里的 PR/issue 链接可能指向错误仓库。`,
    );
  }
  cachedRepoSlug = match ? `${match[1]}/${match[2]}` : REPO_SLUG;
  return cachedRepoSlug;
}

/**
 * 从 git 历史解析 squash 合并提交，作为不依赖 GitHub API 的数据源。
 * 账号被封或 gh 未登录时，`gh pr list` 会返回空数组，这会让覆盖率校验恒通过并清空日志。
 */
export function isShallowRepository() {
  return runGit(['rev-parse', '--is-shallow-repository'], { allowFailure: true }) === 'true';
}

export function getMergedPullRequestsFromGit() {
  const shallow = isShallowRepository();
  if (shallow) {
    console.warn(
      '⚠ 当前是浅克隆（git rev-parse --is-shallow-repository = true），git 历史不完整，已合并 PR 会被漏算。\n' +
        '   处理方式：git fetch --unshallow（CI 用 actions/checkout 的 fetch-depth: 0）。',
    );
  }
  const hasOriginMain = Boolean(
    runGit(['rev-parse', '--verify', '--quiet', 'origin/main'], { allowFailure: true }),
  );
  if (!hasOriginMain) {
    console.warn(
      '⚠ 本地没有 origin/main，回退到 HEAD 计算已合并 PR；未 fetch 时可能漏掉已合并的提交。',
    );
  }
  const baseRef = hasOriginMain ? 'origin/main' : 'HEAD';
  const log = runGit([
    'log',
    '--first-parent',
    '--format=%H%x1f%cI%x1f%an%x1f%ae%x1f%s%x1f%b%x1e',
    baseRef,
  ]);
  const slug = resolveRepoSlug();
  const records = [];
  for (const record of log.split('\x1e')) {
    const normalized = record.trim();
    if (!normalized) {
      continue;
    }
    const [sha, mergedAt, authorName, authorEmail, subject, body] = normalized.split('\x1f');
    const number = parsePullRequestNumber(subject);
    if (number === null) {
      continue;
    }
    records.push({
      number,
      title: subject,
      mergedAt,
      author: { login: extractGithubLogin(authorEmail, authorName) },
      url: `https://github.com/${slug}/pull/${number}`,
      mergeCommit: { oid: sha },
      closingIssuesReferences: parseClosingIssues(body ?? '', slug),
    });
  }
  return records.sort((left, right) => new Date(left.mergedAt) - new Date(right.mergedAt));
}

function extractGithubLogin(email, name) {
  const match = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/iu.exec(email ?? '');
  if (match) {
    return match[1];
  }
  const localPart = (email ?? '').split('@')[0]?.trim();
  return localPart || name || 'unknown';
}

function parseClosingIssues(body, slug) {
  const issues = new Map();
  for (const match of body.matchAll(closingIssuePattern)) {
    const number = Number(match[1]);
    issues.set(number, {
      number,
      url: `https://github.com/${slug}/issues/${number}`,
    });
  }
  return [...issues.values()];
}

function getMergedPullRequestsFromGh() {
  const pullRequests = runGhJson([
    'pr',
    'list',
    '--repo',
    resolveRepoSlug(),
    '--state',
    'merged',
    '--limit',
    '1000',
    // `gh pr list` 不支持 closingIssuesReferences（只有 `gh pr view` 支持），
    // 带上它会让整个请求失败并静默退回 git 提交标题（“Merge pull request #N from…”）。
    // 关联 issue 统一由合并提交正文解析。
    '--json',
    'number,title,mergedAt,author,url,mergeCommit',
  ]);
  return pullRequests
    .filter((item) => item && item.mergedAt)
    .sort((left, right) => new Date(left.mergedAt) - new Date(right.mergedAt));
}

/**
 * `gh pr list` 不返回 closingIssuesReferences，用 GraphQL 批量补齐关联 issue。
 * 失败不影响标题/作者，由调用方按「可降级」处理（--strict 下仍然会失败）。
 */
function fetchClosingIssuesFromGh(pullRequests) {
  const targets = pullRequests.filter(
    (item) => (item.closingIssuesReferences?.length ?? 0) === 0 && item.number,
  );
  const links = new Map();
  if (targets.length === 0) {
    return links;
  }
  const [owner, name] = resolveRepoSlug().split('/');
  if (!owner || !name) {
    return links;
  }
  const batchSize = 20;
  for (let start = 0; start < targets.length; start += batchSize) {
    const batch = targets.slice(start, start + batchSize);
    const aliases = batch
      .map(
        (item, index) =>
          `p${index}: pullRequest(number: ${Number(item.number)}) { number closingIssuesReferences(first: 20) { nodes { number url } } }`,
      )
      .join('\n');
    const query = `query { repository(owner: "${owner}", name: "${name}") { ${aliases} } }`;
    const payload = runGhJson(['api', 'graphql', '-f', `query=${query}`]);
    for (const value of Object.values(payload?.data?.repository ?? {})) {
      const nodes = value?.closingIssuesReferences?.nodes;
      if (Array.isArray(nodes) && nodes.length > 0) {
        links.set(String(value.number), nodes);
      }
    }
  }
  return links;
}

/**
 * 已关闭但未合并的 PR（release 分支压缩合入 / 被替代关闭）。
 * git 的 first-parent 历史里没有 Merge pull request 记录，只靠 git 会整段漏算。
 */
export function getClosedPullRequests() {
  const payload = runGhJson([
    'pr',
    'list',
    '--repo',
    resolveRepoSlug(),
    '--state',
    'closed',
    '--limit',
    '300',
    '--json',
    'number,title,closedAt,mergedAt,author,url',
  ]);
  return payload
    .filter((item) => item && item.mergedAt == null && item.closedAt)
    .map((item) => ({
      number: Number(item.number),
      title: String(item.title ?? ''),
      author: item.author?.login ?? null,
      url: item.url,
      mergedAt: item.closedAt,
      closedUnmerged: true,
      closingIssuesReferences: [],
    }));
}

/** 读取 `<!-- changelog:ignore #77 原因 -->` 声明的排除项。 */
export function parseIgnoredPullNumbers(text) {
  const ignored = new Map();
  for (const match of String(text ?? '').matchAll(/<!--\s*changelog:ignore\s+#(\d+)([^>]*)-->/gu)) {
    ignored.set(match[1], match[2].trim() || '未注明原因');
  }
  return ignored;
}

/** 合并提交标题在 gh 不可用时会被直接写进日志，这里用来识别降级条目。 */
const DEGRADED_TITLE_PATTERN = /^Merge pull request #\d+\s+from\s+/u;

/**
 * git 是唯一必需的数据源；gh 可用时补充标题、作者与关联 issue。
 *
 * gh 失败不再静默：`onGhFailure` 会拿到失败原因，调用方决定是显式报错还是降级继续；
 * 返回值里的 `degraded` 列出所有仍在使用合并提交标题的 PR，便于提示「缺失项」。
 */
export function getMergedPullRequests({ onGhFailure } = {}) {
  const fromGit = getMergedPullRequestsFromGit();
  let fromGh = [];
  let ghError = null;
  try {
    fromGh = getMergedPullRequestsFromGh();
  } catch (error) {
    ghError = error instanceof Error ? error : new Error(String(error));
    onGhFailure?.(ghError);
  }
  if (fromGh.length > 0) {
    try {
      const issueLinks = fetchClosingIssuesFromGh(fromGh);
      fromGh = fromGh.map((item) =>
        issueLinks.has(String(item.number))
          ? { ...item, closingIssuesReferences: issueLinks.get(String(item.number)) }
          : item,
      );
    } catch (error) {
      onGhFailure?.(error instanceof Error ? error : new Error(String(error)));
    }
  }
  // release 分支合并（Merge pull request #N into release/x）不在 main 的 first-parent 历史里，
  // 只靠 git 会漏算；有 gh 数据时把 gh 独有、且区间内的条目也纳入。
  const gitNumbers = new Set(fromGit.map((item) => String(item.number)));
  const releaseBranchOnly = fromGh.filter((item) => !gitNumbers.has(String(item.number)));
  if (releaseBranchOnly.length > 0) {
    console.warn(
      `⚠ ${releaseBranchOnly.length} 个 PR 只出现在 gh 数据里（经 release 分支合并），已纳入覆盖校验。`,
    );
  }
  const merged =
    fromGh.length === 0
      ? fromGit
      : fromGit.map((item) => {
          const fallback = fromGh.find((entry) => String(entry.number) === String(item.number));
          if (!fallback) {
            return item;
          }
          return {
            ...item,
            title: fallback.title || item.title,
            url: fallback.url || item.url,
            author: fallback.author || item.author,
          };
        });
  const all = [...merged, ...releaseBranchOnly];
  const degraded = all.filter((item) => DEGRADED_TITLE_PATTERN.test(String(item.title ?? '')));
  return { pullRequests: all, ghError, degraded, releaseBranchOnly };
}

export function selectPullRequests(pullRequests, from, to) {
  return pullRequests.filter((item) => {
    const mergedAt = new Date(item.mergedAt);
    if (from && mergedAt <= from.date) {
      return false;
    }
    if (to && mergedAt > to.date) {
      return false;
    }
    return true;
  });
}

export function groupTitle(title) {
  const normalized = String(title ?? '');
  const match =
    /^(feat|fix|perf|style|refactor|docs|chore|build|ci|test)(\([^)]*\))?(!)?:\s*/u.exec(
      normalized,
    );
  const groups = {
    feat: '新功能',
    fix: '修复',
    perf: '性能',
    style: '样式',
    refactor: '重构',
    docs: '文档',
    chore: '维护',
    build: '维护',
    ci: '维护',
    test: '维护',
  };
  if (!match) {
    return { group: '其他', summary: normalized.trim(), breaking: false };
  }
  return {
    group: match[3] ? '破坏性变更' : (groups[match[1]] ?? '其他'),
    summary: normalized
      .slice(match[0].length)
      .replace(/\s*\(#\d+\)\s*$/u, '')
      .trim(),
    breaking: Boolean(match[3]),
  };
}

export function renderGroups(pullRequests) {
  const order = ['破坏性变更', '新功能', '修复', '性能', '样式', '重构', '文档', '维护', '其他'];
  const buckets = new Map(order.map((name) => [name, []]));
  for (const pr of pullRequests) {
    const { group, summary } = groupTitle(pr.title);
    const parts = [`[#${pr.number}](${pr.url})`];
    if (pr.author?.login) {
      parts.push(`@${pr.author.login}`);
    }
    for (const issue of pr.closingIssuesReferences ?? []) {
      parts.push(`关闭 [#${issue.number}](${issue.url})`);
    }
    buckets.get(group).push(`- ${summary}（${parts.join('，')}）`);
  }
  const lines = [];
  for (const name of order) {
    const entries = buckets.get(name);
    if (entries.length === 0) {
      continue;
    }
    // 标题与列表之间留空行：与 prettier 对 markdown 的要求一致，生成后无需再格式化。
    lines.push(`### ${name}`, '', ...entries, '');
  }
  return lines.join('\n').trimEnd();
}

export function parseArgs(argv) {
  const options = {
    from: null,
    to: null,
    out: null,
    file: null,
    section: 'Unreleased',
    strict: true,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
    } else if (argument === '--strict') {
      options.strict = true;
    } else if (argument === '--allow-degraded') {
      // 默认 strict：只有显式选择时才允许写入降级标题 / 浅克隆结果。
      options.strict = false;
    } else if (
      argument === '--from' ||
      argument === '--to' ||
      argument === '--out' ||
      argument === '--file' ||
      argument === '--section'
    ) {
      const value = argv[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 缺少参数值。`);
      }
      options[argument.slice(2)] = value;
      index += 1;
    } else {
      throw new Error(`未知参数：${argument}`);
    }
  }
  return options;
}

export function formatDate(value) {
  return new Date(value).toISOString();
}
