/**
 * 问一问第 0 轮意图分类校验。
 *
 * 运行：pnpm assistant:intent:check（也会被 pnpm assistant:check 调用）
 *
 * 这里只测纯函数，不读数据库、不发网络请求；需要真实数据的检索场景在
 * verify-assistant-scenarios.ts 里覆盖。
 */
import {
  buildAssistantIntentPrecheck,
  classifyAssistantIntent,
  isNearbyIntent,
  resolveAssistantNearbyAnchor,
  shouldEnableTools,
  shouldInjectCurrentLocation,
  shouldInjectPageContext,
  shouldInjectViewerProfile,
  shouldRunAssistantRetrieval,
  type AssistantIntentInput,
  type AssistantIntentResult,
} from '../../apps/web/lib/assistant/intent';
import { scopeForIntent } from '../../apps/web/lib/assistant/scope';
import { assistantTools, buildOpenAiToolDefinitions } from '../../apps/web/lib/assistant/tools';
import type { AssistantPageContext } from '../../apps/web/lib/assistant/chat';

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

function intent(
  query: string,
  overrides: Partial<AssistantIntentInput> = {},
): AssistantIntentResult {
  return classifyAssistantIntent({
    query,
    channel: 'qq-c2c',
    hasAccountContext: true,
    ...overrides,
  });
}

function precheck(
  result: AssistantIntentResult,
  overrides: Partial<Parameters<typeof buildAssistantIntentPrecheck>[0]> = {},
) {
  return buildAssistantIntentPrecheck({
    result,
    channel: 'qq-c2c',
    hasAccountContext: true,
    hasVerifiedAccount: true,
    hasLocation: true,
    ...overrides,
  });
}

console.log('── 1. 任务要求的 10 个场景 ─────────────────────────');

{
  const result = intent('离我最近的公交站有哪些');
  check(
    '“离我最近”= nearby，需要账号位置',
    result.intent === 'nearby' &&
      result.needsAccount &&
      result.needsLocation &&
      result.privateOnly &&
      result.confidence === 'high',
    JSON.stringify(result),
  );
  check(
    '私聊里允许注入当前位置',
    shouldInjectCurrentLocation(result) &&
      shouldRunAssistantRetrieval(result) &&
      shouldInjectViewerProfile(result) &&
      shouldEnableTools(result),
  );
  check('群聊里也允许注入当前位置（由检索层做模糊化）', shouldInjectCurrentLocation(result));
}

{
  const result = intent('我现在在哪里');
  check(
    '“我现在在哪里”= self_location',
    result.intent === 'self_location' && result.needsLocation && result.needsAccount,
    JSON.stringify(result),
  );
}

{
  const result = intent('我是谁');
  check(
    '“我是谁”= identity，需要身份资料',
    result.intent === 'identity' && result.needsProfile && result.needsAccount,
    JSON.stringify(result),
  );
}

{
  const result = intent('我的票');
  check(
    '“我的票”= account_data，且没有可用工具',
    result.intent === 'account_data' &&
      result.accountDataKind === 'tickets' &&
      result.toolHints.length === 0,
    JSON.stringify(result),
  );
}

{
  const result = intent('临东站有哪些线路');
  check(
    '“临东站有哪些线路”= public_info，不需要位置',
    result.intent === 'public_info' &&
      !result.needsLocation &&
      !result.needsAccount &&
      !shouldInjectCurrentLocation(result),
    JSON.stringify(result),
  );
}

{
  const result = intent('从我这去临东站');
  check(
    '“从我这去临东站”= route，需要账号位置',
    result.intent === 'route' &&
      result.needsLocation &&
      result.needsAccount &&
      result.privateOnly &&
      result.toolHints.includes('plan_route'),
    JSON.stringify(result),
  );
}

{
  const result = intent('从我最后的位置怎么去飞达广场');
  check(
    '“从我最后的位置怎么去”也按本人位置路线处理',
    result.intent === 'route' &&
      result.needsLocation &&
      result.needsAccount &&
      result.reasonCode === 'route.self_origin',
    JSON.stringify(result),
  );
}

{
  const result = intent('离我最近的公交站有哪些', {
    channel: 'qq-group',
    hasAccountContext: false,
  });
  const reply = precheck(result, {
    channel: 'qq-group',
    hasAccountContext: false,
    hasVerifiedAccount: false,
    hasLocation: false,
  });
  check(
    '群聊 nearby 未识别账号时给出一键绑定动作',
    result.privateOnly &&
      shouldInjectCurrentLocation(result) &&
      reply?.action?.type === 'bind_qq' &&
      reply?.action?.scope === 'group' &&
      Boolean(reply?.text.includes('确认码')) &&
      !reply?.text.includes('坐标'),
    reply?.text,
  );
}

