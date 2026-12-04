/**
 * 流式工具调用标记过滤的回归检查。
 *
 * 这里的样例直接来自线上截图：模型会把 DSML 工具调用语法当成正文吐出来，
 * 而且会使用全角竖线 `｜`、带空格的变体，并按任意小块流式到达。
 * 过滤器必须在任何分块组合下都不把标记漏给用户；每轮末的整段清洗再兜一次底。
 */
import assert from 'node:assert/strict';
import {
  createAssistantTextFilter,
  sanitizeAssistantText,
} from '../../apps/web/lib/assistant/tool-syntax-filter';
import { parseDsmlToolCalls } from '../../apps/web/lib/assistant/dsml-tool-calls';

const leaked = [
  '<||DSML||calls>',
  '<||DSML||invoke name="plan_route">',
  '',
  '</||DSML||invoke>',
  '</||DSML||calls>',
].join('\n');

const fullwidthLeaked = [
  '<｜｜DSML｜｜ calls>',
  '<｜｜DSML｜｜ invoke name="query_places">',
  '',
  '</｜｜DSML｜｜ invoke>',
  '</｜｜DSML｜｜ calls>',
].join('\n');

function feedByChunks(text: string, chunkSize: number) {
  const filter = createAssistantTextFilter();
  let visible = '';
  for (let index = 0; index < text.length; index += chunkSize) {
    visible += filter.push(text.slice(index, index + chunkSize));
  }
  visible += filter.flush();
  return { visible, sawToolSyntax: filter.sawToolSyntax };
}

for (const chunkSize of [1, 2, 3, 5, 8, 17, 64]) {
  for (const [label, text] of [
    ['ASCII', leaked],
    ['全角竖线', fullwidthLeaked],
  ] as const) {
    const ascii = feedByChunks(text, chunkSize);
    assert.equal(
      ascii.visible.includes('DSML'),
      false,
      `${label} 在 ${chunkSize} 字节分块时不应泄漏 DSML：${JSON.stringify(ascii.visible)}`,
    );
    assert.equal(ascii.sawToolSyntax, true, `${label} 在 ${chunkSize} 字节分块时应识别到工具语法`);
  }
}

// 正常回答不受影响，包括带 `<`、`|` 的普通文本和正常换行。
const normal =
  '青年大街站有 1 号线和 2 号线换乘，首班 05:30。\n票价 2 元，a < b 的示例也照常保留。';
const normalResult = feedByChunks(normal, 1);
assert.equal(normalResult.visible, normal);
assert.equal(normalResult.sawToolSyntax, false);

// 标签前缀被拆开时也不能把 `<`、`<｜` 先放出去。
const prefixResult = feedByChunks('答案：\n<｜｜DSML｜｜ calls>', 1);
assert.equal(prefixResult.visible.includes('<'), false);
assert.equal(prefixResult.visible.includes('答案：'), true);

// 每轮末的整段清洗必须能处理流式过滤漏掉的残片。
assert.equal(
  sanitizeAssistantText(`正常结论。\n${fullwidthLeaked}\n\n补充一句。`),
  '正常结论。\n\n补充一句。',
);
assert.equal(sanitizeAssistantText(fullwidthLeaked), '');
assert.equal(sanitizeAssistantText('15 路经过中华路。'), '15 路经过中华路。');

// 模型把 DSML 当正文吐出时，解析器要能还原成可执行的工具调用。
const dsmlSample = [
  '<｜｜DSML｜｜ calls>',
  '<｜｜DSML｜｜ invoke name="query_travel_schedules">',
  '<｜｜DSML｜｜ parameter name="destination" string="true">临东港</｜｜DSML｜｜ parameter>',
  '<｜｜DSML｜｜ parameter name="serviceDate" string="true">2026-12-05</｜｜DSML｜｜ parameter>',
  '<｜｜DSML｜｜ parameter name="limit" string="false">20</｜｜DSML｜｜ parameter>',
  '</｜｜DSML｜｜ invoke>',
  '</｜｜DSML｜｜ calls>',
].join('\n');
const parsed = parseDsmlToolCalls(dsmlSample);
assert.equal(parsed.length, 1);
assert.equal(parsed[0]?.function.name, 'query_travel_schedules');
assert.deepEqual(JSON.parse(parsed[0]!.function.arguments), {
  destination: '临东港',
  serviceDate: '2026-12-05',
  limit: 20,
});

// 带空格、ASCII 竖线的变体也要能解析；普通正文返回空数组。
const spacedDsml =
  '看这里 <| | DSML | | invoke name="line_timetable"><| | DSML | | parameter name="line" string="true">3路</| | DSML | | parameter></| | DSML | | invoke>';
assert.deepEqual(
  parseDsmlToolCalls(spacedDsml).map((call) => ({
    name: call.function.name,
    args: JSON.parse(call.function.arguments),
  })),
  [{ name: 'line_timetable', args: { line: '3路' } }],
);
assert.deepEqual(parseDsmlToolCalls('普通回答，没有工具标记。'), []);

console.log('工具调用标记过滤检查通过。');
