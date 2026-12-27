'use client';

import { SecondaryShell } from '../components/app-shell';
import { ButtonLink } from '../components/ui/button';
import { EmptyState } from '../components/ui/status';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';

/** 未匹配路由的 404 兜底。 */
export default function NotFound() {
  const { t } = useI18n();
  const homeHref = appPath('/');

  return (
    <SecondaryShell title={t('notFound.title')} backHref={homeHref}>
      <section className="module-panel app-error-panel">
        <EmptyState icon="location_off">
          <h1>{t('notFound.title')}</h1>
          <p>{t('notFound.description')}</p>
          <div className="app-error-actions">
            <ButtonLink href={homeHref} variant="primary">
              {t('notFound.home')}
            </ButtonLink>
          </div>
        </EmptyState>
      </section>
    </SecondaryShell>
  );
}
