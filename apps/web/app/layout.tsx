import type { Metadata, Viewport } from 'next';
import { cookies } from 'next/headers';
import '@yct/design-tokens/tokens.css';
import { AnalyticsBridge } from '../components/analytics-bridge';
import { EmbeddedContextBridge } from '../components/embedded-context-bridge';
import { EmbeddedAuthBridge } from '../components/embedded-auth-bridge';
import { EmbeddedHostBridges } from '../components/embedded-host-bridges';
import { ClientDialogBridge } from '../components/client-dialog-bridge';
import { GlobalSearchHost } from '../components/global-search-host';
import { KeyboardShortcutBridge } from '../components/keyboard-shortcut-bridge';
import { LiquidMaterialBridge } from '../components/liquid-material-bridge';
import { LoginRequiredBridge } from '../components/login-required-bridge';
import { PreferenceBridge } from '../components/preference-bridge';
import { PwaBridge } from '../components/pwa-bridge';
import { ToastViewport } from '../components/toast-viewport';
import { appPath } from '../lib/app-paths';
import {
  normalizeThemeMode,
  themePreferenceBootstrapScript,
  themePreferenceCookieName,
} from '../lib/theme-preference-cookie';
import { publicSiteUrl } from '../lib/public-api';
import {
  createSiteMetadata,
  getSiteDescription,
  getSiteName,
  resolveRequestLocale,
  serializeJsonLd,
} from '../lib/site-metadata';
import './styles/10-base.css';
import './styles/20-layout.css';
import './styles/30-components.css';
import './styles/40-admin.css';
import './styles/50-materials.css';
import './styles/60-pages.css';
import './styles/65-map-navigation.css';
import './styles/66-map-navigation-ask.css';
import './styles/70-data.css';
import './styles/80-controls-board.css';
import './styles/90-compat-standard.css';

// 站点地址来自部署环境，确保 JSON-LD 和 metadataBase 不会在构建机上固化为 localhost。
export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  const locale = await resolveRequestLocale();
  return {
    ...createSiteMetadata(locale),
    metadataBase: new URL(publicSiteUrl('/')),
    icons: {
      icon: [
        { url: appPath('/icons/yct-icon.svg?v=2026-08-19-01'), type: 'image/svg+xml' },
        {
          url: appPath('/icons/yct-icon-192.png?v=2026-08-19-01'),
          sizes: '192x192',
          type: 'image/png',
        },
      ],
      shortcut: [{ url: appPath('/icons/yct-icon.svg?v=2026-08-19-01'), type: 'image/svg+xml' }],
      apple: [
        {
          url: appPath('/icons/yct-icon-192.png?v=2026-08-19-01'),
          sizes: '192x192',
          type: 'image/png',
        },
      ],
    },
  };
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  // 让 iOS 16.7 的 env(safe-area-inset-*) 生效，顶栏/底栏才能避开刘海与 Home 指示条。
  viewportFit: 'cover',
  themeColor: '#168F78',
};

export default async function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  const shouldExposePwaManifest = process.env.NODE_ENV === 'production';
  const locale = await resolveRequestLocale();
  const siteName = getSiteName(locale);
  // 主题偏好由 cookie 带到服务端，首屏即输出正确的 data-color-scheme。
  const cookieStore = await cookies();
  const themeMode = normalizeThemeMode(cookieStore.get(themePreferenceCookieName)?.value);

  return (
    <html lang={locale} data-color-scheme={themeMode} data-material-mode="balanced">
      <head>
        <script dangerouslySetInnerHTML={{ __html: themePreferenceBootstrapScript }} />
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: serializeJsonLd({
              '@context': 'https://schema.org',
              '@type': 'WebSite',
              name: siteName,
              alternateName: 'Yuchengtong',
              url: publicSiteUrl('/'),
              description: getSiteDescription(locale),
              potentialAction: {
                '@type': 'SearchAction',
                target: `${publicSiteUrl('/search')}?q={search_term_string}`,
                'query-input': 'required name=search_term_string',
              },
            }),
          }}
        />
        {shouldExposePwaManifest ? (
          <link rel="manifest" href={appPath('/manifest.webmanifest')} />
        ) : null}
      </head>
      <body>
        <AnalyticsBridge />
        <EmbeddedContextBridge />
        <EmbeddedAuthBridge />
        <EmbeddedHostBridges />
        <ClientDialogBridge />
        <GlobalSearchHost />
        <KeyboardShortcutBridge />
        <LoginRequiredBridge />
        <PreferenceBridge />
        <LiquidMaterialBridge />
        <PwaBridge />
        <ToastViewport />
        {children}
      </body>
    </html>
  );
}
