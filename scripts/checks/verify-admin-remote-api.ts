/**
 * 远程管理接口的离线校验：白名单、方法、批量上限与请求体上限。
 *
 * 运行：pnpm tsx scripts/checks/verify-admin-remote-api.ts
 */
import assert from 'node:assert/strict';
import {
  parseRemoteAdminOperations,
  remoteAdminMaxOperations,
  resolveRemoteAdminResource,
} from '../../apps/web/lib/admin-remote-api';

assert.equal(resolveRemoteAdminResource('/api/admin/map/legacy-markers/unmined-marker-1'), 'pois');
assert.equal(resolveRemoteAdminResource('/api/admin/entity-translations'), 'translations');
assert.equal(
  resolveRemoteAdminResource('/api/admin/map/administrative-areas/area-1/status'),
  'administrative-areas',
);
assert.equal(resolveRemoteAdminResource('/api/admin/map/spatial-profile'), 'map-settings');
assert.equal(resolveRemoteAdminResource('/api/admin/transit/datasets/rev-1/lines'), 'routes');
assert.equal(
  resolveRemoteAdminResource('/api/admin/travel/schedule-revisions/rev-1/trips'),
  'schedules',
);
assert.equal(resolveRemoteAdminResource('/api/admin/sessions/revoke'), 'sessions');
assert.equal(resolveRemoteAdminResource('/api/admin/memberships'), undefined);
assert.equal(resolveRemoteAdminResource('/api/admin/remote/batch'), undefined);

const valid = parseRemoteAdminOperations({
  operations: [
    { method: 'GET', path: '/api/admin/entity-translations?limit=10' },
    {
      method: 'POST',
      path: '/api/admin/entity-translations',
      body: { entityKind: 'map_marker', entityId: 'label:test' },
    },
  ],
});
assert.equal(valid.ok, true);
if (valid.ok) {
  assert.equal(valid.operations.length, 2);
  assert.equal(valid.operations[0]?.path, '/api/admin/entity-translations?limit=10');
}

const outsideAllowlist = parseRemoteAdminOperations({
  operations: [{ method: 'DELETE', path: '/api/admin/memberships' }],
});
assert.equal(outsideAllowlist.ok, false);

const invalidMethod = parseRemoteAdminOperations({
  operations: [{ method: 'TRACE', path: '/api/admin/entity-translations' }],
});
assert.equal(invalidMethod.ok, false);

const tooMany = parseRemoteAdminOperations({
  operations: Array.from({ length: remoteAdminMaxOperations + 1 }, () => ({
    method: 'GET',
    path: '/api/admin/entity-translations',
  })),
});
assert.equal(tooMany.ok, false);

const tooLarge = parseRemoteAdminOperations({
  operations: [
    {
      method: 'POST',
      path: '/api/admin/entity-translations',
      body: { text: 'x'.repeat(600 * 1024) },
    },
  ],
});
assert.equal(tooLarge.ok, false);

const empty = parseRemoteAdminOperations({ operations: [] });
assert.equal(empty.ok, false);

console.log('远程管理接口校验通过：白名单、方法、批量上限与请求体上限均符合预期。');
