import { metroAnnouncementNetworks } from '../data/metro-announcement-networks';
import type { AssistantPageContext, AssistantPageHighlight } from './chat';
import type { AssistantReference } from './retrieval';

/**
 * 问一问的第 0 轮意图分类。
 *
 * 这一层只回答三个问题：这句话在问什么、回答它需不需要本人账号资料、能不能在群里回答。
 * 它不访问数据库、不发网络请求、不接收完整账号对象，也不参与权限判断：
 * 真正的账号校验仍然在 resolveCurrentPlayerLocation / resolveViewerProfile 里完成。
 *
 * 分类必须是确定性的：默认不额外调用模型，避免每条消息都多一次延迟和费用。
 * 规则命中不了时返回 unknown，交回现有的检索与主模型流程，不要在这里过度拦截。
 */

export type AssistantIntent =
  | 'self_location'
  | 'nearby'
  | 'route'
  | 'identity'
  | 'account_data'
  | 'public_info'
  | 'server_status'
  | 'site_help'
  | 'smalltalk'
  | 'feedback'
  | 'unknown';

export type AssistantIntentConfidence = 'high' | 'medium' | 'low';

export type AssistantAccountDataKind =
  'orders' | 'tickets' | 'ride_code' | 'favorites' | 'reminders';

export interface AssistantIntentResult {
  intent: AssistantIntent;
  confidence: AssistantIntentConfidence;
  needsAccount: boolean;
  needsLocation: boolean;
  needsProfile: boolean;
  privateOnly: boolean;
  accountDataKind?: AssistantAccountDataKind;
  toolHints: string[];
  reasonCode: string;
}

export interface AssistantIntentInput {
  query: string;
  channel?: 'qq-group' | 'qq-c2c';
  /**
   * 是否带有可用的账号上下文（网页已验证会话或 QQ 签名上下文）。
   * 意图分类本身不看这个值：同一个问题在有没有账号时意图不变，
   * 需不需要账号由 needsAccount 表达，缺少账号时的提示由预检处理。
   */
  hasAccountContext: boolean;
  page?: AssistantPageContext;
  highlights?: AssistantPageHighlight[];
  /** 上一轮回答的引用；只用来复用地点锚点，不参与账号与权限判断。 */
  previousReferences?: Array<{ title: string; source: string }>;
  /** 本轮之前的用户原话；多轮追问优先从用户原话取锚点，避免拿预检卡片当锚点。 */
  previousUserQueries?: string[];
  /** 当前请求是否已有可用的本人位置记录（已登录/已验证且授权）。 */
  hasLocation?: boolean;
}

export type AssistantIntentReference = Omit<AssistantReference, 'id'>;

export interface AssistantIntentAction {
  type: 'bind_qq';
  scope: 'c2c' | 'group';
}

export interface AssistantIntentPrecheck {
  text: string;
  references: AssistantIntentReference[];
  reasonCode: string;
  /** 机器人收到后可以改成发一键绑定链接，而不是只回一段“请 /绑定”的文字。 */
  action?: AssistantIntentAction;
}

const accountDataLabels: Record<AssistantAccountDataKind, string> = {
  orders: '订单',
  tickets: '票务',
  ride_code: '乘车码',
  favorites: '收藏',
  reminders: '提醒',
};

/** 买票、购票属于公开信息；不能因为句子里有“我的票”就当成账号里的票。 */
const ticketPurchasePattern =
  /(?:在哪|哪里|哪儿|怎么|如何|能不能|能否)(?:可以)?(?:买|购买|购票|订票)|买票|购票|售票|票价|门票/u;

const ownsTicketPattern = /我(?:买|订|购)的(?:票|车票|船票|机票|门票)/u;

/** “我”相关的路线起点；只有这类问法才需要账号位置。 */
const routeActionPattern =
  /怎么走|怎么去|怎么到|怎么坐|怎么前往|如何去|如何到|如何前往|怎样去|路线|规划路线|换乘|坐几路|坐什么车|打车|步行|骑车|出发|前往|去往/u;

const selfPositionPattern =
  /我(?:现在|目前|最后|上次|最近)?(?:记录|保存)?的?(?:当前)?(?:位置|坐标)|当前位置/u;

const selfRouteReferencePattern =
  /从我这|从我这里|从我现在|从我的位置|从我的?(?:最后|上次|最近)(?:记录|保存)?的?位置|从我(?:最后|上次|最近)(?:记录|保存)?的?位置|从当前位置|以我为(?:起点|出发点)|以我的位置|由我这|我这(?:去|到|往|出发)|我这里(?:去|到|往|出发)/u;

const routeEndpointPattern =
  /(?:从|由)\s*[^，。！？?]{1,20}\s*(?:到|去|往|前往|去往)\s*[^，。！？?]{1,20}/u;

