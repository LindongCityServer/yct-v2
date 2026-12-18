/**
 * 实时导航（位置驱动 seek）的纯配置常量。
 *
 * 设计依据：docs/MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md（v3）§3.2–§3.4。
 * 这里只放客户端纯逻辑会消费的阈值：轮询/新鲜度、偏航滞回、到达围栏、
 * 大跳/走反/速度/朝向、语音倍率、自动重规划策略。
 * 不依赖 React、DOM、网络或服务端模块；BDSLM 实测/实机调优后改本文件即可。
 *
 * BDSLM 的 `getPlayerMarkers` 返回的是插件内存里最近一次 `updateMarkers()` 的快照：
 * 源码 `BDSLM/markers.cpp` 用 `Schedule::repeat(updateMarkers, 20)`（20 tick，正常 20 TPS 下约 1s；
 * 没有配置项可调，实际间隔受服务端 TPS/构建影响）。2026-12-16 单人在线走位实测移动时约
 * 4.8–8.4s 才看到坐标变化（中位 4.85s），单次步长中位约 53 格、最大 115.5 格，HTTP 平均约 184ms。
 * 因此用户反馈后调整：客户端自适应轮询（移动中 5s，连续两次没看到坐标变化或不可用/失败时 15s；
 * BDSLM 响应不代表坐标刚更新）、惯性/视觉减速 20s、视觉位置沿规划路径切线外推（不再跟随当前实际朝向）；
 * warn 20s / stale 30s 容忍慢响应/失败。偏航确认保持 1 个新鲜 fix 即进入并立即自动重算。
 * 多人/部分名单、打车/载具实机仍待后续验证。
 */

export type LiveNavigationMode = 'walk' | 'taxi';

export interface LiveOffRouteThresholds {
  /** 离路线垂距超过该值（格）才进入偏航候选。 */
  enterDistance: number;
  /** 已偏航后，垂距回到该值（格）及以下才退出偏航。 */
  exitDistance: number;
}

export interface LiveNavigationConfig {
  /** 客户端实时位置轮询间隔（ms）；页面隐藏时暂停，恢复可见立即刷新。 */
  readonly pollMs: number;
  /**
   * 移动中的下一轮间隔（ms）；连续两次新鲜坐标都没变化时才退回 pollMs。
   * BDSLM 约 20 tick 刷新一次（实测移动时中位约 4.85s），移动中按 5s 轮询可把
   * “位置变化→客户端收到”的相位延迟从最多 15s 降到约 5s；单次重复坐标可能是
   * 轮询相位撞上刷新前，不能立刻判静止；两次都没变化才退回 pollMs，避免之前反馈的
   * “BDSLM 只返回旧坐标却 3s 一次白轮询”。
   */
  readonly movingPollMs: number;
  /** 位置新鲜度：≤ warnAfterMs 新鲜；warnAfterMs–staleAfterMs 警告；> staleAfterMs 过期。 */
  readonly freshness: {
    readonly warnAfterMs: number;
    readonly staleAfterMs: number;
  };
  /** 偏航阈值（格）：步行 16/8，打车 30/15；满足 confirmFixes 个新鲜 fix 才进入。 */
  readonly offRoute: {
    readonly walk: LiveOffRouteThresholds;
    readonly taxi: LiveOffRouteThresholds;
    /** 满足“垂距 > enterDistance”的新鲜 fix 数（默认 1，精确游戏坐标）；陈旧/离线 fix 不计数。 */
    readonly confirmFixes: number;
  };
  /** 到达围栏：到路线终点（最后 leg 最后一点）的直线距离。 */
  readonly arrival: {
    /** 常规到达半径（格）：连续 confirmFixes 个新鲜 fix 才算到达。 */
    readonly radius: number;
    /** 一次确认半径（格）：进入该半径时 1 个新鲜 fix 即可确认到达。 */
    readonly singleConfirmRadius: number;
    /** 常规半径内需要的连续新鲜 fix 数。 */
    readonly confirmFixes: number;
  };
  /** 投影搜索窗口（格）：有上次距离 hint 时只在该窗口内找投影，避免折返/并行/自交跳段。 */
  readonly projection: {
    readonly windowMeters: number;
  };
  /** 大跳/载具判定：位移或进度跳变超过阈值视为“位置跳变”，先做全局投影再决定 seek/偏航。 */
  readonly jump: {
    /** 相邻 fix 直线位移超过该值（格）即视为大跳候选。 */
    readonly minDisplacement: number;
    /** 相对上次进度的投影跳变超过该值（格）也视为大跳候选（如抄近路跨过折返）。 */
    readonly minProgressDelta: number;
  };
  /** 朝向估计：相邻 fix 位移达到该值（格）才用移动方向，否则回退路线切线。 */
  readonly heading: {
    readonly minDisplacement: number;
  };
  /** 疑似走反（仅提示，不反转导航）。 */
  readonly wrongWay: {
    /** 相邻 fix 最小位移（格）；静止/轻微抖动不判。 */
    readonly minDisplacement: number;
    /** 进度相对上次明显回退的最小格数。 */
    readonly minProgressRegression: number;
    /** 位移方向与投影处路线切线的余弦阈值；≤ 该值视为方向相反。 */
    readonly maxDirectionCos: number;
    /** 连续满足条件的 fix 数（默认 1；实机抖动大可调为 2）。 */
    readonly confirmFixes: number;
  };
  /** 速度估算：位移 / 时间间隔，按出行方式做上限 clamp。 */
  readonly speed: {
    readonly minKmh: number;
    readonly maxWalkKmh: number;
    readonly maxTaxiKmh: number;
    /** 间隔小于该值（ms）视为时间戳异常，速度返回 undefined。 */
    readonly minIntervalMs: number;
    /** 间隔大于该值（ms）视为间隔异常，速度返回 undefined。 */
    readonly maxIntervalMs: number;
    /**
     * 位置源刷新可能快于实际坐标更新：同一坐标重复返回时沿用上次非零速度的窗口（ms）。
     * 超过该窗口仍无位移才视为静止（0），避免大部分时间把速度显示成 0。
     */
    readonly holdMs: number;
    /** 位移小于该值（格）视为坐标未变化，不重新起算速度。 */
    readonly samePositionEpsilon: number;
  };
  /** 判定 progressDecreased 的最小回退格数，避免 0.1 格抖动误报。 */
  readonly progressDecreasedEpsilon: number;
  /** 语音倍率 = 实际速度 / 当前 leg 规划平均速度，clamp 范围。 */
  readonly voiceSpeedRate: {
    readonly min: number;
    readonly max: number;
  };
  /** 自动重新规划策略。 */
  readonly replan: {
    /** 两次自动重算的最小间隔（ms）。 */
    readonly cooldownMs: number;
    /** 滑动窗口内最多自动重算次数（成功后清零尝试预算，避免多次偏航后失效）。 */
    readonly maxAttempts: number;
    /** 滑动窗口长度（ms）：默认 5 分钟最多 20 次。 */
    readonly windowMs: number;
    /** 重算请求超时（ms）；超时由调用方按失败处理。 */
    readonly requestTimeoutMs: number;
    /** 失败后的额外退避（ms）；比普通冷却更长，避免反复自动重试。 */
    readonly failureBackoffMs: number;
  };
}

