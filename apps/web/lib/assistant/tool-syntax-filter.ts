/**
 * 部分模型在 stream 中会把工具调用语法当成普通文本输出，
 * 例如 `<|DSML| | invoke name="plan_journey">`、`<｜｜DSML｜｜ calls>`，
 * 个别实现还会输出 `</ | | DSML | | invoke>` 这种带空格的变体。
 *
 * 这里做流式清理：识别伪工具标签、整行丢弃工具调用残片，并在跨 chunk 时
 * 保留可能是标记开头的片段，避免漏到界面上。模型会按任意小块吐 token，
 * 所以「<」「<｜」「<｜｜D」这类前缀必须先扣住，不能直接当正文发出去。
 *
 * 除了增量过滤，调用方还应在每轮结束时用 `sanitizeAssistantText` 再兜一次底：
 * 流式过滤只能保证尽量不发送残片，不能保证所有分块组合都识别完全。
 */
const pipeChars = '|｜‖';
const toolTagPattern = new RegExp(`<\\s*\\/?\\s*[${pipeChars}][^>\\n]*>`, 'g');
const potentialTagTailPattern = /^<[\s/|｜‖A-Za-z0-9_="'.:?\-]*$/;
const potentialTagStartPattern = new RegExp(`^<\\s*\\/?\\s*[${pipeChars}]`);
/** 只由尖括号、等号、斜杠组成的行：模型中断或输出 diff 标记后的残片（`---` 等水平线不算）。 */
const symbolOnlyLinePattern = /^[<>{}=/\\]+$/;
/** 一行可能变成伪工具调用的最长前缀；超过它就不再按标签扣留，避免正常文本卡住。 */
const maximumPotentialTagLength = 240;

export interface AssistantTextFilter {
  push(chunk: string): string;
  flush(): string;
  /** 本次流里是否出现过伪工具调用标记。 */
  readonly sawToolSyntax: boolean;
}

export function createAssistantTextFilter(): AssistantTextFilter {
  let pending = '';
  let sawToolSyntax = false;

  const markToolSyntax = () => {
    sawToolSyntax = true;
  };

  const stripTags = (value: string) => {
    if (!value) {
      return '';
    }
    return value.replace(toolTagPattern, () => {
      sawToolSyntax = true;
      return '';
    });
  };

  /**
   * 把可能还在途中的伪标签前缀留在缓冲区。
   * 例如模型先吐 `abc <`、下一块才是 `|DSML|...`：`<` 不能先发出去。
   */
  const splitPotentialTagTail = (value: string) => {
    if (!value) {
      return { head: '', tail: '' };
    }
    const index = value.lastIndexOf('<');
    if (index < 0) {
      return { head: value, tail: '' };
    }
    const tail = value.slice(index);
    if (tail.length > maximumPotentialTagLength || /[>\n]/.test(tail)) {
      return { head: value, tail: '' };
    }
    if (!potentialTagTailPattern.test(tail) || !potentialTagStartPattern.test(tail)) {
      // `<3`、`a < b` 这类普通文本不需要扣留，交给后续行过滤即可。
      if (!/^<\s*\/?\s*$/.test(tail)) {
        return { head: value, tail: '' };
      }
    }
    return { head: value.slice(0, index), tail };
  };

  return {
    push(chunk) {
      pending += chunk;

      const breakIndex = pending.lastIndexOf('\n');
      if (breakIndex < 0) {
        // 没有完整行：先扣住可能还是伪标签开头的尾巴，再决定已安全的部分。
        const { head, tail } = splitPotentialTagTail(pending);
        pending = tail;
        if (containsToolSyntax(tail)) {
          markToolSyntax();
        }
        if (!head) {
          return '';
        }
        // 没有换行时无法按行判断；先删掉完整伪标签，可读正文仍要保留。
        if (containsToolSyntax(head)) {
          markToolSyntax();
          const remainder = stripTags(head);
          return isMeaningfulRemainder(remainder) ? remainder : '';
        }
        return stripTags(head);
      }

      const complete = pending.slice(0, breakIndex + 1);
      pending = pending.slice(breakIndex + 1);
      const cleaned = filterCompleteLines(complete, markToolSyntax);
      const { head, tail } = splitPotentialTagTail(pending);
      pending = tail;
      if (containsToolSyntax(tail)) {
        markToolSyntax();
      }
      if (!head) {
        return cleaned;
      }
      if (containsToolSyntax(head)) {
        markToolSyntax();
        const remainder = stripTags(head);
        return cleaned + (isMeaningfulRemainder(remainder) ? remainder : '');
      }
      return cleaned + stripTags(head);
    },
    flush() {
      const { head, tail } = splitPotentialTagTail(pending);
      // 收尾时 leftover 不会再等到后文：能识别成伪标签的直接丢，可读正文保留。
      const combined = tail ? `${head}${tail}` : head;
      pending = '';
      if (!combined) {
        return '';
      }
      if (containsToolSyntax(combined)) {
        markToolSyntax();
        const remainder = stripTags(combined);
        return isMeaningfulRemainder(remainder) ? remainder : '';
      }
      return stripTags(combined);
    },
    get sawToolSyntax() {
      return sawToolSyntax;
    },
  };
}

/**
 * 判断整段文本里是否含有伪工具调用标记。
 * 与 sanitize 不同，它不改写正文/空白，供路由层判断“这一轮回答是否被污染”。
 */
export function hasAssistantToolSyntax(value: string): boolean {
  return value.split('\n').some((line) => containsToolSyntax(line));
}

/** 对一整段回答做最终清洗，用于每轮结束/下发之前兜底。
 * 与流式过滤共用同一套判定，防止分块边界绕过增量过滤。
 */
export function sanitizeAssistantText(value: string): string {
  if (!value) {
    return '';
  }
  const normalized = value.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const kept: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      kept.push('');
      continue;
    }
    if (containsToolSyntax(line)) {
      // 标签和正常文字在同一行时只删标签；纯残片整行丢掉。
      const remainder = line.replace(toolTagPattern, '');
      if (isMeaningfulRemainder(remainder)) {
        kept.push(remainder.trimEnd());
      }
      continue;
    }
    if (isSymbolOnlyLine(line)) {
      continue;
    }
    kept.push(line.replace(toolTagPattern, '').trimEnd());
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 完整行按原始内容判断：伪工具调用行整行丢弃，避免留下 `parameter >` 这类残片。 */
function filterCompleteLines(value: string, onToolSyntax: () => void): string {
  const endsWithBreak = value.endsWith('\n');
  const lines = value.split('\n');
  if (endsWithBreak) {
    lines.pop();
  }

  const kept: string[] = [];
  for (const line of lines) {
    if (!line.trim()) {
      kept.push(line);
      continue;
    }
    if (containsToolSyntax(line)) {
      onToolSyntax();
      // 标签和正常文字在同一行时只删标签，保留可读内容。
      const remainder = line.replace(toolTagPattern, '');
      if (isMeaningfulRemainder(remainder)) {
        kept.push(remainder);
      }
      continue;
    }
    // `<<<<<<<`、`=======`、`<<<<<<</` 这类纯符号残片没有可读内容，整行丢弃。
    if (isSymbolOnlyLine(line)) {
      onToolSyntax();
      continue;
    }
    kept.push(line.replace(toolTagPattern, ''));
  }

  return kept.join('\n') + (endsWithBreak ? '\n' : '');
}

/** 判断删完伪工具标签后剩下的是不是可读正文，而不是 `parameter >` 这类残片。 */
function isMeaningfulRemainder(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (isSymbolOnlyLine(trimmed)) {
    return false;
  }
  const normalized = normalizePipes(trimmed);
  if (/\b(?:dsml|calls|invoke|parameter)\b/i.test(normalized)) {
    return false;
  }
  if (/[\u4e00-\u9fff]/.test(trimmed)) {
    return true;
  }
  // 英文正文至少要有两个完整单词，避免保留工具参数残片。
  return /[a-z]{2,}[\s,.;:-]+[a-z]{2,}/i.test(trimmed);
}

function isSymbolOnlyLine(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length >= 3 && symbolOnlyLinePattern.test(trimmed);
}

/** 全角竖线与 ASCII 竖线在模型输出里会随机混用，判断前统一。 */
function normalizePipes(value: string): string {
  return value.replace(/[｜‖]/g, '|');
}

/** DSML 标记、`<|...|>` 特殊 token、diff 冲突标记，以及 `| | invoke` 这类孤立残片。 */
function containsToolSyntax(value: string): boolean {
  if (!value) {
    return false;
  }
  const normalized = normalizePipes(value);
  if (/DSML/i.test(normalized)) {
    return true;
  }
  if (/<\s*\/?\s*\|/.test(normalized)) {
    return true;
  }
  if (/(?:<{4,}|>{4,}|={5,})/.test(normalized)) {
    return true;
  }
  // 普通中文回答不会出现连续管道符加工具关键字。
  return /\|/.test(normalized) && /\b(?:calls|invoke|parameter)\b/i.test(normalized);
}
