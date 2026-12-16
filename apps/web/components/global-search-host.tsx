'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { appPath, isBlockedSearchPath } from '../lib/app-paths';
import { ShiftVoiceShortcut } from '../lib/assistant/voice-hotkeys';
import { readAssistantEntryPreference } from '../lib/client-assistant-entry-preference';
import { useI18n } from '../lib/client-i18n';
import {
  publishAssistantVoiceRequested,
  publishGlobalSearchRequested,
  subscribeAssistantVoiceRequested,
  subscribeGlobalSearchRequested,
  type AssistantVoiceRequestedPayload,
  type GlobalSearchRequestedPayload,
} from '../lib/client-global-search-events';

// 搜索/问一问面板体积大（含 FAQ 译文与结果渲染），不进首包；收到打开请求时再加载。
const GlobalSearchPanel = dynamic(
  () => import('./global-search-panel').then((module) => ({ default: module.GlobalSearchPanel })),
  { ssr: false },
);

/**
 * 懒加载面板的本地错误边界。
 * chunk 下载/解析失败时，抛错只会落到这里，不能冒泡到根级错误页把整页打掉；
 * 面板之外的页面内容照常可用。
 * 失败状态不能永久缓存：新的打开请求或手动重试都会换 resetKey 重新挂载。
 */
class SearchPanelBoundary extends Component<
  Readonly<{ children: ReactNode; resetKey: number; onError: () => void; onRetry: () => void }>,
  Readonly<{ failed: boolean }>
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[global-search] 搜索面板加载失败，已降级为提示条', error);
    this.props.onError();
  }

  componentDidUpdate(previous: Readonly<{ resetKey: number }>) {
    if (previous.resetKey !== this.props.resetKey && this.state.failed) {
      this.setState({ failed: false });
    }
  }

  render() {
    return this.state.failed ? (
      <SearchPanelFallback onRetry={this.props.onRetry} />
    ) : (
      this.props.children
    );
  }
}

function SearchPanelFallback({ onRetry }: Readonly<{ onRetry: () => void }>) {
  const { t } = useI18n();

  return (
    <div
      role="alert"
      data-yct-search-panel-fallback="1"
      style={{
        alignItems: 'center',
        background: 'var(--yct-color-surface, #fff)',
        border: '1px solid var(--yct-color-border, #c3cdcb)',
        borderRadius: '12px',
        bottom: '24px',
        boxShadow: '0 8px 24px rgba(17, 24, 23, 0.16)',
        color: 'var(--yct-color-text, #111817)',
        display: 'flex',
        fontSize: '13px',
        gap: '12px',
        left: '50%',
        maxWidth: 'min(90vw, 460px)',
        padding: '10px 16px',
        position: 'fixed',
        textAlign: 'center',
        transform: 'translateX(-50%)',
        zIndex: 60,
      }}
    >
      <span>{t('globalSearch.panelLoadFailed')}</span>
      <button
        type="button"
        onClick={onRetry}
        style={{
          background: 'transparent',
          border: '1px solid currentColor',
          borderRadius: '999px',
          color: 'inherit',
          cursor: 'pointer',
          fontSize: '12px',
          padding: '2px 10px',
          whiteSpace: 'nowrap',
        }}
      >
        {t('globalSearch.panelRetry')}
      </button>
    </div>
  );
}

/**
 * 全局搜索/问一问浮层入口。
 * 独立页面 /ask 自己渲染完整面板，这里跳过挂载，避免两个实例同时写本地对话。
 * 导航页 /map/navigate 有自己的轻量语音问一问（长按屏幕任意位置 / 双击按住 Shift，
 * 由导航页自身接管，不挂全局面板），这里同样跳过：避免全屏模态遮挡地图/指令卡、
 * 双实例/双会话与 Shift 冲突。
 */
