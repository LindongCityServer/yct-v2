/**
 * 问一问按群范围的校验。
 *
 * 运行：pnpm assistant:scope:check（也会被 pnpm assistant:check 调用）
 *
 * 验证意图、预检、工具过滤，并用模拟上游核对群聊实际提交给模型的内容。
 * 不读数据库、不发网络请求。
 */
import { POST as chatRoute } from '../../apps/web/app/api/assistant/chat/route';
import { createQqBotSignature } from '../../apps/web/lib/qq-bot-signature';
import {
  classifyAssistantIntent,
  type AssistantIntentResult,
} from '../../apps/web/lib/assistant/intent';
import {
  allowedScopesFor,
  assistantScopeGroups,
  buildAssistantScopePrecheck,
  buildAssistantScopePrompt,
  lindongAssistantScopes,
  normalizeAssistantCapabilities,
  realityAssistantScopes,
  scopeForIntent,
} from '../../apps/web/lib/assistant/scope';
import {
  assistantTools,
  buildAssistantToolPrompt,
  buildOpenAiToolDefinitions,
  runAssistantTool,
} from '../../apps/web/lib/assistant/tools';

let passed = 0;
let failed = 0;

const lindongOff = {
  server: false,
  transit: false,
  operations: false,
  map: false,
  reality: true,
  general: true,
};

function check(name: string, ok: boolean, detail?: string) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function intent(query: string): AssistantIntentResult {
  return classifyAssistantIntent({ query, channel: 'qq-group', hasAccountContext: false });
}

console.log('── 1. capabilities 归一化 ───────────────────────');

{
  check(
    '未传 capabilities 时不做范围控制',
    normalizeAssistantCapabilities(undefined) === undefined,
  );
  check('空对象视为没传', normalizeAssistantCapabilities({}) === undefined);
  check(
    '缺省字段按开启处理',
    (() => {
      const caps = normalizeAssistantCapabilities({ transit: false });
      return Boolean(caps) && caps?.transit === false && caps?.map === true;
    })(),
  );
  check('非布尔值被忽略', normalizeAssistantCapabilities({ transit: 'off' }) === undefined);
  check(
    '旧机器人缺 reality 时跟随 transit：关公交同时关现实',
    normalizeAssistantCapabilities({ transit: false })?.reality === false,
  );
  check(
    '旧机器人缺 reality 时跟随 transit：开公交同时开现实',
    normalizeAssistantCapabilities({ transit: true })?.reality === true,
  );
  check(
    '旧请求只带部分字段时 reality 按 transit 兜底',
    normalizeAssistantCapabilities({ general: false })?.reality === true,
  );
  check(
    '新机器人可以只关现实、保持临东公交',
    (() => {
      const caps = normalizeAssistantCapabilities({ reality: false });
      return caps?.reality === false && caps?.transit === true;
    })(),
  );
  check(
    '新机器人可以只开现实、关临东公交',
    (() => {
      const caps = normalizeAssistantCapabilities({ transit: false, reality: true });
      return caps?.reality === true && caps?.transit === false;
    })(),
  );
  check(
    '分组口径：临东服四个范围、现实只有 reality',
    lindongAssistantScopes.length === 4 &&
      lindongAssistantScopes.every((scope) =>
        assistantScopeGroups.find((group) => group.id === 'lindong')?.scopes.includes(scope),
      ) &&
      realityAssistantScopes.length === 1 &&
      realityAssistantScopes[0] === 'reality',
  );
}

console.log('── 2. 意图 → 范围 ───────────────────────────────');

{
  const cases: Array<[string, string]> = [
    ['170路首班几点', 'transit'],
    ['临东地铁 1 号线首班几点', 'transit'],
    ['临东火车站有哪些线路', 'transit'],
    ['最近有什么公告', 'operations'],
    ['临东站附近有什么商场', 'map'],
    ['临东站的历史', 'server'],
    ['服务器在线吗', 'server'],
    ['怎么绑定临东通', 'basics'],
    ['你好', 'basics'],
    ['帮我写一首诗', 'general'],
    ['北京天气怎么样', 'reality'],
    ['G123 次列车明天几点到', 'reality'],
    ['上海地铁 10 号线经过哪些站', 'reality'],
    ['OpenMap 城市线网图', 'reality'],
  ];
  for (const [query, expected] of cases) {
    const result = intent(query);
    const scope = scopeForIntent(result);
    check(
      `${query} → ${expected}`,
      scope === expected,
      `${result.intent}/${result.reasonCode}/${scope ?? 'none'}`,
    );
  }
  const route = intent('从临东站到市政府怎么走');
  check('公开起终点的路线 → transit', scopeForIntent(route) === 'transit', route.reasonCode);
}

