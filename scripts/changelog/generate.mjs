import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  CHANGELOG_PATH,
  formatDate,
  getClosedPullRequests,
  getMergedPullRequests,
  isShallowRepository,
  latestRelease,
  parseIgnoredPullNumbers,
  resolveRepoSlug,
  parseArgs,
  readReleaseNotes,
  renderGroups,
  resolveBoundary,
  selectPullRequests,
} from './lib.mjs';

const USAGE = `用法：
  node scripts/changelog/generate.mjs [--from <git引用|日期>] [--to <git引用|日期>] [--out <路径>]

  --from   Unreleased 区间起点，默认 apps/web/release-notes.json 最新版本的 releasedAt。
  --to     Unreleased 区间终点，默认当前时间。
  --out    输出文件，默认仓库根目录 CHANGELOG.md。

体例：本日志只收录经 PR 合并的改动；直接推送到 main 的提交不在此列。`;

const HISTORY_NOTE = [
  '这些版本的更新内容仍以 `apps/web/release-notes.json` 的人工摘要为准。',
  '当时仓库没有走 PR 流程，GitHub 上没有可回溯的关联编号，因此不在此重复。',
].join('\n');

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const notes = readReleaseNotes();
  const releases = Array.isArray(notes.releases) ? notes.releases : [];
  const {
    pullRequests: fetchedPullRequests,
    ghError,
    degraded,
  } = getMergedPullRequests({
    onGhFailure: (error) => {
      console.warn(`⚠ 无法从 GitHub API 读取已合并 PR 元数据：${error.message}`);
    },
  });
  if (degraded.length > 0) {
    console.warn(
      `⚠ ${degraded.length} 个 PR 只能使用 git 合并提交标题（形如 “Merge pull request #N from …”）：`,
    );
    for (const pr of degraded) {
      console.warn(`   #${pr.number} ${pr.title}`);
    }
    console.warn('   修复方式：确认 gh 已登录（gh auth status）或设置 GH_TOKEN 后重跑本脚本。');
  }
  const outPath = options.out ?? CHANGELOG_PATH;
  const existing = existsSync(outPath) ? readFileSync(outPath, 'utf8') : null;
  // 重新生成时以现有 CHANGELOG 的 issue 关联为兜底：gh 未登录也不会把「关闭 #54」这类历史关联丢掉。
  const ignored = parseIgnoredPullNumbers(existing ?? '');
  let closedUnmerged = [];
  if (!ghError) {
    try {
      closedUnmerged = getClosedPullRequests().filter((item) => !ignored.has(String(item.number)));
    } catch (error) {
      console.warn(`⚠ 无法读取已关闭 PR：${error.message}`);
    }
  }
  const fetched = [...fetchedPullRequests, ...closedUnmerged];
  const pullRequests = preserveIssueLinks(existing, fetched);

  const shallow = isShallowRepository();
  if (options.strict && (ghError || degraded.length > 0 || shallow)) {
    console.error(
      '✖ --strict：拒绝生成覆盖不完整的日志（gh 不可用 / 条目降级 / 浅克隆），未写入任何文件。',
    );
    process.exit(1);
  }

  const from = options.from
    ? resolveBoundary(options.from)
    : {
        ref: null,
        date: new Date(latestRelease(notes).releasedAt),
        label: latestRelease(notes).releasedAt,
      };
  const to = options.to
    ? resolveBoundary(options.to)
    : { ref: null, date: new Date(), label: '当前时间' };
  const unreleasedPullRequests = selectPullRequests(pullRequests, from, to);

  const windows = releases.map((release, index) => {
    const previous = releases[index + 1];
    const previousDate = previous ? new Date(previous.releasedAt) : null;
    const releasedAt = new Date(release.releasedAt);
    return {
      release,
      previous,
      pullRequests: pullRequests.filter((pr) => {
        const mergedAt = new Date(pr.mergedAt);
        return (previousDate === null || mergedAt > previousDate) && mergedAt <= releasedAt;
      }),
    };
  });

  const newestIndexWithPullRequests = windows.reduce(
    (found, window, index) => (window.pullRequests.length > 0 ? index : found),
    -1,
  );

  const sections = [];
  sections.push(
    renderSection('unreleased', 'Unreleased', renderUnreleased(unreleasedPullRequests, from, to)),
  );
  for (let index = 0; index <= newestIndexWithPullRequests; index += 1) {
    const window = windows[index];
    sections.push(
      renderSection(
        `release:${window.release.version}`,
        `${window.release.version} — ${formatDate(window.release.releasedAt).slice(0, 10)}`,
        renderRelease(window),
      ),
    );
  }

  const historicalReleases = windows.slice(newestIndexWithPullRequests + 1);
  if (historicalReleases.length > 0) {
    const newest = historicalReleases[0].release.version;
    sections.push(renderSection('history', `历史区间（2.0.0 – ${newest}）未回溯`, HISTORY_NOTE));
  }

  const merged = existing ? mergeIntoExisting(existing, sections) : renderDocument(sections);
  // 合并 PR 后自动区段会补上 #142/#143，手工补充段里的同号条目就成了重复，这里自动清掉。
  const text = pruneDuplicateManualEntries(merged);
  writeFileSync(outPath, text, 'utf8');

  console.log(`已合并 PR（Unreleased 区间）：${unreleasedPullRequests.length} 个`);
  for (let index = 0; index <= newestIndexWithPullRequests; index += 1) {
    console.log(`  ${windows[index].release.version}：${windows[index].pullRequests.length} 个`);
  }
  console.log(`输出：${outPath}`);
}

