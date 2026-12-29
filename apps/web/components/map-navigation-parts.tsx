'use client';

import { useEffect, useRef } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';
import type { NavigationViewMode } from '../lib/map-navigation/camera';
import { clamp, type NavigationIndex } from '../lib/map-navigation/progress';
import {
  resolveEffectiveNavigationVoiceLanguage,
  type NavigationVoiceGender,
  type NavigationVoiceLanguage,
  type NavigationVoiceMode,
} from '../lib/map-navigation/voice';
import { Button, ButtonLink, IconButton } from './ui/button';
import { IiaRatingBadge } from './iia-rating-badge';
import { Modal } from './ui/modal';
import { SegmentedControl } from './ui/segmented-control';
import { SwitchControl } from './ui/switch';

const speedOptions = [1, 2, 4, 8] as const;
type NavigationSpeed = (typeof speedOptions)[number];

export interface NavigationProgressRailProps {
  label: string;
  max: number;
  onChange: (distance: number) => void;
  onSeekStart?: () => void;
  ticks?: number[];
  value: number;
  /** 实时导航由玩家位置驱动进度，只展示进度、不允许拖动或键盘 seek。 */
  readOnly?: boolean;
}

/** 竖向行程进度条：模拟模式拖动即暂停并跳到对应位置；实时模式只读展示。 */
export function NavigationProgressRail({
  label,
  max,
  onChange,
  onSeekStart,
  ticks = [],
  value,
  readOnly = false,
}: NavigationProgressRailProps) {
  const { t } = useI18n();
  const railRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);
  const ratio = max > 0 ? clamp(value / max, 0, 1) : 0;

  const updateFromClientY = (clientY: number) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect || rect.height <= 0 || max <= 0) return;
    const nextRatio = clamp((rect.bottom - clientY) / rect.height, 0, 1);
    onChange(nextRatio * max);
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === 'mouse') return;
    event.preventDefault();
    event.currentTarget.focus();
    event.currentTarget.setPointerCapture(event.pointerId);
    draggingRef.current = true;
    onSeekStart?.();
    updateFromClientY(event.clientY);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromClientY(event.clientY);
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = Math.max(20, Math.round(max / 100));
    let next: number | null = null;
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') next = value + step;
    if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') next = value - step;
    if (event.key === 'PageUp') next = value + max / 10;
    if (event.key === 'PageDown') next = value - max / 10;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = max;
    if (next === null) return;
    event.preventDefault();
    onSeekStart?.();
    onChange(clamp(next, 0, max));
  };

  return (
    <div
      ref={railRef}
      className={`map-navigation-progress-rail${readOnly ? ' is-readonly' : ''}`}
      role={readOnly ? 'progressbar' : 'slider'}
      tabIndex={readOnly ? undefined : 0}
      aria-label={label}
      aria-orientation={readOnly ? undefined : 'vertical'}
      aria-valuemin={0}
      aria-valuemax={Math.max(1, Math.round(max))}
      aria-valuenow={Math.round(value)}
      aria-valuetext={t('map.route.distance.blocks', { count: Math.round(value) })}
      onKeyDown={readOnly ? undefined : handleKeyDown}
      onPointerDown={readOnly ? undefined : handlePointerDown}
      onPointerMove={readOnly ? undefined : handlePointerMove}
      onPointerUp={readOnly ? undefined : handlePointerEnd}
      onPointerCancel={readOnly ? undefined : handlePointerEnd}
    >
      <div className="map-navigation-progress-track" ref={trackRef} aria-hidden="true">
        {/* 蓝色标记「尚未走过」的路段：从当前位置一直延伸到终点，已走过的部分保留中性轨道。 */}
        <span
          className="map-navigation-progress-fill"
          style={{ bottom: `${ratio * 100}%`, height: `${(1 - ratio) * 100}%` }}
        />
        {ticks.map((tick, index) => {
          if (max <= 0) return null;
          const tickRatio = clamp(tick / max, 0, 1);
          return (
            <span
              key={`${Math.round(tick)}-${index}`}
              className="map-navigation-progress-tick"
              style={{ bottom: `${tickRatio * 100}%` }}
            />
          );
        })}
        <span className="map-navigation-progress-thumb" style={{ bottom: `${ratio * 100}%` }} />
      </div>
    </div>
  );
}

export interface NavigationStepsModalProps {
  currentActionKey?: string;
  index: NavigationIndex;
  onClose: () => void;
  open: boolean;
}