{
  const result = intent('你好');
  const reply = precheck(result);
  check(
    '“你好”= smalltalk，不检索、不注入位置/身份、不开工具',
    result.intent === 'smalltalk' &&
      !shouldRunAssistantRetrieval(result) &&
      !shouldInjectCurrentLocation(result) &&
      !shouldInjectViewerProfile(result) &&
      !shouldInjectPageContext(result) &&
      !shouldEnableTools(result) &&
      reply === undefined,
    JSON.stringify(result),
  );
}

{
  const result = intent('我的世界是什么');
  check(
    '“我的世界是什么”不误判成账号数据或身份',
    result.intent !== 'account_data' &&
      result.intent !== 'identity' &&
      result.accountDataKind === undefined &&
      result.toolHints.length === 0,
    JSON.stringify(result),
  );
}

{
  const result = intent('我是谁', {
    hasAccountContext: false,
  });
  const reply = precheck(result, {
    hasAccountContext: false,
    hasVerifiedAccount: false,
    hasLocation: false,
  });
  check(
    '无账号 + “我是谁”提示绑定/登录，不伪造身份',
    result.intent === 'identity' &&
      result.needsAccount &&
      Boolean(reply?.text.includes('绑定') || reply?.text.includes('登录')) &&
      Boolean(reply?.text.includes('验证')),
    reply?.text,
  );
}

console.log('── 2. 关键区分 ───────────────────────────────────');

{
  const whereIsStation = intent('临东站在哪');
  check(
    '“临东站在哪”是 public_info，不是 self_location',
    whereIsStation.intent === 'public_info' &&
      whereIsStation.intent !== 'self_location' &&
      !whereIsStation.needsLocation,
    JSON.stringify(whereIsStation),
  );

  const nearestToStation = intent('离临东站最近');
  check(
    '“离临东站最近”是 public_info，不需要账号位置',
    nearestToStation.intent === 'public_info' &&
      nearestToStation.reasonCode === 'public_info.place_nearby' &&
      !nearestToStation.needsAccount &&
      !nearestToStation.needsLocation &&
      !nearestToStation.privateOnly,
    JSON.stringify(nearestToStation),
  );

  const routeWithPlaces = intent('从临东站到市政府');
  check(
    '“从临东站到市政府”是 route，但不需要账号',
    routeWithPlaces.intent === 'route' &&
      !routeWithPlaces.needsAccount &&
      !routeWithPlaces.needsLocation &&
      !routeWithPlaces.privateOnly,
    JSON.stringify(routeWithPlaces),
  );

  const pageNearby = intent('这里附近有什么', {
    highlights: [{ kind: 'marker', title: '临东站' }],
  });
  check(
    '页面正在查看地点时，“这里附近”用页面锚点，不用账号位置',
    pageNearby.intent === 'public_info' &&
      pageNearby.reasonCode === 'public_info.page_anchor' &&
      !pageNearby.needsAccount &&
      !pageNearby.needsLocation,
    JSON.stringify(pageNearby),
  );

  const explicitVisitNearby = intent('去临东站坐车，想先吃早饭');
  check(
    '“去临东站坐车，想先吃早饭”按公开地点周边处理，不要求登录',
    explicitVisitNearby.intent === 'public_info' &&
      explicitVisitNearby.reasonCode === 'public_info.place_nearby' &&
      !explicitVisitNearby.needsAccount &&
      !explicitVisitNearby.needsLocation &&
      !precheck(explicitVisitNearby),
    JSON.stringify(explicitVisitNearby),
  );

  const multiTurnNearby = intent('附近有停车场吗', {
    previousReferences: [{ source: '地点', title: '市府广场' }],
  });
  check(
    '多轮追问复用用户原话锚点，不触发账号预检',
    multiTurnNearby.intent === 'public_info' &&
      multiTurnNearby.reasonCode === 'public_info.place_nearby' &&
      !multiTurnNearby.needsAccount &&
      precheck(multiTurnNearby) === undefined,
    JSON.stringify(multiTurnNearby),
  );

  const historyNearby = intent('附近有停车场吗', {
    previousReferences: [{ source: '地图', title: '在地图上选择起点' }],
    previousUserQueries: ['市府广场附近有停车场吗'],
  });
  check(
    '预检卡片不能当锚点，改用用户上一轮原话锚点',
    historyNearby.reasonCode === 'public_info.place_nearby',
    JSON.stringify(historyNearby),
  );

  const bareHistoryNearby = intent('附近有停车场吗', {
    previousUserQueries: ['市府广场'],
  });
  check(
    '上一轮裸地名原话也能作为本轮锚点',
    bareHistoryNearby.reasonCode === 'public_info.place_nearby' &&
      precheck(bareHistoryNearby) === undefined,
    JSON.stringify(bareHistoryNearby),
  );

  const bareQuestionNearby = intent('附近有停车场吗', {
    previousUserQueries: ['市府广场在哪'],
  });
  check(
    '上一轮“市府广场在哪”去掉疑问后缀后仍可作为锚点',
    bareQuestionNearby.reasonCode === 'public_info.place_nearby',
    JSON.stringify(bareQuestionNearby),
  );

  const precheckCardOnly = intent('附近有停车场吗', {
    previousReferences: [{ source: '地图', title: '在地图上选择起点' }],
  });
  check(
    '上一轮只有预检地图卡片时不能当锚点',
    precheckCardOnly.reasonCode === 'nearby.anchor_required',
    JSON.stringify(precheckCardOnly),
  );

  const ticketAtStation = intent('在临东站买票');
  check(
    '“在临东站买票”优先票务，不误判为地点周边',
    ticketAtStation.reasonCode === 'public_info.ticket_purchase',
    JSON.stringify(ticketAtStation),
  );

  const unanchoredNearby = intent('附近有停车场吗');
  const unanchoredPrecheck = precheck(unanchoredNearby, {
    channel: 'qq-c2c',
    hasLocation: false,
  });
  check(
    '没有锚点且没有位置时先问以哪里为中心，不再要求登录',
    unanchoredNearby.intent === 'nearby' &&
      unanchoredNearby.reasonCode === 'nearby.anchor_required' &&
      !unanchoredNearby.needsAccount &&
      !unanchoredNearby.needsLocation &&
      unanchoredPrecheck?.reasonCode === 'precheck.nearby_anchor_required' &&
      Boolean(unanchoredPrecheck?.text.includes('哪个地点')) &&
      !unanchoredPrecheck.text.includes('地图') &&
      !unanchoredPrecheck.text.includes('打开'),
    unanchoredPrecheck?.text,
  );

  const locatedNearby = intent('附近有停车场吗', { hasLocation: true });
  check(
    '已经有本人位置时不再追问中心地点',
    locatedNearby.reasonCode === 'nearby.self_anchor' &&
      locatedNearby.needsLocation &&
      !locatedNearby.needsAccount &&
      precheck(locatedNearby, { hasLocation: true }) === undefined,
    JSON.stringify(locatedNearby),
  );

  const webSelfNearby = intent('我附近有什么', { hasAccountContext: false });
  const webSelfPrecheck = precheck(webSelfNearby, {
    channel: undefined,
    hasAccountContext: false,
    hasVerifiedAccount: false,
    hasLocation: false,
  });
  check(
    '网页会话已建立但未验证服务器账号时不提示“请先登录”',
    webSelfPrecheck?.reasonCode === 'precheck.location_missing' &&
      !webSelfPrecheck.text.includes('登录') &&
      Boolean(webSelfPrecheck.text.includes('位置')),
    webSelfPrecheck?.text,
  );
}

