import assert from 'node:assert/strict';
import test from 'node:test';
import { parsePullRequestNumber } from './lib.mjs';

test('parses squash and merge commit pull request subjects', () => {
  assert.equal(parsePullRequestNumber('feat: add cards (#55)'), 55);
  assert.equal(
    parsePullRequestNumber(
      'Merge pull request #55 from LindongCityServer/fix/assistant-issue54-production',
    ),
    55,
  );
  assert.equal(parsePullRequestNumber('ordinary commit without pull request'), null);
});
