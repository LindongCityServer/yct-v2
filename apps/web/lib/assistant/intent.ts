import { metroAnnouncementNetworks } from '../data/metro-announcement-networks';
import type {
  AssistantNavigationContext,
  AssistantPageContext,
  AssistantPageHighlight,
} from './chat';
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
  | 'navigation_status'
  | 'unknown';

/** 附近检索的锚点来源；导航页的“我附近/终点附近”不能用账号最后位置兜底。 */
export type AssistantNearbyAnchorMode = 'self' | 'navigation-current' | 'navigation-destination';

/**
 * 导航页路径判定：`/map/navigate`（允许部署 basePath 前缀与末尾斜杠）。
 * 只有这个路径上的 `page.navigation` 才会被意图层、提示词与只读工具采用。
 */
export function isAssistantNavigationPagePath(pathname: string | undefined): boolean {
  const normalized = (pathname ?? '').trim().replace(/\/+$/u, '');
  return (
    normalized === '/map/navigate' ||
    normalized === 'map/navigate' ||
    normalized.endsWith('/map/navigate')
  );
}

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

// ── 导航页（/map/navigate）状态问句 ───────────────────────────────────────────
// 语音转写经常没有标点、句子很短，所以规则统一作用在去掉标点的 spokenQuery 上；
// 这些规则只在 page.pathname === '/map/navigate' 且 page.navigation 有效时启用，
// 无导航上下文的现有意图分类不受影响。

/** “我走到哪/到哪了/现在是什么路/我在哪条路”等位置类问句。 */
const navigationPositionPattern =
  /(?:我)?(?:现在|目前)?(?:走|开|骑|行)?到(?:哪|哪里|哪儿|什么地方|什么位置)(?:了|啦|呀|啊)?|我(?:现在|目前)?在(?:哪条|哪一条|什么|哪个)路|(?:当前|现在|目前)(?:是|走的|走在|在)?(?:什么|哪条|哪一条)路|(?:这|当前|现在)(?:是|走的是)(?:哪条|什么)路|(?:正在|现在)?走(?:的)?(?:是)?(?:哪条|什么)路|(?:前面|前方)(?:是|走的是)?(?:什么|哪条|哪一条)路/u;

/** “还剩多远/还有几格/离终点多远/终点还有多远”等剩余距离问句。 */
const navigationRemainingDistancePattern = new RegExp(
  [
    '(?:还|再|剩)(?:有|剩|要)?(?:走|开|骑|行|坐|行驶)?(?:多少|多|几)(?:远|格|米|公里|千米|距离)',
    '(?:还|剩)(?:有|剩)?多少(?:了|啊|呀|呢|吗)?$',
    '(?:离|距|距离)(?:终点站?|目的地)(?:还)?(?:有|剩|需要|要)?(?:多少|多|几)(?:远|格|米|公里|千米|距离)',
    '(?:到|去)(?:终点站?|目的地)(?:还)?(?:有|剩|需要|要)?(?:多少|多|几)(?:远|格|米|公里|千米|距离)',
    '(?:终点站?|目的地)(?:还)?(?:有|剩|需要|要)?(?:多少|多|几)(?:远|格|米|公里|千米|距离)',
    '(?:终点站?|目的地)(?:离我|距我)?(?:还)?(?:有)?(?:多|几)远',
    '(?:还|剩)(?:有|剩)?(?:多|几)远',
    '离我(?:还)?(?:有)?(?:多|几)远',
    '(?:多|几)远(?:能|可以)?到',
  ].join('|'),
  'u',
);