export function NavigationStepsModal({
  currentActionKey,
  index,
  onClose,
  open,
}: NavigationStepsModalProps) {
  const { t } = useI18n();
  const currentStepRef = useRef<HTMLLIElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      currentStepRef.current?.scrollIntoView({ block: 'center' });
    }, 80);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const scrollToCurrent = () => {
    currentStepRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  };

  return (
    <Modal
      labelledBy="map-navigation-steps-title"
      className="map-navigation-modal map-navigation-steps-modal"
      onBackdropClick={onClose}
    >
      <div className="section-heading">
        <h2 id="map-navigation-steps-title">{t('map.navigation.steps.title')}</h2>
        <div className="map-navigation-modal-heading-actions">
          <IconButton
            icon="my_location"
            label={t('map.navigation.steps.locate')}
            disabled={!currentActionKey}
            onClick={scrollToCurrent}
          />
          <IconButton icon="close" label={t('map.navigation.steps.close')} onClick={onClose} />
        </div>
      </div>
      <div className="map-navigation-steps-body">
        {index.legs.map((leg) => {
          const actions = index.actions.filter((entry) => entry.legIndex === leg.legIndex);
          let previousDistance = leg.startDistance;
          const modeIcon = leg.leg.mode === 'taxi' ? 'local_taxi' : 'directions_walk';
          const modeLabel = t(
            leg.leg.mode === 'taxi' ? 'map.route.mode.taxi' : 'map.route.mode.walk',
          );
          return (
            <section key={leg.leg.id} className="map-navigation-steps-leg">
              <header className="map-navigation-steps-leg-header" data-mode={leg.leg.mode}>
                <span className="material-symbols-outlined" aria-hidden="true">
                  {modeIcon}
                </span>
                <div>
                  <strong>{modeLabel}</strong>
                  <p>
                    {leg.leg.startLabel}
                    <span aria-hidden="true"> → </span>
                    {leg.leg.endLabel}
                  </p>
                </div>
              </header>
              <ol className="map-navigation-steps-list">
                {actions.map((entry) => {
                  const key = `${entry.legIndex}:${entry.action.id}`;
                  const isCurrent = key === currentActionKey;
                  const action = entry.action;
                  // 完整步骤不照搬语音内容，也不显示转向/路口前缀：只排路段名与分段距离。
                  const roadLabel = action.roadLabel?.trim();
                  const segmentDistance = Math.max(0, entry.globalDistance - previousDistance);
                  previousDistance = entry.globalDistance;
                  const distanceText = t('map.route.distance.blocks', {
                    count: Math.round(segmentDistance),
                  });
                  const primary = roadLabel || action.label;
                  const meta = distanceText;
                  return (
                    <li
                      key={key}
                      ref={isCurrent ? currentStepRef : undefined}
                      className={`map-navigation-step${isCurrent ? ' is-current' : ''}`}
                      aria-current={isCurrent ? 'step' : undefined}
                    >
                      <span
                        className="material-symbols-outlined map-navigation-step-icon"
                        aria-hidden="true"
                      >
                        {entry.action.icon}
                      </span>
                      <span className="map-navigation-step-body">
                        <span className="map-navigation-step-label">{primary}</span>
                        <span className="map-navigation-step-meta">{meta}</span>
                      </span>
                      {isCurrent ? (
                        <span className="map-navigation-step-current">
                          {t('map.navigation.steps.current')}
                        </span>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}

export interface NavigationMoreModalProps {
  askReminderAvailable?: boolean;
  askReminderEnabled?: boolean;
  autoReplan?: boolean;
  liveMode?: boolean;
  /** 大模型语音播报（实验性，默认关）：访客自带 Key 或已登录站点默认模型可用。 */
  llmTtsAvailable?: boolean;
  llmTtsEnabled?: boolean;
  onAskReminderChange?: (enabled: boolean) => void;
  onAutoReplanChange?: (enabled: boolean) => void;
  onLlmTtsChange?: (enabled: boolean) => void;
  onBackToPlan: () => void;
  onClose: () => void;
  onSatelliteChange: (enabled: boolean) => void;
  onSpeedChange: (speed: NavigationSpeed) => void;
  onViewModeChange: (mode: NavigationViewMode) => void;
  onVoiceGenderChange: (gender: NavigationVoiceGender) => void;
  onVoiceLanguageChange: (language: NavigationVoiceLanguage) => void;
  onVoiceModeChange: (mode: NavigationVoiceMode) => void;
  open: boolean;
  satelliteEnabled: boolean;
  speed: NavigationSpeed;
  /** 准备态下视角选择要到开始导航后才生效。 */
  viewAppliesAfterStart?: boolean;
  viewMode: NavigationViewMode;
  voiceGender: NavigationVoiceGender;
  voiceLanguage: NavigationVoiceLanguage;
  /** 当前可选的语音语言（大模型 TTS 开启时会移除其不支持的选项）；缺省为当前界面语言的全部选项。 */
  allowedVoiceLanguages?: readonly NavigationVoiceLanguage[];
  /** 其中听感尚不稳定的选项，标签后追加“（实验）”。 */
  experimentalVoiceLanguages?: readonly NavigationVoiceLanguage[];
  voiceMode: NavigationVoiceMode;
}

function NavigationOptionLabel({ icon, label }: { icon: string; label: string }) {
  return (
    <span className="map-navigation-segment-option">
      <span className="material-symbols-outlined" aria-hidden="true">
        {icon}
      </span>
      <span>{label}</span>
    </span>
  );
}

export function NavigationMoreModal({
  askReminderAvailable = false,
  askReminderEnabled = true,
  autoReplan = true,
  liveMode = false,
  llmTtsAvailable = false,
  llmTtsEnabled = false,
  onAskReminderChange,
  onAutoReplanChange,
  onLlmTtsChange,
  onBackToPlan,
  onClose,
  onSatelliteChange,
  onSpeedChange,
  onViewModeChange,
  onVoiceGenderChange,
  onVoiceLanguageChange,
  onVoiceModeChange,
  open,
  satelliteEnabled,
  speed,
  viewAppliesAfterStart = false,
  viewMode,
  voiceGender,
  voiceLanguage,
  allowedVoiceLanguages,
  experimentalVoiceLanguages,
  voiceMode,
}: NavigationMoreModalProps) {
  const { locale, t } = useI18n();
  const releaseVersion = process.env.NEXT_PUBLIC_YCT_RELEASE_VERSION ?? '2.0.0';
  if (!open) return null;
  // 中文界面展示“跟随 + 中文变体”；英文界面明确列出“普通话（默认，拼音地名更准）+ 英语变体”，
  // 不再用“跟随”隐式强制普通话，也不再给 DeepSeek/MiMo 展示粤语。
  const defaultLanguageLabel =
    locale === 'zh-Hant'
      ? t('map.navigation.voiceLanguage.zhTW')
      : t('map.navigation.voiceLanguage.zhCN');
  const voiceLanguageOptions: Array<{
    label: string;
    value: NavigationVoiceLanguage;
  }> =
    locale === 'en'
      ? [
          { label: t('map.navigation.voiceLanguage.zhCN'), value: 'zh-CN' },
          { label: t('map.navigation.voiceLanguage.enUS'), value: 'en-US' },
          { label: t('map.navigation.voiceLanguage.enGB'), value: 'en-GB' },
        ]
      : [
          {
            label: t('map.navigation.voiceLanguage.default', { language: defaultLanguageLabel }),
            value: 'auto',
          },
          ...(locale === 'zh-Hant'
            ? [
                { label: t('map.navigation.voiceLanguage.zhCN'), value: 'zh-CN' as const },
                { label: t('map.navigation.voiceLanguage.yueHK'), value: 'yue-HK' as const },
              ]
            : [
                { label: t('map.navigation.voiceLanguage.zhTW'), value: 'zh-TW' as const },
                { label: t('map.navigation.voiceLanguage.yueHK'), value: 'yue-HK' as const },
              ]),
        ];
  const visibleVoiceLanguageOptions = voiceLanguageOptions.filter(
    (option) => !allowedVoiceLanguages || allowedVoiceLanguages.includes(option.value),
  );
  // 中文界面只剩“跟随”时整组隐藏；英文界面的“普通话”是真实默认选项，即使只有它可选项也显示。
  const showVoiceLanguage =
    visibleVoiceLanguageOptions.length > 1 ||
    (locale === 'en' && visibleVoiceLanguageOptions.length > 0);
  const localizedVoiceLanguageOptions = visibleVoiceLanguageOptions.map((option) => {
    const label = experimentalVoiceLanguages?.includes(option.value)
      ? t('map.navigation.voiceLanguage.experimental', { language: option.label })
      : option.label;
    return { value: option.value, label, ariaLabel: label };
  });
  const activeVoiceLanguage = resolveEffectiveNavigationVoiceLanguage(
    locale,
    voiceLanguage,
    visibleVoiceLanguageOptions.map((option) => option.value),
  );

  return (
    <Modal
      labelledBy="map-navigation-more-title"
      className="map-navigation-modal map-navigation-more-modal"
      onBackdropClick={onClose}
    >
      <div className="section-heading">
        <h2 id="map-navigation-more-title">{t('map.navigation.more.title')}</h2>
        <IconButton icon="close" label={t('map.navigation.steps.close')} onClick={onClose} />
      </div>
      <div className="map-navigation-more-section">
        <span className="map-navigation-more-section-label">{t('map.navigation.sound')}</span>
        <SegmentedControl
          wrapperClassName=""
          ariaLabel={t('map.navigation.sound')}
          value={voiceMode}
          onChange={onVoiceModeChange}
          options={[
            {
              value: 'off',
              label: (
                <NavigationOptionLabel icon="mic_none" label={t('map.navigation.sound.off')} />
              ),
              ariaLabel: t('map.navigation.sound.off'),
            },
            {
              value: 'concise',
              label: (
                <NavigationOptionLabel
                  icon="short_text"
                  label={t('map.navigation.sound.concise')}
                />
              ),
              ariaLabel: t('map.navigation.sound.concise'),
            },
            {
              value: 'standard',
              label: (
                <NavigationOptionLabel
                  icon="graphic_eq"
                  label={t('map.navigation.sound.standard')}
                />
              ),
              ariaLabel: t('map.navigation.sound.standard'),
            },
            {
              value: 'detailed',
              label: (
                <NavigationOptionLabel icon="article" label={t('map.navigation.sound.detailed')} />
              ),
              ariaLabel: t('map.navigation.sound.detailed'),
            },
          ]}
        />
      </div>
      {askReminderAvailable ? (
        <div className="map-navigation-more-section map-navigation-ask-reminder-switches">
          <div className="map-navigation-more-switch-row">
            <div>
              <span className="map-navigation-more-section-label">
                {t('map.navigation.more.askReminder')}
              </span>
              <p className="map-navigation-more-hint">{t('map.navigation.more.askReminderHint')}</p>
            </div>
            <SwitchControl
              label={t('map.navigation.more.askReminder')}
              labelTitle={t('map.navigation.more.askReminder')}
              checked={askReminderEnabled}
              onChange={(event) => onAskReminderChange?.(event.currentTarget.checked)}
            />
          </div>
        </div>
      ) : null}
      <div className="map-navigation-more-section">
        <span className="map-navigation-more-section-label">{t('map.navigation.voiceGender')}</span>
        <SegmentedControl
          wrapperClassName=""
          ariaLabel={t('map.navigation.voiceGender')}
          value={voiceGender}
          onChange={onVoiceGenderChange}
          options={[
            {
              value: 'auto',
              label: (
                <NavigationOptionLabel
                  icon="auto_awesome"
                  label={t('map.navigation.voiceGender.auto')}
                />
              ),
              ariaLabel: t('map.navigation.voiceGender.auto'),
            },
            {
              value: 'female',
              label: (
                <NavigationOptionLabel
                  icon="woman"
                  label={t('map.navigation.voiceGender.female')}
                />
              ),
              ariaLabel: t('map.navigation.voiceGender.female'),
            },
            {
              value: 'male',
              label: (
                <NavigationOptionLabel icon="man" label={t('map.navigation.voiceGender.male')} />
              ),
              ariaLabel: t('map.navigation.voiceGender.male'),
            },
          ]}
        />
      </div>
      {showVoiceLanguage ? (
        <div className="map-navigation-more-section">
          <span className="map-navigation-more-section-label">
            {t('map.navigation.voiceLanguage')}
          </span>
          <SegmentedControl
            wrapperClassName="map-navigation-voice-language-control"
            ariaLabel={t('map.navigation.voiceLanguage')}
            value={activeVoiceLanguage}
            onChange={onVoiceLanguageChange}
            options={localizedVoiceLanguageOptions}
          />
          {locale === 'en' ? (
            <p className="map-navigation-more-hint">
              {t('map.navigation.voiceLanguage.mandarinHint')}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="map-navigation-more-section map-navigation-ask-reminder-switches">
        <div className="map-navigation-more-switch-row">
          <div>
            <span className="map-navigation-more-section-label">
              {t('map.navigation.more.llmTts')}
            </span>
            <p className="map-navigation-more-hint">
              {llmTtsAvailable
                ? t('map.navigation.more.llmTtsHint')
                : t('map.navigation.more.llmTtsUnavailable')}
            </p>
          </div>
          <SwitchControl
            label={t('map.navigation.more.llmTts')}
            labelTitle={t('map.navigation.more.llmTts')}
            checked={llmTtsEnabled && llmTtsAvailable}
            disabled={!llmTtsAvailable}
            onChange={(event) => onLlmTtsChange?.(event.currentTarget.checked)}
          />
        </div>
      </div>
      <div className="map-navigation-more-section">
        <span className="map-navigation-more-section-label">{t('map.navigation.view')}</span>
        {viewAppliesAfterStart ? (
          <p className="map-navigation-more-hint">{t('map.navigation.view.afterStart')}</p>
        ) : null}
        <SegmentedControl
          wrapperClassName=""
          ariaLabel={t('map.navigation.view')}
          value={viewMode}
          onChange={onViewModeChange}
          options={[
            {
              value: '2d-route',
              label: (
                <NavigationOptionLabel icon="navigation" label={t('map.navigation.view.route')} />
              ),
              ariaLabel: t('map.navigation.view.route'),
            },
            {
              value: '2d-north',
              label: <NavigationOptionLabel icon="north" label={t('map.navigation.view.north')} />,
              ariaLabel: t('map.navigation.view.north'),
            },
            {
              value: '3d-route',
              label: (
                <NavigationOptionLabel icon="view_in_ar" label={t('map.navigation.view.3d')} />
              ),
              ariaLabel: t('map.navigation.view.3d'),
            },
          ]}
        />
      </div>
      <div className="map-navigation-more-section">
        <span className="map-navigation-more-section-label">{t('map.navigation.mapLayer')}</span>
        <SegmentedControl
          wrapperClassName=""
          ariaLabel={t('map.navigation.mapLayer')}
          value={satelliteEnabled ? 'satellite' : 'road'}
          onChange={(value) => onSatelliteChange(value === 'satellite')}
          options={[
            {
              value: 'road',
              label: <NavigationOptionLabel icon="map" label={t('map.navigation.mapLayer.road')} />,
              ariaLabel: t('map.navigation.mapLayer.road'),
            },
            {
              value: 'satellite',
              label: (
                <NavigationOptionLabel
                  icon="satellite_alt"
                  label={t('map.navigation.mapLayer.satellite')}
                />
              ),
              ariaLabel: t('map.navigation.mapLayer.satellite'),
            },
          ]}
        />
      </div>
      {liveMode ? (
        <div className="map-navigation-more-section">
          <div className="map-navigation-more-switch-row">
            <div>
              <span className="map-navigation-more-section-label">
                {t('map.navigation.live.autoReplan')}
              </span>
              <p className="map-navigation-more-hint">{t('map.navigation.live.autoReplanHint')}</p>
            </div>
            <SwitchControl
              label={t('map.navigation.live.autoReplan')}
              labelTitle={t('map.navigation.live.autoReplan')}
              checked={autoReplan}
              onChange={(event) => onAutoReplanChange?.(event.currentTarget.checked)}
            />
          </div>
        </div>
      ) : (
        <div className="map-navigation-more-section">
          <span className="map-navigation-more-section-label">{t('map.navigation.speed')}</span>
          <SegmentedControl
            wrapperClassName="map-navigation-speed-control"
            ariaLabel={t('map.navigation.speed')}
            value={String(speed) as `${NavigationSpeed}`}
            onChange={(value) => onSpeedChange(Number(value) as NavigationSpeed)}
            options={speedOptions.map((value) => ({
              value: String(value) as `${NavigationSpeed}`,
              label: `${value}×`,
              ariaLabel: `${t('map.navigation.speed')} ${value}×`,
              title: `${t('map.navigation.speed')} ${value}×`,
            }))}
          />
        </div>
      )}
      <div className="map-navigation-more-links">
        <Button variant="secondary" icon="map" onClick={onBackToPlan}>
          {t('map.navigation.more.backToPlan')}
        </Button>
        <ButtonLink variant="secondary" icon="help" href={appPath('/services/faq')}>
          {t('map.navigation.faq')}
        </ButtonLink>
        <ButtonLink variant="secondary" icon="history" href={appPath('/services/changelog')}>
          {t('map.navigation.more.changelog')}
        </ButtonLink>
      </div>
      <footer className="map-navigation-legal" aria-label={t('siteLegal.aria')}>
        <h3>{t('map.navigation.legal')}</h3>
        <p>{t('siteLegal.disclaimer')}</p>
        <p className="map-navigation-legal-links">
          <a href="https://beian.miit.gov.cn/" target="_blank" rel="noreferrer">
            {t('siteLegal.icp')}
          </a>
          <a
            href="https://beian.mps.gov.cn/#/query/webSearch?code=21100502000117"
            target="_blank"
            rel="noreferrer"
          >
            {t('siteLegal.police')}
          </a>
        </p>
        <p className="map-navigation-legal-version">
          <span>{t('siteLegal.version', { version: releaseVersion })}</span>
          <IiaRatingBadge rating="IIIA4" label={t('siteLegal.iiaRating')} />
        </p>
      </footer>
    </Modal>
  );
}

export { speedOptions };
