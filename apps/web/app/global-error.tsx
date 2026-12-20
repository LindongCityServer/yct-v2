'use client';

import { useEffect } from 'react';
import { appPath } from '../lib/app-paths';
import { useI18n } from '../lib/client-i18n';

/**
 * 根布局自身崩溃时的兜底：必须自带 <html>/<body>，
 * 且不能依赖站点 CSS（样式内联），保证错误至少可读、可恢复。
 */
export default function GlobalError({
  error,
  reset,
}: Readonly<{ error: Error & { digest?: string }; reset: () => void }>) {
  const { t } = useI18n();

  useEffect(() => {
    console.error('[global-error]', error);
  }, [error]);

  return (
    <html lang="zh-CN">
      <body
        style={{
          alignItems: 'center',
          display: 'flex',
          fontFamily: 'system-ui, sans-serif',
          justifyContent: 'center',
          margin: 0,
          minHeight: '100vh',
          padding: '24px',
        }}
      >
        <main role="alert" style={{ maxWidth: '32rem', textAlign: 'center' }}>
          <h1 style={{ fontSize: '1.25rem', margin: '0 0 8px' }}>{t('appError.title')}</h1>
          <p style={{ color: '#4a5553', margin: '0 0 20px' }}>{t('appError.description')}</p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                background: '#168f78',
                border: 0,
                borderRadius: '999px',
                color: '#fff',
                cursor: 'pointer',
                padding: '10px 20px',
              }}
            >
              {t('appError.retry')}
            </button>
            <a
              href={appPath('/')}
              style={{
                border: '1px solid #c3cdcb',
                borderRadius: '999px',
                color: '#111817',
                padding: '10px 20px',
                textDecoration: 'none',
              }}
            >
              {t('appError.home')}
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