/** “还要多久/多久能到/还有几分钟/什么时候到/还要走多久”等 ETA 问句。 */
const navigationEtaPattern = new RegExp(
  [
    '(?:还|再)(?:要|有|需|得)?(?:多久|几分钟|多少时间|多少分钟|多长时间)',
    '(?:还|再)(?:要|有|需|得)?(?:多|几)(?:久|分钟|小时|时间)',
    '(?:多久|几分钟|多长时间|多少分钟)(?:能|可以)?(?:到|到达)',
    '(?:到|去)(?:终点站?|目的地)(?:还)?(?:有|要|需要|得|用)?(?:多|几)(?:久|分钟|小时)',
    '(?:到|去)(?:终点站?|目的地)(?:还)?(?:有|要|需要|得)?(?:多久|几分钟|多少时间|多少分钟|多长时间)',
    '(?:离|距|距离)(?:终点站?|目的地)(?:还)?(?:有|要|需要)?(?:多久|几分钟|多少时间|多少分钟|多长时间)',
    '(?:要|需要|得|用)(?:多|几)(?:久|分钟|小时|时间)',
    '(?:要|需要|得|用)(?:多久|多长时间|几分钟|多少时间|多少分钟)',
    '(?:要|需要|得)?(?:多久|几分钟)(?:能|可以)?到(?:终点站?|目的地)?',
    '什么时候(?:能|可以)?(?:到|到达)(?:终点站?|目的地)?',
    '(?:还要|还有)(?:走|开|行驶|骑|跑|坐)(?:多|几)(?:久|分钟|小时)',
    '(?:剩|余)(?:下)?(?:多|几)(?:久|分钟|小时)',
    '(?:还|再)(?:要|有)?多久(?:啊|呀|呢|吗)?$',
    '^(?:大概|大约|估计)?(?:还)?(?:要|需)?多久(?:啊|呀|呢|吗)?$',
  ].join('|'),
  'u',
);

/** “下一段/下个路口/往哪转/接下来怎么走/前面左转吗”等下一动作问句。 */
const navigationNextActionPattern = new RegExp(
  [
    '下一段(?:路)?(?:怎么走|往哪走|往哪转|往哪边|是什么|是哪里|是哪|去哪|走哪|呢|啊|呀)?',
    '下个路口(?:怎么走|往哪转|往哪走|往哪边|往哪拐|是什么|是哪个|在哪|呢|啊|呀)?',
    '下一个路口(?:怎么走|往哪转|往哪走|往哪边|往哪拐|是什么|是哪个|在哪|呢|啊|呀)?',
    '下一路口(?:怎么走|往哪转|往哪走)?',
    '下一?个?转弯(?:怎么走|往哪转|怎么转|是什么|呢)?',
    '下一?个?弯(?:怎么走|往哪转|怎么转|是什么|呢)?',
    '接下来(?:怎么走|往哪走|往哪转|往哪边|怎么转|该往哪|是什么|做什么|干嘛|去哪|到哪|呢|啊|呀)',
    '下一步(?:怎么走|往哪走|往哪转|该往哪|是什么|做什么|呢|啊|呀)?',
    '下一动作|下一个动作',
    '现在(?:该)?(?:怎么走|往哪走|往哪转|往哪边|该怎么走|该往哪走|该往哪转)',
    '该往哪(?:走|转|拐|边)|往哪(?:走|转|拐)|往哪边(?:走|转)',
    '怎么(?:转|转弯|拐弯)|要(?:转弯|左转|右转|拐弯)吗|该(?:转弯|左转|右转)了吗|要左转吗|要右转吗|左转吗|右转吗|是左转吗|是右转吗|前面左转吗|前面右转吗|左转还是右转|该左转还是右转',
    '前面(?:怎么走|往哪走|往哪转|怎么转|往哪拐|路口往哪|路口怎么走)',
    '前面路口(?:怎么走|往哪转|往哪走)',
    '(?:到|在|过)路口(?:怎么走|往哪转|往哪走|了吗)',
    '路口(?:怎么走|往哪走|往哪转|往哪拐)',
    '到(?:转弯|路口)了吗',
    '导航(?:现在|目前|接下来)?怎么走',
    '^(?:那)?(?:我)?(?:现在|接下来)?(?:该)?怎么走(?:啊|呀|呢)?$',
  ].join('|'),
  'u',
);

/** “是不是走反了/走错了吗/偏航了吗/这条路线对吗”等偏航/走反问句。 */
const navigationWrongWayPattern =
  /走反|走错|走偏|偏航|跑偏|走岔|偏离(?:路线|方向)?|方向(?:对吗|对不对|错了吗|反了吗|反了没有|错了|反了|不对)|走对(?:了|路)?(?:吗|没|没有)|有没有走对|往回走|回头路|反方向|路线(?:对吗|对不对|错了吗)|这条路(?:对吗|对不对|错了吗)/u;

