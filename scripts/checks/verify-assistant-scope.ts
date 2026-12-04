/**
 * 问一问按群范围的校验。
 *
 * 运行：pnpm assistant:scope:check（也会被 pnpm assistant:check 调用）
 *
 * 只测纯函数：意图 → 范围映射、预检拦截、工具过滤。
 * 不读数据库、不发网络请求。
 */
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
  buildOpenAiToolDefinitions,
  runAssistantTool,
} from '../../apps/web/lib/assistant/tools';

let passed = 0;
let failed = 0;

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

  const lindongOffPrompt = buildAssistantScopePrompt(
    normalizeAssistantCapabilities({
      server: false,
      transit: false,
      operations: false,
      map: false,
      reality: true,
      general: true,
    }),
  );
  check(
    '临东服整组关闭时提示词点明分组',
    lindongOffPrompt.includes('「临东服」整组范围') && !lindongOffPrompt.includes('「现实」整组'),
    lindongOffPrompt,
  );
}

console.log('');
console.log(`通过 ${passed}，失败 ${failed}`);
if (failed > 0) {
  process.exitCode = 1;
}
