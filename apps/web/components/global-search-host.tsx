'use client';

import dynamic from 'next/dynamic';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { appPath } from '../lib/app-paths';
import {
  publishAssistantVoiceRequested,
  subscribeAssistantVoiceRequested,
  subscribeGlobalSearchRequested,
  type AssistantVoiceRequestedPayload,
  type GlobalSearchRequestedPayload,
} from '../lib/client-global-search-events';

// 搜索/问一问面板体积大（含 FAQ 译文与结果渲染），不进首包；交互或空闲时再加载。
const GlobalSearchPanel = dynamic(
  () => import('./global-search-panel').then((module) => ({ default: module.GlobalSearchPanel })),
  { ssr: false },
);

const idlePrefetchTimeoutMs = 4000;
const fallbackPrefetchDelayMs = 2500;

/**
 * 全局搜索/问一问浮层入口。
 * 独立页面 /ask 自己渲染完整面板，这里跳过挂载，避免两个实例同时写本地对话。
 */
export function GlobalSearchHost() {
  const pathname = usePathname();
  const blocked = pathname === '/ask' || pathname === appPath('/ask');
  const [mounted, setMounted] = useState(false);
  const [initialRequest, setInitialRequest] = useState<GlobalSearchRequestedPayload | undefined>();
  const mountedRef = useRef(false);
  const pendingVoiceRef = useRef<AssistantVoiceRequestedPayload | null>(null);

  useEffect(() => {
    mountedRef.current = mounted;
  }, [mounted]);

  // 空闲预取 + 首次交互提前加载，避免点击后才开始下载面板代码。
  useEffect(() => {
    if (blocked) {
      return undefined;
    }

    const load = () => setMounted(true);
    const hasIdleCallback = typeof window.requestIdleCallback === 'function';
    const idleHandle = hasIdleCallback
      ? window.requestIdleCallback(load, { timeout: idlePrefetchTimeoutMs })
      : window.setTimeout(load, fallbackPrefetchDelayMs);
    const handleInteraction = () => load();
    window.addEventListener('pointerdown', handleInteraction, { once: true, passive: true });
    window.addEventListener('keydown', handleInteraction, { once: true });

    return () => {
      if (hasIdleCallback) {
        window.cancelIdleCallback(idleHandle);
      } else {
        window.clearTimeout(idleHandle);
      }
      window.removeEventListener('pointerdown', handleInteraction);
      window.removeEventListener('keydown', handleInteraction);
    };
  }, [blocked]);

  // 面板尚未加载时截获打开请求，挂载后通过 initialRequest 补发，避免首次点击丢事件。
  useEffect(() => {
    if (blocked) {
      return undefined;
    }

    const unsubscribeSearch = subscribeGlobalSearchRequested((payload) => {
      if (mountedRef.current) {
        return;
      }
      setInitialRequest(payload);
      setMounted(true);
    });
    const unsubscribeVoice = subscribeAssistantVoiceRequested((payload) => {
      if (mountedRef.current) {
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

  // 语音请求比面板更早到达时，等面板订阅完成后再补发一次。
  useEffect(() => {
    if (!mounted || !pendingVoiceRef.current) {
      return undefined;
    }

    const payload = pendingVoiceRef.current;
    pendingVoiceRef.current = null;
    const timer = window.setTimeout(() => publishAssistantVoiceRequested(payload.action), 0);
    return () => window.clearTimeout(timer);
  }, [mounted]);

  if (blocked) {
    return null;
  }

  return mounted ? <GlobalSearchPanel initialRequest={initialRequest} /> : null;
}
