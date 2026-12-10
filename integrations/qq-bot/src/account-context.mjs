import { createHmac } from 'node:crypto';

/**
 * 生成给雨城通问一问的账号上下文头。
 *
 * 只签账号身份、会话范围、服务器账号验证快照和短时效；不包含密码、
 * Wiki 资料或订单。服务器账号快照由临东通绑定反查结果提供，雨城通
 * 不需要再要求用户登录一次网页。
 */
export function createAccountContextToken({
  ldpassUserId,
  openId,
  scope = 'c2c',
  groupOpenId,
  serverAccountName,
  serverAccountVerified,
  secret,
  ttlSeconds = 60,
  now = Date.now(),
}) {
  if (!ldpassUserId || !openId || !secret) {
    return null;
  }
  const iat = Math.floor(now / 1000);
  const payload = Buffer.from(
    JSON.stringify({
      v: 1,
      ldpassUserId,
      openId,
      scope: scope === 'group' ? 'group' : 'c2c',
      ...(scope === 'group' && groupOpenId ? { groupOpenId } : {}),
      ...(serverAccountName ? { serverAccountName } : {}),
      ...(typeof serverAccountVerified === 'boolean' ? { serverAccountVerified } : {}),
      iat,
      exp: iat + Math.max(15, Math.min(300, ttlSeconds)),
    }),
  ).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}
