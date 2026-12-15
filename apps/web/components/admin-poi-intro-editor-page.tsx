'use client';

import { appPath } from '../lib/app-paths';
import { AdminPoiPanel } from './admin-poi-panel';

export function AdminPoiIntroEditorPage({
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
      pageWorkspace="intro"
      onEditorClose={() => {
        // 与几何工作台一致：整页返回，确保弹窗用保存后的最新资料重新初始化。
        window.setTimeout(() => window.location.assign(appPath(backHref)), 0);
      }}
    />
  );
}
