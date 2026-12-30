'use client';

import type {
  ApiItemResponse,
  ApiListResponse,
  OperationsEarlyEntry,
  OperationsFeedItem,
  OperationsFeedResponse,
  OperationsServerStatus,
  OperationsStrongReminderItem,
} from '@yct/contracts';
import Link from 'next/link';
import type { CSSProperties, RefObject } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { appPath } from '../lib/app-paths';
import {
  publishServerStatusPanelVisibility,
  subscribeServerStatus,
  type ServerStatusDisplayState,
} from '../lib/client-server-status';
import { useI18n, type CommonMessageKey } from '../lib/client-i18n';
import { IiaRatingTag } from './iia-rating-badge';
import { OperationsEarlyEntryList } from './operations-release-countdown';
import { ProgressiveImage } from './progressive-image';
import { TitleWithBreaks } from './title-with-breaks';
import { Chip } from './ui/chip';
import { EmptyState, Eyebrow } from './ui/status';

const categories = [
  { key: 'all', labelKey: 'operations.category.all', icon: 'select_check_box', tone: 'primary' },
  { key: '通知公告', labelKey: 'operations.category.notice', icon: 'campaign', tone: 'primary' },
  { key: '运营信息', labelKey: 'operations.category.updates', icon: 'article', tone: 'primary' },
  { key: '地铁运营', labelKey: 'operations.category.metro', icon: 'subway', tone: 'metro' },
  { key: '公交运营', labelKey: 'operations.category.bus', icon: 'directions_bus', tone: 'bus' },
  { key: '有轨运营', labelKey: 'operations.category.tram', icon: 'tram', tone: 'tram' },
  { key: '网站公告', labelKey: 'operations.category.site', icon: 'web', tone: 'primary' },
] as const;

const operationsSocialLinks = [
  {
    href: 'https://afdian.com/a/LindongCityServer',
    iconFile: 'afdian.png',
    labelKey: 'operations.social.afdian',
  },
  {
    href: 'https://jq.qq.com/?_wv=1027&k=2ohkcKQI',
    iconFile: 'qq.png',
    labelKey: 'operations.social.qq',
  },
  {
    href: 'https://space.bilibili.com/106279202',
    iconFile: 'bilibili.png',
    labelKey: 'operations.social.bilibili',
  },
  {
    href: 'https://wiki.shangxiaoguan.top/images/d/d2/%E4%B8%B4%E4%B8%9C%E5%BE%AE%E5%BF%97.png',
    iconFile: 'wechat.png',
    labelKey: 'operations.social.wechat',
  },
  {
    href: 'https://pd.qq.com/g/58ocn0s744',
    iconFile: 'qq_pd.png',
    labelKey: 'operations.social.qqChannel',
  },
] as const;

type CategoryKey = (typeof categories)[number]['key'];
type Translate = ReturnType<typeof useI18n>['t'];

const categoryLabelKeyById = new Map<string, CommonMessageKey>(
  categories
    .filter((category) => category.key !== 'all')
    .map((category) => [category.key, category.labelKey]),
);

/** 仅采纳当前导航的结果；补全数据时保留用户选择的分类、焦点及轮播状态。 */
function useHomeSupplement<T>(initial: T, pending?: Promise<T>): T {
  const [result, setResult] = useState<{ request: Promise<T>; value: T }>();
  useEffect(() => {
    if (!pending) return;
    let active = true;
    void pending.then(
      (value) => {
        if (active) setResult({ request: pending, value });
      },
      () => {
        // 网络中断时仍使用首屏数据。
      },
    );
    return () => {
      active = false;
    };
  }, [pending]);
  return result && result.request === pending ? result.value : initial;
}

