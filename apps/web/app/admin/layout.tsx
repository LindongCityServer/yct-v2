import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AdminLoginRequired } from '../../components/admin-login-required';
import { readAdminAccessState } from '../../lib/admin-access';

export const metadata: Metadata = {
  robots: {
    index: false,
    follow: false,
  },
};

export default async function AdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  // 服务端先确认会话再渲染：未登录直接返回登录引导页，避免后台框架闪现。
  const access = await readAdminAccessState();
  if (access !== 'authenticated') {
    return <AdminLoginRequired />;
  }

  return <>{children}</>;
}
