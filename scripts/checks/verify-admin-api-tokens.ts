/**
 * 管理员远程接口 Token 的离线校验：哈希、状态与名称归一化。
 *
 * 运行：pnpm admin:tokens:check
 */
import assert from 'node:assert/strict';
import {
  getAdminApiTokenStatus,
  hashAdminApiToken,
  normalizeTokenName,
} from '../../apps/web/lib/admin-api-token-store';

const token = 'yct_admin_abcdefghijklmnopqrstuvwxyz0123456789';
const hash = hashAdminApiToken(token);
assert.match(hash, /^[a-f0-9]{64}$/u, 'Token 哈希应为 SHA-256 十六进制');
assert.equal(hash, hashAdminApiToken(token), '同一 Token 的哈希必须稳定');
assert.notEqual(hash, hashAdminApiToken(`${token}x`), '不同 Token 的哈希必须不同');
assert.ok(!hash.includes(token), '哈希不能包含明文 Token');

assert.equal(getAdminApiTokenStatus({}), 'active');
assert.equal(
  getAdminApiTokenStatus({ expiresAt: new Date(Date.now() - 1000).toISOString() }),
  'expired',
);
assert.equal(getAdminApiTokenStatus({ revokedAt: new Date().toISOString() }), 'revoked');
assert.equal(
  getAdminApiTokenStatus({ expiresAt: new Date(Date.now() + 60_000).toISOString() }),
  'active',
);

assert.equal(normalizeTokenName('  批量   脚本  '), '批量 脚本');
assert.equal(normalizeTokenName(' x '.repeat(100)).length, 80);

console.log('管理员 Token 校验通过：哈希、有效期/撤销状态与名称归一化均符合预期。');
