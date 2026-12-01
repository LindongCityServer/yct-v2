'use client';

import { useAssistantEntryVoicePress } from '../lib/client-assistant-entry-voice';
import { useI18n } from '../lib/client-i18n';
import { SmartQaGlyph } from './smart-qa-icon';
import { IconButton } from './ui/button';

/**
 * 顶栏 / 二级页头部的问一问图标：
 * 短按打开搜索与问一问，长按约 0.6 秒开始语音输入（松开结束并转写）。
 */
export function AssistantEntryButton({
  className,
  label,
  onOpen,
}: Readonly<{
  className?: string;
  label: string;
  onOpen: () => void;
}>) {
  const { t } = useI18n();
  const voicePress = useAssistantEntryVoicePress({ onOpen });
  const classes = ['assistant-entry-long-press', className].filter(Boolean).join(' ');

  return (
    <IconButton
      variant="icon"
      className={classes}
      label={label}
      title={`${label} · ${t('globalSearch.action.longPressVoice')}`}
      {...voicePress}
    >
      <SmartQaGlyph size={22} />
    </IconButton>
  );
}
