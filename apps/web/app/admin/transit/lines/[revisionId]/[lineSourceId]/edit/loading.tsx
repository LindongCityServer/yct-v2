import { EditorLoadingState } from '../../../../../../../components/editor/editor-loading-state';
import { appPath } from '../../../../../../../lib/app-paths';

export default function LoadingLineEditor() {
  return (
    <EditorLoadingState
      backHref={appPath('/admin/transit?section=lines')}
      backLabel="返回线路后台"
      icon="route"
      status="正在打开线路几何工作台…"
    />
  );
}