/**
 * 实时导航默认阈值（与设计定稿 v3 §3.2–§3.4 对齐）。
 * 大跳取“位移 > 120 格或进度跳变 > 80 格”；走反默认 1 次强证据即“疑似”，可改大 confirmFixes 降噪。
 */
export const LIVE_NAVIGATION_CONFIG: LiveNavigationConfig = {
  // BDSLM 响应可能只是返回同一份旧坐标；移动中 5s（贴近约 4.85s 的刷新中位数），
  // 连续两次没看到坐标变化或不可用时退回 15s + 20s 惯性/视觉减速。
  pollMs: 15_000,
  movingPollMs: 5_000,
  freshness: {
    // 15s 轮询下，正常周期结束前年龄约 15s；20s 才警告（一次失败/慢响应），30s 过期（约两次失败）。
    warnAfterMs: 20_000,
    staleAfterMs: 30_000,
  },
  offRoute: {
    // 位置源是精确游戏坐标：一次越过走廊阈值即可确认偏航，驾驶中立即自动重算，
    // 不再等第二个 fix（BDSLM 平均约 5s 更新一次，等第二次会明显延迟）。
    walk: { enterDistance: 16, exitDistance: 8 },
    taxi: { enterDistance: 30, exitDistance: 15 },
    confirmFixes: 1,
  },
  arrival: {
    radius: 10,
    singleConfirmRadius: 5,
    confirmFixes: 2,
  },
  projection: {
    windowMeters: 150,
  },
  jump: {
    minDisplacement: 120,
    minProgressDelta: 80,
  },
  heading: {
    minDisplacement: 4,
  },
  wrongWay: {
    minDisplacement: 4,
    minProgressRegression: 3,
    maxDirectionCos: -0.5,
    confirmFixes: 1,
  },
  speed: {
    minKmh: 0,
    maxWalkKmh: 30,
    maxTaxiKmh: 200,
    minIntervalMs: 500,
    maxIntervalMs: 120_000,
    holdMs: 20_000,
    samePositionEpsilon: 0.01,
  },
  progressDecreasedEpsilon: 0.5,
  voiceSpeedRate: {
    min: 0.25,
    max: 4,
  },
  replan: {
    // 驾驶中不宜要求手动操作：成功后清零尝试预算，失败后较快自动重试。
    cooldownMs: 10_000,
    maxAttempts: 20,
    windowMs: 300_000,
    requestTimeoutMs: 15_000,
    failureBackoffMs: 15_000,
  },
};

/** 按出行方式取偏航滞回阈值；未知/缺省按步行处理。 */
export function getLiveOffRouteThresholds(
  mode: LiveNavigationMode | undefined,
  config: LiveNavigationConfig = LIVE_NAVIGATION_CONFIG,
): LiveOffRouteThresholds {
  return mode === 'taxi' ? config.offRoute.taxi : config.offRoute.walk;
}
