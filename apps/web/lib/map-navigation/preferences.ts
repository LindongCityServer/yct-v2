import type { NavigationViewMode } from './camera';
import type {
  NavigationVoiceDensity,
  NavigationVoiceGender,
  NavigationVoiceLanguage,
  NavigationVoiceMode,
} from './voice';

export interface NavigationPreferences {
  satelliteEnabled: boolean;
  viewMode: NavigationViewMode;
  voiceGender: NavigationVoiceGender;
  voiceLanguage: NavigationVoiceLanguage;
  voiceMode: NavigationVoiceMode;
  /** 导航中周期性提示“长按屏幕任意位置问一问”（提示条 + 语音，一个开关）；每次导航用过一次后停止。 */
  askReminderEnabled: boolean;
  /** 使用大模型语音合成（实验性，默认关）；匿名用户需自带模型 Key，失败回退系统语音。 */
  llmTtsEnabled: boolean;
}

const storageKey = 'yct.mapNavigation.preferences.v1';

export const defaultNavigationPreferences: NavigationPreferences = {
  satelliteEnabled: false,
  viewMode: '2d-route',
  voiceGender: 'auto',
  voiceLanguage: 'auto',
  voiceMode: 'standard',
  askReminderEnabled: true,
  llmTtsEnabled: false,
};

export function readNavigationPreferences(): NavigationPreferences {
  if (typeof window === 'undefined') {
    return { ...defaultNavigationPreferences };
  }
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return { ...defaultNavigationPreferences };
    }
    const parsed = JSON.parse(raw) as Partial<
      NavigationPreferences & { voiceEnabled?: boolean; voiceDensity?: unknown }
    >;
    return {
      satelliteEnabled: parsed.satelliteEnabled === true,
      viewMode: isViewMode(parsed.viewMode)
        ? parsed.viewMode
        : defaultNavigationPreferences.viewMode,
      voiceGender: isVoiceGender(parsed.voiceGender)
        ? parsed.voiceGender
        : defaultNavigationPreferences.voiceGender,
      voiceLanguage: isVoiceLanguage(parsed.voiceLanguage)
        ? parsed.voiceLanguage
        : defaultNavigationPreferences.voiceLanguage,
      voiceMode: readVoiceMode(parsed),
      askReminderEnabled: parsed.askReminderEnabled !== false,
      llmTtsEnabled: parsed.llmTtsEnabled === true,
    };
  } catch {
    return { ...defaultNavigationPreferences };
  }
}

export function writeNavigationPreferences(preferences: NavigationPreferences): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(preferences));
  } catch {
    // 隐私模式或配额异常时保留本会话内的选择即可。
  }
}

/** 兼容旧版 voiceEnabled + voiceDensity 结构，读取时迁移为单值 voiceMode。 */
function readVoiceMode(preferences: {
  voiceDensity?: unknown;
  voiceEnabled?: boolean;
  voiceMode?: unknown;
}): NavigationVoiceMode {
  if (isVoiceMode(preferences.voiceMode)) return preferences.voiceMode;
  if (preferences.voiceEnabled === false) return 'off';
  if (isVoiceDensity(preferences.voiceDensity)) return preferences.voiceDensity;
  return defaultNavigationPreferences.voiceMode;
}

export function isVoiceMode(value: unknown): value is NavigationVoiceMode {
  return value === 'off' || value === 'concise' || value === 'standard' || value === 'detailed';
}

export function isVoiceGender(value: unknown): value is NavigationVoiceGender {
  return value === 'auto' || value === 'female' || value === 'male';
}

export function isVoiceLanguage(value: unknown): value is NavigationVoiceLanguage {
  return (
    value === 'auto' ||
    value === 'zh-CN' ||
    value === 'zh-TW' ||
    value === 'yue-HK' ||
    value === 'en-US' ||
    value === 'en-GB'
  );
}

function isViewMode(value: unknown): value is NavigationViewMode {
  return value === '2d-north' || value === '2d-route' || value === '3d-route';
}

function isVoiceDensity(value: unknown): value is NavigationVoiceDensity {
  return value === 'concise' || value === 'standard' || value === 'detailed';
}
