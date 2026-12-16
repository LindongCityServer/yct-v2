'use client';

import { usePathname } from 'next/navigation';
import { appPath } from '../lib/app-paths';
import { GlobalSearchPanel } from './global-search-panel';

/**
 * 全局搜索/问一问浮层入口。
 * 独立页面 /ask 自己渲染完整面板，这里跳过挂载，避免两个实例同时写本地对话。
 * 导航页 /map/navigate 有自己的轻量语音问一问（长按屏幕任意位置 / 双击按住 Shift，
 * 由导航页自身接管，不挂全局面板），这里同样跳过：避免全屏模态遮挡地图/指令卡、
 * 双实例/双会话与 Shift 冲突。
 */
export function GlobalSearchHost() {
  const pathname = usePathname();
  if (
    pathname === '/ask' ||
    pathname === appPath('/ask') ||
    pathname === '/map/navigate' ||
    pathname === appPath('/map/navigate')
  ) {
    return null;
  }

  return <GlobalSearchPanel />;
}
