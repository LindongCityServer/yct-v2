import type { AssistantToolCall } from './chat';

/**
 * 解析模型当作文本吐出来的 DSML 工具调用。
 *
 * DeepSeek V4 偶尔不按 OpenAI 的 `tool_calls` 返回，而是把训练格式直接写进正文：
 *
 * ```text
 * <｜｜DSML｜｜ calls>
 * <｜｜DSML｜｜ invoke name="query_travel_schedules">
 * <｜｜DSML｜｜ parameter name="destination" string="true">临东港</｜｜DSML｜｜ parameter>
 * <｜｜DSML｜｜ parameter name="limit" string="false">20</｜｜DSML｜｜ parameter>
 * </｜｜DSML｜｜ invoke>
 * </｜｜DSML｜｜ calls>
 * ```
 *
 * 与其直接报错，不如把它解析成正常的工具调用再执行一次。标记里会混用 ASCII `|`、
 * 全角 `｜`、`‖` 和多余空格，所以先归一化再配平。
 */
export function parseDsmlToolCalls(text: string): AssistantToolCall[] {
  if (!text || !/DSML/iu.test(text)) {
    return [];
  }
  const normalized = normalizeDsmlText(text);
  const calls: AssistantToolCall[] = [];
  const invokePattern =
    /<\|\|DSML\|\|\s*invoke\s+name="([^"]+)"\s*>([\s\S]*?)<\/\|\|DSML\|\|\s*invoke\s*>/giu;
  for (const match of normalized.matchAll(invokePattern)) {
    const name = match[1]?.trim();
    if (!name || !/^[A-Za-z0-9_]+$/.test(name)) {
      continue;
    }
    const argumentText = match[2] ?? '';
    const args: Record<string, unknown> = {};
    const parameterPattern =
      /<\|\|DSML\|\|\s*parameter\s+name="([^"]+)"(?:\s+string="(true|false)")?\s*>([\s\S]*?)<\/\|\|DSML\|\|\s*parameter\s*>/giu;
    for (const parameter of argumentText.matchAll(parameterPattern)) {
      const key = parameter[1]?.trim();
      if (!key) {
        continue;
      }
      const valueText = (parameter[3] ?? '').trim();
      const isString = parameter[2] !== 'false';
      args[key] = isString ? valueText : parseJsonValue(valueText);
    }
    calls.push({
      id: `dsml_call_${calls.length + 1}`,
      type: 'function',
      function: {
        name,
        arguments: JSON.stringify(args),
      },
    });
  }
  return calls;
}

/** 把全角竖线、`‖`、分隔空格统一成 `||DSML||` 形式，便于稳定解析。 */
function normalizeDsmlText(value: string): string {
  return value
    .replace(/[｜‖]/gu, '|')
    .replace(/<\s*(\/?)\s*(?:\|\s*)+DSML(?:\s*\|)+/giu, (_, slash: string) =>
      slash ? '</||DSML||' : '<||DSML||',
    );
}

function parseJsonValue(value: string): unknown {
  if (!value) {
    return '';
  }
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}
