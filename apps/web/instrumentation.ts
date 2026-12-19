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
import { readRuntimeConfig } from './lib/runtime-config';
import { warmUnminedMapMetadata } from './lib/unmined-map-metadata';

export async function register(): Promise<void> {
  // uNmINeD 元信息只在启动阶段后台预热；`/map` 的 SSR 只读内存 peek，绝不在这里等网络。
  // 启动最多等 1.5s：让首个 SSR 请求尽量拿到格式已知的 3×3 preload；超时后预热继续在后台进行，
  // 首个请求降级为只出 preconnect，SSR 自身仍然零出网。
  const config = readRuntimeConfig();
  await Promise.race([
    warmUnminedMapMetadata(config.unminedMapBaseUrl),
    new Promise<void>((resolve) => setTimeout(resolve, 1500)),
  ]);
}
