import Link from 'next/link';
import { appPath } from '../lib/app-paths';

const adminEntries = [
  {
    path: '/admin',
    icon: 'space_dashboard',
    title: '概览',
    description: '查看后台状态摘要和各业务域入口。',
  },
  {
    path: '/admin/operations',
    icon: 'admin_panel_settings',
    title: '内容后台',
    description: '管理内容、素材、首页强提醒和运营展示。',
  },
  {
    path: '/admin/audit-events',
    icon: 'fact_check',
    title: '审计事件',
    description: '追踪后台事件、操作者、实体 ID、派发状态和失败原因。',
  },
  {
    path: '/admin/memberships',
    icon: 'manage_accounts',
    title: '管理员成员',
    description: '从真实雨城通用户中授予、调整或停用后台权限。',
  },
  {
    path: '/admin/services',
    icon: 'dashboard_customize',
    title: '服务后台',
    description: '维护服务入口、排序、上下线状态和跳转方式。',
  },
  {
    path: '/admin/materials',
    icon: 'design_services',
    title: '物料后台',
    description: '维护 SVG 模板版本并审核用户自定义物料。',
  },
  {
    path: '/admin/transit',
    icon: 'route',
    title: '线路与班次后台',
    description: '管理线路、班次、交通方式、服务摘要和发布版本。',
  },
  {
    path: '/admin/map-poi',
    icon: 'add_location_alt',
    title: 'POI 后台',
    description: '审核 POI 投稿，维护分类、图标和地图资料。',
  },
  {
    path: '/admin/map-settings',
    icon: 'map',
    title: '地图设置',
    description: '维护主世界、默认高度和道路规划基础参数。',
  },
  {
    path: '/admin/map-signage',
    icon: 'signpost',
    title: '方向标志与路口',
    description: '管理地点方向标志、出口方向标志和路口进口车道。',
  },
  {
    path: '/admin/map-areas',
    icon: 'account_tree',
    title: '行政区划',
    description: '维护独立行政区划边界、层级和公开状态。',
  },
  {
    path: '/admin/translations',
    icon: 'translate',
    title: '名称翻译',
    description: '维护地名、路名、站名和线路名的其他语种译名。',
  },
  {
    path: '/admin/api-tokens',
    icon: 'key',
    title: '接口 Token',
    description: '生成和管理自己的远程管理 Token，超级管理员可管理其他管理员。',
  },
] as const;

export function AdminSectionNavigation({
  currentPath,
  includeOverview = false,
}: Readonly<{
  currentPath?: string;
  includeOverview?: boolean;
}>) {
  const isAdminHome = currentPath === '/admin' && !includeOverview;

  return (
    <nav
      className={`service-entry-grid admin-home-grid${isAdminHome ? ' is-admin-home' : ''}`}
      aria-label="后台导航"
    >
      {adminEntries.map((entry) => (
        <Link
          className={`service-entry admin-home-entry${
            entry.path === '/admin' ? ' is-overview-entry' : ''
          }`}
          href={appPath(entry.path)}
          aria-current={currentPath === entry.path ? 'page' : undefined}
          key={entry.path}
        >
          <span className="material-symbols-outlined" aria-hidden="true">
            {entry.icon}
          </span>
          <span>
            <strong>{entry.title}</strong>
            <span className="muted">{entry.description}</span>
          </span>
        </Link>
      ))}
    </nav>
  );
}
