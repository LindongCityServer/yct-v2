/**
 * 实时导航（位置驱动 seek）的纯配置常量。
 *
 * 设计依据：docs/MAP_NAVIGATION_LIVE_AND_ASK_PLAN.md（v3）§3.2–§3.4。
 * 这里只放客户端纯逻辑会消费的阈值：轮询/新鲜度、偏航滞回、到达围栏、
 * 大跳/走反/速度/朝向、语音倍率、自动重规划策略。
 * 不依赖 React、DOM、网络或服务端模块；BDSLM 实测/实机调优后改本文件即可。
 *
 * 2026-12-16 在线走位实测（单人在线 148.6s / 124 次约 1s 采样，见设计文档 §8.5）：
 * BDSLM 移动时约 4.8–8.4s 更新一次（中位 4.85s），单次步长中位约 53 格、最大 115.5 格，
 * HTTP 平均约 184ms；因此保留 poll 3s / cache 2.5s / warn 15s / stale 30s 与当前偏航/到达/大跳初值。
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
  /** 位置新鲜度：≤ warnAfterMs 新鲜；warnAfterMs–staleAfterMs 警告；> staleAfterMs 过期。 */
  readonly freshness: {
    readonly warnAfterMs: number;
    readonly staleAfterMs: number;
  };
  /** 偏航滞回阈值（格）：步行 16/8，打车 30/15；连续 confirmFixes 个新鲜 fix 才进入。 */
  readonly offRoute: {
    readonly walk: LiveOffRouteThresholds;
    readonly taxi: LiveOffRouteThresholds;
    /** 连续满足“垂距 > enterDistance”的新鲜 fix 数；陈旧/离线 fix 不计数。 */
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
    /** 两次自动重算的最小间隔（ms）；设计建议 20–30s，取 25s。 */
    readonly cooldownMs: number;
    /** 滑动窗口内最多自动重算次数。 */
    readonly maxAttempts: number;
    /** 滑动窗口长度（ms）：5 分钟最多 3 次。 */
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
  pollMs: 3000,
  freshness: {
    warnAfterMs: 15_000,
    staleAfterMs: 30_000,
  },
  offRoute: {
    walk: { enterDistance: 16, exitDistance: 8 },
    taxi: { enterDistance: 30, exitDistance: 15 },
    confirmFixes: 2,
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
  },
  progressDecreasedEpsilon: 0.5,
  voiceSpeedRate: {
    min: 0.25,
    max: 4,
  },
  replan: {
    cooldownMs: 25_000,
    maxAttempts: 3,
    windowMs: 300_000,
    requestTimeoutMs: 8000,
    failureBackoffMs: 60_000,
  },
};

/** 按出行方式取偏航滞回阈值；未知/缺省按步行处理。 */
export function getLiveOffRouteThresholds(
  mode: LiveNavigationMode | undefined,
  config: LiveNavigationConfig = LIVE_NAVIGATION_CONFIG,
): LiveOffRouteThresholds {
  return mode === 'taxi' ? config.offRoute.taxi : config.offRoute.walk;
}
