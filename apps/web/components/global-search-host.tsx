'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { Component, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';
import {
  publishAssistantVoiceRequested,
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
 */
class SearchPanelBoundary extends Component<
  Readonly<{ children: ReactNode }>,
  Readonly<{ failed: boolean }>
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[global-search] 搜索面板加载失败，已降级为提示条', error);
  }

  render() {
    return this.state.failed ? <SearchPanelFallback /> : this.props.children;
  }
}

function SearchPanelFallback() {
  const { t } = useI18n();

  return (
    <div
      role="alert"
      style={{
        background: 'var(--yct-color-surface, #fff)',
        border: '1px solid var(--yct-color-border, #c3cdcb)',
        borderRadius: '12px',
        bottom: '24px',
        boxShadow: '0 8px 24px rgba(17, 24, 23, 0.16)',
        color: 'var(--yct-color-text, #111817)',
        fontSize: '13px',
        left: '50%',
        maxWidth: 'min(90vw, 420px)',
        padding: '10px 16px',
        position: 'fixed',
        textAlign: 'center',
        transform: 'translateX(-50%)',
        zIndex: 60,
      }}
    >
      {t('globalSearch.panelLoadFailed')}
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
  const [initialRequest, setInitialRequest] = useState<GlobalSearchRequestedPayload | undefined>();
  const panelReadyRef = useRef(false);
  const pendingVoiceRef = useRef<AssistantVoiceRequestedPayload | null>(null);

  useEffect(() => {
    panelReadyRef.current = panelReady;
  }, [panelReady]);

  // 面板消费完首次打开请求后立即清空，避免重挂载时再次自动弹窗。
  const handleInitialRequestConsumed = useCallback(() => {
    setInitialRequest(undefined);
  }, []);

  const handlePanelReady = useCallback(() => {
    setPanelReady(true);
  }, []);

  // 按需加载：只有真正收到打开/语音请求才开始下载面板 chunk，
  // 不在所有页面空闲预取（面板约 96KB gzip）。
  useEffect(() => {
    if (blocked) {
      return undefined;
    }

    const unsubscribeSearch = subscribeGlobalSearchRequested((payload) => {
      // 面板已挂载并订阅时交给面板自己处理；否则先缓存，等 chunk 就绪后补发。
      if (panelReadyRef.current) {
        return;
      }
      setInitialRequest(payload);
      setMounted(true);
    });
    const unsubscribeVoice = subscribeAssistantVoiceRequested((payload) => {
      if (panelReadyRef.current) {
        return;
      }
      pendingVoiceRef.current = payload;
      setMounted(true);
    });

    return () => {
      unsubscribeSearch();
      unsubscribeVoice();
    };
  }, [blocked]);

  // 面板 chunk 挂载完成后再补发语音请求：chunk 挂起期间到达的请求不能丢。
  useEffect(() => {
    if (!panelReady || !pendingVoiceRef.current) {
      return undefined;
    }

    const payload = pendingVoiceRef.current;
    pendingVoiceRef.current = null;
    const timer = window.setTimeout(() => publishAssistantVoiceRequested(payload.action), 0);
    return () => window.clearTimeout(timer);
  }, [panelReady]);

  if (blocked) {
    return null;
  }

  return mounted ? (
    <SearchPanelBoundary>
      <GlobalSearchPanel
        initialRequest={initialRequest}
        onInitialRequestConsumed={handleInitialRequestConsumed}
        onReady={handlePanelReady}
      />
    </SearchPanelBoundary>
  ) : null;
}
