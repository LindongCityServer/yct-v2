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

function isThemeMode(value: string): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

/**
 * 读取主题 cookie。
 * localStorage 被清空（隐私模式、手动清理、跨设备）时用它回退，
 * 否则水合后会按默认 system 覆盖首屏已经渲染好的主题。
 */
export function readThemePreferenceCookie(): ThemeMode | undefined {
  if (typeof document === 'undefined') {
    return undefined;
  }

  const prefix = `${themePreferenceCookieName}=`;
  for (const part of document.cookie.split(';')) {
    const entry = part.trim();
    if (entry.startsWith(prefix)) {
      const value = decodeURIComponent(entry.slice(prefix.length));
      return isThemeMode(value) ? value : undefined;
    }
  }

  return undefined;
}

export function writeThemePreferenceCookie(mode: ThemeMode): void {
  if (typeof document === 'undefined') {
    return;
  }

  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `${themePreferenceCookieName}=${mode}; path=/; max-age=31536000; samesite=lax${secure}`;
}

/** 首屏内联脚本：在样式生效前把 localStorage 的偏好同步到 <html> 与 cookie。 */
export const themePreferenceBootstrapScript = `(function(){try{var m=localStorage.getItem('${themePreferenceCookieName}');if(m!=='light'&&m!=='dark'&&m!=='system'){return;}document.documentElement.dataset.colorScheme=m;var s=location.protocol==='https:'?';secure':'';document.cookie='${themePreferenceCookieName}='+m+';path=/;max-age=31536000;samesite=lax'+s;}catch(e){}})();`;
