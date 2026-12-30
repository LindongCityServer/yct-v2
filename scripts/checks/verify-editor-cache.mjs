import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

function worker(put) {
  const events = {};
  const location = new URL('https://example.invalid/yct/sw.js');
  runInNewContext(readFileSync(new URL('../../apps/web/public/sw.js', import.meta.url), 'utf8'), {
    self: {
      location,
      addEventListener: (type, fn) => {
        events[type] = fn;
      },
    },
    caches: { open: async () => ({ match: async () => new Response('old'), put }) },
    fetch: async () => new Response('new'),
    URL,
    Response,
  });
  return (path, mode) => {
    let response, deferred;
    events.fetch({
      request: { url: new URL(path, location).href, method: 'GET', mode },
      respondWith(promise) {
        response = promise;
      },
      waitUntil(promise) {
        deferred = promise;
      },
    });
    return { response, deferred };
  };
}

test('编辑器跳过旧快照，普通地图保留离线缓存', async () => {
  const dispatch = worker(async () => {});
  assert.equal(dispatch('api/map/markers?view=editor').response, undefined);
  assert.equal(await (await dispatch('api/map/markers').response).text(), 'old');
});

test('首页 HTML 无需等待完整响应写入缓存', async () => {
  let finish;
  const write = new Promise((resolve) => {
    finish = resolve;
  });
  const { response, deferred } = worker(() => write)('./', 'navigate');
  assert.ok(deferred);
  assert.equal(await (await response).text(), 'new');
  finish();
  await deferred;
});
