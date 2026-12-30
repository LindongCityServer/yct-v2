'use client';

import type { OperationsEarlyEntry } from '@yct/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';

const SECOND_MS = 1_000;
const REFRESH_RETRY_MS = 1_000;
/** 浏览器 setTimeout 的上限（约 24.8 天），更大的延时会被当作 0 立即触发。 */
const MAX_TIMEOUT_MS = 2_147_483_647;
/** 同一轮刷新内 focus / visibilitychange / online 可能同时触发，合并短时间内的重复补刷。 */
const WAKE_REFRESH_COOLDOWN_MS = 400;

type Translate = ReturnType<typeof useI18n>['t'];

function parseReleaseTime(value: string): number | undefined {
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : undefined;
}

/**
 * 预计发布时间按站点时区格式化，避免服务端与浏览器时区不同造成 hydration 不一致。
 * 非法时间退回原始字符串，不抛出异常。
 */
function formatPublishDate(value: string, locale: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Shanghai',
  }).format(date);
}

function splitRemaining(remainingMs: number) {
  // 向上取整：未到点时不会提前显示 00:00:00，到点后直接切换为刷新状态。
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / SECOND_MS));
  return {
    days: Math.floor(totalSeconds / 86_400),
    hours: Math.floor((totalSeconds % 86_400) / 3_600),
    minutes: Math.floor((totalSeconds % 3_600) / 60),
    seconds: totalSeconds % 60,
  };
}

function padUnit(value: number): string {
  return String(value).padStart(2, '0');
}

/**
 * 以 serverNow（服务端响应 generatedAt）为锚点的发布时钟。
 *
 * - 首帧（SSR + 首次 hydration）只做 releaseAt - serverNow 的静态计算，两端输出一致；
 * - 挂载后以 performance.now() 单调锚点估算已过时间，不受本机时钟偏差影响；
 * - 最早条目到点时触发 router.refresh()，此后约每秒重试；组件卸载后停止；
 * - visibilitychange（可见）/ online / focus 且已到点时立即补刷；
 * - 服务端传回新的 serverNow 时按新锚点重新计时（同一 serverNow 不重建锚点，避免回跳）。
 *
 * 首页未发布入口不展示倒计时（display=false）：只按发布日期安排一次到点提醒，不做每秒
 * 状态更新，到点由同一套刷新循环处理；详情页倒计时占位（display=true）才逐秒驱动显示。
 * 列表只调用本 hook 一次，由同一条定时链与同一个刷新循环调度全部条目。
 */