console.log('── 3. 预检拦截 ─────────────────────────────────');

{
  const caps = normalizeAssistantCapabilities({
    server: false,
    transit: false,
    operations: false,
    map: false,
    reality: false,
    general: false,
  });
  const cases: Array<[string, string]> = [
    ['170路首班几点', 'group_scope.transit_disabled'],
    ['最近有什么公告', 'group_scope.operations_disabled'],
    ['临东站附近有什么商场', 'group_scope.map_disabled'],
    ['临东站的历史', 'group_scope.server_disabled'],
    ['帮我写一首诗', 'group_scope.general_disabled'],
    ['北京天气怎么样', 'group_scope.reality_disabled'],
    ['G123 次列车明天几点到', 'group_scope.reality_disabled'],
  ];
  for (const [query, expected] of cases) {
    const precheck = buildAssistantScopePrecheck({ result: intent(query), capabilities: caps });
    check(`${query} 被拦截`, precheck?.reasonCode === expected, precheck?.reasonCode ?? 'null');
  }

  const greeting = buildAssistantScopePrecheck({ result: intent('你好'), capabilities: caps });
  check('基础范围永远放行', greeting === null);

  const followUp = buildAssistantScopePrecheck({
    result: intent('帮我写一首诗'),
    capabilities: caps,
    hasHistory: true,
  });
  check('有历史时通用问答不拦', followUp === null);

  const web = buildAssistantScopePrecheck({ result: intent('170路首班几点') });
  check('网页 /ask 不传能力位时不拦', web === null);

  const partial = normalizeAssistantCapabilities({ transit: true, general: false });
  const transit = buildAssistantScopePrecheck({
    result: intent('170路首班几点'),
    capabilities: partial,
  });
  check('只关通用问答时公交仍放行', transit === null);

  const blocked = buildAssistantScopePrecheck({
    result: intent('170路首班几点'),
    capabilities: caps,
  });
  check('拦截文案带模块名', blocked?.text.includes('公交与线路') === true, blocked?.text);

  const realityBlocked = buildAssistantScopePrecheck({
    result: intent('G123 次列车明天几点到'),
    capabilities: caps,
  });
  check(
    '关闭现实时拦截文案带「现实查询」',
    realityBlocked?.text.includes('现实查询') === true,
    realityBlocked?.text,
  );

  const realityOff = normalizeAssistantCapabilities({ reality: false });
  check(
    '只关现实时临东公交仍放行',
    buildAssistantScopePrecheck({ result: intent('170路首班几点'), capabilities: realityOff }) ===
      null,
  );
  check(
    '只关现实时天气被拦截',
    buildAssistantScopePrecheck({ result: intent('北京天气怎么样'), capabilities: realityOff })
      ?.reasonCode === 'group_scope.reality_disabled',
  );
}

console.log('── 4. 工具过滤 ─────────────────────────────────');

