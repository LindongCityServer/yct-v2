/**
 * Next.js 服务启动钩子。
 *
 * 这里**不要** import `qq-bot-material` / `material-renderer` 等带原生模块的链路：
 * Next dev 会为 Edge / 浏览器 instrumentation 再编译一次该入口，webpack 会把
 * `@resvg/resvg-js` 的 `.node` 二进制当成浏览器模块处理，启动时直接报
 * “Node.js binary module ... is not supported in the browser”。
 *
 * 物料候选池仍由 `/api/qq-bot/materials/render` 首次请求惰性预热，不影响出图。
 */
export async function register(): Promise<void> {
  // 启动自检只在 Node 运行时执行：检查数据存储、快照新鲜度与内部任务配置，
  // 避免“令牌缺失/调度停摆”时地图快照静默停更而没人发现。
  if (process.env.NEXT_RUNTIME !== 'nodejs') {
    return;
  }
  const { runStartupReadinessSelfCheck } = await import('./lib/readiness');
  await runStartupReadinessSelfCheck();
}
