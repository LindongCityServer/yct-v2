#!/usr/bin/env node
/**
 * 发布源码指纹校验。
 *
 * `apps/web/release-notes.json` 里最新版本的 `sourceFingerprint` 是「发签时的源码状态」；
 * 打包构建会用它断言产物与发布说明一致（YCT_REQUIRE_PREPARED_RELEASE=true）。
 * 重签之后只要再改任何一个参与指纹的文件（脚本、样式、CHANGELOG、package.json…），
 * 指纹就会失效——#142 就是这样把产物断言弄挂的，而 CI 当时没有任何一步发现它。
 *
 * 用法：
 *   node scripts/checks/verify-release-fingerprint.mjs            # PR 模式：仅当本 PR 改了 release-notes 才校验
 *   node scripts/checks/verify-release-fingerprint.mjs --force    # 打包/发布模式：无条件校验
 *   node scripts/checks/verify-release-fingerprint.mjs --base origin/main
 *
 * PR 模式默认跳过：普通功能 PR 不改发布清单，指纹在设计上就落后于 main；
 * 只有改写了 release-notes.json（意味着有人重签指纹）时才要求两者一致。
 *
 * 退出码：0 一致或按约定跳过；1 指纹不一致；2 无法计算（缺文件 / 找不到基线分支）。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, RELEASE_NOTES_PATH, getSourceFingerprint } from '../release-manifest.mjs';

const RELEASE_NOTES_REPO_PATH = 'apps/web/release-notes.json';

/**
 * 纯判定函数，便于单测覆盖。
 */
export function decideFingerprintGate({ stored, actual, releaseNotesChanged, force = false }) {
  if (!force && !releaseNotesChanged) {
    return {
      status: 'skipped',
      detail: '本次改动没有触及 apps/web/release-notes.json，源码指纹按设计允许落后于 main。',
    };
  }
  if (!stored) {
    return { status: 'failed', detail: '最新发布记录缺少 sourceFingerprint。' };
  }
  if (stored !== actual) {
    return {
      status: 'failed',
      detail:
        '指纹与当前源码不一致：重签后又改了文件，或本次改动没有随 release:prepare --amend 重签。',
    };
  }
  return { status: 'ok', detail: '源码指纹与当前工作区一致。' };
}

const PULL_REQUEST_EVENTS = new Set(['pull_request', 'pull_request_target']);

/**
 * 决定比对基线。
 *
 * push 到 main 时 GITHUB_BASE_REF 为空，必须用 `github.event.before`（本次推送前的提交）
 * 作为基线；全零 before 表示新分支，按强制校验处理。
 *
 * pull_request 绝不能沿用 `github.event.before`：#169 里它是该 PR 上一次推送的 head，
 * rebase / force-push 之后与新 head 的 merge-base 会退回到旧 main，三点 diff 于是把
 * main 上别人的 release-notes.json 改动（#171）也算成「本 PR 改了发布清单」，接着拿
 * 已发布版本的指纹去校验，必然误报。PR 一律以 base 分支的 origin 引用为基线，三点 diff
 * 只保留本 PR 相对 merge-base 引入的改动（PR 落后于 main 时同样成立）。
 *
 * 纯函数，便于单测。
 */
export function pickBaseRef({ explicit, eventName = '', pushBefore, pullBase }) {
  if (explicit) {
    return { base: explicit, forced: false };
  }
  if (!PULL_REQUEST_EVENTS.has(eventName)) {
    const before = String(pushBefore ?? '').trim();
    if (before && !/^0+$/u.test(before)) {
      return { base: before, forced: false };
    }
    if (before) {
      return { base: null, forced: true };
    }
  }
  if (pullBase) {
    return { base: `origin/${pullBase}`, forced: false };
  }
  return { base: 'origin/main', forced: false };
}

function runGit(args, cwd = REPO_ROOT) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

/**
 * 判断 `base...HEAD` 区间是否触及发布清单。三点 diff 的对比端是 merge-base，
 * 因此基线必须是「目标分支的引用」而不是 PR 上一次的 head，否则会把目标分支
 * 自己的发布清单改动算进来（见 pickBaseRef 注释）。cwd 便于单测用临时仓库验证。
 */
export function hasReleaseNotesChanges({ base, cwd = REPO_ROOT, head = 'HEAD' }) {
  return runGit(['diff', '--name-only', `${base}...${head}`, '--', RELEASE_NOTES_REPO_PATH], cwd)
    .length > 0;
}

function main(argv) {
  let force = false;
  let base = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--force') {
      force = true;
      continue;
    }
    if (argument === '--base') {
      base = argv[index + 1]?.trim() ?? '';
      index += 1;
      if (!base) {
        console.error('--base 需要一个 git 引用，例如 origin/main。');
        process.exit(2);
      }
      continue;
    }
    if (argument === '--help' || argument === '-h') {
      console.log(
        '用法：node scripts/checks/verify-release-fingerprint.mjs [--force] [--base <git引用>]',
      );
      return;
    }
    console.error(`未知参数：${argument}`);
    process.exit(2);
  }

  if (!existsSync(RELEASE_NOTES_PATH)) {
    console.error(`找不到发布清单：${RELEASE_NOTES_PATH}`);
    process.exit(2);
  }
  const notes = JSON.parse(readFileSync(RELEASE_NOTES_PATH, 'utf8'));
  const latest = Array.isArray(notes.releases) ? notes.releases[0] : null;
  if (!latest?.version) {
    console.error('apps/web/release-notes.json 没有最新版本记录。');
    process.exit(2);
  }

  let releaseNotesChanged = true;
  let baseLabel = '--force';
  if (!force) {
    const picked = pickBaseRef({
      explicit: base,
      eventName: process.env.GITHUB_EVENT_NAME,
      pushBefore: process.env.RELEASE_GATE_BASE,
      pullBase: process.env.GITHUB_BASE_REF,
    });
    if (picked.forced) {
      console.log('没有可比对的历史提交（全零 before），按强制校验处理。');
    } else {
      const candidate = picked.base;
      try {
        releaseNotesChanged = hasReleaseNotesChanges({ base: candidate });
        baseLabel = candidate;
      } catch {
        console.error(`✖ 无法与基线 ${candidate} 比较：本地没有该引用。`);
        console.error(
          '  请先 git fetch origin <branch>（CI 用 actions/checkout 的 fetch-depth: 0），',
        );
        console.error('  或显式传 --base，打包场景传 --force。');
        process.exit(2);
      }
    }
  }

  const actual = getSourceFingerprint();
  const result = decideFingerprintGate({
    stored: latest.sourceFingerprint,
    actual,
    releaseNotesChanged,
    force,
  });

  console.log(`版本：${latest.version}`);
  console.log(`记录指纹：${String(latest.sourceFingerprint ?? '无').slice(0, 12)}`);
  console.log(`当前指纹：${actual.slice(0, 12)}`);
  if (result.status === 'skipped') {
    console.log(`⏭ 跳过：${result.detail}（基线 ${baseLabel}）`);
    return;
  }
  if (result.status === 'failed') {
    console.error(`❌ ${result.detail}`);
    console.error('  重签：pnpm release:prepare --amend（只能对尚未发布的版本执行）。');
    process.exit(1);
  }
  console.log(`✅ ${result.detail}`);
}

const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2));
}
