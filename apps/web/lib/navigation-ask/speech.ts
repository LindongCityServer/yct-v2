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

export type NavigationAskPromptDuringAnswerPolicy = 'speak' | 'interrupt' | 'defer';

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
