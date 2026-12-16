import { cookies } from 'next/headers';
import { SecondaryShell } from '../../components/app-shell';
import { AccountSettingsPanel } from '../../components/account-settings-panel';
import { isLocalAdminUser } from '../../lib/local-admin';
import { readRuntimeConfig } from '../../lib/runtime-config';
import { getPageMetadata } from '../../lib/site-metadata';
import { readYctServerSession } from '../../lib/yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from '../../lib/yct-session';

export async function generateMetadata() {
  return getPageMetadata('account');
}

export default async function AccountPage({
  searchParams,
}: Readonly<{
  searchParams?: Promise<{ auth?: string | string[] }>;
}>) {
  const config = readRuntimeConfig();
  const cookieStore = await cookies();
  const { sessionId } = resolveYctSessionCookie({
    standardSessionId: cookieStore.get(yctSessionCookieName)?.value,
    embeddedSessionId: cookieStore.get(yctEmbedSessionCookieName)?.value,
  });
  const serverSession = await readYctServerSession(sessionId);
  const resolvedSearchParams = searchParams ? await searchParams : undefined;
  const authStatus = Array.isArray(resolvedSearchParams?.auth)
    ? (resolvedSearchParams?.auth[0] ?? '')
    : (resolvedSearchParams?.auth ?? '');
  const snapshotUser = serverSession?.snapshot?.user;
  const isLocalAdmin = snapshotUser
    ? isLocalAdminUser({ id: snapshotUser.ldpassUserId, username: snapshotUser.username })
    : false;

  return (
    <SecondaryShell title="账号设置" titleKey="page.account" legalVariant="mobile">
      <AccountSettingsPanel
        auth={{
          ldpassConfigured: Boolean(config.ldpassBaseUrl && config.ldpassClientId),
          ldpassBaseUrl: config.ldpassBaseUrl,
          localAdminAuthEnabled: config.localAdminAuthEnabled,
          isLocalAdmin,
          status: normalizeAuthStatus(authStatus),
          session: serverSession?.snapshot,
        }}
      />
    </SecondaryShell>
  );
}

function normalizeAuthStatus(value: string) {
  const knownStatuses = [
    'login_success',
    'readonly',
    'logged_out',
    'state_invalid',
    'session_unavailable_localhost',
    'session_cookie_missing',
    'session_unavailable',
    'session_error',
    'ldpass_not_configured',
    'local_token_missing',
    'local_token_invalid',
    'local_token_forbidden',
    'local_token_not_personal',
    'local_token_verify_failed',
  ] as const;

  return knownStatuses.find((status) => status === value);
}