export function OperationsHome({
  feed: initialFeed,
  reminders,
  pendingFeed,
  pendingReminders,
}: Readonly<{
  feed: OperationsFeedResponse;
  reminders?: ApiListResponse<OperationsStrongReminderItem>;
  pendingFeed?: Promise<OperationsFeedResponse>;
  pendingReminders?: Promise<ApiListResponse<OperationsStrongReminderItem> | undefined>;
}>) {
  const { t } = useI18n();
  const feed = useHomeSupplement(initialFeed, pendingFeed);
  const activeReminders = useHomeSupplement(reminders, pendingReminders)?.items ?? [];
  const [activeCategory, setActiveCategory] = useState<CategoryKey>('all');
  const [activeBannerIndex, setActiveBannerIndex] = useState(0);
  const [carouselPaused, setCarouselPaused] = useState(false);
  const [motionReduced, setMotionReduced] = useState(false);
  const [currentServerStatus, setCurrentServerStatus] =
    useState<ApiItemResponse<OperationsServerStatus>>();
  const [serverStatusDisplayState, setServerStatusDisplayState] =
    useState<ServerStatusDisplayState>('loading');
  const serverStatusPanelRef = useRef<HTMLAnchorElement>(null);
  const now = useMemo(() => Date.now(), [feed]);

  const activeLabel = useMemo(
    () =>
      t(
        categories.find((category) => category.key === activeCategory)?.labelKey ??
          'operations.category.all',
      ),
    [activeCategory, t],
  );

  const sortedItems = useMemo(() => [...feed.items].sort(comparePublishedAtDesc), [feed.items]);
  const filteredItems = useMemo(
    () =>
      sortedItems.filter((item) => activeCategory === 'all' || item.categoryId === activeCategory),
    [activeCategory, sortedItems],
  );
  const currentItems = filteredItems.filter((item) => !isExpiredItem(item, now));
  const expiredItems = filteredItems.filter((item) => isExpiredItem(item, now));
  // 未发布入口没有公开分类，只在“全部”里与正式资讯并排展示，不参与分类筛选。
  const visibleEarlyEntries = activeCategory === 'all' ? feed.earlyEntries : [];
  const bannerItems = useMemo(
    () => selectFeaturedOperationsItems(sortedItems, now),
    [now, sortedItems],
  );

  useEffect(() => {
    setActiveBannerIndex((current) => (current < bannerItems.length ? current : 0));
  }, [bannerItems.length]);

  useEffect(() => {
    if (carouselPaused || motionReduced || bannerItems.length < 2) {
      return undefined;
    }

    const timer = window.setInterval(
      () => setActiveBannerIndex((current) => (current + 1) % bannerItems.length),
      6_500,
    );
    return () => window.clearInterval(timer);
  }, [bannerItems.length, carouselPaused, motionReduced]);

  useEffect(() => {
    const root = document.documentElement;
    const systemMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotionPreference = () => {
      setMotionReduced(
        root.dataset.motion === 'reduced' ||
          (root.dataset.motion !== 'full' && systemMotionQuery.matches),
      );
    };
    const rootObserver = new MutationObserver(updateMotionPreference);

    updateMotionPreference();
    systemMotionQuery.addEventListener('change', updateMotionPreference);
    rootObserver.observe(root, { attributes: true, attributeFilter: ['data-motion'] });
    return () => {
      systemMotionQuery.removeEventListener('change', updateMotionPreference);
      rootObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    // 状态轮询由共享 store 统一负责，首页面板与顶栏胶囊共用同一次请求。
    return subscribeServerStatus((snapshot) => {
      if (snapshot.response) {
        setCurrentServerStatus(snapshot.response);
      }
      setServerStatusDisplayState(snapshot.displayState);
    });
  }, []);

  useEffect(() => {
    const element = serverStatusPanelRef.current;
    if (!element) {
      return undefined;
    }

    // 顶栏会遮住视口上沿，用它的高度收缩观察区域，
    // 面板被顶栏挡住时也算“没有完整可见”。
    const topbarHeight =
      document.querySelector<HTMLElement>('.topbar')?.offsetHeight ||
      Number.parseFloat(
        getComputedStyle(document.documentElement).getPropertyValue('--yct-topbar-height'),
      ) ||
      64;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry) {
          return;
        }
        publishServerStatusPanelVisibility({
          fullyVisible: entry.isIntersecting && entry.intersectionRatio >= 1,
        });
      },
      { threshold: [0, 1], rootMargin: `-${topbarHeight}px 0px 0px 0px` },
    );

    observer.observe(element);
    return () => {
      observer.disconnect();
      publishServerStatusPanelVisibility({ fullyVisible: false });
    };
  }, []);

  const emptyText =
    activeCategory === 'all'
      ? t('operations.emptyAll')
      : t('operations.emptyCategory', { category: activeLabel });

  return (
    <div className="content-stack" aria-labelledby="operations-title">
      <section
        className={bannerItems.length > 1 ? 'hero-panel has-carousel' : 'hero-panel'}
        aria-label={t('operations.featuredAria')}
        onPointerEnter={() => setCarouselPaused(true)}
        onPointerLeave={() => setCarouselPaused(false)}
        onFocusCapture={() => setCarouselPaused(true)}
        onBlurCapture={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setCarouselPaused(false);
          }
        }}
      >
        {bannerItems.length > 0 ? (
          bannerItems.map((item, index) => {
            const isActive = index === activeBannerIndex;
            return (
              <Link
                className={[
                  'hero-feature-link',
                  bannerItems.length > 1 ? 'hero-slide' : '',
                  isActive ? 'is-active' : '',
                  item.coverImageUrl ? '' : 'is-text-only',
                ]
                  .filter(Boolean)
                  .join(' ')}
                href={appPath(`/operations/${encodeURIComponent(item.id)}`)}
                style={
                  {
                    ...buildHeroFallbackStyle(item),
                    '--hero-slide-shift': String(
                      resolveCarouselOffset(index, activeBannerIndex, bannerItems.length),
                    ),
                  } as CSSProperties
                }
                key={item.id}
                aria-hidden={isActive ? undefined : true}
                tabIndex={isActive ? undefined : -1}
              >
                {item.coverImageUrl ? (
                  <ProgressiveImage
                    className="hero-feature-image"
                    src={appPath(item.coverImageUrl)}
                    alt=""
                    loading={isActive ? 'eager' : 'lazy'}
                    decoding="async"
                    deferPlaceholder={!isActive}
                    fetchPriority={isActive ? 'high' : 'low'}
                  />
                ) : null}
                <div className="hero-copy">
                  <div className="hero-meta-row">
                    <Eyebrow as="p">{item.categoryId}</Eyebrow>
                    {item.iiiaRating ? <IiaRatingTag rating={item.iiiaRating} /> : null}
                  </div>
                  <h1 id={isActive ? 'operations-title' : undefined} className="hero-title">
                    <TitleWithBreaks title={item.title} segments={item.titleSegments} />
                  </h1>
                  {!item.coverImageUrl && item.excerpt ? (
                    <p className="hero-summary">{item.excerpt}</p>
                  ) : null}
                </div>
              </Link>
            );
          })
        ) : (
          <div className="hero-copy">
            <Eyebrow as="p">{t('page.operations')}</Eyebrow>
            <h1 id="operations-title">{t('page.operations')}</h1>
            <p className="empty-copy">{t('operations.emptyFeatured')}</p>
          </div>
        )}
        {bannerItems.length > 1 ? (
          <HeroCarouselControls
            activeIndex={activeBannerIndex}
            count={bannerItems.length}
            onSelect={setActiveBannerIndex}
            t={t}
          />
        ) : null}
      </section>

      {activeReminders.length > 0 ? (
        <section className="reminder-panel" aria-label={t('operations.remindersAria')}>
          <div className="reminder-panel-layout">
            <span className="material-symbols-outlined reminder-panel-icon" aria-hidden="true">
              campaign
            </span>
            <div className="reminder-panel-marquee">
              <ReminderTicker items={activeReminders} t={t} />
            </div>
          </div>
        </section>
      ) : null}

      <ServerStatusPanel
        displayState={serverStatusDisplayState}
        response={currentServerStatus}
        panelRef={serverStatusPanelRef}
        t={t}
      />

      <section className="feed-panel" aria-label={t('operations.feedAria')}>
        <div className="operations-feed-toolbar">
          <h2>{t('operations.latestTitle')}</h2>
          {/* 社交入口是运营消息的补充，必须留在资讯工具栏首屏可见，不要下沉到页脚。 */}
          <nav className="operations-social-links" aria-label={t('operations.socialAria')}>
            {operationsSocialLinks.map((link) => (
              <a
                className="operations-social-link"
                href={link.href}
                target="_blank"
                rel="noreferrer"
                aria-label={t(link.labelKey)}
                title={t(link.labelKey)}
                key={link.href}
              >
                <img
                  src={appPath(`/icons/social/${link.iconFile}`)}
                  alt=""
                  aria-hidden="true"
                  loading="lazy"
                  decoding="async"
                  fetchPriority="low"
                />
                <span>{t(link.labelKey)}</span>
              </a>
            ))}
          </nav>
        </div>
        <div
          className="category-strip operations-category-strip"
          aria-label={t('operations.categoryAria')}
        >
          {categories.map((category) => {
            const isActive = activeCategory === category.key;
            return (
              <Chip
                key={category.key}
                tone={category.tone}
                active={isActive}
                icon={category.icon}
                onClick={() => setActiveCategory(category.key)}
              >
                {t(category.labelKey)}
              </Chip>
            );
          })}
        </div>
        {currentItems.length > 0 || expiredItems.length > 0 || visibleEarlyEntries.length > 0 ? (
          <>
            {currentItems.length > 0 || visibleEarlyEntries.length > 0 ? (
              <FeedList
                items={currentItems}
                earlyEntries={visibleEarlyEntries}
                serverNow={feed.meta.generatedAt}
                t={t}
              />
            ) : null}
            {expiredItems.length > 0 ? (
              <details className="expired-feed-group">
                <summary>
                  <span>{t('operations.expired')}</span>
                  <span className="muted">
                    {t('operations.itemCount', { count: expiredItems.length })}
                  </span>
                </summary>
                <FeedList items={expiredItems} t={t} />
              </details>
            ) : null}
          </>
        ) : (
          <EmptyState icon="inbox">
            <p>{emptyText}</p>
          </EmptyState>
        )}
      </section>
    </div>
  );
}

