import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';
import {
  QQGateway,
  backoffDelay,
  buildIdentifyPayload,
  buildResumePayload,
  decodeGatewayPayload,
} from '../src/gateway.mjs';

test('Identify 使用 QQBot access_token 格式和固定 shard', () => {
  const payload = buildIdentifyPayload({ token: 'abc', intents: 33554432 });
  assert.equal(payload.op, 2);
  assert.equal(payload.d.token, 'QQBot abc');
  assert.equal(payload.d.intents, 33554432);
  assert.deepEqual(payload.d.shard, [0, 1]);
});

test('Resume 携带 session_id 与 seq', () => {
  const payload = buildResumePayload({ token: 'abc', sessionId: 's-1', seq: 42 });
  assert.deepEqual(payload, {
    op: 6,
    d: { token: 'QQBot abc', session_id: 's-1', seq: 42 },
  });
});

test('网关下行同时支持明文和 zlib 压缩帧', () => {
  const raw = JSON.stringify({ op: 0, s: 7, t: 'READY', d: { session_id: 's' } });
  assert.equal(decodeGatewayPayload(raw), raw);
  assert.equal(decodeGatewayPayload(deflateSync(raw)), raw);
  assert.equal(decodeGatewayPayload(deflateRawSync(raw)), raw);
});

test('重连退避有上限并带抖动', () => {
  assert.equal(
    backoffDelay(0, () => 0),
    1000,
  );
  assert.equal(
    backoffDelay(10, () => 0),
    30_000,
  );
  assert.equal(
    backoffDelay(10, () => 0.999),
    30_499,
  );
});

// ---------------------------------------------------------------------------
// 连接生命周期：旧连接迟到的 close 不能取消新连接的重连 / 心跳计时器
// ---------------------------------------------------------------------------

class FakeWebSocket {
  constructor(url) {
    this.url = url;
    this.binaryType = '';
    this.listeners = new Map();
    this.closed = false;
    FakeWebSocket.instances.push(this);
  }

  static reset() {
    FakeWebSocket.instances = [];
  }

  addEventListener(type, listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  close() {
    this.closed = true;
  }

  send() {}

  emit(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}
FakeWebSocket.instances = [];

function createGateway() {
  FakeWebSocket.reset();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const gateway = new QQGateway({
    api: {
      getGatewayUrl: async () => 'wss://gateway.example/websocket',
      getAccessToken: async () => 'token',
    },
    intents: 1,
    logger,
    WebSocketImpl: FakeWebSocket,
  });
  gateway.start();
  return gateway;
}

async function waitForSocket() {
  for (let index = 0; index < 20 && FakeWebSocket.instances.length === 0; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return FakeWebSocket.instances[0];
}

test('主动关闭旧连接后，迟到的 close 事件不会取消重连计时器', async () => {
  const gateway = createGateway();
  const socket = await waitForSocket();
  assert.ok(socket, '网关应创建 WebSocket');

  // 心跳超时 / 平台要求重连等场景：主动关闭当前连接并安排重连。
  gateway.scheduleReconnect();
  assert.ok(gateway.reconnectTimer, '应已安排重连计时器');

  // 真实 WebSocket 的 close 事件是异步送达的：这里模拟它在重连计时器排好之后才到。
  socket.emit('close', { code: 1000, reason: 'reconnect' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.ok(gateway.reconnectTimer, '旧连接的 close 事件不应取消刚排好的重连计时器');
  await gateway.stop();
});

test('旧连接迟到的 close 事件不会清掉新连接的状态', async () => {
  const gateway = createGateway();
  const oldSocket = await waitForSocket();
  assert.ok(oldSocket, '网关应创建 WebSocket');

  const newSocket = new FakeWebSocket('wss://gateway.example/websocket');
  gateway.ws = newSocket;
  oldSocket.emit('close', { code: 1006, reason: '' });
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(gateway.ws, newSocket, '旧连接的 close 不应把当前连接置空');
  await gateway.stop();
});