console.log('── 2b. 现实查询（铁路 / 天气 / 真实城市地铁）─────');

{
  const realityCases: Array<[string, string[]]> = [
    ['G123 次列车明天几点到', ['railway_train', 'railway_station']],
    ['从北京南到上海虹桥的高铁车次', ['railway_train', 'railway_station']],
    ['北京天气怎么样', ['weather_current']],
    ['上海地铁 10 号线经过哪些站', ['search_transit']],
    ['OpenMap 沈阳地铁线网图', []],
    ['北京南站的车站大屏', ['railway_bigscreen']],
  ];
  for (const [query, expectedHints] of realityCases) {
    const result = intent(query);
    check(
      `“${query}” = public_info.reality`,
      result.intent === 'public_info' &&
        result.reasonCode === 'public_info.reality' &&
        !result.needsAccount &&
        !result.needsLocation &&
        !result.privateOnly,
      JSON.stringify(result),
    );
    check(
      `“${query}” 带出对应现实工具提示`,
      expectedHints.every((name) => result.toolHints.includes(name)),
      result.toolHints.join('、'),
    );
  }

  // 临东（虚构世界）的公交、地图与 Wiki 不能被现实查询抢走。
  const lindongCases: Array<[string, string, string]> = [
    ['临东地铁 1 号线首班几点', 'public_info', '临东地铁仍按公交与线路'],
    ['临东火车站有哪些线路', 'public_info', '「临东火车站」不是中国铁路'],
    ['从临东站到市政府怎么走', 'route', '临东路线规划不受影响'],
    ['临东火车站的历史', 'public_info', '「临东火车站」的历史仍按公交与线路'],
  ];
  for (const [query, expectedIntent, label] of lindongCases) {
    const result = intent(query);
    check(
      label,
      result.intent === expectedIntent,
      `${query} → ${result.intent}/${result.reasonCode}`,
    );
  }
}