/** “终点在哪/目的地是哪/终点离我多远/要到哪”等目的地问句。 */
const navigationDestinationPattern = new RegExp(
  [
    '(?:终点站?|目的地)(?:在|是|到)?(?:哪|哪里|哪儿|什么地方|什么位置|啥地方|啥位置)',
    '(?:终点站?|目的地)(?:是|叫)(?:什么|哪里|哪儿|哪个|啥)',
    '(?:终点站?|目的地)(?:是|叫)[^，。！？?]{1,16}(?:吗|嘛|吧|对吧|对吗)',
    '(?:终点站?|目的地)(?:离我|距我)?(?:还)?(?:有)?(?:多|几)远',
    '(?:终点站?|目的地)(?:还)?(?:有|剩)?(?:多少|多|几)(?:远|格|米|距离)',
    '(?:离|距|距离)(?:终点站?|目的地)(?:还)?(?:有|剩)?(?:多少|多|几)(?:远|格|米|距离)',
    '(?:离|距|距离)(?:终点站?|目的地)(?:还)?(?:有|要)?(?:多久|几分钟|多少时间|多少分钟)',
    '(?:到|去)(?:终点站?|目的地)(?:还)?(?:有|要|需要|得)?(?:多|几)(?:远|久|格|米|分钟)',
    '(?:到|去)(?:终点站?|目的地)(?:还)?(?:要|需要|得)?(?:多久|几分钟|多少时间|多少分钟)',
    '(?:我)?(?:现在|接下来)?(?:要|该|会)(?:到|去)(?:哪|哪里|哪儿)(?:啊|呀|呢)?$',
    '接下来(?:去|到)(?:哪|哪里|哪儿)',
  ].join('|'),
  'u',
);

/** “到了吗/到终点了吗/快到了吗/怎么还没到/我到了”等到达问句。 */
const navigationArrivalPattern =
  /(?:到|到达)(?:终点站?|目的地)?(?:了|啦)?(?:吗|没|没有|嘛|么)|快到了吗|快到了没|快到了没有|怎么(?:还)?(?:没|不)到|(?:是不是|是否)(?:已经)?(?:到|到达)(?:了|终点|目的地)|^(?:我)?(?:已经)?(?:到|到达)(?:终点站?|目的地)?(?:了|啦)(?:啊|呀)?$/u;

/** “现在播报关了吗/播报模式是什么/播报是简洁还是详细”等播报状态问句。 */
const navigationVoiceStatusPattern = new RegExp(
  [
    '(?:导航|语音)?播报(?:模式|状态)?(?:现在|当前|目前)?(?:是|为)?(?:什么模式|啥模式|什么状态|啥状态|什么|啥|哪|哪种|开|关|开着|关着|开了|关了|还开着|还在吗|关了吗|开了吗|开着吗|关着吗|是关还是开|是开还是关|简洁|标准|详细|关闭|开启)',
    '(?:现在|当前|目前|导航|语音)(?:的)?(?:语音)?播报(?:是|为|开|关|什么|啥|吗|呢|怎么)',
    '(?:语音|导航|声音)?播报(?:还)?(?:开着|关着|开着吗|关着吗|开了吗|关了吗|还在吗|在吗|有吗|开吗|关吗)',
    '(?:语音|导航)?播报(?:怎么|为什么)(?:关|开)(?:了|着)',
    '(?:语音|声音)(?:播报)?(?:还)?(?:开|关)(?:着|了)?(?:吗|没|没有)',
    '静音(?:了)?(?:吗|没|没有)',
    '(?:语音)?播报(?:模式|状态)(?:呢|啊|呀|吗)?$',
    '(?:什么|啥|哪(?:种|个)?)(?:语音)?播报(?:模式|状态)',
    '播报(?:还)?(?:开|关)(?:着)?(?:吗|没|没有)',
    '(?:开|关)(?:了)?播报(?:吗|没|没有)',
  ].join('|'),
  'u',
);

/** “重新规划了吗/有没有重新规划/自动重新规划开了吗”等重算与自动重规划状态问句。 */
const navigationReplanEventPattern =
  /(?:重新规划|重算)(?:了|过)(?:吗|没|没有)?|(?:重新规划|重算)(?:了吗|过吗|了没有|过没有)|(?:有没有|是否)(?:重新规划|重算)|(?:自动)?重新规划(?:的)?(?:开关|功能)?(?:开了|关了|开着|关着|开了吗|关了吗|开着吗|关着吗|状态|是开还是关|是关还是开)/u;