const abbreviatedRoutePattern =
  /[^，。！？?]{1,20}\s*(?:到|去)\s*[^，。！？?]{1,20}\s*(?:怎么走|怎么去|怎么坐|如何走|如何到|如何前往|路线)/u;

const selfLocationPattern =
  /我(?:现在|目前|人|这边)?(?:到底|究竟)?(?:在|位于)(?:哪|哪里|哪儿|什么位置|什么地方)|我(?:现在|目前|最后|上次|最近)?(?:记录|保存)?的?(?:当前)?(?:位置|坐标)|当前位置(?:在哪|是什么)?/u;

const nearbyWordPattern = /附近|周边|周围/u;
const nearestWordPattern = /离[^，。！？?]{1,20}最近|最近的/u;

const selfNearbyPattern =
  /离我(?:最近|不远|很近|近)|我(?:家|这里|这儿|这边|这)?(?:附近|周边|周围)|我(?:附近|周围|周边)|我这边|以我(?:为中心|为圆心)/u;

const identityPattern =
  /我的?(?:wiki|维基)(?:身份|账号|名|名字|资料)|我的?(?:服务器|游戏)(?:账号|名|名字|id)|我的?身份|我的?角色|我的?(?:账号|帐号)(?!设置|登录|绑定|验证|密码)/iu;

const serverStatusPattern =
  /(?:服务器|游戏服)(?:现在|目前)?(?:在线|开着|炸了|崩了|状态|人数|几个人|多少人在线)|在线人数|现在几个人|几个人在线|服务器人数|服炸了吗|服务器状态|服务器在线|在线玩家|谁在线|哪些人在线|谁在玩|^(?:现在|目前)?(?:有)?几个人/u;

const feedbackPattern =
  /反馈|报错|出错|错误|异常|打不开|加载不出|无法加载|白屏|卡住|闪退|崩溃|没反应|不能用|提(?:个|一个)?建议|功能建议|改进建议|意见反馈|bug|issue|crash|broken|not working/i;

const siteHelpPattern =
  /怎么绑定|如何绑定|绑定(?:码|账号|临东通|qq)|解绑|账号设置|账号(?:在哪|怎么|设置|登录)|登录(?:在哪|入口|不了|失败)|注册账号|问一问(?:怎么用|在哪|怎么开启|是什么)|怎么用|如何使用|使用说明|帮助中心|模型\s*key|api\s*key|设置(?:在哪|怎么设置)/iu;

/** 版本更新问法：归到常开的站内帮助范围，避免在关闭通用问答的群里被拦截。 */
const releaseNotesPattern =
  /更新日志|版本更新|版本说明|更新了什么|更新了哪些|最近(?:有)?什么更新|最近更新|新版本|新功能|改了什么|发布说明/u;

const smalltalkPattern =
  /^(?:你好|您好|hi|hello|嗨|哈喽|哈啰|在吗|在不在|谢谢(?:你|啦|了)?|多谢|感谢|辛苦了|再见|拜拜|晚安|早安|早上好|中午好|下午好|晚上好|好的|好吧|ok|okay|嗯|嗯嗯|哈哈|嘿嘿|你是谁|你叫什么(?:名字)?|你是什么|你能做什么|你会什么|介绍一下你自己)(?:呀|啊|呢|吧|啦|了|哦|喔|嘛|哈)*$/iu;

const transitPublicPattern =
  /线路|公交|地铁|有轨|电车|车站|站点|站台|班次|时刻|首班|末班|发车|换乘|票价|票|客运|船班|航班|车次|停运|调整|绕行|施工|运营|公告|通知|沿线|经过|途经|开通|线路图/u;

const placePublicPattern =
  /地点|在哪|哪里|哪儿|有什么|有哪些|好玩|好吃|推荐|商场|超市|医院|学校|公园|餐厅|景点|工厂|银行|酒店|住宿|市场|广场|大厦|小区|道路|街|桥|码头|机场/u;

const wikiPublicPattern = /wiki|维基|历史|由来|来历|介绍|创始人/iu;

const mapPublicPattern = /地图|路线|导航|坐标|距离|方位/u;

const operationPublicPattern = /公告|停运|调整|施工|绕行|限行|活动|通知/u;

/**
 * 天气类问法：命中后给 weather_current 工具提示（共享包 @yct/weather-query）。
 * 分类时排在运营公告前面：台风 / 降雨这类问法常夹带“停运”“通知”，
 * 但用户要的是天气本身；toolHints 仍会同时带出运营公告工具。
 */
const weatherPublicPattern =
  /天气|气温|温度|下雨|降雨|降水|雨夹雪|下雪|降雪|预报|降温|升温|高温|寒潮|台风|大风|暴雨|暴雪|雾霾|空气质量|预警/u;