console.log('── 3. 账号数据预检 ───────────────────────────────');

{
  const result = intent('我的乘车码');
  const reply = precheck(result);
  check(
    '“我的乘车码”= ride_code，且明确回答暂未接入',
    result.accountDataKind === 'ride_code' &&
      result.toolHints.length === 0 &&
      Boolean(reply?.text.includes('暂未接入')) &&
      Boolean(reply?.text.includes('乘车码')),
    reply?.text,
  );
}

{
  const result = intent('我的订单', {
    channel: 'qq-group',
    hasAccountContext: false,
  });
  const reply = precheck(result, {
    channel: 'qq-group',
    hasAccountContext: false,
    hasVerifiedAccount: false,
    hasLocation: false,
  });
  check(
    '群聊账号数据只提示私聊，不读取账号',
    result.accountDataKind === 'orders' &&
      result.privateOnly &&
      Boolean(reply?.text.includes('私聊')) &&
      !reply?.text.includes('订单号'),
    reply?.text,
  );
}

console.log('── 4. 其他路由分支 ───────────────────────────────');

{
  const result = intent('服务器在线吗');
  check(
    '服务器状态命中专用工具，不检索位置',
    result.intent === 'server_status' &&
      result.toolHints.includes('get_server_status') &&
      !result.needsLocation &&
      !shouldRunAssistantRetrieval(result) &&
      !shouldInjectViewerProfile(result),
    JSON.stringify(result),
  );
}

{
  const result = intent('谁在线');
  check(
    '在线玩家问法命中服务器状态工具',
    result.intent === 'server_status' &&
      result.toolHints.includes('get_server_status') &&
      !result.needsAccount,
    JSON.stringify(result),
  );
}

{
  const result = intent('怎么绑定临东通');
  check(
    '绑定指引 = site_help',
    result.intent === 'site_help' &&
      result.toolHints.includes('search_site_content') &&
      !result.needsAccount,
    JSON.stringify(result),
  );
}

{
  const result = intent('页面打不开');
  check('打不开/报错 = feedback', result.intent === 'feedback', JSON.stringify(result));
}

{
  const result = intent('我是谁', {
    hasAccountContext: true,
  });
  const reply = precheck(result, {
    hasAccountContext: true,
    hasVerifiedAccount: false,
    hasLocation: false,
  });
  check(
    '已绑定但未验证服务器账号时提示验证',
    Boolean(reply?.text.includes('验证')) && reply?.reasonCode === 'precheck.account_unverified',
    reply?.text,
  );
}

{
  const result = intent('我在哪', {
    hasAccountContext: true,
  });
  const reply = precheck(result, {
    hasAccountContext: true,
    hasVerifiedAccount: true,
    hasLocation: false,
  });
  check(
    '有账号但没有位置记录时给出地图手动定位入口',
    result.intent === 'self_location' &&
      reply?.reasonCode === 'precheck.location_missing' &&
      reply.references.some((reference) => reference.href === '/map') &&
      Boolean(reply.text.includes('没有查到你的最后记录位置')),
    reply?.text,
  );
}

{
  const result = intent('   ');
  check(
    '空问题 = unknown / low',
    result.intent === 'unknown' && result.confidence === 'low',
    JSON.stringify(result),
  );
}

console.log('── 5. toolHints 与注册工具一致 ───────────────────');

{
  const results = [
    intent('离我最近的公交站有哪些'),
    intent('离临东站最近'),
    intent('临东站有哪些线路'),
    intent('服务器在线吗'),
    intent('怎么绑定临东通'),
    intent('从临东站到市政府怎么走'),
    intent('G123 次列车明天几点到'),
    intent('北京天气怎么样'),
  ];
  const knownTools = new Set(assistantTools.map((tool) => tool.name));
  const hints = results.flatMap((result) => result.toolHints);
  check(
    'toolHints 都是已注册工具',
    hints.every((name) => knownTools.has(name)),
    hints.filter((name) => !knownTools.has(name)).join('、'),
  );

  const definitions = buildOpenAiToolDefinitions(['get_server_status']);
  check(
    '意图提示的工具排在 function calling 清单前面',
    definitions[0]?.function.name === 'get_server_status',
    definitions[0]?.function.name,
  );
  check(
    '排序不裁剪工具能力',
    definitions.length === assistantTools.length,
    `${definitions.length}/${assistantTools.length}`,
  );
}

console.log('── 6. 导航页问句（page.navigation）────────────────');

