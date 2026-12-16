'use client';

import { useEffect } from 'react';
import { SecondaryShell } from '../components/app-shell';
import { Button, ButtonLink } from '../components/ui/button';
import { EmptyState } from '../components/ui/status';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';

/**
 * 路由级错误边界：渲染异常时保留站点外壳，给出重试与返回首页入口，避免整页白屏。
 */
export default function AppError({
  error,
  reset,
}: Readonly<{ error: Error & { digest?: string }; reset: () => void }>) {
  const { t } = useI18n();
  const homeHref = appPath('/');

  useEffect(() => {
    console.error('[app-error]', error);
  }, [error]);

  return (
    <SecondaryShell title={t('appError.title')} backHref={homeHref}>
      <section className="module-panel app-error-panel" role="alert" aria-live="assertive">
        <EmptyState icon="error">
          <h1>{t('appError.title')}</h1>
          <p>{t('appError.description')}</p>
          <div className="app-error-actions">
            <Button type="button" onClick={() => reset()}>
              {t('appError.retry')}
            </Button>
            <ButtonLink href={homeHref} variant="secondary">
              {t('appError.home')}
            </ButtonLink>
          </div>
        </EmptyState>
      </section>
    </SecondaryShell>
  );
}
