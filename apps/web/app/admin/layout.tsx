import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AdminAccessFallback } from '../../components/admin-access-fallback';
import { readAdminAccessState } from '../../lib/admin-access';

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export default async function AdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  // 服务端同时校验会话与管理员成员身份：未通过时不渲染后台框架，
  // 也不把“已登录但非管理员”误判成未登录。
  const access = await readAdminAccessState();
  if (access !== 'authenticated') {
    return <AdminAccessFallback state={access} />;
  }

  return <>{children}</>;
}
