'use client';

import { useI18n } from '../lib/client-i18n';

/** 路由切换时的轻量加载态，避免导航期间出现空白帧。 */
export default function Loading() {
  const { t } = useI18n();

  return (
    <div className="page-loading" role="status" aria-live="polite">
      <span
        className="material-symbols-outlined page-loading-icon busy-state-indicator"
        aria-hidden="true"
      >
        progress_activity
      </span>
      <span>{t('app.loading')}</span>
    </div>
  );
}
