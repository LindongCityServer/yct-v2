export const themePreferenceCookieName = 'yct.themeMode';

export type ThemeMode = 'system' | 'light' | 'dark';

/**
 * 主题偏好同时写 localStorage 与 cookie：
 * - localStorage 供客户端即时切换；
 * - cookie 让服务端在首屏就输出正确的 data-color-scheme，避免 hydration 前闪白。
 */
export function normalizeThemeMode(value: string | null | undefined): ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system' ? value : 'system';
}

export function writeThemePreferenceCookie(mode: ThemeMode): void {
  if (typeof document === 'undefined') {
    return;
  }

  document.cookie = `${themePreferenceCookieName}=${mode}; path=/; max-age=31536000; samesite=lax`;
}

/** 首屏内联脚本：在样式生效前把 localStorage 的偏好同步到 <html> 与 cookie。 */
export const themePreferenceBootstrapScript = `(function(){try{var m=localStorage.getItem('${themePreferenceCookieName}');if(m!=='light'&&m!=='dark'&&m!=='system'){return;}document.documentElement.dataset.colorScheme=m;document.cookie='${themePreferenceCookieName}='+m+';path=/;max-age=31536000;samesite=lax';}catch(e){}})();`;