/**
 * 现实世界查询：中国铁路、真实城市天气、OpenMap 城市地铁与真实城市事实。
 *
 * 这些数据不属于「临东服」（虚构世界）的公交、地图和 Wiki，范围上单独算「现实查询」。
 * 只有明确指向现实数据源的问法才归入现实查询；「临东地铁 1 号线」这类问题
 * 仍按临东公交与线路处理，不能被下面的规则抢走。
 */
const realityExplicitPattern = /现实(?:世界|中|里|生活)|openmap|open\s*map/iu;

/** 中国铁路：车站档案、车次、车组、字头、大屏与 12306 / RailGo 数据源。 */
const railwayRealityPattern =
  /铁路|火车(?!站)|高铁|动车|普速|车次|车组|动车所|电报码|车站大屏|12306|railgo|rail\.re|(?:[GDCZTKV]\d{1,4})\s*(?:次|列车)/iu;

const realCityMetroNames = [
  ...new Set(
    metroAnnouncementNetworks.flatMap((network) => [network.cityNameZh, network.networkNameZh]),
  ),
];

const realCityMetroPattern = new RegExp(
  [
    `(?:${realCityMetroNames.map(escapeRegExp).join('|')})[^，。！？?]{0,10}(?:地铁|轨道交通|线网|线路图|地铁线路|首末班|换乘)`,
    `(?:${metroAnnouncementNetworks.map((network) => escapeRegExp(network.networkNameZh)).join('|')})`,
  ].join('|'),
  'u',
);

/** 这些“地点”其实是用户身边的模糊指代，不能当成显式地名。 */
const selfAnchorPattern =
  /^(?:我|我家|家|我公司|公司|单位|学校|宿舍|这边|这里|这儿|这|本地|附近|周围|周边)$/u;

/** 把“请问/问一下”等礼貌前缀去掉，避免把整串当成地名。 */
const anchorPrefixPattern = /^(?:请问|问一下|我想问|想问|想问问|麻烦问一下|麻烦问下)/u;

/**
 * 纯函数分类入口。
 *
 * 规则按“越具体越先判断”的顺序排列：
 * 账号数据 → 现实查询 → 路线 → 自身位置 → 周边 → 服务器状态 → 反馈 → 站内帮助 → 身份 → 寒暄 → 公开信息。
 * 没有命中时返回 unknown，不拦截现有检索和工具。
 */
