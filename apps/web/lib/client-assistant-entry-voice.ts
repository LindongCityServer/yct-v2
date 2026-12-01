'use client';

import { useEffect, useRef } from 'react';
import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from 'react';
import { publishAssistantVoiceRequested } from './client-global-search-events';

/** 长按顶栏问一问图标的判定时长：短按仍是打开面板，长按才开始语音输入。 */
export const assistantEntryVoiceHoldDurationMs = 600;

export interface AssistantEntryVoicePressHandlers {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
  onClick: (event: ReactMouseEvent<HTMLElement>) => void;
  onContextMenu: (event: ReactMouseEvent<HTMLElement>) => void;
}

/**
 * 顶栏问一问图标：短按打开搜索/问一问，长按开始语音输入，松开结束并转写。
 * 语音由问一问面板内的录音器执行，这里只通过事件通知它开始/停止。
 */
export function useAssistantEntryVoicePress(options: {
  onOpen: () => void;
  holdDurationMs?: number;
}): AssistantEntryVoicePressHandlers {
  const onOpenRef = useRef(options.onOpen);
  onOpenRef.current = options.onOpen;
  const holdDurationMs = options.holdDurationMs ?? assistantEntryVoiceHoldDurationMs;
  const holdTimerRef = useRef<number | null>(null);
  const voiceActiveRef = useRef(false);
  const suppressClickRef = useRef(false);

  const clearHoldTimer = () => {
    if (holdTimerRef.current !== null) {
      window.clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearHoldTimer();
      if (voiceActiveRef.current) {
        voiceActiveRef.current = false;
        publishAssistantVoiceRequested('cancel');
      }
    };
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    // 只响应主键（鼠标左键 / 触摸 / 触控笔）。
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    clearHoldTimer();
    suppressClickRef.current = false;
    voiceActiveRef.current = false;
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // 部分浏览器不支持指针捕获；此时松开鼠标仍会触发 click，短按行为不受影响。
    }
    holdTimerRef.current = window.setTimeout(() => {
      holdTimerRef.current = null;
      voiceActiveRef.current = true;
      // 长按开始后，松开时浏览器还会补一个 click；标记一次以拦截它，避免面板被关掉。
      suppressClickRef.current = true;
      publishAssistantVoiceRequested('start');
    }, holdDurationMs);
  };

  const finishPress = (event: ReactPointerEvent<HTMLElement>, action: 'stop' | 'cancel') => {
    clearHoldTimer();
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      // 指针捕获可能已经释放。
    }
    if (voiceActiveRef.current) {
      voiceActiveRef.current = false;
      publishAssistantVoiceRequested(action);
    }
  };

  return {
    onPointerDown: handlePointerDown,
    onPointerUp: (event) => finishPress(event, 'stop'),
    onPointerCancel: (event) => finishPress(event, 'cancel'),
    onClick: (event) => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onOpenRef.current();
    },
    // 长按图标时避免弹出浏览器右键/长按菜单，影响录音。
    onContextMenu: (event) => {
      event.preventDefault();
    },
  };
}