/** “导航开始了吗/导航暂停了吗/开始导航了吗/导航结束了吗”等运行状态问句。 */
const navigationLifecyclePattern =
  /(?:导航|路线导航)(?:开始|开了|结束|停了|暂停|继续)(?:了)?(?:吗|没|没有)|(?:开始|启动)(?:了)?(?:导航)?(?:了)?(?:吗|没|没有)/u;

/** 导航页帮助问法（实时/模拟区别、怎么重新规划/切换播报/退出等），交给页面指南回答。 */
const navigationHelpMarker =
  /怎么|如何|怎样|为什么|为啥|能不能|能否|可不可以|可以吗|行吗|好吗|在哪|在哪里/u;
const navigationHelpCapability =
  /(?:能|可以)(?:重新规划|换路线|改路线|改目的地|改终点|切换|关掉|关闭|打开|开启|退出|暂停|继续|开始|返回|回到|(?:关|开)(?:掉|闭|启)?(?:播报|语音))/u;
const navigationHelpTopic =
  /播报|语音|声音|问一问|长按|重新规划|自动重新规划|换路线|改路线|改目的地|改终点|切换|模式|退出|暂停|继续|开始导航|导航页|导航模式|实时导航|模拟导航|导航.*怎么用|怎么用.*导航/u;