export function classifyAssistantIntent(input: AssistantIntentInput): AssistantIntentResult {
  const query = normalizeQuery(input.query);
  if (!query) {
    return createResult('unknown', 'low', 'unknown.empty');
  }

  const compactQuery = query.replace(/[\s\u3000]+/g, '');
  const spokenQuery = compactQuery.replace(/[，。！？!?、；;：:~～…]/g, '');

  const accountDataKind = detectAccountDataKind(query);
  if (accountDataKind) {
    return createResult('account_data', 'high', `account_data.${accountDataKind}`, {
      needsAccount: true,
      privateOnly: true,
      accountDataKind,
      // 账号订单、票据、乘车码、收藏、提醒目前都没有对应工具；
      // 预检会直接回答“暂未接入”，不能让模型自由发挥。
      toolHints: [],
    });
  }

  // 现实世界查询（中国铁路、真实城市地铁、OpenMap）优先于路线分类：
  // “从北京南到上海虹桥的高铁车次”同时命中起终点槽位，但问的是现实铁路数据；
  // 「临东火车站」这类虚构世界地名已在规则里排除，仍按临东公交 / 路线处理。
  const realityWorld = detectRealityWorldResult(query);
  if (realityWorld) {
    return realityWorld;
  }

  const routeAction = routeActionPattern.test(query);
  const selfPosition = selfPositionPattern.test(query);
  const selfRouteReference = selfRouteReferencePattern.test(query) || (selfPosition && routeAction);
  const explicitRouteEndpoint =
    routeEndpointPattern.test(query) || abbreviatedRoutePattern.test(query);
  if (routeAction || selfRouteReference || explicitRouteEndpoint) {
    const needsLocation = selfRouteReference;
    const transitRoute = /班次|换乘|客运|船班|航班|火车|车次/u.test(query);
    const walkingNavigation =
      !transitRoute && /步行|走路|走到|打车|出租车|路口|转弯|逐向|导航/u.test(query);
    return createResult(
      'route',
      selfRouteReference ? 'high' : 'medium',
      selfRouteReference
        ? 'route.self_origin'
        : explicitRouteEndpoint
          ? 'route.explicit_endpoints'
          : 'route.general',
      {
        needsAccount: needsLocation,
        needsLocation,
        privateOnly: needsLocation,
        toolHints: transitRoute
          ? ['plan_route', 'plan_journey']
          : walkingNavigation
            ? ['plan_route', 'plan_navigation']
            : ['plan_route'],
      },
    );
  }

  if (selfLocationPattern.test(query)) {
    return createResult('self_location', 'high', 'self_location.explicit', {
      needsAccount: true,
      needsLocation: true,
      privateOnly: true,
      toolHints: [],
    });
  }

  // 买票/购票是公开票务需求，优先于“去某地买…”的目的地周边分类。
  if (!ownsTicketPattern.test(query) && ticketPurchasePattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.ticket_purchase', {
      toolHints: ['search_places', 'search_site_content'],
    });
  }

  // “去临东站坐车，想先吃早饭”“去松山湖玩”是公开地点周边需求，不需要账号位置。
  const visitAnchor = extractPlaceVisitAnchor(query);
  if (visitAnchor && !isSelfAnchor(visitAnchor)) {
    return createResult('public_info', 'medium', 'public_info.place_nearby', {
      toolHints: ['nearby_places'],
    });
  }

  const nearbyIntentPattern =
    nearbyWordPattern.test(query) ||
    nearestWordPattern.test(query) ||
    selfNearbyPattern.test(query);
  if (nearbyIntentPattern) {
    const selfNearby = selfNearbyPattern.test(query);
    const anchor = extractNearbyAnchor(query);
    const pageAnchor = findPageAnchor(query, input.page, input.highlights, !selfNearby && !anchor);

    // “离我最近/我附近/我这附近”没有显式地名，必须用本人位置。
    if (selfNearby) {
      return createResult('nearby', 'high', 'nearby.self_anchor', {
        needsAccount: true,
        needsLocation: true,
        privateOnly: true,
        toolHints: [],
      });
    }

    // “临东站附近/离临东站最近”是公开地点周边，不需要账号位置。
    if (anchor && !isSelfAnchor(anchor)) {
      return createResult('public_info', 'medium', 'public_info.place_nearby', {
        toolHints: ['nearby_places'],
      });
    }

    // 页面正在查看某个地点/线路时，“这里附近/附近有什么”指向页面内容。
    if (pageAnchor) {
      return createResult('public_info', 'medium', 'public_info.page_anchor', {
        toolHints:
          pageAnchor.kind === 'line' || pageAnchor.kind === 'station'
            ? ['search_transit']
            : ['nearby_places', 'search_places'],
      });
    }

    // 没有显式锚点但有本人位置记录时，直接用位置检索，不再追问“以哪里为中心”。
    if (input.hasLocation) {
      return createResult('nearby', 'high', 'nearby.self_anchor', {
        needsLocation: true,
        toolHints: ['nearby_places'],
      });
    }

    // 上一轮已经问过“市府广场”，第二轮的“附近有停车场吗”优先复用用户原话里的锚点。
    const previousUserAnchor = findPreviousUserAnchor(input.previousUserQueries);
    if (previousUserAnchor) {
      return createResult('public_info', 'medium', 'public_info.place_nearby', {
        toolHints: ['nearby_places'],
      });
    }

    const previousAnchor = findPreviousReferenceAnchor(input.previousReferences);
    if (previousAnchor) {
      return createResult('public_info', 'medium', 'public_info.place_nearby', {
        toolHints: ['nearby_places'],
      });
    }

    // 没有显式锚点、页面锚点和上一轮锚点时，先问“以哪里为中心”，
    // 不能默认读取账号位置，更不能直接要求登录。
    return createResult('nearby', 'medium', 'nearby.anchor_required', {
      toolHints: ['nearby_places'],
    });
  }

  if (serverStatusPattern.test(query)) {
    return createResult('server_status', 'high', 'server_status.query', {
      toolHints: ['get_server_status'],
    });
  }

  if (feedbackPattern.test(query)) {
    return createResult('feedback', 'medium', 'feedback.issue', {
      toolHints: [],
    });
  }

  if (releaseNotesPattern.test(query)) {
    return createResult('site_help', 'medium', 'site_help.release_notes', {
      toolHints: ['search_release_notes', 'search_site_content'],
    });
  }

  if (siteHelpPattern.test(query)) {
    return createResult('site_help', 'medium', 'site_help.guide', {
      toolHints: ['search_site_content'],
    });
  }

  if (
    spokenQuery === '我是谁' ||
    /^我(?:到底)?是谁(?:啊|呀|呢)?$/u.test(spokenQuery) ||
    identityPattern.test(compactQuery)
  ) {
    return createResult('identity', 'high', 'identity.self', {
      needsAccount: true,
      needsProfile: true,
      privateOnly: true,
      toolHints: [],
    });
  }

  if (smalltalkPattern.test(spokenQuery)) {
    return createResult('smalltalk', 'high', 'smalltalk.greeting', {
      toolHints: [],
    });
  }

  const publicInfo = detectPublicInfo(query);
  if (publicInfo) {
    return publicInfo;
  }

  return createResult('unknown', 'low', 'unknown.no_rule');
}