const baseNavigation = {
  phase: 'running' as const,
  simulated: false,
  mode: 'walk' as const,
  title: '步行 · 从当前位置到市政府',
  summary: '全程约 1.2 公里 · 约 18 分钟',
  roadLabels: ['中山路', '人民路'],
  currentRoadLabel: '中山路',
  origin: { label: '当前位置', coordinate: [10, 20] as [number, number] },
  destination: { label: '市政府', coordinate: [300, 400] as [number, number] },
  progress: {
    distance: 300,
    totalDistance: 1200,
    remainingDistance: 900,
    remainingMinutes: 14,
    legIndex: 0,
    legCount: 1,
    stepIndex: 2,
    stepCount: 8,
  },
  nextAction: {
    label: '左转进入人民路',
    roadLabel: '人民路',
    distance: 30,
    followingLabel: '直行进入市政府',
    followingDistance: 80,
  },
  voiceMode: 'standard' as const,
  position: {
    x: 120,
    z: 160,
    observedAt: '2026-12-15T23:50:00.000Z',
    ageSeconds: 4,
    presence: 'online' as const,
    stale: false,
    source: 'live' as const,
  },
};

const liveNavigationPage: AssistantPageContext = {
  pathname: '/map/navigate',
  title: '路线导航',
  search: '?tm=walk',
  highlights: [{ kind: 'route', title: '步行 从A到B', detail: '当前第 3/8 步' }],
  navigation: baseNavigation,
};
const simulatedNavigationPage: AssistantPageContext = {
  ...liveNavigationPage,
  navigation: {
    ...baseNavigation,
    simulated: true,
    position: { ...baseNavigation.position, source: 'simulated' as const },
  },
};
const liveNavigationWithoutPositionPage: AssistantPageContext = {
  ...liveNavigationPage,
  navigation: { ...baseNavigation, position: undefined },
};
const simulatedPreparePage: AssistantPageContext = {
  ...simulatedNavigationPage,
  navigation: { ...baseNavigation, phase: 'prepare', simulated: true, position: undefined },
};
const navigationPageWithoutContext: AssistantPageContext = {
  pathname: '/map/navigate',
  title: '路线导航',
  search: '',
};

function navIntent(
  query: string,
  page: AssistantPageContext,
  overrides: Partial<AssistantIntentInput> = {},
): AssistantIntentResult {
  return classifyAssistantIntent({ query, hasAccountContext: true, page, ...overrides });
}

function navPrecheck(
  result: AssistantIntentResult,
  overrides: Partial<Parameters<typeof buildAssistantIntentPrecheck>[0]> = {},
) {
  return buildAssistantIntentPrecheck({
    result,
    hasAccountContext: false,
    hasVerifiedAccount: false,
    hasLocation: false,
    ...overrides,
  });
}

{
  const liveStatusQueries = [
    '我走到哪了',
    '到哪了',
    '还剩多远',
    '还有多远',
    '还要多久',
    '还要多久能到',
    '多久能到',
    '下一段怎么走',
    '下个路口怎么走',
    '下一个路口往哪转',
    '往哪转',
    '我是不是走反了',
    '走错了吗',
    '偏航了吗',
    '方向对吗',
    '终点在哪',
    '目的地是哪',
    '离我多远',
    '现在播报关了吗',
    '播报模式是什么',
    '快到了吗',
    '怎么还没到',
    '导航到哪了',
    '下一步是什么',
  ];
  const failures: string[] = [];
  for (const query of liveStatusQueries) {
    const result = navIntent(query, liveNavigationPage);
    const ok =
      result.intent === 'navigation_status' &&
      result.reasonCode === 'navigation_status.live' &&
      result.confidence === 'high' &&
      !result.needsAccount &&
      result.needsLocation &&
      !result.privateOnly &&
      result.toolHints.length === 0 &&
      shouldInjectCurrentLocation(result) &&
      !shouldEnableTools(result) &&
      !shouldRunAssistantRetrieval(result) &&
      shouldInjectPageContext(result) &&
      !isNearbyIntent(result) &&
      scopeForIntent(result) === 'map' &&
      navPrecheck(result) === undefined;
    if (!ok) {
      failures.push(`${query} → ${JSON.stringify(result)}`);
    }
  }
  check(
    '实时导航状态问句命中 navigation_status.live：不调用工具/检索、不被预检拦截',
    failures.length === 0,
    failures.join('；'),
  );
}