function renderSection(key, heading, body) {
  return {
    key,
    heading,
    // 标记块前后各留一个空行：与 prettier 对 markdown 的要求一致，生成后无需再格式化。
    block: `<!-- changelog:${key}:start -->\n\n${body.trimEnd()}\n\n<!-- changelog:${key}:end -->`,
  };
}

function renderUnreleased(pullRequests, from, to) {
  const header = `区间：${from.label} → ${to.label}；已合并 PR ${pullRequests.length} 个。`;
  if (pullRequests.length === 0) {
    return `${header}\n\n本区间无经 PR 合并的改动（直接推送到 main 的提交按体例不收录）。`;
  }
  return `${header}\n\n${renderGroups(pullRequests)}`;
}

function renderRelease(window) {
  const previousLabel = window.previous
    ? `${window.previous.version}（${window.previous.releasedAt}）`
    : `（无前序版本）（${formatDate(window.release.releasedAt)}）`;
  const header = `区间：${previousLabel} → ${window.release.version}（${window.release.releasedAt}）；已合并 PR ${window.pullRequests.length} 个。`;
  if (window.pullRequests.length === 0) {
    return `${header}\n\n本区间无经 PR 合并的改动（直接推送到 main 的提交按体例不收录）。`;
  }
  return `${header}\n\n${renderGroups(window.pullRequests)}`;
}

function renderDocument(sections) {
  const head = [
    '# 更新日志',
    '',
    '> 本日志仅收录经 PR 合并的改动；直接推送到 main 的提交不在此列。',
    '> 自动区段由 `scripts/changelog/generate.mjs` 生成，重复运行可安全刷新；手工补充请写在标记之外。',
    '',
  ].join('\n');
  const body = sections.map((section) => `## ${section.heading}\n\n${section.block}`).join('\n\n');
  return `${head}\n${body}\n`;
}

function mergeIntoExisting(text, sections) {
  let next = text.replace(/\r\n/gu, '\n');
  for (const section of sections) {
    const pattern = new RegExp(
      `<!-- changelog:${escapeRegExp(section.key)}:start -->[\\s\\S]*?<!-- changelog:${escapeRegExp(section.key)}:end -->`,
      'u',
    );
    if (pattern.test(next)) {
      next = next.replace(pattern, section.block);
      continue;
    }
    if (section.key === 'unreleased') {
      next = insertAfterHeader(next, section);
    } else if (section.key === 'history') {
      next = `${next.trimEnd()}\n\n## ${section.heading}\n\n${section.block}\n`;
    } else {
      assertNoExistingHeading(next, section);
      next = insertAfterUnreleased(next, section);
    }
  }
  return next.replace(/\n{3,}/gu, '\n\n').replace(/\s+$/u, '\n');
}