/**
 * 预检：能确定性回答的句子不要交给主模型。
 *
 * 顺序很重要：群聊隐私 → 账号数据未接入 → 未绑定 → 未验证 → 没有位置记录。
 * 返回 undefined 表示可以继续走现有检索 + 模型流程。
 */
export function buildAssistantIntentPrecheck(input: {
  result: AssistantIntentResult;
  channel?: 'qq-group' | 'qq-c2c';
  hasAccountContext: boolean;
  hasVerifiedAccount?: boolean;
  hasLocation: boolean;
}): AssistantIntentPrecheck | undefined {
  const { result, channel } = input;
  const hasVerifiedAccount = input.hasVerifiedAccount ?? input.hasAccountContext;

  if (result.accountDataKind) {
    const label = accountDataLabels[result.accountDataKind];
    return {
      text: [
        `问一问暂未接入账号内的${label}查询，不能读取或代查你的${label}。`,
        '现在可以查询的是公开的线路、站点、地点、班次和运营公告；账号数据请以站内对应页面为准。',
        channel === 'qq-group' ? '群聊里不会读取账号数据，需要账号数据请私聊机器人。' : '',
        input.hasAccountContext ? '' : '登录或绑定账号不会改变这一点。',
      ]
        .filter(Boolean)
        .join(''),
      references: [],
      reasonCode: 'precheck.account_data_unavailable',
    };
  }

  // 没有锚点的“附近有什么”：公开周边检索即可，先问中心地点，不要账号位置。
  if (result.reasonCode === 'nearby.anchor_required') {
    if (input.hasLocation) {
      // 已经有本人位置时不需要再追问中心点。
      return undefined;
    }
    if (channel === 'qq-c2c' || channel === 'qq-group') {
      return {
        text: '想查哪个地点附近？直接告诉我一个地点就行，例如“临东站附近有什么”。',
        references: [],
        reasonCode: 'precheck.nearby_anchor_required',
      };
    }
    return {
      text: '想查哪个地点附近？请告诉我一个明确的地点，例如“临东站附近有什么”，或打开地图选择起点后再问。',
      references: [
        {
          title: '在地图上选择起点',
          source: '地图',
          href: '/map',
          snippet: '打开地图后可以手动定位或选择周边中心点',
          tone: 'place',
        },
      ],
      reasonCode: 'precheck.nearby_anchor_required',
    };
  }

  if (result.needsAccount && !input.hasAccountContext) {
    if (channel === 'qq-c2c' || channel === 'qq-group') {
      return {
        text:
          channel === 'qq-group'
            ? '还没有识别到你的临东通账号。可以点机器人紧接着发出的绑定链接，用 QQ 登录临东通；登录后把网页显示的 6 位确认码发回本群即可完成绑定，不用再发 /绑定。服务器账号验证状态以临东通账号为准。'
            : '这个问题需要用到你的临东通账号，但当前 QQ 还没有绑定。可以点机器人发出的一键绑定链接，用 QQ 登录临东通后自动完成绑定；服务器账号验证状态以临东通账号为准。也可以发送 /绑定。',
        references: [],
        reasonCode: 'precheck.account_required',
        action: { type: 'bind_qq', scope: channel === 'qq-group' ? 'group' : 'c2c' },
      };
    }
    if (result.needsLocation && !result.needsProfile) {
      // 网页会话已经通过门禁，只是拿不到本人位置记录：不能再说“请先登录”。
      return {
        text: '网页会话已经建立，但还不能读取你本人的位置记录（需要验证服务器账号）。可以打开地图手动设置起点，或完成服务器账号验证后再问“我附近”。',
        references: [
          {
            title: '在地图上手动定位',
            source: '当前位置',
            href: '/map',
            snippet: '手动设置起点后即可查询周边与路线',
            tone: 'place',
          },
        ],
        reasonCode: 'precheck.location_missing',
      };
    }
    return {
      text: '这个问题需要用到你的账号信息。请先在「账号设置」登录临东通，并验证服务器账号，然后再问一次。',
      references: [
        {
          title: '账号设置',
          source: '雨城通',
          href: '/account',
          snippet: '登录临东通并验证服务器账号',
          tone: 'page',
        },
      ],
      reasonCode: 'precheck.account_required',
    };
  }

  if (result.needsAccount && !hasVerifiedAccount) {
    return {
      text:
        channel === 'qq-c2c'
          ? 'QQ 已经绑定临东通，但服务器账号还没有验证，暂时不能用这个功能。请到临东通「账号设置」完成服务器账号验证后再问。'
          : channel === 'qq-group'
            ? '已经识别到你的临东通账号，但服务器账号还没有验证，暂时不能用这个功能。请到临东通「账号设置」完成服务器账号验证后再问。'
            : '你的临东通账号还没有验证服务器账号，暂时不能用这个功能。请到「账号设置」完成服务器账号验证后再问。',
      references: [
        {
          title: '账号设置',
          source: '雨城通',
          href: '/account',
          snippet: '完成服务器账号验证',
          tone: 'page',
        },
      ],
      reasonCode: 'precheck.account_unverified',
    };
  }

  if (result.needsLocation && !input.hasLocation) {
    return {
      text: buildMissingLocationText(result.intent),
      references: [
        {
          title: '在地图上查看当前位置',
          source: '当前位置',
          href: '/map',
          snippet: '没有最后记录位置时，可以在地图上手动定位',
          tone: 'place',
        },
      ],
      reasonCode: 'precheck.location_missing',
    };
  }

  return undefined;
}

