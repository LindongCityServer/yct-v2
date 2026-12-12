'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { appPath } from '../lib/app-paths';
import {
  readAssistantEntryPreference,
  subscribeAssistantEntryPreferenceChanged,
} from '../lib/client-assistant-entry-preference';
import {
  publishAppNavigationToggleRequested,
  publishMapRouteShortcutRequested,
  publishMapViewShortcutRequested,
  publishMapZoomRequested,
  subscribeMapShortcutContextChanged,
} from '../lib/client-map-ui-events';
import { useI18n, type CommonMessageKey } from '../lib/client-i18n';
import { IconButton } from './ui/button';
import {
  AREA_EDITOR_SHORTCUT_IDS,
  EDITOR_SHORTCUT_CATALOG,
  EDITOR_SHORTCUT_GROUPS,
  LINE_EDITOR_SHORTCUT_IDS,
  MARKDOWN_EDITOR_SHORTCUT_IDS,
  METRO_WAYFINDING_SHORTCUT_IDS,
  POI_GEOMETRY_SHORTCUT_IDS,
  POI_INTRO_SHORTCUT_IDS,
  TRIP_WORKBENCH_SHORTCUT_IDS,
} from '../lib/editor/shortcuts';
import { Modal } from './ui/modal';

const controlHoldDurationMs = 600;
/** 双击斜杠触发「手气不错」的时间窗与单击聚焦搜索的延迟。 */
const doubleSlashWindowMs = 280;
const slashFocusDelayMs = 320;
const navigationShortcuts = [
  { digit: '1', href: '/', labelKey: 'nav.operations' },
  { digit: '2', href: '/map', labelKey: 'nav.map' },
  { digit: '3', href: '/travel', labelKey: 'nav.travel' },
  { digit: '4', href: '/services', labelKey: 'nav.services' },
] as const satisfies ReadonlyArray<{
  digit: string;
  href: string;
  labelKey: CommonMessageKey;
}>;