{
  const all = buildOpenAiToolDefinitions(
    [],
    allowedScopesFor(
      normalizeAssistantCapabilities({
        server: true,
        transit: true,
        operations: true,
        map: true,
        reality: true,
        general: true,
      })!,
    ),
  );
  check(
    '全部开启时工具不裁剪',
    all.length === assistantTools.length,
    `${all.length}/${assistantTools.length}`,
  );

  const noTransit = allowedScopesFor(normalizeAssistantCapabilities({ transit: false })!);
  const filtered = buildOpenAiToolDefinitions([], noTransit);
  const names = filtered.map((definition) => definition.function.name);
  check('关闭公交后不暴露 search_transit', !names.includes('search_transit'));
  check('关闭公交后不暴露 line_timetable', !names.includes('line_timetable'));
  check('基础工具仍然保留', names.includes('list_material_templates'));
  check('地图工具不受影响', names.includes('search_places'));

  const realityOff = allowedScopesFor(normalizeAssistantCapabilities({ reality: false })!);
  const realityFilteredNames = buildOpenAiToolDefinitions([], realityOff).map(
    (definition) => definition.function.name,
  );
  check(
    '关闭现实后不暴露 railway_* 工具',
    [
      'railway_station',
      'railway_train',
      'railway_bigscreen',
      'railway_emu',
      'railway_prefix',
    ].every((name) => !realityFilteredNames.includes(name)),
    realityFilteredNames.join('、'),
  );
  check('关闭现实后不暴露 weather_current', !realityFilteredNames.includes('weather_current'));
  check('关闭现实后临东公交仍暴露 search_transit', realityFilteredNames.includes('search_transit'));

  const newBotNames = buildOpenAiToolDefinitions(
    [],
    allowedScopesFor(normalizeAssistantCapabilities({ transit: false, reality: true })!),
  ).map((definition) => definition.function.name);
  check(
    '新机器人关临东公交但开现实时，铁路与天气工具保留',
    newBotNames.includes('railway_train') &&
      newBotNames.includes('weather_current') &&
      !newBotNames.includes('search_transit'),
    newBotNames.join('、'),
  );

  const oldBotNames = buildOpenAiToolDefinitions(
    [],
    allowedScopesFor(normalizeAssistantCapabilities({ transit: false })!),
  ).map((definition) => definition.function.name);
  check(
    '旧机器人关公交时铁路工具一并关闭（兼容旧版语义）',
    !oldBotNames.includes('railway_station') &&
      !oldBotNames.includes('weather_current') &&
      !oldBotNames.includes('search_transit'),
    oldBotNames.join('、'),
  );

  const outcome = await runAssistantTool(
    'search_transit',
    { query: '170路' },
    {
      locale: 'zh-CN',
      allowedScopes: ['basics', 'map'],
    },
  );
  check('越界工具调用被拒绝', outcome.isError === true);
  check('拒绝原因可读', outcome.result.summary.includes('未开启'), outcome.result.summary);
}

console.log('── 5. 提示词与允许范围 ─────────────────────────');

{
  const caps = normalizeAssistantCapabilities({ transit: false, operations: false });
  const prompt = buildAssistantScopePrompt(caps);
  check(
    '提示词列出关闭范围',
    prompt.includes('公交与线路') && prompt.includes('公告与运营') && prompt.includes('现实查询'),
    prompt,
  );
  check('提示词要求不代答', prompt.includes('不要用常识'), prompt);
  check(
    '全部开启时不追加提示',
    buildAssistantScopePrompt(
      normalizeAssistantCapabilities({
        server: true,
        transit: true,
        operations: true,
        map: true,
        reality: true,
        general: true,
      }),
    ) === '',
  );
  check('basics 始终在允许范围里', allowedScopesFor(caps!).includes('basics'));
  check(
    'reality 在允许范围里（开启时）',
    allowedScopesFor(normalizeAssistantCapabilities({ reality: true })!).includes('reality'),
  );

  const realityOnlyOff = buildAssistantScopePrompt(
    normalizeAssistantCapabilities({ reality: false }),
  );
  check('只关现实时提示词点名现实查询', realityOnlyOff.includes('现实查询'), realityOnlyOff);
  check(
    '只关现实时不会误报临东服整组关闭',
    !realityOnlyOff.includes('临东服」整组'),
    realityOnlyOff,
  );

  const lindongOffPrompt = buildAssistantScopePrompt(lindongOff);
  check(
    '临东服整组关闭时提示词点明分组',
    lindongOffPrompt.includes('「临东服」整组范围') && !lindongOffPrompt.includes('「现实」整组'),
    lindongOffPrompt,
  );
}

console.log('── 6. 临东服关闭：实际工具、群聊请求与兜底 ────────────────');

