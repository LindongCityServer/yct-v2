'use client';

import { SecondaryShell } from './app-shell';
import { ButtonLink } from './ui/button';
import { EmptyState } from './ui/status';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';

/** 后台未登录时的服务端兜底页：不渲染任何后台内容框架。 */
export function AdminLoginRequired() {
  const { t } = useI18n();

  return (
    <SecondaryShell title={t('admin.loginRequired.title')} backHref="/account">
      <section className="module-panel app-error-panel">
        <EmptyState icon="lock">
          <h1>{t('admin.loginRequired.title')}</h1>
          <p>{t('admin.loginRequired.description')}</p>
          <div className="app-error-actions">
            <ButtonLink
              href={appPath('/api/auth/ldpass/start')}
              variant="primary"
              icon="login"
            >
              {t('admin.loginRequired.action')}
            </ButtonLink>
          </div>
        </EmptyState>
      </section>
    </SecondaryShell>
  );
}
