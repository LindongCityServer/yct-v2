import type { YctAdminMembership, YctAdminRole, YctUserLink } from '@yct/contracts';
import type { AdminApiTokenRecord } from './admin-api-token-store';

/**
 * 本地开发「管理员 Token 登录」的身份归一（纯函数，不读写存储）。
 *
 * 仅在 development + `YCT_LOCAL_ADMIN_AUTH_ENABLED` 时由本地登录端点调用：
 * - 管理员身份来自个人 Token 所有者 + 其当前 active 管理员成员记录；
 * - 浏览器会话需要 `serverAccountName` / `serverAccountVerified` 才能使用实时导航等
 *   已验证服务器账号能力。优先使用该账号真实登录留下的 `YctUserLink` 已验证快照；
 *   本地没有快照时，回退到 Token 所有者用户名，最后回退到 `YCT_LOCAL_ADMIN_USERNAME`，
 *   并在开发环境视为已验证（与本地管理员登录同属本机联调语义，不代表生产绑定）。
 * - 本地成员管理员（`ownerSource='local'`）的会话角色固定为 `member`，后台权限只由
 *   当前 active 成员记录授予；成员被停用后不会靠旧会话里的角色继续继承管理员。
 *   ldpass 继承管理员（`ownerSource='ldpass'`）没有本地成员记录，沿用 Token 创建时的角色快照。
 */
export type LocalAdminTokenServerAccountSource = 'link' | 'owner' | 'fallback';

export interface LocalAdminTokenIdentity {
  ldpassUserId: string;
  username: string;
  email: string;
  /** 写入浏览器会话的 ldpass role；本地成员管理员为 member，ldpass 继承管理员为成员角色。 */
  sessionRole: string;
  /** 当前管理员角色（用于提示/诊断，不直接写进会话 role）。 */
  adminRole: YctAdminRole;
  serverAccountName: string;
  serverAccountSource: LocalAdminTokenServerAccountSource;
  serverAccountVerified: true;
}

export function resolveLocalAdminTokenIdentity(input: {
  owner: Pick<AdminApiTokenRecord, 'ownerLdpassUserId' | 'ownerUsername' | 'ownerSource'>;
  membership: Pick<YctAdminMembership, 'role'>;
  link?: Pick<
    YctUserLink,
    | 'usernameSnapshot'
    | 'emailSnapshot'
    | 'serverAccountNameSnapshot'
    | 'serverAccountVerifiedSnapshot'
  >;
  fallbackServerAccountName: string;
}): LocalAdminTokenIdentity {
  const ownerName = input.owner.ownerUsername?.trim() ?? '';
  const linkedServerAccount = input.link?.serverAccountVerifiedSnapshot
    ? (input.link.serverAccountNameSnapshot?.trim() ?? '')
    : '';
  const fallbackName = input.fallbackServerAccountName.trim();

  let serverAccountName: string;
  let serverAccountSource: LocalAdminTokenServerAccountSource;
  if (linkedServerAccount) {
    serverAccountName = linkedServerAccount;
    serverAccountSource = 'link';
  } else if (ownerName) {
    serverAccountName = ownerName;
    serverAccountSource = 'owner';
  } else {
    serverAccountName = fallbackName || input.owner.ownerLdpassUserId;
    serverAccountSource = 'fallback';
  }

  return {
    ldpassUserId: input.owner.ownerLdpassUserId,
    username: input.link?.usernameSnapshot?.trim() || ownerName || input.owner.ownerLdpassUserId,
    email: input.link?.emailSnapshot?.trim() || `${input.owner.ownerLdpassUserId}@local.invalid`,
    sessionRole: input.owner.ownerSource === 'ldpass' ? input.membership.role : 'member',
    adminRole: input.membership.role,
    serverAccountName,
    serverAccountSource,
    serverAccountVerified: true,
  };
}
