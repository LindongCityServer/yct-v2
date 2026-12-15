import type { LocaleCode } from '@yct/contracts';
import type { AssistantReference } from './retrieval';

/**
 * 模型输出截断检测：只判断“明显没写完”的结构性信号，
 * 避免把正常短回答误判成截断后反复重试。
 */
export function isTruncatedAssistantText(value: string): boolean {
  const trimmed = value.trimEnd();
  if (!trimmed) {
    return false;
  }

  // 未闭合的代码块（包括 ```ui 卡片指令）。
  if ((trimmed.match(/```/g) ?? []).length % 2 === 1) {
    return true;
  }
  // 结尾停在 Markdown 结构中间：粗体、链接、引用编号。
  if (/\*\*$|\]$|\]\($/u.test(trimmed)) {
    return true;
  }
  // 引用编号或链接的方括号未闭合，例如正文停在“参考 [1”。
  if ((trimmed.match(/\[/g) ?? []).length > (trimmed.match(/\]/g) ?? []).length) {
    return true;
  }
  // 表格断行：结尾是表格分隔符，且前面已经形成表格行。
  if (/\|$/u.test(trimmed) && /\|.+\|/su.test(trimmed)) {
    return true;
  }
  // 粗体标记成对出现；仅剩单个 ** 说明输出在强调语义中截断。
  if ((trimmed.match(/\*\*/g) ?? []).length % 2 === 1) {
    return true;
  }
  return false;
}

/**
 * 降级兜底：不再要求模型组织语言，直接把本轮已检索到的条目返回给用户。
 * 输出保持 200，且带上“模型未生成”的明确提示，方便前端和用户区分。
 */
export function buildDegradedFallbackAnswer(
  references: AssistantReference[],
  locale: LocaleCode,
): string {
  const items = references.slice(0, 6);
  if (items.length === 0) {
    return locale === 'en'
      ? 'The model did not generate a complete answer, and this turn found no station data to list. Please try again or rephrase the question.'
      : '模型未生成完整回答，本轮也没有检索到可以列出的站内资料。请稍后重试，或换一种问法。';
  }

  const lines = items.map((reference, index) => {
    const detail = reference.snippet ? `：${reference.snippet.slice(0, 120)}` : '';
    const entry = reference.href ? `\n   入口：${reference.href}` : '';
    return `${index + 1}. **${reference.title}**（${reference.source}）${detail}${entry}`;
  });
  const heading =
    locale === 'en'
      ? 'The model did not generate a complete answer. Here is what was retrieved:'
      : '模型未生成完整回答，先列出本轮已检索到的资料：';
  return [heading, '', ...lines].join('\n');
}

/** 降级重试时只保留短资料与短答案要求，减少再次截断或空输出的概率。 */
export function buildDegradedRetryInstruction(locale: LocaleCode): string {
  return locale === 'en'
    ? 'The previous answer was empty or truncated. Answer only from the first 6 references, use at most 5 short bullet points, and do not call tools or output UI cards. If the data is insufficient, say which references were found.'
    : '上一次回答为空或被截断。本轮只使用前 6 条资料，最多用 5 条短列表回答；不要调用工具，也不要输出 ```ui 卡片指令。资料不足时直接说明已找到哪些条目。';
}
