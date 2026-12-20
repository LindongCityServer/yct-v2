import assert from 'node:assert/strict';
import test from 'node:test';
import * as changelog from './lib.mjs';
import {
  groupTitle,
  parseIgnoredPullNumbers,
  parsePullRequestNumber,
  renderGroups,
  selectPullRequests,
} from './lib.mjs';

test('parseIgnoredPullNumbers 读取 ignore 注释与原因', () => {
  const text = [
    '<!-- changelog:ignore #65 已被 #66 替代关闭 -->',
    '<!--changelog:ignore #77-->',
    '<!-- changelog:ignore #90 另一个原因 -->',
  ].join('\n');
  const ignored = parseIgnoredPullNumbers(text);
  assert.deepEqual([...ignored.keys()], ['65', '77', '90']);
  assert.equal(ignored.get('65'), '已被 #66 替代关闭');
  assert.equal(ignored.get('77'), '未注明原因');
});

test('parseIgnoredPullNumbers 在无注释时返回空集合', () => {
  assert.equal(parseIgnoredPullNumbers('## Unreleased\n').size, 0);
  assert.equal(parseIgnoredPullNumbers(undefined).size, 0);
});

test('覆盖率不再消费「关闭未合并」的 PR 列表', () => {
  // 回归守卫：closed-unmerged 会把被替代关闭的 #65 误判为已交付，必须保持移除。
  assert.equal('getClosedPullRequests' in changelog, false);
});

test('selectPullRequests 起点开区间、终点闭区间', () => {
  const from = { date: new Date('2026-12-15T00:00:00Z') };
  const to = { date: new Date('2026-12-16T00:00:00Z') };
  const items = [
    { number: 1, mergedAt: '2026-12-15T00:00:00Z' },
    { number: 2, mergedAt: '2026-12-15T12:00:00Z' },
    { number: 3, mergedAt: '2026-12-16T00:00:00Z' },
    { number: 4, mergedAt: '2026-12-16T00:00:01Z' },
  ];
  assert.deepEqual(
    selectPullRequests(items, from, to).map((item) => item.number),
    [2, 3],
  );
});

test('parsePullRequestNumber 支持 squash 与 merge 提交', () => {
  assert.equal(parsePullRequestNumber('feat: 支持导出路线 (#101)'), 101);
  assert.equal(parsePullRequestNumber('Merge pull request #142 from owner/branch'), 142);
  assert.equal(parsePullRequestNumber('chore: 无编号提交'), null);
});

test('renderGroups 保留关联 issue 链接', () => {
  const rendered = renderGroups([
    {
      number: 101,
      title: 'fix: 修复某某问题',
      url: 'https://github.com/o/r/pull/101',
      author: { login: 'tester' },
      closingIssuesReferences: [{ number: 99, url: 'https://github.com/o/r/issues/99' }],
    },
  ]);
  assert.match(rendered, /\[#101\]\(https:\/\/github\.com\/o\/r\/pull\/101\)/u);
  assert.match(rendered, /关闭 \[#99\]\(https:\/\/github\.com\/o\/r\/issues\/99\)/u);
});

test('groupTitle 归类常见提交前缀', () => {
  assert.equal(groupTitle('feat: 新增能力').group, '新功能');
  assert.equal(groupTitle('fix(web): 修复').group, '修复');
  assert.equal(groupTitle('随便写的内容').group, '其他');
});
