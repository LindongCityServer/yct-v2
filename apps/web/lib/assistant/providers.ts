export type AssistantProviderId = 'deepseek' | 'glm' | 'mimo';

/** 大模型 TTS 可明确保证的语种；地区变体（如 zh-TW、en-GB）不单独区分。 */
export type AssistantProviderTtsLanguage = 'zh' | 'yue' | 'en';

export interface AssistantProvider {
  id: AssistantProviderId;
  label: string;
  baseUrl: string;
  defaultModel: string;
  models: string[];
  maxTokensField: 'max_tokens' | 'max_completion_tokens';
  /**
   * 大模型 TTS 能保证/切换的语种：
   * - DeepSeek TTS 自动识别文本语种（官方文档列明支持普通话/粤语/英语等），接口没有语言参数；
   * - GLM-TTS 只有中文预置音色、接口无语言参数；
   * - MiMo TTS 有中英文预置音色。
   * 说明：DeepSeek/MiMo 的粤语实测听感不像粤语，当前不再开放用户选择，`ttsLanguages` 只保留中文/英文；
   * 导航页据此移除大模型 TTS 不支持的语音语言选项。
   */
  ttsLanguages: readonly AssistantProviderTtsLanguage[];
  /**
   * 其中听感尚不稳定的语种：界面选项会标注“（实验）”，能力本身仍保留。
   * 目前没有服务商开放实验性 LLM 语种：DeepSeek/MiMo 的粤语实测都不像粤语，
   * 已从 `ttsLanguages` 移除，不再给用户选择。
   */
  ttsExperimentalLanguages: readonly AssistantProviderTtsLanguage[];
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
    ttsLanguages: ['zh', 'en'],
    ttsExperimentalLanguages: [],
  },
  {
    id: 'glm',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    models: ['glm-4-flash', 'glm-4-plus', 'glm-4.5', 'glm-5.3'],
    maxTokensField: 'max_tokens',
    ttsLanguages: ['zh'],
    ttsExperimentalLanguages: [],
  },
  {
    id: 'mimo',
    label: '小米 MiMo',
    baseUrl: 'https://api.xiaomimimo.com/v1',
    defaultModel: 'mimo-v2.6-pro',
    models: ['mimo-v2.6-pro'],
    maxTokensField: 'max_completion_tokens',
    ttsLanguages: ['zh', 'en'],
    ttsExperimentalLanguages: [],
  },
];

export function getAssistantProvider(id: string): AssistantProvider | undefined {
  return assistantProviders.find((provider) => provider.id === id);
}

export function isAssistantProviderId(value: string): value is AssistantProviderId {
  return assistantProviders.some((provider) => provider.id === value);
}