function HeroCarouselControls({
  activeIndex,
  count,
  onSelect,
  t,
}: Readonly<{
  activeIndex: number;
  count: number;
  onSelect: (index: number) => void;
  t: Translate;
}>) {
  const selectRelative = (offset: number) => onSelect((activeIndex + offset + count) % count);

  return (
    <div className="hero-carousel-controls">
      <button
        className="hero-carousel-arrow"
        type="button"
        aria-label={t('operations.featuredPrevious')}
        title={t('operations.featuredPrevious')}
        onClick={() => selectRelative(-1)}
      >
        <span className="material-symbols-outlined" aria-hidden="true">
          chevron_left
        </span>
      </button>
      <div className="hero-carousel-pages" aria-label={t('operations.featuredPages')}>
        {Array.from({ length: count }, (_, index) => (
          <button
            className={index === activeIndex ? 'is-active' : ''}
            type="button"
            aria-label={t('operations.featuredPage', { index: index + 1 })}
            aria-current={index === activeIndex ? 'true' : undefined}
            onClick={() => onSelect(index)}
            key={index}
          />
        ))}
      </div>
      <button
        className="hero-carousel-arrow"
        type="button"
        aria-label={t('operations.featuredNext')}
        title={t('operations.featuredNext')}
        onClick={() => selectRelative(1)}
      >
        <span className="material-symbols-outlined" aria-hidden="true">
          chevron_right
        </span>
      </button>
    </div>
  );
}