export function GlobalSearchHost() {
  const pathname = usePathname();
  const blocked =
    pathname === '/ask' ||
    pathname === appPath('/ask') ||
    pathname === '/map/navigate' ||
    pathname === appPath('/map/navigate');
  const [mounted, setMounted] = useState(false);
  const [panelReady, setPanelReady] = useState(false);
  const [retryToken, setRetryToken] = useState(0);
  const [initialRequest, setInitialRequest] = useState<GlobalSearchRequestedPayload | undefined>();
  const panelReadyRef = useRef(false);
  const panelFailedRef = useRef(false);
  const retryCountRef = useRef(0);
  // 语音手势是 start → stop 序列，chunk 挂起期间要按顺序缓存，不能只留最后一条。
  const pendingVoiceActionsRef = useRef<Array<AssistantVoiceRequestedPayload['action']>>([]);

  useEffect(() => {
    panelReadyRef.current = panelReady;
  }, [panelReady]);

  // 面板消费完首次打开请求后立即清空，避免重挂载时再次自动弹窗。
  const handleInitialRequestConsumed = useCallback(() => {
    setInitialRequest(undefined);
  }, []);

  const handlePanelReady = useCallback(() => {
    retryCountRef.current = 0;
    setPanelReady(true);
  }, []);

  const handlePanelError = useCallback(() => {
    panelFailedRef.current = true;
    setPanelReady(false);
  }, []);

  // 重试：第一次重新挂载面板；再次失败时整页刷新，仍然拿不到 chunk 只能换缓存。
  const handlePanelRetry = useCallback(() => {
    retryCountRef.current += 1;
    if (retryCountRef.current > 1) {
      window.location.reload();
      return;
    }
    panelFailedRef.current = false;
    setPanelReady(false);
    setRetryToken((token) => token + 1);
  }, []);

  // 按需加载：只有真正收到打开/语音请求才开始下载面板 chunk，
  // 不在所有页面空闲预取（面板约 96KB gzip）。
  useEffect(() => {
    if (blocked) {
      return undefined;
    }

    const requestPanel = () => {
      setMounted(true);
      // 上次加载失败时，新的打开请求要触发一次重试，不能让失败状态永久缓存。
      if (panelFailedRef.current) {
        panelFailedRef.current = false;
        setPanelReady(false);
        setRetryToken((token) => token + 1);
      }
    };

    const unsubscribeSearch = subscribeGlobalSearchRequested((payload) => {
      // 面板已挂载并订阅时交给面板自己处理；否则先缓存，等 chunk 就绪后补发。
      if (panelReadyRef.current) {
        return;
      }
      setInitialRequest(payload);
      requestPanel();
    });
    const unsubscribeVoice = subscribeAssistantVoiceRequested(({ action }) => {
      if (panelReadyRef.current) {
        return;
      }
      const queue = pendingVoiceActionsRef.current;
      if (queue.length >= 4) {
        queue.shift();
      }
      queue.push(action);
      requestPanel();
    });

    return () => {
      unsubscribeSearch();
      unsubscribeVoice();
    };
  }, [blocked]);

  // 面板 chunk 挂载完成后按顺序补发语音手势：挂起期间到达的 start/stop 不能丢。
  useEffect(() => {
    if (!panelReady || pendingVoiceActionsRef.current.length === 0) {
      return undefined;
    }

    const actions = pendingVoiceActionsRef.current;
    pendingVoiceActionsRef.current = [];
    const timers = actions.map((action, index) =>
      window.setTimeout(() => publishAssistantVoiceRequested(action), index * 30),
    );
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, [panelReady]);

  // 双击 Shift / 双击按住 Shift 的全局手势注册在宿主层：面板还没加载过也能触发，
  // 不用先把面板 chunk 拉下来。面板挂载后由面板自己接管（含 Escape 关闭与面板内长按）。
  useEffect(() => {
    if (blocked || panelReady) {
      return undefined;
    }

    const shortcut = new ShiftVoiceShortcut({
      holdDurationMs: 1_000,
      doubleTapWindowMs: 400,
      getContext: () => {
        const element = document.activeElement;
        const editableFocus =
          element instanceof HTMLElement &&
          (element.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName));
        return {
          panelActive: false,
          editableFocus,
          disabled:
            !readAssistantEntryPreference().enabled ||
            isBlockedSearchPath(window.location.pathname),
        };
      },
      isVoiceBusy: () => false,
      onStart: () => publishAssistantVoiceRequested('start'),
      onStop: () => publishAssistantVoiceRequested('stop'),
      onCancel: () => publishAssistantVoiceRequested('cancel'),
      onOpenPanel: () => publishGlobalSearchRequested({}),
    });

    const handleKeyDown = (event: KeyboardEvent) => shortcut.handleKeyDown(event);
    const handleKeyUp = (event: KeyboardEvent) => shortcut.handleKeyUp(event);
    const handleBlur = () => shortcut.reset();

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
      shortcut.dispose();
    };
  }, [blocked, panelReady]);

  if (blocked) {
    return null;
  }

  return mounted ? (
    <SearchPanelBoundary
      resetKey={retryToken}
      onError={handlePanelError}
      onRetry={handlePanelRetry}
    >
      <GlobalSearchPanel
        initialRequest={initialRequest}
        onInitialRequestConsumed={handleInitialRequestConsumed}
        onReady={handlePanelReady}
      />
    </SearchPanelBoundary>
  ) : null;
}