/** 有账号但没有位置记录：给出原因和地图手动定位入口，不让模型猜坐标。 */
function buildMissingLocationText(intent: AssistantIntent): string {
  if (intent === 'nearby') {
    return '没有查到你的最后记录位置，暂时无法判断“离我最近/我附近”有哪些地点。可以打开地图手动定位当前位置，或进入服务器后稍等片刻再问。';
  }
  if (intent === 'route') {
    return '没有查到你的最后记录位置，无法把“我这”作为路线起点。可以打开地图手动设置起点和终点，或进入服务器后稍等片刻再问。';
  }
  return '没有查到你的最后记录位置：可能是服务器近期没有采集到你的位置，或位置快照暂不可用。可以打开地图手动定位当前位置，或进入服务器后稍等片刻再问。';
}

/** 是否属于“附近/周边”类问法；检索层据此启用空间计算，不再重复写正则。 */
export function isNearbyIntent(result: AssistantIntentResult): boolean {
  return [
    'nearby.self_anchor',
    'nearby.anchor_required',
    'public_info.place_nearby',
    'public_info.page_anchor',
  ].includes(result.reasonCode);
}

/**
 * 需要本人位置的意图才注入当前位置。
 * 群聊也会注入，但调用方必须同时传 locationPrivacy='fuzzy'，只保留附近地名、不输出坐标。
 */
export function shouldInjectCurrentLocation(result: AssistantIntentResult): boolean {
  return result.needsLocation;
}

/** 寒暄、服务器状态和身份问题不需要全站检索；身份资料由 viewer prompt 提供。 */
export function shouldRunAssistantRetrieval(result: AssistantIntentResult): boolean {
  return !['smalltalk', 'server_status', 'identity'].includes(result.intent);
}

/** 寒暄和服务器状态不需要提问者身份；站内帮助仍可借助身份判断是否已绑定。 */
export function shouldInjectViewerProfile(result: AssistantIntentResult): boolean {
  return result.intent !== 'smalltalk' && result.intent !== 'server_status';
}

/** 寒暄、服务器状态和身份问题不需要页面上下文。 */
export function shouldInjectPageContext(result: AssistantIntentResult): boolean {
  return !['smalltalk', 'server_status', 'identity'].includes(result.intent);
}

/** 寒暄不需要工具；保留工具会给“你好”增加无意义的调用概率。 */
export function shouldEnableTools(result: AssistantIntentResult): boolean {
  return result.intent !== 'smalltalk';
}

function detectAccountDataKind(query: string): AssistantAccountDataKind | undefined {
  const ownsTicket = ownsTicketPattern.test(query);
  // “我的票在哪买”问的是购买方式，不是账号里的票。
  if (!ownsTicket && ticketPurchasePattern.test(query)) {
    return undefined;
  }

  if (/我的?订单|订单(?:在哪|呢|查询|记录|状态|详情)|查(?:一下)?我的?订单/u.test(query)) {
    return 'orders';
  }
  if (
    /我的?(?:车票|船票|机票|门票|票)(?:呢|在哪|哪里|记录|状态|订单|信息|余额|退票|改签|怎么退|怎么改|取票|$|[？?。！!，,\s])/u.test(
      query,
    ) ||
    ownsTicket ||
    /查(?:一下)?(?:我的)?(?:车票|船票|机票)/u.test(query)
  ) {
    return 'tickets';
  }
  if (/我的?(?:乘车码|乘车二维码)|乘车码(?:在哪|呢|打不开|用不了|刷不了|余额)|刷码/u.test(query)) {
    return 'ride_code';
  }
  if (/我的收藏|我收藏的|收藏(?:夹|列表)(?:在哪|呢|里)?|收藏(?:在哪|呢|记录)/u.test(query)) {
    return 'favorites';
  }
  if (/我的提醒|我的?订阅|我订阅的|提醒(?:事项|列表|记录)|订阅(?:提醒|列表)/u.test(query)) {
    return 'reminders';
  }

  return undefined;
}