export function KeyboardShortcutBridge() {
  const pathname = usePathname();
  const router = useRouter();
  const { t } = useI18n();
  const [shortcutDialogOpen, setShortcutDialogOpen] = useState(false);
  const [assistantEntryEnabled, setAssistantEntryEnabled] = useState(
    () => readAssistantEntryPreference().enabled,
  );
  const [mapShortcutContext, setMapShortcutContext] = useState({
    canPlanFocusedMarker: false,
    canSwapRouteEndpoints: false,
    canFocusSearch: false,
    canToggleFavorite: false,
    canSearchNearby: false,
    canSwitchHistory: false,
  });
  const controlTimer = useRef<number | null>(null);
  const controlHeld = useRef(false);
  const slashTimer = useRef<number | null>(null);
  const lastSlashAt = useRef(0);
  const mapPath = appPath('/map');
  // 只有 /map 本体挂载 MapStage；/map/lines/[id] 是线路详情页，没有地图快捷键。
  const isMapPage = pathname === mapPath;
  const isLineEditorPage =
    pathname.startsWith(appPath('/admin/transit/lines/')) && pathname.endsWith('/edit');
  const isTripWorkbenchPage =
    pathname.startsWith(appPath('/admin/transit/lines/')) && pathname.endsWith('/schedule');
  const isWayfindingPage =
    pathname === appPath('/services/road-materials') ||
    pathname.startsWith(`${appPath('/services/road-materials')}/`);
  const isTransitWayfindingPage = pathname === appPath('/services/transit-materials');
  const isPoiIntroEditorPage = pathname === appPath('/admin/map-poi/intro-editor');
  const isMarkdownEditorPage = pathname === appPath('/admin/operations/editor');
  const isGeometryEditorPage = pathname === appPath('/admin/map-poi/editor');
  const isAreaEditorPage = pathname === appPath('/admin/map-areas/editor');
  const showGlobalSearchShortcut =
    !pathname.startsWith(appPath('/admin')) && !pathname.startsWith(appPath('/auth'));
  // 列表页快捷键只在 /admin/operations 生效；/admin/map-poi 的列表 Hook 在面板模式下关闭。
  const isAdminReviewPage = pathname === appPath('/admin/operations');
  const isTravelPage = pathname === appPath('/travel/schedules');
  const isDocumentTocPage =
    pathname.startsWith(`${appPath('/operations')}/`) || pathname === appPath('/services/faq');

  useEffect(() => subscribeMapShortcutContextChanged(setMapShortcutContext), []);

  useEffect(() => {
    const sync = () => setAssistantEntryEnabled(readAssistantEntryPreference().enabled);
    sync();
    return subscribeAssistantEntryPreferenceChanged(sync);
  }, []);

  useEffect(() => {
    const clearControlTimer = () => {
      if (controlTimer.current !== null) {
        window.clearTimeout(controlTimer.current);
        controlTimer.current = null;
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        (event.defaultPrevented ||
          event.repeat ||
          event.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey)
      )
        return;
      if (event.key === 'Escape' && shortcutDialogOpen) {
        event.preventDefault();
        setShortcutDialogOpen(false);
        return;
      }

      if (event.key === 'Control') {
        if (event.repeat || controlTimer.current !== null || shortcutDialogOpen) {
          return;
        }
        controlHeld.current = true;
        controlTimer.current = window.setTimeout(() => {
          controlTimer.current = null;
          if (controlHeld.current) {
            setShortcutDialogOpen(true);
          }
        }, controlHoldDurationMs);
        return;
      }

      if (event.ctrlKey && controlHeld.current) {
        clearControlTimer();
        if (shortcutDialogOpen) {
          setShortcutDialogOpen(false);
        }
      }

      if (event.key === 'Escape' && isMapPage && !shortcutDialogOpen && !hasOpenGlobalOverlay()) {
        event.preventDefault();
        publishMapViewShortcutRequested({ command: 'dismiss', source: 'keyboard' });
        return;
      }

      if (
        !shortcutDialogOpen &&
        isMapPage &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.repeat &&
        !isEditableTarget(event.target)
      ) {
        const viewKey = event.key.toLowerCase();
        if (viewKey === 'l' || viewKey === 'f' || viewKey === 'n') {
          event.preventDefault();
          publishMapViewShortcutRequested({
            command:
              viewKey === 'l'
                ? 'toggle_layers'
                : viewKey === 'f'
                  ? 'toggle_favorite'
                  : 'search_nearby',
            source: 'keyboard',
          });
          return;
        }
      }

      if (event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.repeat) {
        if (event.key === '\\') {
          event.preventDefault();
          publishAppNavigationToggleRequested({ source: 'keyboard' });
          return;
        }

        const shortcut = navigationShortcuts.find((item) => item.digit === event.key);
        if (shortcut) {
          event.preventDefault();
          router.push(appPath(shortcut.href));
          return;
        }
      }

      if (
        !shortcutDialogOpen &&
        isMapPage &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.repeat &&
        event.key === 'Enter'
      ) {
        if (event.shiftKey && mapShortcutContext.canSwapRouteEndpoints) {
          event.preventDefault();
          publishMapRouteShortcutRequested({ command: 'swap_endpoints', source: 'keyboard' });
          return;
        }

        if (
          !event.shiftKey &&
          mapShortcutContext.canPlanFocusedMarker &&
          !isInteractiveTarget(event.target)
        ) {
          event.preventDefault();
          publishMapRouteShortcutRequested({
            command: 'plan_focused_marker',
            source: 'keyboard',
          });
          return;
        }
      }

      if (
        !shortcutDialogOpen &&
        isMapPage &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        !event.repeat &&
        !isEditableTarget(event.target)
      ) {
        if (event.key === '/') {
          event.preventDefault();
          const now = Date.now();
          const isDoubleTap = now - lastSlashAt.current <= doubleSlashWindowMs;
          lastSlashAt.current = now;
          if (slashTimer.current !== null) {
            window.clearTimeout(slashTimer.current);
            slashTimer.current = null;
          }
          if (isDoubleTap) {
            lastSlashAt.current = 0;
            publishMapViewShortcutRequested({ command: 'random_explore', source: 'keyboard' });
            return;
          }
          // 延迟聚焦搜索，给第二次斜杠留出识别窗口，避免双击被拆成两次单击。
          slashTimer.current = window.setTimeout(() => {
            slashTimer.current = null;
            publishMapViewShortcutRequested({ command: 'focus_search', source: 'keyboard' });
          }, slashFocusDelayMs);
          return;
        }

        if (event.key === '0') {
          event.preventDefault();
          publishMapViewShortcutRequested({ command: 'reset_view', source: 'keyboard' });
          return;
        }
      }

      if (
        !shortcutDialogOpen &&
        isMapPage &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !isEditableTarget(event.target) &&
        (event.key === '=' || event.key === '+' || event.key === '-')
      ) {
        event.preventDefault();
        publishMapZoomRequested({
          delta: event.key === '-' ? -0.5 : 0.5,
          source: 'keyboard',
        });
      }
    };

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key !== 'Control') {
        return;
      }
      controlHeld.current = false;
      clearControlTimer();
      setShortcutDialogOpen(false);
    };

    const handleWindowBlur = () => {
      controlHeld.current = false;
      clearControlTimer();
      setShortcutDialogOpen(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      clearControlTimer();
      if (slashTimer.current !== null) {
        window.clearTimeout(slashTimer.current);
        slashTimer.current = null;
      }
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [isMapPage, mapShortcutContext, router, shortcutDialogOpen]);

  // 面板打开后，鼠标在面板外移动超过阈值就关闭，避免按住 Ctrl 时遮挡后续拖拽/点击。
  useEffect(() => {
    if (!shortcutDialogOpen) {
      return undefined;
    }

    const moveThresholdPx = 16;
    let origin: { x: number; y: number } | null = null;

    const handleMouseMove = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest('.shortcut-dialog')) {
        return;
      }
      if (!origin) {
        origin = { x: event.clientX, y: event.clientY };
        return;
      }
      if (
        Math.abs(event.clientX - origin.x) + Math.abs(event.clientY - origin.y) >
        moveThresholdPx
      ) {
        setShortcutDialogOpen(false);
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    return () => window.removeEventListener('mousemove', handleMouseMove);
  }, [shortcutDialogOpen]);

  if (!shortcutDialogOpen) {
    return null;
  }

  const closeDialog = () => setShortcutDialogOpen(false);
  const availableNavigationShortcuts = navigationShortcuts.filter(
    (shortcut) => !isCurrentNavigationPath(pathname, appPath(shortcut.href)),
  );
  // 问一问界面已经打开时才提示它的专属快捷键（语音按住 Shift、结果间移动等）。
  const assistantPanelVisible = hasVisibleAssistantPanel();
  // 只有桌面侧栏存在时 Alt+\ 才有可见效果（二级页、窄屏都没有侧栏）。
  const hasDesktopSidebar =
    typeof window !== 'undefined' &&
    window.matchMedia('(min-width: 761px)').matches &&
    Boolean(document.querySelector('.rail'));
  const travelPanelVisible = Boolean(document.querySelector('.travel-schedule-panel'));
  const documentTocVisible = Boolean(document.querySelector('#operation-table-of-contents'));
  // 公交物料页可能切到公交/线路图等表单模板，此时导视编辑器不在 DOM 里，对应键位也不生效。
  const transitWayfindingEditorVisible = Boolean(
    document.querySelector('.metro-wayfinding-editor'),
  );

  return (
    <Modal
      labelledBy="keyboard-shortcuts-title"
      ariaModal={false}
      backdropClassName="shortcut-backdrop"
      className="shortcut-dialog"
      as="div"
      onBackdropClick={() => closeDialog}
    >
      <header className="shortcut-dialog-header">
        <h2 id="keyboard-shortcuts-title">{t('shortcut.title')}</h2>
        <IconButton icon="close" label={t('shortcut.close')} onClick={closeDialog} />
      </header>

      <div className="shortcut-columns">
        {showGlobalSearchShortcut && assistantEntryEnabled ? (
          <section className="shortcut-section" aria-labelledby="shortcut-global-title">
            <h3 id="shortcut-global-title">{t('shortcut.global')}</h3>
            <dl className="shortcut-list">
              <div>
                <dt>{t('shortcut.globalSearch')}</dt>
                <dd>
                  <KeyboardKeys keys={[t('shortcut.doubleShift')]} />
                </dd>
              </div>
              {assistantPanelVisible ? (
                <>
                  <div>
                    <dt>{t('shortcut.voiceInputPanel')}</dt>
                    <dd>
                      <KeyboardKeys keys={[t('shortcut.voiceHold')]} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('shortcut.voiceInputGlobal')}</dt>
                    <dd>
                      <KeyboardKeys keys={[t('shortcut.voiceDoubleTapHold')]} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('shortcut.searchResults')}</dt>
                    <dd>
                      <KeyboardKeys keys={['↑', '↓']} />
                    </dd>
                  </div>
                </>
              ) : null}
            </dl>
          </section>
        ) : null}

        {availableNavigationShortcuts.length > 0 ? (
          <section className="shortcut-section" aria-labelledby="shortcut-navigation-title">
            <h3 id="shortcut-navigation-title">{t('nav.label')}</h3>
            <dl className="shortcut-list">
              {isMapPage ? (
                <>
                  {mapShortcutContext.canFocusSearch ? (
                    <div>
                      <dt>{t('shortcut.focusMapSearch')}</dt>
                      <dd>
                        <KeyboardKeys keys={['/']} />
                      </dd>
                    </div>
                  ) : null}
                  <div>
                    <dt>{t('shortcut.doubleSlashExplore')}</dt>
                    <dd>
                      <KeyboardKeys keys={['/ /']} />
                    </dd>
                  </div>
                  <div>
                    <dt>{t('shortcut.resetMapView')}</dt>
                    <dd>
                      <KeyboardKeys keys={['0']} />
                    </dd>
                  </div>
                </>
              ) : null}
              {hasDesktopSidebar ? (
                <div>
                  <dt>{t('shortcut.toggleNavigation')}</dt>
                  <dd>
                    <KeyboardKeys keys={['Alt', '\\']} />
                  </dd>
                </div>
              ) : null}
              {availableNavigationShortcuts.map((shortcut) => (
                <div key={shortcut.digit}>
                  <dt>{t(shortcut.labelKey)}</dt>
                  <dd>
                    <KeyboardKeys keys={['Alt', shortcut.digit]} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}

        {isMapPage ? (
          <section className="shortcut-section" aria-labelledby="shortcut-map-title">
            <h3 id="shortcut-map-title">{t('shortcut.map')}</h3>
            <dl className="shortcut-list">
              <div>
                <dt>{t('map.toolbar.zoomIn')}</dt>
                <dd>
                  <KeyboardKeys keys={['+ / =']} />
                </dd>
              </div>
              <div>
                <dt>{t('map.toolbar.zoomOut')}</dt>
                <dd>
                  <KeyboardKeys keys={['-']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.panMap')}</dt>
                <dd>
                  <KeyboardKeys keys={['WASD / ↑↓←→']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.toggleLayers')}</dt>
                <dd>
                  <KeyboardKeys keys={['L']} />
                </dd>
              </div>
              {mapShortcutContext.canSwitchHistory ? (
                <div>
                  <dt>{t('shortcut.switchMapHistory')}</dt>
                  <dd>
                    <KeyboardKeys keys={['Alt', '← / →']} />
                  </dd>
                </div>
              ) : null}
              {mapShortcutContext.canToggleFavorite ? (
                <div>
                  <dt>{t('shortcut.toggleFavorite')}</dt>
                  <dd>
                    <KeyboardKeys keys={['F']} />
                  </dd>
                </div>
              ) : null}
              {mapShortcutContext.canSearchNearby ? (
                <div>
                  <dt>{t('shortcut.searchNearby')}</dt>
                  <dd>
                    <KeyboardKeys keys={['N']} />
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>{t('shortcut.dismissLayers')}</dt>
                <dd>
                  <KeyboardKeys keys={['Esc']} />
                </dd>
              </div>
              {mapShortcutContext.canSwapRouteEndpoints ? (
                <div>
                  <dt>{t('shortcut.swapRouteEndpoints')}</dt>
                  <dd>
                    <KeyboardKeys keys={['Shift', 'Enter']} />
                  </dd>
                </div>
              ) : null}
              {mapShortcutContext.canPlanFocusedMarker ? (
                <div>
                  <dt>{t('shortcut.planFocusedMarker')}</dt>
                  <dd>
                    <KeyboardKeys keys={['Enter']} />
                  </dd>
                </div>
              ) : null}
            </dl>
          </section>
        ) : null}

        {isMapPage ? (
          <section className="shortcut-section" aria-labelledby="shortcut-map-3d-title">
            <h3 id="shortcut-map-3d-title">{t('shortcut.map3d')}</h3>
            <dl className="shortcut-list">
              <div>
                <dt>{t('shortcut.map3dRotate')}</dt>
                <dd>
                  <KeyboardKeys keys={['Q / E', 'Home / End']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.map3dPitch')}</dt>
                <dd>
                  <KeyboardKeys keys={['R / V', 'PgUp / PgDn']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.map3dOrbit')}</dt>
                <dd>
                  <KeyboardKeys keys={['滚轮拖拽']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.map3dPinchPitch')}</dt>
                <dd>
                  <KeyboardKeys keys={['双指上下移']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.map3dPinchRotate')}</dt>
                <dd>
                  <KeyboardKeys keys={['双指旋转']} />
                </dd>
              </div>
            </dl>
          </section>
        ) : null}

        {isLineEditorPage
          ? EDITOR_SHORTCUT_GROUPS.map((group) => {
              const shortcuts = LINE_EDITOR_SHORTCUT_IDS.map(
                (key) => EDITOR_SHORTCUT_CATALOG[key],
              ).filter((shortcut) => shortcut.group === group.id);
              if (shortcuts.length === 0) {
                return null;
              }
              return (
                <section
                  className="shortcut-section"
                  key={group.id}
                  aria-labelledby={`shortcut-line-editor-${group.id}`}
                >
                  <h3 id={`shortcut-line-editor-${group.id}`}>
                    {`${t('shortcut.lineEditor')} · ${group.label}`}
                  </h3>
                  <dl className="shortcut-list">
                    {shortcuts.map((shortcut) => (
                      <div key={shortcut.id}>
                        <dt>{shortcut.label}</dt>
                        <dd>
                          <KeyboardKeys keys={[...shortcut.displayKeys]} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              );
            })
          : null}

        {isTransitWayfindingPage && transitWayfindingEditorVisible
          ? EDITOR_SHORTCUT_GROUPS.map((group) => {
              const shortcuts = METRO_WAYFINDING_SHORTCUT_IDS.map(
                (key) => EDITOR_SHORTCUT_CATALOG[key],
              ).filter((shortcut) => shortcut.group === group.id);
              if (shortcuts.length === 0) {
                return null;
              }
              return (
                <section
                  className="shortcut-section"
                  key={group.id}
                  aria-labelledby={`shortcut-transit-wayfinding-${group.id}`}
                >
                  <h3 id={`shortcut-transit-wayfinding-${group.id}`}>
                    {`公共交通导视工作台 · ${group.label}`}
                  </h3>
                  <dl className="shortcut-list">
                    {shortcuts.map((shortcut) => (
                      <div key={shortcut.id}>
                        <dt>{shortcut.label}</dt>
                        <dd>
                          <KeyboardKeys keys={[...shortcut.displayKeys]} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              );
            })
          : null}

        {isWayfindingPage || (isTransitWayfindingPage && !transitWayfindingEditorVisible) ? (
          <MaterialWorkspaceShortcutSection title={t('shortcut.wayfinding')} />
        ) : null}

        {isTravelPage && travelPanelVisible ? (
          <section className="shortcut-section" aria-labelledby="shortcut-travel-title">
            <h3 id="shortcut-travel-title">{t('shortcut.travel')}</h3>
            <dl className="shortcut-list">
              <div>
                <dt>{t('shortcut.focusScheduleSearch')}</dt>
                <dd>
                  <KeyboardKeys keys={['/']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.resetFilters')}</dt>
                <dd>
                  <KeyboardKeys keys={['Esc']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.planJourney')}</dt>
                <dd>
                  <KeyboardKeys keys={['Ctrl', 'Enter']} />
                </dd>
              </div>
            </dl>
          </section>
        ) : null}

        {isDocumentTocPage && documentTocVisible ? (
          <section className="shortcut-section" aria-labelledby="shortcut-operation-detail-title">
            <h3 id="shortcut-operation-detail-title">{t('shortcut.documentToc')}</h3>
            <dl className="shortcut-list">
              <div>
                <dt>{t('shortcut.sections')}</dt>
                <dd>
                  <KeyboardKeys keys={['J', 'K']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.firstLastSection')}</dt>
                <dd>
                  <KeyboardKeys keys={['G / Shift+G']} />
                </dd>
              </div>
            </dl>
          </section>
        ) : null}

        {isGeometryEditorPage ? (
          <section className="shortcut-section" aria-labelledby="shortcut-geometry-editor-title">
            <h3 id="shortcut-geometry-editor-title">几何编辑</h3>
            <dl className="shortcut-list">
              {POI_GEOMETRY_SHORTCUT_IDS.map((key) => {
                const shortcut = EDITOR_SHORTCUT_CATALOG[key];
                return (
                  <div key={shortcut.id}>
                    <dt>{shortcut.label}</dt>
                    <dd>
                      <KeyboardKeys keys={[...shortcut.displayKeys]} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        ) : null}

        {isPoiIntroEditorPage ? (
          <section className="shortcut-section" aria-labelledby="shortcut-poi-intro-editor-title">
            <h3 id="shortcut-poi-intro-editor-title">POI 简介工作台</h3>
            <dl className="shortcut-list">
              {POI_INTRO_SHORTCUT_IDS.map((key) => {
                const shortcut = EDITOR_SHORTCUT_CATALOG[key];
                return (
                  <div key={shortcut.id}>
                    <dt>{shortcut.label}</dt>
                    <dd>
                      <KeyboardKeys keys={[...shortcut.displayKeys]} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        ) : null}

        {isMarkdownEditorPage
          ? EDITOR_SHORTCUT_GROUPS.map((group) => {
              const shortcuts = MARKDOWN_EDITOR_SHORTCUT_IDS.map(
                (key) => EDITOR_SHORTCUT_CATALOG[key],
              ).filter((shortcut) => shortcut.group === group.id);
              if (shortcuts.length === 0) {
                return null;
              }
              return (
                <section
                  className="shortcut-section"
                  key={group.id}
                  aria-labelledby={`shortcut-markdown-editor-${group.id}`}
                >
                  <h3 id={`shortcut-markdown-editor-${group.id}`}>
                    {`运营消息工作台 · ${group.label}`}
                  </h3>
                  <dl className="shortcut-list">
                    {shortcuts.map((shortcut) => (
                      <div key={shortcut.id}>
                        <dt>{shortcut.label}</dt>
                        <dd>
                          <KeyboardKeys keys={[...shortcut.displayKeys]} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              );
            })
          : null}

        {isAreaEditorPage ? (
          <section className="shortcut-section" aria-labelledby="shortcut-area-editor-title">
            <h3 id="shortcut-area-editor-title">区划工作台</h3>
            <dl className="shortcut-list">
              {AREA_EDITOR_SHORTCUT_IDS.map((key) => {
                const shortcut = EDITOR_SHORTCUT_CATALOG[key];
                return (
                  <div key={shortcut.id}>
                    <dt>{shortcut.label}</dt>
                    <dd>
                      <KeyboardKeys keys={[...shortcut.displayKeys]} />
                    </dd>
                  </div>
                );
              })}
            </dl>
          </section>
        ) : null}

        {isAdminReviewPage ? (
          <section className="shortcut-section" aria-labelledby="shortcut-admin-review-title">
            <h3 id="shortcut-admin-review-title">{t('shortcut.adminReview')}</h3>
            <dl className="shortcut-list">
              <div>
                <dt>{t('shortcut.listNavigate')}</dt>
                <dd>
                  <KeyboardKeys keys={['J / K / ↑ / ↓']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.listOpen')}</dt>
                <dd>
                  <KeyboardKeys keys={['Enter']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.listSelect')}</dt>
                <dd>
                  <KeyboardKeys keys={['Shift', 'Space']} />
                </dd>
              </div>
              <div>
                <dt>{t('shortcut.listBulk')}</dt>
                <dd>
                  <KeyboardKeys keys={['Ctrl', 'Enter']} />
                </dd>
              </div>
            </dl>
          </section>
        ) : null}

        {isTripWorkbenchPage
          ? EDITOR_SHORTCUT_GROUPS.map((group) => {
              const shortcuts = TRIP_WORKBENCH_SHORTCUT_IDS.map(
                (key) => EDITOR_SHORTCUT_CATALOG[key],
              ).filter((shortcut) => shortcut.group === group.id);
              if (shortcuts.length === 0) {
                return null;
              }
              return (
                <section
                  className="shortcut-section"
                  key={group.id}
                  aria-labelledby={`shortcut-trip-workbench-${group.id}`}
                >
                  <h3 id={`shortcut-trip-workbench-${group.id}`}>
                    {`${t('shortcut.tripWorkbench')} · ${group.label}`}
                  </h3>
                  <dl className="shortcut-list">
                    {shortcuts.map((shortcut) => (
                      <div key={shortcut.id}>
                        <dt>{shortcut.label}</dt>
                        <dd>
                          <KeyboardKeys keys={[...shortcut.displayKeys]} />
                        </dd>
                      </div>
                    ))}
                  </dl>
                </section>
              );
            })
          : null}

        <section className="shortcut-section" aria-labelledby="shortcut-general-title">
          <h3 id="shortcut-general-title">{t('shortcut.general')}</h3>
          <dl className="shortcut-list">
            <div>
              <dt>{t('shortcut.dismissPopover')}</dt>
              <dd>
                <KeyboardKeys keys={['Esc']} />
              </dd>
            </div>
          </dl>
        </section>
      </div>

      <div className="shortcut-help-row">
        <span>{t('shortcut.openMenu')}</span>
        <KeyboardKeys keys={[t('shortcut.holdCtrl')]} />
      </div>
    </Modal>
  );
}

/** 材料工作台（表单模板：路牌、门牌、公交等）里实际生效的共享快捷键。 */
const materialWorkspaceShortcutKeys = [
  'toolSelect',
  'toolPan',
  'temporaryPan',
  'middleMousePan',
  'canvasFit',
  'acceptSuggestion',
  'save',
  'saveAndBack',
] as const;

function MaterialWorkspaceShortcutSection({ title }: Readonly<{ title: string }>) {
  return (
    <section className="shortcut-section" aria-labelledby="shortcut-material-workspace-title">
      <h3 id="shortcut-material-workspace-title">{title}</h3>
      <dl className="shortcut-list">
        {materialWorkspaceShortcutKeys.map((key) => {
          const shortcut = EDITOR_SHORTCUT_CATALOG[key];
          return (
            <div key={shortcut.id}>
              <dt>{shortcut.label}</dt>
              <dd>
                <KeyboardKeys keys={[...shortcut.displayKeys]} />
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function KeyboardKeys({ keys }: Readonly<{ keys: string[] }>) {
  return (
    <span className="keyboard-keys">
      {keys.map((key, index) => (
        <span key={`${key}-${index}`}>
          {index > 0 ? <span aria-hidden="true">+</span> : null}
          <kbd>{key}</kbd>
        </span>
      ))}
    </span>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName))
  );
}

/**
 * 全局搜索面板与快捷键面板优先消费 Esc，地图页不应同时关闭自己的浮层。
 * 这里直接查 DOM，是因为两者分属不同组件、没有共享的弹层栈。
 */
function hasOpenGlobalOverlay(): boolean {
  return Boolean(document.querySelector('.global-search-panel, .shortcut-dialog'));
}

/** 问一问浮层或 /ask 页面正在展示时，才把它的专属快捷键列进提示。 */
function hasVisibleAssistantPanel(): boolean {
  return typeof document !== 'undefined' && Boolean(document.querySelector('.global-search-panel'));
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  if (target.closest('button[data-map-marker-id]')) {
    return false;
  }

  return Boolean(target.closest('a, button, input, select, textarea, [contenteditable="true"]'));
}

function isCurrentNavigationPath(pathname: string, targetPath: string): boolean {
  return pathname === targetPath || (targetPath !== '/' && pathname.startsWith(`${targetPath}/`));
}
