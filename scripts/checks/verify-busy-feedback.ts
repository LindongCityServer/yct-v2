import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { readAppStyles } from './app-styles';
import { Button, IconButton } from '../../apps/web/components/ui/button';
import { EditorToolbarActionButton } from '../../apps/web/components/editor/editor-toolbar-actions';
import {
  publishToastRequested,
  registerToastSink,
  subscribeToastRequested,
} from '../../apps/web/lib/client-toast-events';

// 与 Web 应用使用同一份 React；根目录不直接依赖它。
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const React = web('react');
const { renderToStaticMarkup } = web('react-dom/server');
Object.assign(globalThis, { React });

test('文字和图标按钮：加载时锁定且仅显示一个忙碌图标；禁用时没有加载反馈', () => {
  for (const component of [Button, IconButton]) {
    const render = (props: object) =>
      renderToStaticMarkup(
        React.createElement(component, { icon: 'save', label: '保存', ...props }),
      );
    const loading = render({ loading: true });
    assert.match(loading, /disabled=""/);
    assert.match(loading, /aria-busy="true"/);
    assert.equal(loading.match(/progress_activity/g)?.length, 1);
    const disabled = render({ disabled: true });
    assert.match(disabled, /disabled=""/);
    assert.doesNotMatch(disabled, /aria-busy="true"|progress_activity/);
    assert.match(render({ 'aria-busy': true }), /aria-busy="true"/);
    assert.doesNotMatch(render({}), /disabled=""|aria-busy="true"/);
  }
});

test('工作台同组按钮不会因联动禁用而同时进入忙碌态', () => {
  const render = (busy: boolean) =>
    renderToStaticMarkup(
      React.createElement(EditorToolbarActionButton, {
        item: { id: 'save', label: '保存', icon: 'save', disabled: true, busy, onClick() {} },
      }),
    );
  assert.match(render(true), /aria-busy="true"/);
  assert.doesNotMatch(render(false), /aria-busy="true"|progress_activity/);
  const styles = readAppStyles();
  assert.ok(
    /\[aria-busy='true'\] \*[^{}]+\{\s*cursor: progress !important/.test(styles),
    '子元素使用忙碌光标',
  );
  assert.ok(
    !/\.module-panel\.is-busy button:disabled|\.visual-editor-page\[aria-busy='true'\] :disabled/.test(
      styles,
    ),
    '不得将整个面板的禁用按钮标为加载中',
  );
});

test('Toast 在宿主接管时不重复展示；宿主失效时回退至站内浮层', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { value: new EventTarget(), configurable: true });
  const messages: string[] = [];
  const stop = subscribeToastRequested(({ message, tone }) => messages.push(`${tone}:${message}`));
  let unregister = registerToastSink(() => true);
  try {
    publishToastRequested({ message: '已保存', tone: 'success' });
    assert.deepEqual(messages, []);
    unregister();
    unregister = registerToastSink(() => {
      throw new Error('offline');
    });
    publishToastRequested({ message: '  批量审核部分失败  ', tone: 'warning' });
    unregister();
    publishToastRequested({ message: '已保存', tone: 'success' });
    assert.deepEqual(messages, ['warning:批量审核部分失败', 'success:已保存']);
  } finally {
    unregister();
    stop();
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  }
});
