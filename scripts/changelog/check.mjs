import { existsSync, readFileSync } from 'node:fs';
import {
  CHANGELOG_PATH,
  getMergedPullRequests,
  isShallowRepository,
  latestRelease,
  parseIgnoredPullNumbers,
  parseArgs,
  readReleaseNotes,
  resolveBoundary,
  selectPullRequests,
} from './lib.mjs';

const USAGE = `用法：
  node scripts/changelog/check.mjs [--from <git引用|日期>] [--to <git引用|日期>] [--section <版本号|Unreleased>] [--file <路径>] [--allow-degraded]

  --from             区间起点，默认 apps/web/release-notes.json 最新版本的 releasedAt。
  --to               区间终点，默认当前时间。
  --section          校验的区段，默认 Unreleased。
  --file             要校验的 CHANGELOG 路径，默认仓库根目录 CHANGELOG.md。
  --allow-degraded   允许在 gh 不可用 / 标题降级时继续（默认失败，避免关联 issue 漏检的假通过）。

基准：区间内「已合并的 PR」集合；关闭未合并的 PR 不计入，需要排除的编号用
      <!-- changelog:ignore #N 原因 --> 显式声明。日志里出现区间外的 PR 只提示，不算失败。
退出码：0 全覆盖；1 存在缺漏；2 参数、文件或 GitHub 元数据不可用。`;

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    return;
  }

  const notes = readReleaseNotes();
  const file = options.file ?? CHANGELOG_PATH;
  if (!existsSync(file)) {
    console.error(`找不到 CHANGELOG：${file}`);
    process.exit(2);
  }

  // 浅克隆里 git 只看到最后一个提交，覆盖率会恒通过（假绿）；宁可直接报错。
  if (isShallowRepository()) {
    console.error(
      '✖ 当前是浅克隆（git rev-parse --is-shallow-repository = true），无法计算已合并 PR 覆盖。',
    );
    console.error('  请先执行 git fetch --unshallow；CI 用 actions/checkout 的 fetch-depth: 0。');
    process.exit(2);
  }

  // `--section 2.34.1` 也应该校验那个版本的区间，而不是仍然用最新版本的 releasedAt：
  // 否则历史区段的「应覆盖」恒为 0，等于永远绿（应覆盖 7 / 覆盖 8 这类假通过）。
  const sectionRelease = Array.isArray(notes.releases)
    ? notes.releases.find((release) => release.version === options.section)
    : null;
  const sectionPrevious = sectionRelease
    ? notes.releases[notes.releases.indexOf(sectionRelease) + 1]
    : null;
  const from = options.from
    ? resolveBoundary(options.from)
    : sectionRelease
      ? {
          ref: null,
          date: sectionPrevious ? new Date(sectionPrevious.releasedAt) : new Date(0),
          label: sectionPrevious
            ? `${sectionPrevious.version}（${sectionPrevious.releasedAt}）`
            : '（无前序版本）',
        }
      : {
          ref: null,
          date: new Date(latestRelease(notes).releasedAt),
          label: latestRelease(notes).releasedAt,
        };
  const to = options.to
    ? resolveBoundary(options.to)
    : sectionRelease
      ? {
          ref: null,
          date: new Date(sectionRelease.releasedAt),
          label: `${sectionRelease.version}（${sectionRelease.releasedAt}）`,
        }
      : { ref: null, date: new Date(), label: '当前时间' };

  const sectionText = extractSection(readFileSync(file, 'utf8'), options.section);
  if (sectionText === null) {
    console.error(`CHANGELOG 中找不到区段：${options.section}`);
    process.exit(2);
  }

  const { pullRequests, degraded } = getMergedPullRequests({
    onGhFailure: (error) => {
      // 发布门禁对 gh 是硬依赖：没有凭据时覆盖率会静默漏算（假绿），默认直接失败。
      // 只有显式 --allow-degraded 才降级为「仅用 git 数据」并打印风险提示。
      if (options.strict) {
        console.error(`✖ 无法从 GitHub API 读取 PR 元数据：${error.message}`);
        console.error('  请设置 GH_TOKEN（CI 用 secrets.GITHUB_TOKEN）后重跑 changelog:check。');
        console.error('  确认只能离线校验时显式追加 --allow-degraded。');
        process.exit(2);
      }
      console.warn(`⚠ 无法从 GitHub API 读取 PR 元数据：${error.message}`);
      console.warn('  --allow-degraded：本次只用 git 合并提交标题校验，结果可能不完整。');
    },
  });
  if (degraded.length > 0) {
    // 降级标题意味着关联 issue 丢失，门禁照常通过就是假绿；strict 下必须红。
    if (options.strict) {
      console.error(`✖ ${degraded.length} 个 PR 只有 git 合并提交标题（gh 元数据缺失）：`);
      for (const pr of degraded) {
        console.error(`   #${pr.number} ${pr.title}`);
      }
      console.error('  这会让关联 issue 漏检；修复 gh 凭据后重跑，或显式追加 --allow-degraded。');
      process.exit(2);
    }
    console.warn(`⚠ ${degraded.length} 个 PR 缺少 GitHub 标题（已退回合并提交标题），仅影响展示。`);
  }
  const changelogText = readFileSync(file, 'utf8');
  const ignored = parseIgnoredPullNumbers(changelogText);
  if (ignored.size > 0) {
    console.log(
      `已声明排除：${[...ignored].map(([n, reason]) => `#${n}（${reason}）`).join('、')}`,
    );
  }
  // 覆盖率只以「已合并 PR」为基准：关闭未合并的 PR（含被替代关闭的）不计入应覆盖。
  const expected = selectPullRequests(pullRequests, from, to).filter(
    (item) => !ignored.has(String(item.number)),
  );
  // 浅克隆时 git 只看到最后一个提交，expected 恒为空 → 覆盖率假绿；直接失败。
  // 刚发布完的区间本来就是 0 个 PR，这种情况只提示，不阻断。
  if (expected.length === 0 && isShallowRepository()) {
    console.error('✖ 无法计算应覆盖的 PR：git 历史不完整（浅克隆）。');
    console.error('  请先 git fetch --unshallow；CI 用 actions/checkout 的 fetch-depth: 0。');
    process.exit(2);
  }
  if (expected.length === 0) {
    console.log('提示：当前区间内没有已合并 PR（通常是刚发布后的状态）。');
  }
  const coveredPullRequests = linkedNumbers(sectionText, 'pull');
  const coveredIssues = linkedNumbers(sectionText, 'issues');
  const expectedIssues = new Set();
  for (const pr of expected) {
    for (const issue of pr.closingIssuesReferences ?? []) {
      expectedIssues.add(String(issue.number));
    }
  }

  const expectedNumbers = new Set(expected.map((pr) => String(pr.number)));
  const missingPullRequests = [...expectedNumbers].filter(
    (number) => !coveredPullRequests.has(number),
  );
  const extraPullRequests = [...coveredPullRequests].filter(
    (number) => !expectedNumbers.has(number),
  );
  const missingIssues = [...expectedIssues].filter((number) => !coveredIssues.has(number));
  const extraIssues = [...coveredIssues].filter((number) => !expectedIssues.has(number));

  console.log(`校验区段：${options.section}`);
  console.log(`区间：${from.label} → ${to.label}`);
  console.log(`应覆盖：已合并 PR ${expectedNumbers.size} 个，关联 issue ${expectedIssues.size} 个`);
  console.log(`日志覆盖：PR ${coveredPullRequests.size} 个，issue ${coveredIssues.size} 个`);

  if (missingPullRequests.length > 0) {
    console.log('');
    console.log(`缺失 PR（${missingPullRequests.length}）：`);
    for (const number of sortNumbers(missingPullRequests)) {
      const pr = expected.find((item) => String(item.number) === number);
      console.log(`  #${number} ${pr?.title ?? ''}`);
    }
  }
  if (missingIssues.length > 0) {
    console.log('');
    console.log(
      `以下关联 issue 未在日志中出现（按失败处理）：#${sortNumbers(missingIssues).join(' #')}`,
    );
  }
  if (extraPullRequests.length > 0) {
    console.log('');
    console.log(
      `警告：日志中的 PR 不在本次区间（可能是手写条目或跨区间）：#${sortNumbers(extraPullRequests).join(' #')}`,
    );
  }
  if (extraIssues.length > 0) {
    console.log('');
    console.log(`提示：日志中的 issue 不在本次区间：#${sortNumbers(extraIssues).join(' #')}`);
  }

  if (missingPullRequests.length > 0 || missingIssues.length > 0) {
    console.log('');
    if (missingIssues.length > 0) {
      // 关联 issue 是「这个 PR 到底解决了什么」的唯一线索；只告警等于默许漏收，
      // 历史「应覆盖 7 / 覆盖 8」就是这种假通过。默认按失败处理。
      console.log(
        `缺失关联 issue（${missingIssues.length}）：#${sortNumbers(missingIssues).join(' #')}`,
      );
      console.log('  处理方式：重跑 scripts/changelog/generate.mjs，或手工补 `关闭 [#N](...)`。');
    }
    console.log('结果：未覆盖，请重新运行 scripts/changelog/generate.mjs 或手工补齐缺失条目。');
    process.exit(1);
  }

  console.log('');
  console.log('结果：已覆盖区间内全部已合并 PR 与关联 issue。');
}

