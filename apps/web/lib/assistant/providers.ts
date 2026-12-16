export type AssistantProviderId = 'deepseek' | 'glm' | 'mimo';

export interface AssistantProvider {
  id: AssistantProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  /**
   * 大模型 TTS 是否支持按导航语音语言切换：
   * - DeepSeek TTS 自动识别语种（中文/粤语/英文等）；
   * - MiMo TTS 有中英文预置音色，可用 `(粤语)` 风格切换粤语；
   * - GLM-TTS 只有中文预置音色、接口无语言参数，切换语言时保持默认并锁定语言控件。
   */
  ttsLanguageSwitch?: boolean;
}

export const assistantProviders: AssistantProvider[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    defaultModel: 'deepseek-v4-flash',
    // DeepSeek 已把 deepseek-chat / deepseek-reasoner 迁移到 V4 模型名；
    // 这里只放建议值，设置页允许手动输入服务商当前可用的模型名。
    models: ['deepseek-v4-flash', 'deepseek-v4-pro'],
    maxTokensField: 'max_tokens',
    ttsLanguageSwitch: true,
  },
  {
    id: 'glm',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4.5', 'glm-5.3'],
    maxTokensField: 'max_tokens',
    ttsLanguageSwitch: false,
  },
  {
    id: 'mimo',
    label: '小米 MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2.6-pro',
    models: ['mimo-v2.6-pro'],
    maxTokensField: 'max_completion_tokens',
    ttsLanguageSwitch: true,
  },
];

export function getAssistantProvider(id: string): AssistantProvider | undefined {
  return assistantProviders.find((provider) => provider.id === id);
}

export function isAssistantProviderId(value: string): value is AssistantProviderId {
  return assistantProviders.some((provider) => provider.id === value);
}