{
  const simulatedStatusQueries = [
    '我走到哪了',
    '还剩多远',
    '还要多久能到',
    '下个路口怎么走',
    '是不是走反了',
    '终点在哪',
    '现在播报关了吗',
  ];
  const failures: string[] = [];
  for (const query of simulatedStatusQueries) {
    const result = navIntent(query, simulatedNavigationPage);
    const ok =
      result.intent === 'navigation_status' &&
      result.reasonCode === 'navigation_status.simulated' &&
      !result.needsAccount &&
      !result.needsLocation &&
      !result.privateOnly &&
      result.toolHints.length === 0 &&
      !shouldInjectCurrentLocation(result) &&
      !shouldEnableTools(result) &&
      !shouldRunAssistantRetrieval(result) &&
      shouldInjectPageContext(result) &&
      scopeForIntent(result) === 'map' &&
      navPrecheck(result) === undefined;
    if (!ok) {
      failures.push(`${query} → ${JSON.stringify(result)}`);
    }
  }
  check(
    '模拟导航状态问句命中 navigation_status.simulated：不注入真实位置、不因未登录/无位置被拦',
    failures.length === 0,
    failures.join('；'),
  );
}

{
  const noPosition = navIntent('还剩多远', liveNavigationWithoutPositionPage);
  check(
    '实时导航但尚无位置时 needsLocation 为假，预检不报错',
    noPosition.intent === 'navigation_status' &&
      noPosition.reasonCode === 'navigation_status.live' &&
      !noPosition.needsLocation &&
      !shouldInjectCurrentLocation(noPosition) &&
      navPrecheck(noPosition) === undefined,
    JSON.stringify(noPosition),
  );

  const prepare = navIntent('还有多远', simulatedPreparePage);
  check(
    '准备态模拟导航的状态问句也可答且不注入真实位置',
    prepare.intent === 'navigation_status' &&
      prepare.reasonCode === 'navigation_status.simulated' &&
      !prepare.needsLocation &&
      navPrecheck(prepare) === undefined,
    JSON.stringify(prepare),
  );
}

{
  const noNavQueries = ['我走到哪了', '还剩多远', '现在播报关了吗', '偏航了吗'];
  const leaked = noNavQueries.filter(
    (query) => navIntent(query, navigationPageWithoutContext).intent === 'navigation_status',
  );
  check(
    '没有 page.navigation 的 /map/navigate 不启用导航状态意图',
    leaked.length === 0,
    leaked.join('、'),
  );

  const route = navIntent('下个路口怎么走', navigationPageWithoutContext);
  check(
    '无导航上下文时“下个路口怎么走”保持原 route 分类与逐向导航提示',
    route.intent === 'route' && route.toolHints.includes('plan_navigation'),
    JSON.stringify(route),
  );

  const explicitRoute = navIntent('从这去临东站怎么走', navigationPageWithoutContext);
  check(
    '导航页上显式起终点路线仍走 route.explicit_endpoints',
    explicitRoute.intent === 'route' && explicitRoute.reasonCode === 'route.explicit_endpoints',
    JSON.stringify(explicitRoute),
  );

  const qq = navIntent('还剩多远', simulatedNavigationPage, {
    channel: 'qq-group',
    hasAccountContext: false,
  });
  check('QQ 渠道不接入 navigation 上下文', qq.intent !== 'navigation_status', JSON.stringify(qq));
}

{
  const cases: Array<[string, 'navigation' | 'route' | 'other']> = [
    ['去临东站还有多远', 'other'],
    ['到临东站还有多久', 'other'],
    ['临东站还有多远', 'other'],
    ['去临东站怎么走', 'route'],
    ['从这去临东站怎么走', 'route'],
    ['从终点附近怎么去临东站', 'route'],
    ['下个路口附近有厕所吗', 'other'],
    ['这条路线经过哪些路', 'other'],
    ['去市政府还有多远', 'navigation'],
    ['到终点还有多久', 'navigation'],
    ['离终点还有多远', 'navigation'],
  ];
  const failures: string[] = [];
  for (const [query, expected] of cases) {
    const result = navIntent(query, simulatedNavigationPage);
    const ok =
      expected === 'navigation'
        ? result.intent === 'navigation_status'
        : expected === 'route'
          ? result.intent === 'route'
          : result.intent !== 'navigation_status';
    if (!ok) {
      failures.push(`${query} → ${result.intent}/${result.reasonCode}`);
    }
  }
  check(
    '含明确其他地点/路线的问法不被误判为当前导航状态',
    failures.length === 0,
    failures.join('；'),
  );
}