function extractSection(text, name) {
  const normalized = text.replace(/\r\n/gu, '\n');
  if (name === 'Unreleased') {
    const marker =
      /<!-- changelog:unreleased:start -->([\s\S]*?)<!-- changelog:unreleased:end -->/u.exec(
        normalized,
      );
    if (marker) {
      // 自动区段之外的手工补充（下一个 ## 标题之前）同样计入覆盖：
      // generate 只重写标记内的内容，PR 作者可以把自己的条目写在 end 标记之后。
      const start = marker.index;
      const rest = normalized.slice(start);
      const next = /^##\s+/mu.exec(rest.slice(marker[0].length));
      return next ? rest.slice(0, marker[0].length + next.index) : rest;
    }
  }
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  // 允许直接传版本号（如 --section 2.34.0），标题实际形如 “## 2.34.0 — 2026-12-15”。
  const headingPattern = /^\d+\.\d+\.\d+$/u.test(name)
    ? `^##\\s+${escaped}(?:\\s|$)`
    : `^##\\s+${escaped}\\s*$`;
  const heading = new RegExp(headingPattern, 'mu').exec(normalized);
  if (!heading) {
    return null;
  }
  const rest = normalized.slice(heading.index + heading[0].length);
  const next = /^##\s+/mu.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function linkedNumbers(text, kind) {
  const numbers = new Set();
  const pattern = new RegExp(`\\[#(\\d+)\\]\\(https://github\\.com/[^)\\s]+/${kind}/\\d+\\)`, 'gu');
  for (const match of text.matchAll(pattern)) {
    numbers.add(match[1]);
  }
  return numbers;
}

function sortNumbers(numbers) {
  return [...numbers].sort((left, right) => Number(left) - Number(right));
}

main();
