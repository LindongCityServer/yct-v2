'use client';

import { SecondaryShell } from './app-shell';
import { ButtonLink } from './ui/button';
import { EmptyState } from './ui/status';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';

export type AdminAccessFallbackState = 'anonymous' | 'forbidden' | 'unavailable';

const fallbackContent = {
  anonymous: {
    description: 'admin.loginRequired.description',
    icon: 'login',
    title: 'admin.loginRequired.title',
  },
  forbidden: {
    description: 'admin.forbidden.description',
    icon: 'block',
    title: 'admin.forbidden.title',
  },
  unavailable: {
    description: 'admin.unavailable.description',
    icon: 'cloud_off',
    title: 'admin.unavailable.title',
  },
} as const;

/**
 * 后台服务端守卫的兜底页：未登录、已登录但非管理员、会话存储不可用
 * 三种情况都不渲染任何后台内容框架，也不把非管理员当成未登录。
 */
export function AdminAccessFallback({
  state,
}: Readonly<{ state: AdminAccessFallbackState }>) {
  const { t } = useI18n();
  const content = fallbackContent[state];

  return (
    <SecondaryShell title={t(content.title)} backHref={appPath('/account')}>
      <section className="module-panel app-error-panel">
        <EmptyState icon={content.icon}>
          <h1>{t(content.title)}</h1>
          <p>{t(content.description)}</p>
          {state === 'anonymous' ? (
            <div className="app-error-actions">
              <ButtonLink
                href={appPath('/api/auth/ldpass/start')}
                variant="primary"
                icon="login"
              >
                {t('admin.loginRequired.action')}
              </ButtonLink>
            </div>
          ) : null}
        </EmptyState>
      </section>
    </SecondaryShell>
  );
}
