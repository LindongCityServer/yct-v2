import { endYctSession } from './auth-workflow';
import {
  listYctServerSessionsForLdpassUser,
  revokeYctServerSessionsForLdpassUser,
} from './yct-server-session-store';

/**
 * 吊销某个临东通用户的全部本地会话，并为每个会话写会话结束事件。
 *
 * 先枚举再吊销：事件需要从会话快照里取 ldpassUserId，
 * 吊销后的记录不再参与读取，因此顺序不能反过来。
 */
export async function revokeSessionsForLdpassUserWithAudit(input: {
  ldpassUserId: string;
  actor: string;
}): Promise<number> {
  const sessions = await listYctServerSessionsForLdpassUser(input.ldpassUserId);
  for (const session of sessions) {
    await endYctSession({ snapshot: session.snapshot, reason: 'system' });
  }

  const revoked = await revokeYctServerSessionsForLdpassUser(input.ldpassUserId);
  console.warn('管理端批量吊销本地会话：', {
    scope: 'user',
    ldpassUserId: input.ldpassUserId,
    actor: input.actor,
    audited: sessions.length,
    revoked,
  });
  return revoked;
}
