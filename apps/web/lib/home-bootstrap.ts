import type {
  ApiListResponse,
  OperationsFeedResponse,
  OperationsStrongReminderItem,
} from '@yct/contracts';

type Feed = OperationsFeedResponse;
type Reminders = ApiListResponse<OperationsStrongReminderItem>;

/** 上游正常时保留完整首屏；超过同一个等待预算后，沿 RSC 流继续补全，不丢弃慢请求。 */
export async function prepareHomeContent(
  local: Promise<Feed>,
  full: Promise<Feed>,
  reminders: Promise<Reminders>,
  budgetMs = 150,
) {
  let timer: ReturnType<typeof setTimeout>;
  const deadline = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), budgetMs);
  });
  // 即使上游异常也保留本地已发布内容，不让一个失败的补充请求击穿首页。
  const safeFeed = full.catch(() => local);
  const safeReminders = reminders.catch(() => undefined);
  try {
    const [localFeed, readyFeed, readyReminders] = await Promise.all([
      local,
      Promise.race([safeFeed, deadline]),
      Promise.race([safeReminders, deadline]),
    ]);
    // 纯旧站部署没有本地消息时，不将空列表当成真实首屏交给搜索引擎。
    const feed = readyFeed ?? (localFeed.items.length ? localFeed : await safeFeed);
    return {
      feed,
      reminders: readyReminders,
      pendingFeed: feed === localFeed && !readyFeed ? safeFeed : undefined,
      pendingReminders: readyReminders ? undefined : safeReminders,
    };
  } finally {
    clearTimeout(timer!);
  }
}