function ReminderTicker({
  items,
  t,
}: Readonly<{ items: OperationsStrongReminderItem[]; t: Translate }>) {
  const style = {
    '--operations-reminder-duration': `${Math.max(18, items.length * 11)}s`,
  } as CSSProperties;

  return (
    <div className="operations-reminder-marquee" style={style}>
      <div className="operations-reminder-track">
        <div className="operations-reminder-group">
          {items.map((item) => (
            <ReminderTickerItem item={item} key={item.id} t={t} />
          ))}
        </div>
        <div className="operations-reminder-group is-copy" aria-hidden="true">
          {items.map((item) => (
            <ReminderTickerItem duplicate item={item} key={item.id} t={t} />
          ))}
        </div>
      </div>
    </div>
  );
}

function ReminderTickerItem({
  duplicate = false,
  item,
  t,
}: Readonly<{
  duplicate?: boolean;
  item: OperationsStrongReminderItem;
  t: Translate;
}>) {
  const className = ['operations-reminder-ticker-item', `tone-${item.tone}`].join(' ');
  const windowText = item.displayEndDate
    ? t('operations.validUntil', { date: item.displayEndDate })
    : item.displayStartDate
      ? t('operations.startsAt', { date: item.displayStartDate })
      : undefined;
  const content = (
    <div className="operations-reminder-ticker-copy">
      {item.label ? <span className="operations-reminder-label">{item.label}</span> : null}
      <span className="operations-reminder-ticker-title">{item.title}</span>
      {item.summary ? <span>{item.summary}</span> : null}
      {windowText ? <span>{windowText}</span> : null}
    </div>
  );

  if (duplicate) {
    return <div className={className}>{content}</div>;
  }

  if (!item.href) {
    return <article className={className}>{content}</article>;
  }

  if (/^https?:\/\//i.test(item.href)) {
    return (
      <a className={className} href={item.href} target="_blank" rel="noreferrer">
        {content}
      </a>
    );
  }

  return (
    <Link className={className} href={item.href}>
      {content}
    </Link>
  );
}