/** 已有同名版本标题却缺标记块时直接报错，避免像历史那样静默写出重复版本段。 */
function assertNoExistingHeading(text, section) {
  const version = section.key.replace(/^release:/u, '');
  const heading = new RegExp(`^##\\s+${escapeRegExp(version)}(?:\\s|$)`, 'mu').exec(text);
  if (!heading) {
    return;
  }
  throw new Error(
    `CHANGELOG 已有 "${heading[0].trim()}" 却没有自动区段标记，继续插入会生成重复版本段。\n` +
      `处理方式：给该段补上 <!-- changelog:release:${version}:start --> / <!-- changelog:release:${version}:end --> 标记，或删除手写段后重跑。`,
  );
}

function insertAfterHeader(text, section) {
  const match = /^##\s+Unreleased\s*$/mu.exec(text);
  if (match) {
    const index = match.index + match[0].length;
    return `${text.slice(0, index)}\n\n${section.block}\n${text.slice(index)}`;
  }
  return `${text.trimEnd()}\n\n## ${section.heading}\n\n${section.block}\n`;
}

function insertAfterUnreleased(text, section) {
  const marker = /<!-- changelog:unreleased:end -->/u.exec(text);
  if (marker) {
    const index = marker.index + marker[0].length;
    return `${text.slice(0, index)}\n\n## ${section.heading}\n\n${section.block}\n${text.slice(index).replace(/^\n+/u, '\n')}`;
  }
  return `${text.trimEnd()}\n\n## ${section.heading}\n\n${section.block}\n`;
}

/**
 * 用现有 CHANGELOG 里的 issue 引用补齐 closingIssuesReferences。
 * gh 只提供标题/作者；历史「关闭 #NN」必须从文件里继承，否则无凭据环境重新生成会静默丢关联。
 */
function preserveIssueLinks(text, pullRequests) {
  if (!text) {
    return pullRequests;
  }
  const linksByPull = new Map();
  for (const line of text.split('\n')) {
    const pullNumber = /\/pull\/(\d+)/u.exec(line)?.[1];
    if (!pullNumber) {
      continue;
    }
    const issues = [...line.matchAll(/\/issues\/(\d+)/gu)].map((match) => Number(match[1]));
    if (issues.length === 0) {
      continue;
    }
    const known = linksByPull.get(pullNumber) ?? new Set();
    for (const issue of issues) {
      known.add(issue);
    }
    linksByPull.set(pullNumber, known);
  }
  return pullRequests.map((pullRequest) => {
    const known = linksByPull.get(String(pullRequest.number));
    if (!known || known.size === 0) {
      return pullRequest;
    }
    const current = (pullRequest.closingIssuesReferences ?? []).map((issue) =>
      Number(issue.number),
    );
    const missing = [...known].filter((issue) => !current.includes(issue));
    if (missing.length === 0) {
      return pullRequest;
    }
    return {
      ...pullRequest,
      closingIssuesReferences: [
        ...(pullRequest.closingIssuesReferences ?? []),
        ...missing.map((number) => ({
          number,
          url: `https://github.com/${resolveRepoSlug()}/issues/${number}`,
        })),
      ],
    };
  });
}

/** 删除 Unreleased 标记之外、但同样出现在自动区段里的 PR 条目（避免合并后重复）。 */
function pruneDuplicateManualEntries(text) {
  const start = text.indexOf('<!-- changelog:unreleased:start -->');
  const end = text.indexOf('<!-- changelog:unreleased:end -->');
  if (start === -1 || end === -1) {
    return text;
  }
  const head = text.slice(0, start);
  const generated = text.slice(start, end + '<!-- changelog:unreleased:end -->'.length);
  let tail = text.slice(end + '<!-- changelog:unreleased:end -->'.length);
  const nextHeading = /^##\s+/mu.exec(tail);
  const manual = nextHeading ? tail.slice(0, nextHeading.index) : tail;
  const rest = nextHeading ? tail.slice(nextHeading.index) : '';
  const generatedPullNumbers = new Set(
    [...generated.matchAll(/\/pull\/(\d+)/gu)].map((match) => match[1]),
  );
  const kept = manual
    .split('\n')
    .filter((line) => {
      const pull = /\/pull\/(\d+)/u.exec(line)?.[1];
      return !(pull && generatedPullNumbers.has(pull));
    })
    .join('\n')
    .replace(/\n{3,}/gu, '\n\n');
  tail = `${kept}${rest}`;
  return `${head}${generated}${tail}`;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

try {
  main();
} catch (error) {
  console.error(`✖ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
