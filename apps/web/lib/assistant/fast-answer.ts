import type { AssistantProviderId } from './providers';

/**
 * 问一问的模型预算。
 *
 * 导航页问一问是“即时语音短答”（答案只显示/朗读一句），如果沿用全站问答的
 * 思考模式，模型可能在思维链上停留很久，语音播报会迟迟不开始。因此导航页走快答预算：
 * - DeepSeek / MiMo 明确关闭 thinking（`{"thinking":{"type":"disabled"}}`）；
 * - GLM 对支持关闭思考的模型同样关闭；GLM-5.3/5.4 等强制思考模型无法关闭，导航页改用
 *   同系列可关闭思考的 `glm-4-flash`（由 `resolveFastNavigationModel` 统一决定），避免误传
 *   disabled 被上游拒绝，也避免用户选了强制思考模型后导航问答仍长时间等待；
 * - 输出上限与流超时也相应收紧，导航页问答不长时间等待。
 */

export const defaultAssistantMaxTokens = 1400;
export const defaultAssistantStreamTimeoutMs = 60_000;
export const navigationFastAnswerMaxTokens = 600;
export const navigationFastAnswerTimeoutMs = 12_000;
/** 导航页快答遇到无法关闭思考的 GLM 模型时，改用同系列可关闭思考的快速模型。 */
export const navigationFastGlmFallbackModel = 'glm-4-flash';

export interface AssistantAnswerBudget {
  maxTokens: number;
  timeoutMs: number;
  thinking?: { type: 'disabled' };
}

/** GLM-5.3 / GLM-5.4 系列强制思考，不能关闭；其余 GLM 模型可以关闭 thinking。 */
export function isGlmForcedThinkingModel(model: string): boolean {
  const normalized = model.trim().toLowerCase();
  return /^glm-(?:5\.[3-9]|5\.\d{2,}|[6-9])/u.test(normalized);
}

/**
 * 导航页快答实际使用的模型：
 * - GLM-5.3 / 5.4 等强制思考模型无法关闭 thinking，导航短答改用 GLM 系列中可关闭思考的
 *   `glm-4-flash`，避免用户选择强制思考模型时导航问答仍长时间等待；
 * - 其余服务商/模型保持用户所选模型。
 */
export function resolveFastNavigationModel(input: {
  providerId: AssistantProviderId;
  model: string;
  fastNavigation?: boolean;
}): string {
  if (input.fastNavigation && input.providerId === 'glm' && isGlmForcedThinkingModel(input.model)) {
    return navigationFastGlmFallbackModel;
  }
  return input.model;
}

export function resolveAssistantAnswerBudget(input: {
  providerId: AssistantProviderId;
  model: string;
  fastNavigation?: boolean;
}): AssistantAnswerBudget {
  if (!input.fastNavigation) {
    return {
      maxTokens: defaultAssistantMaxTokens,
      timeoutMs: defaultAssistantStreamTimeoutMs,
    };
  }
  const canDisableThinking = input.providerId !== 'glm' || !isGlmForcedThinkingModel(input.model);
  return {
    maxTokens: navigationFastAnswerMaxTokens,
    timeoutMs: navigationFastAnswerTimeoutMs,
    ...(canDisableThinking ? { thinking: { type: 'disabled' as const } } : {}),
  };
}