function ServerStatusPanel({
  displayState,
  response,
  panelRef,
  t,
}: Readonly<{
  displayState: ServerStatusDisplayState;
  response?: ApiItemResponse<OperationsServerStatus>;
  panelRef: RefObject<HTMLAnchorElement | null>;
  t: Translate;
}>) {
  const status = response?.item;
  const availability = displayState;
  const statusLabel =
    availability === 'loading'
      ? t('serverStatus.pill.loading')
      : availability === 'online'
        ? t('operations.serverStatus.online')
        : availability === 'offline'
          ? t('operations.serverStatus.offline')
          : t('operations.serverStatus.unknown');
  // 只在确实有玩家在线时展示人数，避免离线或空服时出现无意义的 0。
  const onlinePlayerCount =
    availability === 'online' && (status?.onlinePlayerCount ?? 0) > 0
      ? status?.onlinePlayerCount
      : undefined;

  return (
    <Link
      className={`server-status-panel is-${availability}`}
      href={appPath('/map?category=player')}
      aria-label={
        onlinePlayerCount !== undefined
          ? t('serverStatus.pill.ariaPlayers', { count: onlinePlayerCount })
          : t('serverStatus.pill.aria', { status: statusLabel })
      }
      title={t('operations.serverStatus.openPlayers')}
      ref={panelRef}
    >
      <h2 className="server-status-title">{t('operations.serverStatus.title')}</h2>
      <div className="server-status-summary">
        <span className="server-status-indicator" aria-hidden="true" />
        <span className="server-status-state">{statusLabel}</span>
        {onlinePlayerCount !== undefined ? (
          <span className="server-status-player-count" title={t('operations.serverStatus.players')}>
            <span className="material-symbols-outlined" aria-hidden="true">
              group
            </span>
            <span>{onlinePlayerCount}</span>
          </span>
        ) : null}
      </div>
    </Link>
  );
}

function formatOperationsCategoryLabel(categoryId: string, t: Translate): string {
  const labelKey = categoryLabelKeyById.get(categoryId);
  return labelKey ? t(labelKey) : categoryId;
}

/** 计算轮播项相对激活项的最短环形位移，非激活卡片的位移方向由此决定。 */
function resolveCarouselOffset(index: number, activeIndex: number, count: number): number {
  let offset = index - activeIndex;
  const half = count / 2;
  if (offset > half) {
    offset -= count;
  } else if (offset < -half) {
    offset += count;
  }

  return offset;
}

