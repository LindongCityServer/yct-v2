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
import { warmUnminedMapMetadata } from './lib/unmined-map-metadata';

/**
 * 直接读取环境变量，不能经 `readRuntimeConfig`：它依赖 `node:path`，
 * 而 Next dev 会把 instrumentation 再编译进 Edge Runtime，导致
 * “Node.js module is not available in the Edge Runtime” 启动失败。
 * 默认值与 `readRuntimeConfig().unminedMapBaseUrl` 保持一致。
 */
function readUnminedMapBaseUrl(): string {
  const configured = process.env.YCT_UNMINED_MAP_BASE_URL?.trim();
  return configured || 'https://map.shangxiaoguan.top/';
}

export function register(): void {
  // uNmINeD 元信息只在启动阶段后台预热；`/map` 的 SSR 只读内存 peek，绝不在这里等网络。
  // 不 await：冷进程首个 `/map` 不能被元信息探测拖慢；预热完成前 SSR 只输出 preconnect，
  // 完成后下一次请求再出 3×3 preload。失败由 warm 内部的 30 秒重试兜底。
  void warmUnminedMapMetadata(readUnminedMapBaseUrl());
}