function useReleaseClock(deadlines: readonly number[], serverNow: string, display = false): number {
  const router = useRouter();
  const earliestDeadline = deadlines.length > 0 ? Math.min(...deadlines) : 0;
  // 契约保证 serverNow 合法；仅当数据异常时退化为“已到点”，交给刷新重试恢复。
  const serverNowMs = parseReleaseTime(serverNow) ?? earliestDeadline;

  const [clock, setClock] = useState({ serverNowMs, nowMs: serverNowMs });
  // 服务端传回新的 serverNow 时，先按静态值渲染，再由 effect 以新锚点接续。
  const nowMs = clock.serverNowMs === serverNowMs ? clock.nowMs : serverNowMs;

  const anchorRef = useRef<{ serverNowMs: number; perfMs: number } | null>(null);
  const reached = nowMs >= earliestDeadline;
  const latestRef = useRef({ serverNowMs, earliestDeadline, reached });
  latestRef.current.serverNowMs = serverNowMs;
  latestRef.current.earliestDeadline = earliestDeadline;
  latestRef.current.reached = reached;

  // 单调锚点：只在 serverNow 变化（新响应）时重建；同一 serverNow 下保留原锚点。
  useEffect(() => {
    anchorRef.current = { serverNowMs, perfMs: performance.now() };
    setClock({ serverNowMs, nowMs: serverNowMs });
    return () => {
      anchorRef.current = null;
    };
  }, [serverNowMs]);

  // 到点计时：display=true 时每秒更新显示，并把最后一次更新对齐到发布日期；
  // display=false 时不在每秒重渲染，只在最早发布时刻把时钟翻到 reached，驱动刷新。
  useEffect(() => {
    if (reached) {
      return undefined;
    }

    let timer = 0;
    const tick = () => {
      const anchor = anchorRef.current;
      if (!anchor || anchor.serverNowMs !== serverNowMs) {
        return;
      }
      const estimate = anchor.serverNowMs + (performance.now() - anchor.perfMs);
      if (estimate >= earliestDeadline) {
        // 钉在发布时刻：定时器即使略早触发，也保证 reached 立即翻转并进入刷新。
        setClock({ serverNowMs, nowMs: Math.max(estimate, earliestDeadline) });
        return;
      }
      if (display) {
        setClock({ serverNowMs, nowMs: estimate });
      }
      const delayMs = display
        ? Math.min(SECOND_MS, earliestDeadline - estimate)
        : earliestDeadline - estimate;
      timer = window.setTimeout(tick, Math.min(Math.max(0, delayMs), MAX_TIMEOUT_MS));
    };
    const remainingMs = Math.max(0, earliestDeadline - serverNowMs);
    const firstDelayMs = display ? Math.min(SECOND_MS, remainingMs) : remainingMs;
    timer = window.setTimeout(tick, Math.min(firstDelayMs, MAX_TIMEOUT_MS));
    return () => window.clearTimeout(timer);
  }, [display, earliestDeadline, reached, serverNowMs]);

  // 到点后的刷新调度。deps 只随“是否到点”翻转，serverNow 更新不会重建重试循环，
  // 避免刷新响应反复触发立即刷新形成风暴。
  useEffect(() => {
    let retryTimer = 0;
    let lastRefreshAt = Number.NEGATIVE_INFINITY;

    const refreshOnce = () => {
      lastRefreshAt = performance.now();
      router.refresh();
    };
    const startRetry = () => {
      refreshOnce();
      retryTimer = window.setInterval(refreshOnce, REFRESH_RETRY_MS);
    };
    const handleWake = () => {
      if (document.visibilityState === 'hidden') {
        return;
      }
      const anchor = anchorRef.current;
      if (!anchor || anchor.serverNowMs !== latestRef.current.serverNowMs) {
        return;
      }
      const estimate = anchor.serverNowMs + (performance.now() - anchor.perfMs);
      if (estimate < latestRef.current.earliestDeadline) {
        return;
      }
      if (!latestRef.current.reached) {
        // 后台期间已到点：先同步时钟让 reached 翻转，下一轮 effect 会立即刷新。
        setClock({ serverNowMs: anchor.serverNowMs, nowMs: estimate });
        return;
      }
      if (performance.now() - lastRefreshAt < WAKE_REFRESH_COOLDOWN_MS) {
        return;
      }
      window.clearInterval(retryTimer);
      startRetry();
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        handleWake();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWake);
    window.addEventListener('online', handleWake);

    if (reached) {
      startRetry();
    }

    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWake);
      window.removeEventListener('online', handleWake);
      window.clearInterval(retryTimer);
    };
  }, [reached, router]);

  return nowMs;
}

function CountdownUnit({ value, unit }: { value: number; unit: string }) {
  return (
    <span className="operations-release-countdown-unit">
      <span className="operations-release-countdown-value">{padUnit(value)}</span>
      {unit}
    </span>
  );
}

/** 详情页倒计时：一行简洁的“距离发布 00天 00时 00分 00秒”，不做方盒/分格。 */
function ReleaseCountdownLine({ remainingMs, t }: { remainingMs: number; t: Translate }) {
  const { days, hours, minutes, seconds } = splitRemaining(remainingMs);
  const ariaLabel = t('operations.earlyEntry.countdownAria', { days, hours, minutes, seconds });

  return (
    <div
      className="operations-release-countdown"
      role="timer"
      aria-live="off"
      aria-label={ariaLabel}
      data-state="counting"
    >
      <span className="operations-release-countdown-label" aria-hidden="true">
        {t('operations.earlyEntry.remaining')}
      </span>
      <span className="operations-release-countdown-time" aria-hidden="true">
        <CountdownUnit value={days} unit={t('operations.earlyEntry.unit.day')} />
        <CountdownUnit value={hours} unit={t('operations.earlyEntry.unit.hour')} />
        <CountdownUnit value={minutes} unit={t('operations.earlyEntry.unit.minute')} />
        <CountdownUnit value={seconds} unit={t('operations.earlyEntry.unit.second')} />
      </span>
    </div>
  );
}

