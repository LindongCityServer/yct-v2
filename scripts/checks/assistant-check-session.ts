/**
 * 问一问校验脚本共用的登录态夹具。
 *
 * 网页版问一问的大模型回答（聊天 / 推荐项 / 语音识别）自 2026-12-02 起要求登录，
 * 校验脚本用临时的服务端会话存储 + Cookie 请求头模拟一个已登录用户，
 * 不依赖真实临东通登录流程。脚本结束时临时目录随进程退出，无需清理。
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const yctSessionCookieName = 'yct.account_snapshot';
const checkSessionId = 'assistant-check-session';

let sessionPromise: Promise<string> | null = null;

/** 创建（或复用）一个已登录会话，返回可直接放进请求头 `cookie` 的字符串。 */
export function ensureAssistantLoginSession(): Promise<string> {
  sessionPromise ??= createSession();
  return sessionPromise;
}

async function createSession(): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), 'yct-assistant-check-session-'));
  const storePath = join(directory, 'sessions.json');
  const now = Date.now();
  writeFileSync(
    storePath,
    JSON.stringify({
      version: 1,
      sessions: [
        {
          id: checkSessionId,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + 60 * 60 * 1000).toISOString(),
          ldpassSession: {
            authenticated: true,
            user: {
              id: 'ldpass-check-user',
              username: '检查用户',
              email: 'check@example.invalid',
              role: 'member',
              status: 'Active',
              serverAccountVerified: false,
            },
          },
          snapshot: {},
        },
      ],
    }),
    'utf8',
  );
  process.env.YCT_SESSION_STORE_PATH = storePath;
  return `${yctSessionCookieName}=${checkSessionId}`;
}
