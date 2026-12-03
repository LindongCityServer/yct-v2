/**
 * 生产环境启动预热调度（物料候选池 / OpenMap 城市目录）。
 *
 * 为什么不放 `instrumentation.ts`：
 * 2026-11-25 的 eb76ae5 已确认，即使按 Next 官方推荐的 `NEXT_RUNTIME` 守卫 + 动态 import，
 * instrumentation 入口仍会被 Next dev 为 Edge / 浏览器再编译一次，webpack 会把
 * `@resvg/resvg-js` 的 `.node` 二进制当作浏览器模块并直接启动报错。因此这里改成：
 * 部署冒烟检查（`check-yct-web-smoke.ps1`）与监控都会先请求 `/api/health`，由这个
 * Node 路由触发一次后台预热；dev 环境直接跳过，不引入任何原生模块。
 *
 * 预热是尽力而为：失败只记日志，首次物料请求仍会按需加载（并写负缓存避免反复等待）。
 */
let warmupScheduled = false;

export function scheduleQqBotMaterialWarmup(source: string): void {
  if (process.env.NODE_ENV !== 'production' || warmupScheduled) {
    return;
  }
  warmupScheduled = true;
  const timer = setTimeout(() => {
    void (async () => {
      const startedAt = Date.now();
      try {
        const { warmQqBotMaterialData } = await import('./qq-bot-material');
        await warmQqBotMaterialData();
        console.info(
          '[qq-bot-material]',
          JSON.stringify({
            event: 'material.warm_ready',
            source,
            ms: Date.now() - startedAt,
          }),
        );
      } catch (error) {
        console.warn('[qq-bot-material] 启动预热失败，等待首次请求时再加载。', error);
      }
    })();
  }, 0);
  timer.unref?.();
}
