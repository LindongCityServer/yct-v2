import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { YctEvent } from '@yct/contracts';
import { readRuntimeConfig } from './runtime-config';

export type AdminActivityCategory =
  'content' | 'content_asset' | 'service' | 'transit' | 'schedule' | 'poi' | 'material';

export interface AdminActivityNotificationPayload {
  eventId: string;
  category: AdminActivityCategory;
  title: string;
  detail?: string;
  actorType?: YctEvent['actor']['type'];
  occurredAt: string;
}

interface QueuedAdminActivityNotification {
  id: string;
  payload: AdminActivityNotificationPayload;
  attempts: number;
  createdAt: string;
  lastAttemptAt?: string;
  lastError?: string;
}

interface FlushResult {
  processed: number;
  sent: number;
  failed: number;
}

// 同一个 Web 进程的不同 Next 路由包也要共用写锁和发送任务。
interface QueueState {
  writes: Promise<void>;
  sending?: Promise<FlushResult>;
  newItems: boolean;
}
const runtime = globalThis as typeof globalThis & { yctAdminActivityQueue?: QueueState };
const queue = (runtime.yctAdminActivityQueue ??= {
  writes: Promise.resolve(),
  newItems: false,
} as QueueState);
const retentionMs = 30 * 24 * 60 * 60 * 1000;
const maxQueued = 5000;

export function isAdminActivityNotificationConfigured(): boolean {
  return Boolean(readRuntimeConfig().qqBotAdminActivityToken);
}

export async function enqueueAdminActivityNotification(payload: AdminActivityNotificationPayload) {
  return withStoreLock(async () => {
    const items = await readQueue();
    const existing = items.find((item) => item.id === payload.eventId);
    if (existing) return { item: existing, added: false };
    const item = {
      id: payload.eventId,
      payload,
      attempts: 0,
      createdAt: new Date().toISOString(),
    };
    items.push(item);
    await writeQueue(items.slice(-maxQueued));
    return { item, added: true };
  });
}

export async function notifyAdminActivity(payload: AdminActivityNotificationPayload) {
  if (!isAdminActivityNotificationConfigured()) return;
  const { added } = await enqueueAdminActivityNotification(payload);
  if (!added) return;
  // 提交只等待本地落盘。发送过程中新增的条目在本轮结束后继续处理。
  if (queue.sending) queue.newItems = true;
  else void flushAdminActivityNotifications();
}

/** 在收到机器人确认前保留记录，发送中重启也能重试；重复请求由机器人按 eventId 去重。 */
export function flushAdminActivityNotifications(
  input: { limit?: number } = {},
): Promise<FlushResult> {
  if (queue.sending) return queue.sending;
  const limit = Math.min(Math.max(input.limit ?? 20, 1), 100);
  queue.sending = sendBatch(limit)
    .catch(() => {
      // 仓储故障也不能中断统一任务里的 Web Push 和票务清理。
      console.warn('[admin-activity] 无法处理提醒队列，请检查队列文件及读写权限。');
      return { processed: 0, sent: 0, failed: 1 };
    })
    .finally(() => {
      queue.sending = undefined;
      if (queue.newItems) {
        queue.newItems = false;
        void flushAdminActivityNotifications();
      }
    });
  return queue.sending;
}

async function sendBatch(limit: number): Promise<FlushResult> {
  const { qqBotAdminActivityToken: token, qqBotAdminActivityUrl: url } = readRuntimeConfig();
  const result = { processed: 0, sent: 0, failed: 0 };
  if (!token) return result;
  const items = await withStoreLock(async () => {
    const all = await readQueue();
    const now = Date.now();
    const kept = all.filter((item) => now - Date.parse(item.createdAt) < retentionMs);
    if (kept.length !== all.length) await writeQueue(kept);
    return kept.filter((item) => canRetry(item, now)).slice(0, limit);
  });
  for (const item of items) {
    result.processed++;
    const outcome = await deliver(url, token, item.payload);
    if (outcome === 'accepted') result.sent++;
    else {
      result.failed++;
      console.warn(`[admin-activity] ${item.id}: ${outcome}`);
    }
    await withStoreLock(async () => {
      const all = await readQueue();
      const index = all.findIndex((entry) => entry.id === item.id);
      if (index < 0) return;
      if (outcome === 'accepted' || outcome === 'invalid_admin_activity') {
        all.splice(index, 1);
      } else {
        item.attempts++;
        item.lastAttemptAt = new Date().toISOString();
        item.lastError = outcome;
        all[index] = item;
      }
      await writeQueue(all);
    });
    // 事件桥不可用时不要为整批逐项等待超时，留给下一轮内部任务。
    if (outcome !== 'accepted' && outcome !== 'invalid_admin_activity') break;
  }
  return result;
}

async function deliver(url: string, token: string, payload: AdminActivityNotificationPayload) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json().catch(() => null);
    if (response.status === 400 && body?.error === 'invalid_admin_activity') {
      return 'invalid_admin_activity';
    }
    if (!response.ok) return `HTTP ${response.status}`;
    if (body?.reason === 'no_recipients') return 'no_recipients';
    // QQ 拒绝主动私聊时，机器人已接管 pending，网页无需再投递。
    if (body?.ok === true && (body.duplicate === true || body.sent > 0 || body.pending > 0)) {
      return 'accepted';
    }
    return 'unconfirmed';
  } catch {
    return 'bridge_unavailable';
  }
}

function canRetry(item: QueuedAdminActivityNotification, now: number) {
  if (!item.lastAttemptAt) return true;
  const delay = Math.min(60_000 * 2 ** Math.max(0, item.attempts - 1), 6 * 60 * 60 * 1000);
  return now - Date.parse(item.lastAttemptAt) >= delay;
}

export function listAdminActivityNotifications(limit = 50) {
  return withStoreLock(async () => (await readQueue()).slice(0, Math.min(Math.max(limit, 1), 200)));
}

function withStoreLock<T>(operation: () => Promise<T>): Promise<T> {
  const task = queue.writes.then(operation);
  queue.writes = task.then(
    () => undefined,
    () => undefined,
  );
  return task;
}

async function readQueue(): Promise<QueuedAdminActivityNotification[]> {
  try {
    const parsed = JSON.parse(await readFile(resolveStorePath(), 'utf8'));
    if (parsed?.version !== 1 || !Array.isArray(parsed.items)) throw new Error('提醒队列格式错误');
    return parsed.items;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

async function writeQueue(items: QueuedAdminActivityNotification[]) {
  const file = resolveStorePath();
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, items })}\n`, 'utf8');
  await rename(temporary, file);
}

function resolveStorePath(): string {
  const { adminActivityNotificationStorePath } = readRuntimeConfig();
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), adminActivityNotificationStorePath);
}