{
  const allowedScopes = allowedScopesFor(lindongOff);
  const visible = buildOpenAiToolDefinitions([], allowedScopes).map((tool) => tool.function.name);
  const toolPrompt = buildAssistantToolPrompt(true, allowedScopes);
  check(
    '仅保留现实查询工具',
    visible.includes('metro_line') &&
      visible.includes('weather_current') &&
      visible.includes('railway_train') &&
      assistantTools.every((tool) => visible.includes(tool.name) === (tool.scope === 'reality')),
  );
  check(
    '工具提示与实际声明一致',
    assistantTools.every(
      (tool) => toolPrompt.includes(`- ${tool.name}：`) === visible.includes(tool.name),
    ),
  );
  const context = { locale: 'zh-CN' as const, allowedScopes, authenticated: true };
  for (const name of [
    'search_site_content',
    'list_material_templates',
    'search_release_notes',
    'search_wiki',
  ]) {
    const outcome = await runAssistantTool(name, { query: '入口' }, context);
    check(
      `${name} 不能通过直接调用读取站内资料`,
      outcome.isError && outcome.result.summary.includes('未开启'),
    );
  }
  const unknown = await runAssistantTool('unknown', {}, context);
  check(
    '未知工具只提示已开启工具',
    unknown.result.summary.includes('metro_line') &&
      !unknown.result.summary.includes('search_site_content'),
  );
  check(
    '现实也关闭时不提交任何工具',
    buildOpenAiToolDefinitions([], ['basics', 'general']).length === 0,
  );
  check(
    '仍有临东服模块开启时保留站内工具',
    buildOpenAiToolDefinitions([], ['basics', 'server']).some(
      (tool) => tool.function.name === 'search_site_content',
    ),
  );

  const oldFetch = globalThis.fetch;
  const oldSecret = process.env.YCT_QQ_MATERIAL_SECRET;
  const secret = 'scope-check-only';
  const requests: string[] = [];
  let reply = '这是模拟回答。';
  process.env.YCT_QQ_MATERIAL_SECRET = secret;
  globalThis.fetch = async (_input, init) => {
    requests.push(String(init?.body));
    const chunk = JSON.stringify({ choices: [{ delta: { content: reply } }] });
    return new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };
  async function ask(content: string, capabilities = lindongOff) {
    requests.length = 0;
    const body = JSON.stringify({
      channel: 'qq-group',
      capabilities,
      locale: 'zh-CN',
      providerId: 'deepseek',
      model: 'deepseek-v4-flash',
      messages: [{ role: 'user', content }],
      page: { pathname: '/map', title: '临东地图' },
      previousReferences: [{ source: 'Wiki', title: '旧引用' }],
    });
    const response = await chatRoute(
      new Request('http://localhost/api/assistant/chat', {
        method: 'POST',
        body,
        headers: {
          'Content-Type': 'application/json',
          'x-yct-provider-key': 'sk-scope-check',
          'x-yct-bot-signature': createQqBotSignature({ secret, body }),
        },
      }) as Parameters<typeof chatRoute>[0],
    );
    const text = await response.text();
    check(
      `${content} 返回正常 SSE`,
      response.ok && text.includes('event: done') && !text.includes('event: error'),
    );
    return text;
  }
  try {
    const siteDetails =
      /站内资料|服务入口|临东地图|旧引用|彩蛋资料|地图与地点|在雨城通里搜|Wiki|search_site_content|search_transit|search_places|line_timetable|班次槽位/iu;
    for (const query of [
      '你是谁',
      '你能做什么',
      '你有哪些功能',
      '帮我写一首诗',
      '问一问怎么用',
      '上海地铁1号线末班几点',
    ]) {
      const text = await ask(query);
      check(
        `${query} 不带站内提示、引用、槽位或查询结果`,
        requests.length === 1 &&
          !siteDetails.test(requests[0]!) &&
          requests[0]!.includes('当前时间') &&
          text.includes('"references":[]') &&
          !siteDetails.test(text),
      );
    }
    check('现实地铁首末班仍能使用现实工具', requests[0]?.includes('metro_line') === true);
    for (const query of ['我在哪', '附近有什么', '从我这里到临东站怎么走', '我是谁', '我的订单']) {
      const text = await ask(query);
      check(
        `${query} 不触发绑定、不推荐服内数据`,
        requests.length === 0 &&
          /未开启|暂未接入/u.test(text) &&
          !/bind_qq|临东站|公开的线路|\/map/u.test(text),
      );
    }
    await ask('帮我写一首诗', { ...lindongOff, reality: false });
    check(
      '仅有通用问答时不宣称可以查询现实数据',
      requests.length === 1 && !/"tools"|metro_line|weather_current/u.test(requests[0]!),
    );
    reply = '';
    const fallback = await ask('请解释光合作用');
    check(
      '空回答重试后不推荐站内搜索',
      requests.length === 2 &&
        fallback.includes('没有生成完整回答') &&
        !/雨城通|地点|线路/u.test(fallback),
    );
  } finally {
    globalThis.fetch = oldFetch;
    if (oldSecret === undefined) delete process.env.YCT_QQ_MATERIAL_SECRET;
    else process.env.YCT_QQ_MATERIAL_SECRET = oldSecret;
  }
}

console.log('');
console.log(`通过 ${passed}，失败 ${failed}`);
if (failed > 0) {
  process.exitCode = 1;
}