{
  const simNearby = navIntent('我附近有什么', simulatedNavigationPage);
  check(
    '模拟导航“我附近”= nearby.navigation_anchor：不要求账号位置、不退回真实位置',
    simNearby.intent === 'nearby' &&
      simNearby.reasonCode === 'nearby.navigation_anchor' &&
      !simNearby.needsAccount &&
      !simNearby.needsLocation &&
      !simNearby.privateOnly &&
      simNearby.toolHints.includes('nearby_places') &&
      resolveAssistantNearbyAnchor(simNearby) === 'navigation-current' &&
      isNearbyIntent(simNearby) &&
      shouldInjectCurrentLocation(simNearby) === false &&
      navPrecheck(simNearby) === undefined,
    JSON.stringify(simNearby),
  );

  const simImplicit = navIntent('附近有什么', simulatedNavigationPage);
  check(
    '模拟导航“附近有什么”同样以导航位置为锚点',
    simImplicit.intent === 'nearby' &&
      simImplicit.reasonCode === 'nearby.navigation_anchor' &&
      resolveAssistantNearbyAnchor(simImplicit) === 'navigation-current' &&
      navPrecheck(simImplicit) === undefined,
    JSON.stringify(simImplicit),
  );

  const simNearest = navIntent('离我最近的公交站', simulatedNavigationPage);
  check(
    '模拟导航“离我最近”走导航位置锚点而不是账号位置',
    simNearest.intent === 'nearby' &&
      simNearest.reasonCode === 'nearby.navigation_anchor' &&
      !simNearest.needsLocation &&
      resolveAssistantNearbyAnchor(simNearest) === 'navigation-current',
    JSON.stringify(simNearest),
  );

  const liveNearby = navIntent('我附近有什么', liveNavigationPage);
  check(
    '实时导航“我附近”= nearby.navigation_anchor 且 needsLocation 为真（不因无账号位置被拦）',
    liveNearby.intent === 'nearby' &&
      liveNearby.reasonCode === 'nearby.navigation_anchor' &&
      liveNearby.needsLocation &&
      shouldInjectCurrentLocation(liveNearby) &&
      navPrecheck(liveNearby) === undefined,
    JSON.stringify(liveNearby),
  );

  const simDest = navIntent('终点附近有什么', simulatedNavigationPage);
  check(
    '“终点附近”= public_info.navigation_destination_nearby：不需要账号位置、不预检报错',
    simDest.intent === 'public_info' &&
      simDest.reasonCode === 'public_info.navigation_destination_nearby' &&
      !simDest.needsAccount &&
      !simDest.needsLocation &&
      simDest.toolHints.includes('nearby_places') &&
      resolveAssistantNearbyAnchor(simDest) === 'navigation-destination' &&
      isNearbyIntent(simDest) &&
      navPrecheck(simDest) === undefined,
    JSON.stringify(simDest),
  );

  const liveDest = navIntent('终点周边有什么', liveNavigationPage);
  check(
    '实时导航“终点周边”同样使用导航终点锚点',
    liveDest.intent === 'public_info' &&
      liveDest.reasonCode === 'public_info.navigation_destination_nearby' &&
      resolveAssistantNearbyAnchor(liveDest) === 'navigation-destination',
    JSON.stringify(liveDest),
  );

  const destByLabel = navIntent('市政府附近有什么', simulatedNavigationPage);
  check(
    '直接说终点地名“市政府附近”也映射到导航终点锚点',
    destByLabel.intent === 'public_info' &&
      destByLabel.reasonCode === 'public_info.navigation_destination_nearby' &&
      resolveAssistantNearbyAnchor(destByLabel) === 'navigation-destination',
    JSON.stringify(destByLabel),
  );

  const explicitOther = navIntent('临东站附近有什么', simulatedNavigationPage);
  check(
    '导航页显式其他地点仍走 place_nearby，不改成导航终点锚点',
    explicitOther.intent === 'public_info' &&
      explicitOther.reasonCode === 'public_info.place_nearby' &&
      resolveAssistantNearbyAnchor(explicitOther) === undefined,
    JSON.stringify(explicitOther),
  );

  const runningNoPosition = navIntent('我附近有什么', liveNavigationWithoutPositionPage);
  check(
    '实时导航暂未拿到位置时“我附近”不退回账号位置、不预检报错',
    runningNoPosition.intent === 'nearby' &&
      runningNoPosition.reasonCode === 'nearby.navigation_anchor_unavailable' &&
      !runningNoPosition.needsLocation &&
      !runningNoPosition.needsAccount &&
      resolveAssistantNearbyAnchor(runningNoPosition) === 'navigation-current' &&
      navPrecheck(runningNoPosition) === undefined,
    JSON.stringify(runningNoPosition),
  );

  const prepareNearby = navIntent('我附近有什么', simulatedPreparePage);
  check(
    '准备态“我附近”按路线起点锚点（不要求账号位置）',
    prepareNearby.intent === 'nearby' &&
      prepareNearby.reasonCode === 'nearby.navigation_anchor' &&
      !prepareNearby.needsLocation &&
      navPrecheck(prepareNearby) === undefined,
    JSON.stringify(prepareNearby),
  );

  const selfLocation = navIntent('我在哪', simulatedNavigationPage);
  check(
    '导航页“我在哪”保持原 self_location 语义（模拟说明交给提示词/本地回答）',
    selfLocation.intent === 'self_location' && selfLocation.needsLocation,
    JSON.stringify(selfLocation),
  );
}

