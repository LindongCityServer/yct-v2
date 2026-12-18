/**
 * 导航页问一问与导航播报的语音协作策略（纯函数，便于校验）。
 *
 * 约定：
 * - 回答始终由 TTS 念出（不受导航语音播报开关影响）；回答按“句”切分，近提醒打断后
 *   从被打断那一句的开头继续，而不是从整段开头或半句中间继续；
 * - 回答期间到达的普通导航播报不抢话，等回答结束后按最新导航状态补播一次；
 * - 只有近提醒（near）会中断回答，播完后继续回答；
 * - 导航语音关闭时不会产生导航播报，也就不涉及中断/补播。
 */

/** 近提醒在动作前 10 秒触发；给问一问回答/手势提醒留空余时间时要把它算进去。 */
const NAVIGATION_NEAR_PROMPT_LEAD_SECONDS = 10;

export type NavigationAskPromptDuringAnswerPolicy = 'speak' | 'interrupt' | 'defer';

/**
 * 粗略估算一段问一问回答/提醒的朗读时长（秒）。
 * 用于决定“现在开口是否还有足够空余时间”；中文按约 4.2 字/秒、英文按约 2.6 词/秒，
 * 再留 1 秒安全余量。只用于调度，不要求精确匹配各个 TTS 音色。
 */
export function estimateNavigationAskSpeechSeconds(
  text: string,
  language: 'zh' | 'en' = 'zh',
): number {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized) return 0;
  const units =
    language === 'en' ? normalized.split(' ').filter(Boolean).length : normalized.length;
  const rate = language === 'en' ? 2.6 : 4.2;
  return Math.max(2, Math.ceil(units / rate) + 1);
}

/**
 * 问一问回答/手势提醒是否适合现在开始播报。
 * - 导航语音关闭：没有导航播报可冲突，立即播；
 * - 当前正在播导航/近提醒/提醒或有排队导航播报：先等；
 * - 下一动作在预计朗读时长 + 近提醒 10 秒提前量 + 额外余量之内：先等，避免回答
 *   刚开口就被近提醒打断（手势提醒也不该抢在转弯提示前）。
 * 返回 true 表示现在可以开始；false 表示应进入待播状态，等下一次检查。
 */
export function canStartNavigationAskSpeech(input: {
  voiceEnabled: boolean;
  navigationSpeechBusy: boolean;
  /** 距离下一动作的真实秒数；Infinity/NaN 表示没有下一动作或当前暂停。 */
  secondsUntilNextAction: number;
  estimatedSpeechSeconds: number;
  /** 额外留白；回答 3 秒，手势提醒 12 秒（避开 20 秒路口前缀窗口）。 */
  marginSeconds?: number;
}): boolean {
  if (!input.voiceEnabled) return true;
  if (input.navigationSpeechBusy) return false;
  if (!Number.isFinite(input.secondsUntilNextAction)) return true;
  const margin = input.marginSeconds ?? 3;
  return (
    input.secondsUntilNextAction >=
    input.estimatedSpeechSeconds + NAVIGATION_NEAR_PROMPT_LEAD_SECONDS + margin
  );
}

export function decideNavigationAskPromptDuringAnswer(input: {
  answerNarrationActive: boolean;
  near?: boolean;
}): NavigationAskPromptDuringAnswerPolicy {
  if (!input.answerNarrationActive) {
    return 'speak';
  }
  return input.near ? 'interrupt' : 'defer';
}

/**
 * 把回答切成句子块（保留句末标点与闭合引号）。
 * 单句回答（绝大多数情况）会得到 1 块；多句回答时近提醒打断后可从句首续播。
 */
export function splitNavigationAskAnswerSentences(answer: string): string[] {
  const text = answer.trim();
  if (!text) {
    return [];
  }
  const chunks: string[] = [];
  let start = 0;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    const isTerminator =
      char === '。' ||
      char === '！' ||
      char === '？' ||
      char === '!' ||
      char === '?' ||
      (char === '.' && (index + 1 >= text.length || /\s/u.test(text[index + 1] ?? '')));
    if (!isTerminator) {
      continue;
    }
    let end = index + 1;
    while (end < text.length && /[”’"'）」』】)\]]/u.test(text[end] ?? '')) {
      end += 1;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) {
      chunks.push(chunk);
    }
    start = end;
    index = end - 1;
  }
  const tail = text.slice(start).trim();
  if (tail) {
    chunks.push(tail);
  }
  return chunks.length > 0 ? chunks : [text];
}