/** 到点后的状态：文字 + 小 spinner 共同表达，不单靠颜色。 */
function ReleaseRefreshing({ t }: { t: Translate }) {
  return (
    <div
      className="operations-release-countdown is-refreshing"
      role="status"
      aria-live="polite"
      data-state="refreshing"
    >
      <span className="operations-release-spinner" aria-hidden="true" />
      <span>{t('operations.earlyEntry.refreshing')}</span>
    </div>
  );
}

function ReleaseStatus({
  deadlineMs,
  nowMs,
  t,
}: {
  deadlineMs: number;
  nowMs: number;
  t: Translate;
}) {
  if (nowMs >= deadlineMs) {
    return <ReleaseRefreshing t={t} />;
  }
  return <ReleaseCountdownLine remainingMs={deadlineMs - nowMs} t={t} />;
}

/**
 * 首页未发布入口：卡片结构与正式资讯卡片一致，直接作为 .operations-feed-list 的子项渲染；
 * 不展示倒计时，只以 publishAt 作为到点刷新锚点，到点自动刷新成正式卡片。
 */
function EarlyEntryListBody({
  entries,
  serverNow,
}: {
  entries: OperationsEarlyEntry[];
  serverNow: string;
}) {
  const { t, locale } = useI18n();
  // 无效 publishAt 归零：该条目立即进入刷新重试，等待服务端下一轮响应修正。
  const deadlines = entries.map((entry) => parseReleaseTime(entry.publishAt) ?? 0);
  useReleaseClock(deadlines, serverNow);

  return (
    <>
      {entries.map((entry) => {
        const publishDate = formatPublishDate(entry.publishAt, locale);
        return (
          <Link
            className="operations-feed-item is-unpublished"
            href={appPath(`/operations/${encodeURIComponent(entry.id)}`)}
            aria-label={t('operations.earlyEntry.cardAria', { date: publishDate })}
            key={entry.id}
          >
            <div className="feed-item-cover" aria-hidden="true">
              <span className="material-symbols-outlined">article</span>
            </div>
            <div className="feed-item-copy">
              <div className="feed-item-meta">
                <span className="feed-item-unpublished">{t('operations.earlyEntry.badge')}</span>
                <span>{t('operations.earlyEntry.publishAt', { date: publishDate })}</span>
              </div>
              <h2>{t('operations.earlyEntry.title')}</h2>
              <p>{t('operations.earlyEntry.description')}</p>
            </div>
          </Link>
        );
      })}
    </>
  );
}

/**
 * 首页“未发布”入口列表。只消费 id / publishAt / serverNow，
 * 不读取也不渲染标题、摘要、封面等未公开内容；不展示倒计时。
 */
export function OperationsEarlyEntryList({
  entries,
  serverNow,
}: {
  entries: OperationsEarlyEntry[];
  serverNow: string;
}) {
  if (entries.length === 0) {
    return null;
  }

  return <EarlyEntryListBody entries={entries} serverNow={serverNow} />;
}

/**
 * 详情页未发布占位：沿用正式详情的文章头部排版（.operation-detail / .operation-detail-header），
 * 下方只留一行简洁倒计时；到点自动刷新进入正式内容。
 */
export function OperationReleaseGate({
  entry,
  serverNow,
}: {
  entry: OperationsEarlyEntry;
  serverNow: string;
}) {
  const { t, locale } = useI18n();
  const deadlineMs = parseReleaseTime(entry.publishAt) ?? 0;
  const nowMs = useReleaseClock([deadlineMs], serverNow, true);
  const publishDate = formatPublishDate(entry.publishAt, locale);

  return (
    <article
      className="operation-detail operation-release-gate"
      aria-label={t('operations.earlyEntry.gateAria')}
    >
      <header className="operation-detail-header">
        <div className="feed-item-meta">
          <span className="feed-item-unpublished">{t('operations.earlyEntry.badge')}</span>
          <span>{t('operations.earlyEntry.publishAt', { date: publishDate })}</span>
        </div>
        <h1>{t('operations.earlyEntry.title')}</h1>
        <p>{t('operations.earlyEntry.description')}</p>
      </header>
      <ReleaseStatus deadlineMs={deadlineMs} nowMs={nowMs} t={t} />
    </article>
  );
}