{
  const actionQueries = [
    '把目的地改成临东站',
    '目的地换成临东站',
    '改一下目的地',
    '重新规划路线',
    '重新规划一下',
    '帮我重新规划路线',
    '把播报关掉',
    '关闭播报',
    '播报调成简洁',
    '切换播报',
    '暂停导航',
    '退出导航',
    '开始导航',
    '重新开始导航',
    '导航到临东站',
    '带我去临东站',
    '换一条路线',
    '切换实时导航',
    '关掉自动重新规划',
    '返回地图',
    '关闭导航',
    '退出',
    '开始',
    '结束',
    '把导航停了',
    '关闭语音',
  ];
  const failures: string[] = [];
  for (const query of actionQueries) {
    const result = navIntent(query, simulatedNavigationPage);
    const ok =
      result.intent === 'navigation_status' &&
      result.reasonCode === 'navigation_status.action_request' &&
      !result.needsAccount &&
      !result.needsLocation &&
      result.toolHints.length === 0 &&
      !shouldEnableTools(result) &&
      !shouldRunAssistantRetrieval(result) &&
      !isNearbyIntent(result) &&
      navPrecheck(result) === undefined;
    if (!ok) {
      failures.push(`${query} → ${JSON.stringify(result)}`);
    }
  }
  check(
    '导航页动作请求只做一句话说明：不注入位置、不调工具、不触发预检',
    failures.length === 0,
    failures.join('；'),
  );

  const helpQueries = [
    '怎么重新规划',
    '怎么切换播报',
    '能重新规划吗',
    '能换路线吗',
    '怎么退出导航',
    '导航怎么开了',
    '怎么换路线',
    '怎么切换模式',
    '怎么关掉自动重新规划',
    '怎么关闭语音',
    '播报怎么关了',
    '为什么播报关了',
    '怎么用语音问一问',
    '导航页怎么用',
  ];
  const helpFailures = helpQueries.filter(
    (query) =>
      navIntent(query, simulatedNavigationPage).reasonCode === 'navigation_status.action_request',
  );
  check('导航帮助问法不被误判为动作请求', helpFailures.length === 0, helpFailures.join('、'));

  const expectedHelpQueries = [
    '怎么重新规划',
    '能重新规划吗',
    '能换路线吗',
    '怎么切换播报',
    '播报怎么关了',
    '怎么退出导航',
    '怎么换路线',
    '怎么关掉自动重新规划',
    '怎么关闭语音',
    '怎么用语音问一问',
    '导航页怎么用',
    '实时导航和模拟导航有什么区别',
  ];
  const helpResults: string[] = [];
  for (const query of expectedHelpQueries) {
    const result = navIntent(query, simulatedNavigationPage);
    const ok =
      result.intent === 'site_help' &&
      result.reasonCode === 'site_help.navigation_help' &&
      !result.needsAccount &&
      !result.needsLocation &&
      result.toolHints.includes('search_site_content') &&
      !shouldEnableTools(result) &&
      shouldRunAssistantRetrieval(result) &&
      shouldInjectPageContext(result) &&
      !isNearbyIntent(result) &&
      navPrecheck(result) === undefined;
    if (!ok) {
      helpResults.push(`${query} → ${result.intent}/${result.reasonCode}`);
    }
  }
  check(
    '导航帮助问法走页面指南/站内说明：不调工具、不预检报错、不被状态/动作规则抢走',
    helpResults.length === 0,
    helpResults.join('；'),
  );

  const statusNotActionQueries = [
    '重新规划了吗',
    '导航到终点了吗',
    '导航到了吗',
    '把播报关了吗',
    '开始导航了吗',
    '自动重新规划开了吗',
  ];
  const statusFailures: string[] = [];
  for (const query of statusNotActionQueries) {
    const result = navIntent(query, liveNavigationPage);
    if (result.intent !== 'navigation_status' || result.reasonCode !== 'navigation_status.live') {
      statusFailures.push(`${query} → ${result.intent}/${result.reasonCode}`);
    }
  }
  check(
    '播报/重算/到达状态问句不被误判为动作请求',
    statusFailures.length === 0,
    statusFailures.join('；'),
  );
}

console.log('');
console.log(`通过 ${passed}，失败 ${failed}`);
if (failed > 0) {
  process.exitCode = 1;
}
