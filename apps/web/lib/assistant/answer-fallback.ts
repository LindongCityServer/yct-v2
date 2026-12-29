import type { LocaleCode } from '@yct/contracts';
import type { AssistantReference } from './retrieval';

export type AssistantAnswerState = 'complete' | 'empty' | 'truncated';

/**
 * 只识别真正不完整的输出：空内容、未闭合代码块、未闭合引用方括号、
 * 未闭合粗体、明显半句（停在逗号/冒号/关联词）或未闭合链接目标。
 *
 * 正常回答以 `[1]`、表格行 `|`、完整粗体 `**重点**` 结尾都算完整，
 * 不能据此触发 reset 和二次模型调用。
 */
export function classifyAssistantAnswerState(value: string): AssistantAnswerState {
  const trimmed = value.trim();
  if (!trimmed) {
    return 'empty';
  }
  if ((trimmed.match(/```/g) ?? []).length % 2 === 1) {
    return 'truncated';
  }
  // 只比较方括号数量；`[1]` 是闭合的，不能因为以 `]` 结尾就判截断。
  if ((trimmed.match(/\[/g) ?? []).length > (trimmed.match(/\]/g) ?? []).length) {
    return 'truncated';
  }
  if ((trimmed.match(/\*\*/g) ?? []).length % 2 === 1) {
    return 'truncated';
  }
  if (/\]\([^)]*$/u.test(trimmed)) {
    return 'truncated';
  }
  if (/[，、；：,;:]$/u.test(trimmed)) {
    return 'truncated';
  }
  if (/(?:因为|所以|但是|而且|其中|例如|比如|包括|如下)$/u.test(trimmed)) {
    return 'truncated';
  }
  return 'complete';
}

export type AnswerRecoveryAction = 'accept' | 'retry' | 'fallback';

export interface AnswerRecoveryDecision {
  action: AnswerRecoveryAction;
  state: AssistantAnswerState;
}

/**
 * 路由级降级决策：正常回答直接接受；空/截断只重试一次，仍失败才走兜底。
 * 本轮有工具调用时先执行工具，不做回答完整性判断。
 */
export function decideAnswerRecovery(input: {
  text: string;
  hadToolCalls: boolean;
  retried: boolean;
}): AnswerRecoveryDecision {
  if (input.hadToolCalls) {
    return { action: 'accept', state: 'complete' };
  }
  const state = classifyAssistantAnswerState(input.text);
  if (state === 'complete') {
    return { action: 'accept', state };
  }
  return { action: input.retried ? 'fallback' : 'retry', state };
}

/**
 * 兜底正文沿用既有回答格式：
 * - 网页端：Markdown 列表 + `[n]` 引用编号，不带站内路径；
 * - QQ 渠道：短句纯文本，不出现 Markdown、引用编号、链接或网页操作措辞。
 */
export function buildFallbackAnswer(input: {
  references: AssistantReference[];
  locale: LocaleCode;
  channel?: 'qq-group' | 'qq-c2c';
  lindongOff?: boolean;
}): string {
  const { references, locale, channel } = input;
  if (input.lindongOff) {
    return locale === 'en'
      ? 'The answer was not completed. Please try again or rephrase your question.'
      : '这次没有生成完整回答。请再问一次，或换个问法试试。';
  }
  const titles = references.map((reference) => reference.title).filter(Boolean);

  if (channel) {
    return locale === 'en'
      ? `This time the answer was not completed. Please try again, or search for ${
          titles.length > 0 ? `“${titles.slice(0, 2).join('” or “')}” ` : 'the place or line '
        }in Yuchengtong.`
      : `这次没有生成完整回答。你可以再问一次，或在雨城通里搜一下${
          titles.length > 0 ? `「${titles.slice(0, 2).join('」「')}」` : '相关地点或线路'
        }。`;
  }

  const items = references.slice(0, 6);
  if (items.length === 0) {
    return locale === 'en'
      ? 'The model did not generate a complete answer, and this turn found no site data to list. Please try again or rephrase the question.'
      : '模型没有生成完整回答，本轮也没有检索到可列出的站内资料。你可以换个问法再试。';
  }
  const heading =
    locale === 'en'
      ? 'The model did not finish an answer. Here is what this turn already found:'
      : '模型没有生成完整回答，先列出本轮已检索到的资料：';
  const lines = items.map((reference) => {
    const detail = reference.snippet ? `：${reference.snippet.slice(0, 120)}` : '';
    return `- **${reference.title}**（${reference.source}）${detail} [${reference.id}]`;
  });
  return [heading, '', ...lines].join('\n');
}

/** 网页端兜底保留追问建议；QQ 渠道提示禁止追问行，返回空数组。 */
export function buildFallbackFollowUps(
  locale: LocaleCode,
  channel?: 'qq-group' | 'qq-c2c',
): string[] {
  if (channel) {
    return [];
  }
  return locale === 'en' ? ['Try again', 'Ask another way'] : ['再试一次', '换个问法'];
}
