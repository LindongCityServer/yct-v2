'use client';

import { appPath } from '../lib/app-paths';
import { AdminPoiPanel } from './admin-poi-panel';

export function AdminPoiEditorPage({
  initialMarkerId,
}: Readonly<{
  initialMarkerId?: string;
}>) {
  // 关闭工作台后回到 POI 后台，并自动重新打开该 POI 的编辑弹窗。
  const backHref = initialMarkerId
    ? `/admin/map-poi?markerId=${encodeURIComponent(initialMarkerId)}`
    : '/admin/map-poi';

  return (
    <AdminPoiPanel
      editorMode="page"
      initialMarkerId={initialMarkerId}
      onEditorClose={() => {
        // 必须整页重新加载：几何工作台刚保存的几何要由后台重新拉取，
        // 用客户端路由返回可能命中缓存/复用旧组件状态，弹窗仍以保存前的几何初始化，
        // 再点保存就会把工作台刚写入的几何覆盖回旧值。
        // 延后一个任务，让保存完成后的 isDirty=false 先渲染，避免整页跳转触发未保存提示。
        window.setTimeout(() => window.location.assign(appPath(backHref)), 0);
      }}
    />
  );
}