/**
 * 现实世界查询（不含天气）：中国铁路、OpenMap / CGo 真实城市地铁和显式“现实世界”问法。
 *
 * 天气单独在 detectPublicInfo 里处理，避免把“下雨了怎么走”这类路线问题抢成现实查询。
 */
function detectRealityWorldResult(
  query: string,
  toolHints = buildPublicInfoToolHints(query),
): AssistantIntentResult | undefined {
  if (
    !realityExplicitPattern.test(query) &&
    !railwayRealityPattern.test(query) &&
    !realCityMetroPattern.test(query)
  ) {
    return undefined;
  }
  return createResult('public_info', 'medium', 'public_info.reality', { toolHints });
}

function detectPublicInfo(query: string): AssistantIntentResult | undefined {
  const toolHints = buildPublicInfoToolHints(query);
  const realityWorld = detectRealityWorldResult(query, toolHints);
  if (realityWorld) {
    return realityWorld;
  }
  // 天气优先于其他公开信息分类：台风 / 降雨这类问法常夹带“公告”“停运”等词，
  // 但用户要的是天气本身；toolHints 里仍会同时带出运营公告工具。
  // 天气工具只覆盖现实世界的城市，因此归「现实查询」而不是临东公告 / 线路。
  if (weatherPublicPattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.reality', { toolHints });
  }
  // 公告/停运/调整这类运营信息优先归到 operations：
  // 它们和线路、站点共用一些词，但按群范围关闭时应该跟着「公告与运营」走。
  if (operationPublicPattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.operations', { toolHints });
  }
  if (transitPublicPattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.transit', { toolHints });
  }
  if (placePublicPattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.place', { toolHints });
  }
  if (wikiPublicPattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.wiki', { toolHints });
  }
  if (mapPublicPattern.test(query)) {
    return createResult('public_info', 'medium', 'public_info.map', { toolHints });
  }
  return undefined;
}

function buildPublicInfoToolHints(query: string): string[] {
  const hints: string[] = [];
  if (nearbyWordPattern.test(query) || nearestWordPattern.test(query)) {
    hints.push('nearby_places');
  }
  if (/沿线|沿途|沿路/u.test(query)) {
    hints.push('along_line_places');
  }
  if (/班次|时刻|首班|末班|发车|几点/u.test(query)) {
    hints.push('line_timetable', 'query_travel_schedules');
  }
  if (/线路|公交|地铁|车站|站点|换乘|票价/u.test(query)) {
    hints.push('search_transit');
  }
  // 中国铁路车站档案 / 车次 / 大屏：站名、电报码、拼音、车次号与车站大屏。
  if (railwayRealityPattern.test(query)) {
    hints.push('railway_station', 'railway_train');
  }
  if (/大屏|到发屏|车站大屏|出发大屏|到达大屏/u.test(query)) {
    hints.push('railway_bigscreen');
  }
  // 车组（动车组运用）与字头规则：分别对应共享包的 queryEmu 和车次字头表。
  if (/车组|动车所|动车组/u.test(query)) {
    hints.push('railway_emu');
  }
  if (/字头|车次号/u.test(query)) {
    hints.push('railway_prefix');
  }
  // 天气：共享包 @yct/weather-query，网页 / MCP 的 weather_current 工具。
  if (weatherPublicPattern.test(query)) {
    hints.push('weather_current');
  }
  if (/地点|在哪|哪里|商场|超市|医院|学校|公园|餐厅|景点|工厂|好玩|好吃/u.test(query)) {
    hints.push('search_places');
  }
  if (operationPublicPattern.test(query)) {
    hints.push('search_site_content');
  }
  if (/wiki|维基|历史|由来|来历/u.test(query)) {
    hints.push('wiki_search');
  }
  if (/从.+到|怎么走|怎么去|路线/u.test(query)) {
    hints.push('plan_route');
  }
  return [...new Set(hints)];
}

function extractNearbyAnchor(query: string): string | undefined {
  const nearbyMatch = /(?:离|距|距离)?\s*([^\s，。！？?、；;]{1,16}?)\s*(?:附近|周边|周围)/u.exec(
    query,
  );
  if (nearbyMatch?.[1]) {
    return nearbyMatch[1].replace(anchorPrefixPattern, '').trim();
  }

  const nearestMatch = /(?:离|距|距离)\s*([^\s，。！？?、；;]{1,16}?)\s*(?:最近|不远|很近)/u.exec(
    query,
  );
  return nearestMatch?.[1]?.replace(anchorPrefixPattern, '').trim();
}

