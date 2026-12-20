/** 按服务器原始账号识别；不改玩家名、坐标、在线状态或人数。 */
export function isLdBuildBot(accountName?: string): boolean {
  return /^ldbuild/i.test(accountName?.trim() ?? '');
}