function buildHeroFallbackStyle(item: OperationsFeedItem): CSSProperties | undefined {
  if (item.coverColor) {
    return { backgroundColor: item.coverColor };
  }

  return undefined;
}

function FeedList({
  items,
  earlyEntries = [],
  serverNow,
  t,
}: Readonly<{
  items: OperationsFeedItem[];
  earlyEntries?: OperationsEarlyEntry[];
  serverNow?: string;
  t: Translate;
}>) {
  return (
    <div className="operations-feed-list">
      {earlyEntries.length > 0 && serverNow ? (
        <OperationsEarlyEntryList entries={earlyEntries} serverNow={serverNow} />
      ) : null}
      {items.map((item) => (
        <Link
          className="operations-feed-item"
          href={appPath(`/operations/${encodeURIComponent(item.id)}`)}
          key={item.id}
        >
          <div
            className={item.coverImageUrl ? 'feed-item-cover has-image' : 'feed-item-cover'}
            aria-hidden="true"
            style={buildFeedCoverStyle(item)}
          >
            {item.coverImageUrl ? (
              <ProgressiveImage
                src={appPath(item.coverImageUrl)}
                alt=""
                loading="lazy"
                decoding="async"
                fetchPriority="low"
              />
            ) : (
              <span className="material-symbols-outlined">
                {item.coverColor ? 'article' : 'image'}
              </span>
            )}
          </div>
          <div className="feed-item-copy">
            <div className="feed-item-meta">
              <span>{formatOperationsCategoryLabel(item.categoryId, t)}</span>
              {item.displayDate ? <span>{item.displayDate}</span> : null}
              {item.iiiaRating ? <IiaRatingTag rating={item.iiiaRating} /> : null}
              {item.displayExpireDate ? (
                <span>{t('operations.validUntil', { date: item.displayExpireDate })}</span>
              ) : null}
            </div>
            <h2>
              <TitleWithBreaks title={item.title} segments={item.titleSegments} />
            </h2>
            {item.excerpt ? <p>{item.excerpt}</p> : null}
          </div>
        </Link>
      ))}
    </div>
  );
}

function buildFeedCoverStyle(item: OperationsFeedItem): CSSProperties | undefined {
  if (item.coverColor) {
    return { backgroundColor: item.coverColor };
  }

  return undefined;
}

function comparePublishedAtDesc(left: OperationsFeedItem, right: OperationsFeedItem): number {
  return toTime(right.publishedAt) - toTime(left.publishedAt);
}

function compareBannerPriority(left: OperationsFeedItem, right: OperationsFeedItem): number {
  const leftOrder = left.bannerSortOrder ?? Number.POSITIVE_INFINITY;
  const rightOrder = right.bannerSortOrder ?? Number.POSITIVE_INFINITY;
  if (leftOrder !== rightOrder) {
    return leftOrder - rightOrder;
  }

  return comparePublishedAtDesc(left, right);
}

export function pickFeaturedOperationsItem(
  items: OperationsFeedItem[],
  now: number,
): OperationsFeedItem | undefined {
  return selectFeaturedOperationsItems(items, now)[0];
}

export function selectFeaturedOperationsItems(
  items: OperationsFeedItem[],
  now: number,
): OperationsFeedItem[] {
  const activeBannerItems = items
    .filter((item) => item.showInBanner && !isExpiredItem(item, now))
    .sort(compareBannerPriority);
  if (activeBannerItems.length > 0) {
    return activeBannerItems;
  }

  const fallbackItem = items.find((item) => !isExpiredItem(item, now)) ?? items[0];
  return fallbackItem ? [fallbackItem] : [];
}

function isExpiredItem(item: OperationsFeedItem, now: number): boolean {
  const expiresAt = toTime(item.expiresAt);
  return expiresAt > 0 && expiresAt < now;
}

function toTime(value: string | undefined): number {
  if (!value) {
    return 0;
  }

  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 0 : date.getTime();
}