function isSelfAnchor(anchor: string): boolean {
  return !anchor || selfAnchorPattern.test(anchor);
}

/**
 * “去临东站坐车/去松山湖玩”没有写“附近”，但真实需求是目的地周边。
 * 只取目的地本身，不把“坐车/吃早饭”等动作当锚点。
 */
function extractPlaceVisitAnchor(query: string): string | undefined {
  const match =
    /(?:去|到|在)\s*([^，。！？?、；;]{2,12}?)\s*(?:附近|周边|周围|坐车|乘车|换乘|吃|逛逛|玩|买|住)/u.exec(
      query,
    );
  return match?.[1]?.replace(anchorPrefixPattern, '').trim() || undefined;
}

/** 从用户上一轮原话里取地名锚点；预检卡片和网页操作措辞不参与。 */
function findPreviousUserAnchor(queries: string[] | undefined): string | undefined {
  for (const query of [...(queries ?? [])].reverse()) {
    const explicitAnchor = extractNearbyAnchor(query) ?? extractPlaceVisitAnchor(query);
    if (explicitAnchor && !isSelfAnchor(explicitAnchor)) {
      return explicitAnchor;
    }
    const bareAnchor = extractBarePlaceAnchor(query);
    if (bareAnchor && !isSelfAnchor(bareAnchor)) {
      return bareAnchor;
    }
  }
  return undefined;
}

/** “市府广场”“市府广场在哪”这类裸地名原话也能作为下一轮周边锚点。 */
function extractBarePlaceAnchor(query: string): string | undefined {
  const compact = query
    .replace(/[\s\u3000，。！？?、；;：:（）()]/gu, '')
    .replace(/^(?:请问|问一下|想问)/u, '');
  const candidate = compact
    .replace(/(?:在哪里|在哪|怎么走|怎么去|如何走|怎么坐车|位置)$/u, '')
    .trim();
  if (candidate.length < 2 || candidate.length > 12) {
    return undefined;
  }
  // 带班次、票务、疑问或自我指代的原话不是裸地名，不能当地名锚点。
  if (
    /(?:几点|班次|首班|末班|多久|多远|票价|多少钱|怎么|什么|哪|是否|能不能|可以|附近|周边|周围|我|这里|那里)/u.test(
      candidate,
    )
  ) {
    return undefined;
  }
  return /^[\p{Script=Han}A-Za-z0-9·]+$/u.test(candidate) ? candidate : undefined;
}

/** 上一轮引用只在没有用户原话时兜底；预检卡片（地图/当前位置）不能当锚点。 */
const anchorReferenceSourcePattern = /^(?:地点|周边|沿线|站点|线路)$/u;

function findPreviousReferenceAnchor(
  references: Array<{ title: string; source: string }> | undefined,
): string | undefined {
  for (const reference of [...(references ?? [])].reverse()) {
    if (!anchorReferenceSourcePattern.test(reference.source.trim())) {
      continue;
    }
    let title = reference.title.trim();
    if (reference.source === '站点' && title.includes(' · ')) {
      title = title.split(' · ').at(-1)?.trim() ?? title;
    }
    title = title
      .replace(/\s*发车时刻$/u, '')
      .replace(/(?:附近|周边|沿线)$/u, '')
      .trim();
    if (title.length >= 2 && title.length <= 20) {
      return title;
    }
  }
  return undefined;
}

function findPageAnchor(
  query: string,
  page: AssistantPageContext | undefined,
  highlights: AssistantPageHighlight[] | undefined,
  allowImplicit: boolean,
): AssistantPageHighlight | undefined {
  const list = highlights ?? page?.highlights ?? [];
  if (list.length === 0) {
    return undefined;
  }

  const mentioned = list.find(
    (highlight) => highlight.title.length >= 2 && query.includes(highlight.title),
  );
  if (mentioned) {
    return mentioned;
  }
  if (allowImplicit || /这里|这儿|这附近|当前|这个|这条/u.test(query)) {
    return list[0];
  }
  return undefined;
}

function createResult(
  intent: AssistantIntent,
  confidence: AssistantIntentConfidence,
  reasonCode: string,
  overrides: Partial<Omit<AssistantIntentResult, 'intent' | 'confidence' | 'reasonCode'>> = {},
): AssistantIntentResult {
  return {
    intent,
    confidence,
    needsAccount: false,
    needsLocation: false,
    needsProfile: false,
    privateOnly: false,
    toolHints: [],
    reasonCode,
    ...overrides,
  };
}

function normalizeQuery(value: string): string {
  return value.replace(/[\s\u3000]+/g, ' ').trim();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
