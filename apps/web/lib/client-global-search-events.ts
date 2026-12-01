export const globalSearchRequestedEventName = 'yct:global-search-requested';

export interface GlobalSearchRequestedPayload {
  query?: string;
  /** 打开后直接进入问一问模式，用于从搜索结果页跳转。 */
  ask?: boolean;
}

export function publishGlobalSearchRequested(payload: GlobalSearchRequestedPayload = {}): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<GlobalSearchRequestedPayload>(globalSearchRequestedEventName, {
      detail: payload,
    }),
  );
}

export function subscribeGlobalSearchRequested(
  listener: (payload: GlobalSearchRequestedPayload) => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const handleEvent = (event: Event) => {
    listener((event as CustomEvent<GlobalSearchRequestedPayload>).detail ?? {});
  };

  window.addEventListener(globalSearchRequestedEventName, handleEvent);
  return () => window.removeEventListener(globalSearchRequestedEventName, handleEvent);
}

/** 顶栏问一问图标长按等入口通过事件驱动面板开始/结束语音输入。 */
export const assistantVoiceRequestedEventName = 'yct:assistant-voice-requested';

export type AssistantVoiceRequestAction = 'start' | 'stop' | 'cancel';

export interface AssistantVoiceRequestedPayload {
  action: AssistantVoiceRequestAction;
}

export function publishAssistantVoiceRequested(action: AssistantVoiceRequestAction): void {
  if (typeof window === 'undefined') {
    return;
  }

  window.dispatchEvent(
    new CustomEvent<AssistantVoiceRequestedPayload>(assistantVoiceRequestedEventName, {
      detail: { action },
    }),
  );
}

export function subscribeAssistantVoiceRequested(
  listener: (payload: AssistantVoiceRequestedPayload) => void,
): () => void {
  if (typeof window === 'undefined') {
    return () => undefined;
  }

  const handleEvent = (event: Event) => {
    listener((event as CustomEvent<AssistantVoiceRequestedPayload>).detail ?? { action: 'cancel' });
  };

  window.addEventListener(assistantVoiceRequestedEventName, handleEvent);
  return () => window.removeEventListener(assistantVoiceRequestedEventName, handleEvent);
}
