'use client';

import { useEffect, useRef } from 'react';
import { useI18n } from '../lib/client-i18n';
import type { NavigationAskController } from '../lib/navigation-ask/use-navigation-ask';

export interface NavigationAskOverlayProps {
  /** `useNavigationAsk(...)` 的返回值（与 stage 共用）。 */
  ask: NavigationAskController;
  className?: string;
}

/**
 * 导航页顶部单句浮层：全宽、贴顶、轻量不铺满屏幕的沉浸式单句样式。
 * 长按屏幕任意位置 / 双击按住 Shift 触发语音输入；入口胶囊已移除，
 * 首次使用由顶部手势提醒（提示条 + 语音）和键盘快捷键引导。
 *
 * 视觉与交互（见 `66-map-navigation-ask.css`）：
 * - 只在顶部占一条不高的单句界面；无图标、无 eyebrow、无材质背景、无任何按钮/链接；
 *   正文在该界面内水平/垂直居中、常规字重、统一白色；
 * - 顶端有一条动态色带，向下以均匀速度淡化延伸；
 * - 点击单句界面以外的区域即退出（同时吞掉这次点击，避免误触地图/控件）；
 *   Esc 仍可关闭；错误态也只显示一句原因，不再渲染兜底按钮/链接；
 * - 作为 `.map-navigation-stage` 的直接子元素渲染；不再下推指令卡。
 */
export function NavigationAskOverlay({ ask, className }: Readonly<NavigationAskOverlayProps>) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLElement | null>(null);
  const askRef = useRef(ask);
  askRef.current = ask;
  const visible = ask.overlayVisible;
  const status = ask.status;

  // 把顶部单句界面的真实高度同步给 stage，让指令卡下移，避免与顶部文字重叠。
  useEffect(() => {
    if (!visible) {
      return undefined;
    }
    const root = rootRef.current;
    const stage = root?.closest('.map-navigation-stage');
    if (!root || !(stage instanceof HTMLElement)) {
      return undefined;
    }
    const updateHeight = () => {
      const element = rootRef.current;
      if (!element) {
        return;
      }
      const height = Math.ceil(element.getBoundingClientRect().height);
      stage.style.setProperty('--navigation-ask-overlay-height', `${Math.max(0, height)}px`);
    };
    stage.dataset.navigationAskVisible = 'true';
    updateHeight();
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(updateHeight);
      observer.observe(root);
    } else {
      window.addEventListener('resize', updateHeight);
    }
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateHeight);
      delete stage.dataset.navigationAskVisible;
      stage.style.removeProperty('--navigation-ask-overlay-height');
    };
  }, [visible]);

  // 点击单句界面以外即退出；吞掉这次 pointerdown，避免地图/控件同时响应。
  useEffect(() => {
    if (!visible || typeof document === 'undefined') {
      return undefined;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' && event.button !== 0) {
        return;
      }
      const target = event.target;
      if (target instanceof Element && target.closest('.navigation-ask-overlay')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      askRef.current.dismiss();
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => document.removeEventListener('pointerdown', handlePointerDown, true);
  }, [visible]);

  if (!visible) {
    return null;
  }

  const body = resolveBody(ask, t);
  const classes = ['navigation-ask-overlay', `is-${status}`, className].filter(Boolean).join(' ');

  return (
    <section
      ref={rootRef}
      className={classes}
      data-state={status}
      aria-label={t('navigationAsk.overlayAria')}
    >
      <span className="navigation-ask-overlay-edge" aria-hidden="true" />
      <div className="navigation-ask-overlay-main">
        <div
          className="navigation-ask-overlay-live"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          <p className="navigation-ask-overlay-text">{body}</p>
        </div>
      </div>
    </section>
  );
}

type NavigationAskTranslate = ReturnType<typeof useI18n>['t'];

function resolveBody(ask: NavigationAskController, t: NavigationAskTranslate): string {
  switch (ask.status) {
    case 'requesting':
      return t('navigationAsk.state.requesting');
    case 'listening':
      return t('navigationAsk.state.listening');
    case 'transcribing':
      return t('navigationAsk.state.transcribing');
    case 'thinking':
      return t('navigationAsk.state.thinking');
    case 'answer':
      return ask.answer;
    case 'error':
      return ask.error;
    case 'hint':
      return t('navigationAsk.reminder.text');
    default:
      return '';
  }
}