const navigationModeDifferencePattern =
  /(?:实时|模拟)(?:导航)?(?:和|与|跟|、)?(?:实时|模拟)?导航?(?:有)?(?:什么|啥)?(?:的)?(?:区别|不同|差别)|(?:区别|不同|差别).*(?:实时|模拟)/u;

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

  // 导航页上下文感知：只在网页 /map/navigate 且带有效 navigation 时启用。
  // QQ 渠道不接入导航上下文（服务端也会在归一页面上下文时丢弃 page.navigation）。
  // 状态问句、导航页的附近锚点与动作请求在这里处理；显式其他地点/路线仍走原分支。
  const navigation =
    !input.channel && input.page && isAssistantNavigationPagePath(input.page.pathname)
      ? input.page.navigation
      : undefined;
  if (navigation) {
    const navigationResult = classifyNavigationPageQuestion(query, spokenQuery, navigation);
    if (navigationResult) {
      return navigationResult;
    }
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

  // “你有哪些功能”中的“有哪些”不是地点查询，不能因此被群地图开关拦截。
  if (
    smalltalkPattern.test(spokenQuery) ||
    /^(?:你|机器人)(?:有|支持)(?:什么|哪些)功能(?:啊|呢|呀)?$/u.test(spokenQuery)
  ) {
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
  lindongOff?: boolean;
  hasAccountContext: boolean;
  hasVerifiedAccount?: boolean;
  hasLocation: boolean;
}): AssistantIntentPrecheck | undefined {
  const { result, channel } = input;
  const hasVerifiedAccount = input.hasVerifiedAccount ?? input.hasAccountContext;
  // 导航页状态/附近问题由客户端上报的当前导航上下文提供位置；
  // 即使账号没有最后记录位置（模拟导航、位置暂不可用）也不在预检阶段拦成错误提示。
  const navigationBackedContext =
    result.intent === 'navigation_status' ||
    result.reasonCode === 'nearby.navigation_anchor' ||
    result.reasonCode === 'nearby.navigation_anchor_unavailable' ||
    result.reasonCode === 'public_info.navigation_destination_nearby';

  if (result.accountDataKind) {
    const label = accountDataLabels[result.accountDataKind];
    return {
      text: [
        `问一问暂未接入账号内的${label}查询，不能读取或代查你的${label}。`,
        input.lindongOff
          ? ''
          : '现在可以查询的是公开的线路、站点、地点、班次和运营公告；账号数据请以站内对应页面为准。',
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

  if (result.needsLocation && !input.hasLocation && !navigationBackedContext) {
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
    'nearby.navigation_anchor',
    'nearby.navigation_anchor_unavailable',
    'public_info.place_nearby',
    'public_info.page_anchor',
    'public_info.navigation_destination_nearby',
  ].includes(result.reasonCode);
}

/**
 * 附近检索应使用的锚点：导航页当前附近用导航位置，终点附近用导航终点；
 * 其余返回 self（沿用账号最后位置）或 undefined（显式地点/页面锚点）。
 */
export function resolveAssistantNearbyAnchor(
  result: AssistantIntentResult,
): AssistantNearbyAnchorMode | undefined {
  switch (result.reasonCode) {
    case 'nearby.navigation_anchor':
    case 'nearby.navigation_anchor_unavailable':
      return 'navigation-current';
    case 'public_info.navigation_destination_nearby':
      return 'navigation-destination';
    case 'nearby.self_anchor':
    case 'nearby.implicit_self':
      return 'self';
    default:
      return undefined;
  }
}

/**
 * 需要本人位置的意图才注入当前位置。
 * 群聊也会注入，但调用方必须同时传 locationPrivacy='fuzzy'，只保留附近地名、不输出坐标。
 */
export function shouldInjectCurrentLocation(result: AssistantIntentResult): boolean {
  return result.needsLocation;
}

/**
 * 寒暄、服务器状态和身份问题不需要全站检索；身份资料由 viewer prompt 提供。
 * 导航状态/动作问题直接由“当前导航”上下文回答，不做全站检索，避免慢和无关引用。
 */
export function shouldRunAssistantRetrieval(result: AssistantIntentResult): boolean {
  return !['smalltalk', 'server_status', 'identity', 'navigation_status'].includes(result.intent);
}

/** 寒暄和服务器状态不需要提问者身份；站内帮助仍可借助身份判断是否已绑定。 */
export function shouldInjectViewerProfile(result: AssistantIntentResult): boolean {
  return result.intent !== 'smalltalk' && result.intent !== 'server_status';
}

/** 寒暄、服务器状态和身份问题不需要页面上下文。 */
export function shouldInjectPageContext(result: AssistantIntentResult): boolean {
  return !['smalltalk', 'server_status', 'identity'].includes(result.intent);
}

/**
 * 寒暄不需要工具；保留工具会给“你好”增加无意义的调用概率。
 * 导航状态/动作问题必须依据当前导航上下文作答：不给工具，避免模型调用
 * plan_route/plan_navigation 重新规划或因缺账号位置而失败。
 * 导航页帮助问法由页面指南/站内说明直接回答，也不调用工具。
 */
export function shouldEnableTools(result: AssistantIntentResult): boolean {
  return (
    result.intent !== 'smalltalk' &&
    result.intent !== 'navigation_status' &&
    result.reasonCode !== 'site_help.navigation_help'
  );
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

/**
 * 导航页上下文感知分类。
 * - 返回结果：命中导航页状态/动作/附近锚点；
 * - 返回 null：识别为“显式其他地点/路线的 nearby”，跳过导航状态判断，交给后面的通用分类；
 * - 返回 undefined：不是导航页特化问法，继续走原有分类。
 */
function classifyNavigationPageQuestion(
  query: string,
  spokenQuery: string,
  navigation: AssistantNavigationContext,
): AssistantIntentResult | null | undefined {
  // 1. 明确要求执行动作：不调用工具、不执行，由模型按导航作答规则说明不支持。
  if (isNavigationActionRequest(spokenQuery)) {
    return createResult('navigation_status', 'high', 'navigation_status.action_request', {
      toolHints: [],
    });
  }

  // 2. 附近/周边：导航页优先用导航位置或终点做锚点，不用账号最后位置。
  if (
    nearbyWordPattern.test(query) ||
    nearestWordPattern.test(query) ||
    selfNearbyPattern.test(query)
  ) {
    const routeLike =
      routeActionPattern.test(query) ||
      routeEndpointPattern.test(query) ||
      abbreviatedRoutePattern.test(query);
    if (!routeLike) {
      const nearby = classifyNavigationNearbyQuery(query, navigation);
      if (nearby !== undefined) {
        return nearby;
      }
    }
  }

  // 3. 导航帮助问法（怎么重新规划/怎么切换播报/实时与模拟区别等）：走页面指南与站内说明，
  // 不冒充状态答案，也不走计划新路线的工具分支。
  if (isNavigationHelpQuestion(spokenQuery)) {
    return createResult('site_help', 'medium', 'site_help.navigation_help', {
      toolHints: ['search_site_content'],
    });
  }

  // 4. 导航状态问句；含明确其他地点/路线时交回通用流程，避免“去临东站还有多远”被当成本轮导航。
  if (isNavigationStatusQuery(spokenQuery)) {
    if (mentionsOtherNavigationPlace(spokenQuery, navigation)) {
      return undefined;
    }
    return createResult(
      'navigation_status',
      'high',
      navigation.simulated ? 'navigation_status.simulated' : 'navigation_status.live',
      {
        // 只有实时导航且已经拿到位置时才注入本人账号位置；模拟模式绝不注入真实位置。
        needsLocation: !navigation.simulated && Boolean(navigation.position),
        toolHints: [],
      },
    );
  }

  return undefined;
}

/** 导航页“我附近/附近有什么/终点附近有什么”的锚点分类。 */
function classifyNavigationNearbyQuery(
  query: string,
  navigation: AssistantNavigationContext,
): AssistantIntentResult | null | undefined {
  const selfNearby = selfNearbyPattern.test(query);
  const explicitAnchor = extractNearbyAnchor(query);
  if (!selfNearby && explicitAnchor && !isSelfAnchor(explicitAnchor)) {
    if (!isNavigationDestinationAnchor(explicitAnchor, navigation)) {
      // 例如“临东站附近有什么”：用显式地点锚点，走原有 place_nearby 逻辑。
      return null;
    }
    // 终点/目的地附近（或直接说目的地的名称附近）：以导航终点为锚点，支持坐标型目的地。
    return createResult('public_info', 'high', 'public_info.navigation_destination_nearby', {
      toolHints: ['nearby_places'],
    });
  }

  const hasCurrentAnchor = Boolean(resolveNavigationCurrentAnchorKind(navigation));
  return createResult(
    'nearby',
    selfNearby ? 'high' : 'medium',
    hasCurrentAnchor ? 'nearby.navigation_anchor' : 'nearby.navigation_anchor_unavailable',
    {
      needsAccount: false,
      needsLocation: hasCurrentAnchor && !navigation.simulated && Boolean(navigation.position),
      privateOnly: false,
      toolHints: ['nearby_places'],
    },
  );
}

/** 导航当前位置锚点来源：实时/模拟位置 → 准备态起点 → 已到达终点。 */
function resolveNavigationCurrentAnchorKind(
  navigation: AssistantNavigationContext,
): 'position' | 'origin' | 'destination' | undefined {
  if (navigation.position) {
    return 'position';
  }
  if (navigation.phase === 'prepare') {
    return 'origin';
  }
  if (navigation.phase === 'arrived') {
    return 'destination';
  }
  return undefined;
}

/** “终点附近/目的地附近/直接说终点地名附近”都算导航终点锚点。 */
function isNavigationDestinationAnchor(
  anchor: string,
  navigation: AssistantNavigationContext,
): boolean {
  const normalized = anchor.replace(/\s+/gu, '');
  if (/(?:终点|目的地)/u.test(normalized)) {
    return true;
  }
  const destinationLabel = navigation.destination.label.replace(/\s+/gu, '').trim();
  if (destinationLabel.length < 2) {
    return false;
  }
  return (
    normalized === destinationLabel ||
    normalized.includes(destinationLabel) ||
    destinationLabel.includes(normalized)
  );
}

function isNavigationStatusQuery(spokenQuery: string): boolean {
  return (
    navigationPositionPattern.test(spokenQuery) ||
    navigationRemainingDistancePattern.test(spokenQuery) ||
    navigationEtaPattern.test(spokenQuery) ||
    navigationNextActionPattern.test(spokenQuery) ||
    navigationWrongWayPattern.test(spokenQuery) ||
    navigationDestinationPattern.test(spokenQuery) ||
    navigationArrivalPattern.test(spokenQuery) ||
    navigationVoiceStatusPattern.test(spokenQuery) ||
    navigationReplanEventPattern.test(spokenQuery) ||
    navigationLifecyclePattern.test(spokenQuery)
  );
}

/** 是否在问导航页功能怎么用/怎么操作/实时与模拟区别（而不是问当前状态）。 */
function isNavigationHelpQuestion(spokenQuery: string): boolean {
  if (navigationModeDifferencePattern.test(spokenQuery)) {
    return true;
  }
  if (!navigationHelpMarker.test(spokenQuery) && !navigationHelpCapability.test(spokenQuery)) {
    return false;
  }
  return navigationHelpTopic.test(spokenQuery);
}

/**
 * 用户是否在要求“执行动作”（改目的地/重新规划/播报开关/暂停退出/开始导航/语音导航到某地）。
 * 问“怎么操作/为什么”的帮助问句不算动作请求，仍交给页面指南/工具回答。
 */
function isNavigationActionRequest(spokenQuery: string): boolean {
  if (
    /(?:怎么|如何|为什么|为啥|怎样|在哪|哪里|能不能|能否|可不可以|可以吗|行吗|好吗)/u.test(
      spokenQuery,
    )
  ) {
    return false;
  }
  // “能重新规划吗/可以关播报吗”是在问能力与做法，不是要求立即执行动作。
  if (
    /(?:能|可以)(?:重新规划|换路线|改路线|改目的地|改终点|切换|关掉|关闭|打开|开启|退出|暂停|继续|开始|返回|回到|(?:关|开)(?:掉|闭|启)?(?:播报|语音))/u.test(
      spokenQuery,
    )
  ) {
    return false;
  }
  // “终点改成哪了/导航到哪了/导航到终点了吗”是在问状态，不是要求改目的地。
  if (/(?:改成|改为|换成|换到|设为|设成|改到|调到)(?:哪|哪里|哪儿|什么|啥)/u.test(spokenQuery)) {
    return false;
  }
  if (
    /(?:导航|带我去|送我去)(?:到|去|至)(?:终点|目的地|哪|哪里|哪儿|了|啦|吗|没|没有)/u.test(
      spokenQuery,
    ) ||
    /(?:导航|带我去|送我去)(?:到|去|至).{1,12}(?:了吗|了没|了没有|吗|么|呢)/u.test(spokenQuery)
  ) {
    return false;
  }
  return [
    // 改目的地 / 终点 / 换路线
    /(?:把|将)?(?:导航|当前)?(?:目的地|终点)(?:改|换|设|调整)(?:成|为|到|一下|掉)?/u,
    /(?:改|换|更改|修改|更换)(?:一下|个|一个)?(?:目的地|终点)/u,
    /(?:目的地|终点)(?:改成|改为|换成|换到|设为|设成|改到|调到)/u,
    /(?:换|改|更换|切换)(?:一条|个|条|一下)?(?:路线|路径|方案)/u,
    // 重新规划 / 重算 / 自动重规划开关
    /^(?:请|帮我|帮忙|麻烦|给我|你)?(?:重新|再)(?:规划|计算)(?:一下|下)?(?:路线|路径|导航)?(?:吧|呗|啊|呀)?$/u,
    /^(?:请|帮我|帮忙|麻烦|给我|你)?(?:重算|重新计算)(?:一下|下)?(?:路线|路径|导航)?(?:吧|呗|啊|呀)?$/u,
    /(?:把|将)?(?:自动)?重新规划(?:的)?(?:开关|功能)?(?:关掉|关闭|关一下|打开|开启|开一下|切换)(?:一下)?/u,
    /(?:关闭|关掉|打开|开启|关一下|开一下|切换)(?:一下)?(?:自动)?重新规划(?:的)?(?:开关|功能)?/u,
    // 播报 / 语音开关、切换、暂停
    /(?:把|将)?(?:导航|语音)?播报(?:模式)?(?:关掉|关闭|关一下|打开|开启|开一下|调成|调为|调到|调低|调高|切换|切到|切成|设成|设为|换成)/u,
    /(?:关闭|打开|开启|关掉|开掉|取消|暂停|恢复|静音|切换|调成|调为|调到|设成|设为)(?:一下)?(?:语音|导航|声音)?播报/u,
    /(?:关闭|打开|开启|关掉|开掉|取消|暂停|恢复|静音)(?:一下)?(?:语音|声音)(?:播报)?/u,
    /(?:暂停|恢复|取消|静音)(?:一下)?(?:语音|导航|声音)?播报/u,
    /(?:语音|导航|声音)?播报(?:暂停|恢复|取消|静音)(?:一下)?/u,
    /(?:把|将)[^，。！？?\s]{0,6}(?:播报|语音)[^，。！？?\s]{0,4}(?:开|关)(?:了|掉|一下)(?!吗)/u,
    // 切换实时/模拟模式
    /(?:切换|切到|切成|换成|改成|改为)(?:到)?(?:实时|模拟)(?:导航|模式)?/u,
    /(?:切换|切到|切成)(?:导航)?模式/u,
    // 暂停 / 继续 / 退出 / 返回 / 关闭 / 开始
    /^(?:请|帮我|帮忙|麻烦|给我)?(?:退出|结束|暂停|继续|恢复|停止|返回|回到|关闭|关掉|停掉)(?:一下|下)?(?:当前)?(?:导航|路线导航|路线|导航页|地图|路线规划)(?:吧|呗|啊|呀)?$/u,
    /^(?:请|帮我|帮忙|麻烦|给我)?(?:暂停|继续|恢复)(?:一下|下)?(?:吧|呗|啊|呀)?$/u,
    /^(?:请|帮我|帮忙|麻烦|给我)?(?:退出|结束|停止)(?:一下|下)?(?:吧|呗|啊|呀)?$/u,
    /^(?:把|将)(?:当前)?(?:导航|路线导航)(?:退出|结束|暂停|继续|恢复|停掉|停了|关掉|关了|关闭|停止)(?:一下|下)?(?:吧|呗|啊|呀)?$/u,
    /^(?:请|帮我|麻烦|给我)?(?:开始|启动|重新开始|重播)(?:一下)?(?:(?:模拟|实时|路线)?导航)?(?:吧|呗|啊|呀)?$/u,
    // 语音指定新目的地
    /^(?:请|帮我|麻烦|给我)?(?:导航|带路|带我去|送我去)(?:到|去|至)/u,
    /^(?:请|帮我|麻烦|给我)?(?:带我去|送我去|带路)/u,
  ].some((pattern) => pattern.test(spokenQuery));
}

/**
 * 问句里是否点名了本轮导航起终点以外的地点。
 *
 * 导航问句必须保守：例如本轮去“市政府”，用户问“去临东站还有多远”，
 * 不应拿本轮剩余距离硬答，而应交给通用路线流程。
 */
function mentionsOtherNavigationPlace(
  spokenQuery: string,
  navigation: AssistantNavigationContext,
): boolean {
  const labels = [navigation.origin.label, navigation.destination.label]
    .map((label) => label.replace(/\s+/gu, '').trim())
    .filter((label) => label.length >= 2);
  const tokens = new Set<string>();
  const patterns = [
    /(?:从|由)([^，。！？?\s]{2,16}?)(?:到|去|往|前往|去往)/u,
    /(?:去|到|往|前往|去往)([^，。！？?\s]{2,16}?)(?=怎么|还有|还剩|还要|要|需要|多远|多久|几格|几分钟|路线|经过|附近|$)/u,
    /(?:离|距|距离)([^，。！？?\s]{2,16}?)(?=还有|还剩|还要|要|需要|有多远|多远|多久|几格|几分钟|$)/u,
    /^([^，。！？?\s]{2,16}?)(?:还有|还剩|还要|要|需要|离我|距我)/u,
    /([^，。！？?\s]{2,16}?)(?:离我|距我)(?:还)?(?:有)?(?:多|几)/u,
  ];
  for (const pattern of patterns) {
    const match = pattern.exec(spokenQuery);
    for (const group of match?.slice(1) ?? []) {
      if (group) {
        tokens.add(group);
      }
    }
  }
  return [...tokens].some((token) => {
    const normalized = token.replace(/\s+/gu, '');
    if (!normalized) {
      return false;
    }
    if (
      labels.some(
        (label) => normalized === label || normalized.includes(label) || label.includes(normalized),
      )
    ) {
      return false;
    }
    if (/(?:哪|什么|啥|几|多少|怎么|多远|多久|吗|呢|吧|啊|呀|嘛|没)/u.test(normalized)) {
      return false;
    }
    if (
      /(?:终点|目的地|当前位置|导航位置|模拟位置|起点|路口|前面|前方|这里|这儿|这边|我这|我们|我|导航|路线)/u.test(
        normalized,
      )
    ) {
      return false;
    }
    return true;
  });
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
