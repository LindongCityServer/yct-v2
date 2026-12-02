'use client';

import { useEffect, useMemo, useState } from 'react';
import type {
  MaterialTransitNetworkOperators,
  MaterialTransitOperatorProfile,
  MaterialTransitSvgAsset,
  MaterialTransitSvgCrop,
} from '@yct/contracts';
import { appPath } from '../lib/app-paths';
import { publishLoginRequiredForResponse } from '../lib/client-auth-events';
import { publishTransitNetworkOperatorsChanged } from '../lib/client-transit-network-events';
import { useI18n } from '../lib/client-i18n';
import {
  getBuiltinOperatorBrands,
  METRO_OPERATOR_SVG_MAX_LENGTH,
  parseOperatorAssetMarkup,
  sanitizeOperatorSvgSource,
} from '../lib/metro-operator-brand';
import { parseSvgMarkup, type MetroWayfindingSvgMarkup } from '../lib/metro-wayfinding-svg';
import { EditorDialogPortal } from './editor/editor-dialog-portal';
import { Button, IconButton } from './ui/button';
import { FieldErrorMessage, Input, Select, Textarea } from './ui/field';
import { Modal } from './ui/modal';

/**
 * 自定义线网的运营单位维护面板。
 *
 * 数据模型（`MaterialTransitNetworkOperators`）是「一组运营单位 + 线路绑定」：
 * - 每个运营单位维护中英文名、简称、官网、wordmark SVG；
 * - logo 优先用数据自带 SVG，否则按「从 wordmark 裁剪」的取景框在渲染时裁剪；
 * - 线路绑定简化为每条线路最多一个运营单位（共线的多运营单位在本面板保存后收敛为一家）。
 *
 * 保存走 `PATCH /api/materials/transit-network-projects/[projectId] { operators }`，
 * 成功后广播 `operatorsChanged`，导视牌编辑器据此刷新可插入的运营单位标志。
 */

export interface TransitNetworkOperatorLineOption {
  lineKey: string;
  label: string;
  color?: string;
}

interface OperatorDraft {
  id: string;
  name: string;
  nameEn: string;
  shortName: string;
  url: string;
  wordmarkSvg: string;
  logoSvg: string;
  cropEnabled: boolean;
  cropX: string;
  cropY: string;
  cropWidth: string;
  cropHeight: string;
}

type BuildOperatorsResult =
  | { ok: true; operators: MaterialTransitNetworkOperators }
  | { ok: false; message: string; operatorId?: string };

function formatCropNumber(value: number | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
}

function toDrafts(operators: MaterialTransitNetworkOperators | undefined): OperatorDraft[] {
  return (operators?.operators ?? []).map((operator) => {
    const crop = operator.logo?.cropFromWordmark;
    return {
      id: operator.id,
      name: operator.name,
      nameEn: operator.nameEn ?? '',
      shortName: operator.shortName ?? '',
      url: operator.url ?? '',
      wordmarkSvg: operator.wordmark?.svg ?? '',
      logoSvg: operator.logo?.svg ?? '',
      cropEnabled: Boolean(crop),
      cropX: formatCropNumber(crop?.x),
      cropY: formatCropNumber(crop?.y),
      cropWidth: formatCropNumber(crop?.width),
      cropHeight: formatCropNumber(crop?.height),
    };
  });
}

/** 线路绑定简化为「每条线路 → 一个运营单位」；多运营单位取第一个仍然存在的。 */
function toBindingMap(
  operators: MaterialTransitNetworkOperators | undefined,
): Record<string, string> {
  const map: Record<string, string> = {};
  const knownIds = new Set((operators?.operators ?? []).map((operator) => operator.id));
  for (const binding of operators?.lineOperators ?? []) {
    const operatorId = binding.operatorIds.find((id) => knownIds.has(id));
    if (operatorId) map[binding.lineKey] = operatorId;
  }
  return map;
}

function readCrop(draft: OperatorDraft): MaterialTransitSvgCrop | undefined {
  if (!draft.cropEnabled) return undefined;
  const values = [draft.cropX, draft.cropY, draft.cropWidth, draft.cropHeight].map((value) =>
    Number(value.trim()),
  );
  if (values.some((value) => !Number.isFinite(value))) return undefined;
  const [x, y, width, height] = values as [number, number, number, number];
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

function readSvgViewBox(source: string): [number, number, number, number] | undefined {
  const viewBox = parseSvgMarkup(source)?.viewBox;
  if (!viewBox) return undefined;
  const values = viewBox
    .trim()
    .split(/[\s,]+/u)
    .map(Number);
  if (values.length !== 4 || values.some((value) => !Number.isFinite(value))) return undefined;
  return values as [number, number, number, number];
}

function createOperatorId(takenIds: Set<string>, baseIndex: number): string {
  // schema 要求 `^[A-Za-z0-9][A-Za-z0-9._:-]*$`；用时间戳 + 序号保证稳定且不与已有单位冲突。
  let index = baseIndex;
  let id = `op_${Date.now().toString(36)}_${index}`;
  while (takenIds.has(id)) {
    index += 1;
    id = `op_${Date.now().toString(36)}_${index}`;
  }
  return id;
}

function createEmptyDraft(id: string): OperatorDraft {
  return {
    id,
    name: '',
    nameEn: '',
    shortName: '',
    url: '',
    wordmarkSvg: '',
    logoSvg: '',
    cropEnabled: false,
    cropX: '',
    cropY: '',
    cropWidth: '',
    cropHeight: '',
  };
}

/** 受限 SVG 预览：内容已经过 sanitizeOperatorSvgSource，不会带脚本/事件属性。 */
function OperatorSvgPreview({
  markup,
  label,
  className,
}: Readonly<{ markup: MetroWayfindingSvgMarkup; label: string; className: string }>) {
  return (
    <svg
      className={className}
      viewBox={markup.viewBox}
      role="img"
      aria-label={label}
      dangerouslySetInnerHTML={{ __html: markup.content }}
    />
  );
}

export function TransitNetworkOperatorPanel({
  studioId,
  projectId,
  operators: initialOperators,
  lineOptions,
  readOnly = false,
  onClose,
  onSave,
}: Readonly<{
  studioId: string;
  projectId: string;
  operators: MaterialTransitNetworkOperators | undefined;
  lineOptions: TransitNetworkOperatorLineOption[];
  readOnly?: boolean;
  onClose: () => void;
  onSave: (operators: MaterialTransitNetworkOperators) => void;
}>) {
  const { locale, t } = useI18n();
  const isEnglish = locale === 'en';
  const pick = (zh: string, en: string): string => (isEnglish ? en : zh);
  const builtinBrands = useMemo(() => getBuiltinOperatorBrands(), []);
  const [drafts, setDrafts] = useState<OperatorDraft[]>(() => toDrafts(initialOperators));
  const [bindingsByLine, setBindingsByLine] = useState<Record<string, string>>(() =>
    toBindingMap(initialOperators),
  );
  const [selectedOperatorId, setSelectedOperatorId] = useState<string>(
    () => toDrafts(initialOperators)[0]?.id ?? '',
  );
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [notice, setNotice] = useState('');

  const selectedDraft = drafts.find((draft) => draft.id === selectedOperatorId) ?? drafts[0];

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const clearMessages = () => {
    setErrorMessage('');
    setNotice('');
  };

  const updateDraft = (draftId: string, patch: Partial<OperatorDraft>): void => {
    setDrafts((current) =>
      current.map((draft) => (draft.id === draftId ? { ...draft, ...patch } : draft)),
    );
    clearMessages();
  };

  const addOperator = (): void => {
    const takenIds = new Set(drafts.map((draft) => draft.id));
    const id = createOperatorId(takenIds, drafts.length);
    setDrafts((current) => [...current, createEmptyDraft(id)]);
    setSelectedOperatorId(id);
    clearMessages();
  };

  const removeSelectedOperator = (): void => {
    if (!selectedDraft) return;
    const removedId = selectedDraft.id;
    const remaining = drafts.filter((draft) => draft.id !== removedId);
    setDrafts(remaining);
    setBindingsByLine((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([, operatorId]) => operatorId !== removedId),
      ),
    );
    setSelectedOperatorId((current) =>
      current === removedId ? (remaining[0]?.id ?? '') : current,
    );
    clearMessages();
  };

  const applyBuiltinBrand = (presetId: string): void => {
    if (!selectedDraft || !presetId) return;
    const brand = builtinBrands.find((candidate) => candidate.id === presetId);
    if (!brand) return;
    const crop = brand.logo?.cropFromWordmark;
    updateDraft(selectedDraft.id, {
      name: brand.name,
      nameEn: brand.nameEn ?? '',
      shortName: brand.shortName ?? '',
      url: brand.url ?? '',
      wordmarkSvg: brand.wordmark?.svg ?? '',
      logoSvg: brand.logo?.svg ?? '',
      cropEnabled: Boolean(crop),
      cropX: formatCropNumber(crop?.x),
      cropY: formatCropNumber(crop?.y),
      cropWidth: formatCropNumber(crop?.width),
      cropHeight: formatCropNumber(crop?.height),
    });
  };

  const toggleCrop = (enabled: boolean): void => {
    if (!selectedDraft) return;
    if (!enabled) {
      updateDraft(selectedDraft.id, {
        cropEnabled: false,
        cropX: '',
        cropY: '',
        cropWidth: '',
        cropHeight: '',
      });
      return;
    }
    const patch: Partial<OperatorDraft> = { cropEnabled: true, logoSvg: '' };
    if (!selectedDraft.cropX.trim() && !selectedDraft.cropWidth.trim()) {
      const viewBox = readSvgViewBox(selectedDraft.wordmarkSvg);
      if (viewBox) {
        const [x, y, width, height] = viewBox;
        patch.cropX = String(x);
        patch.cropY = String(y);
        patch.cropWidth = String(width);
        patch.cropHeight = String(height);
      }
    }
    updateDraft(selectedDraft.id, patch);
  };

  const clearLogo = (): void => {
    if (!selectedDraft) return;
    updateDraft(selectedDraft.id, {
      logoSvg: '',
      cropEnabled: false,
      cropX: '',
      cropY: '',
      cropWidth: '',
      cropHeight: '',
    });
  };

  const toggleLineBinding = (lineKey: string): void => {
    if (!selectedDraft || readOnly) return;
    const operatorId = selectedDraft.id;
    setBindingsByLine((current) => {
      const next = { ...current };
      if (next[lineKey] === operatorId) delete next[lineKey];
      else next[lineKey] = operatorId;
      return next;
    });
    clearMessages();
  };

  const wordmarkSanitized = useMemo(() => {
    const source = selectedDraft?.wordmarkSvg.trim() ?? '';
    if (!source) return { ok: false as const, message: '' };
    return sanitizeOperatorSvgSource(source);
  }, [selectedDraft?.wordmarkSvg]);

  const wordmarkMarkup = wordmarkSanitized.ok ? parseSvgMarkup(wordmarkSanitized.svg) : undefined;

  const logoMarkup = useMemo((): MetroWayfindingSvgMarkup | undefined => {
    if (!selectedDraft) return undefined;
    const logoSvgSource = selectedDraft.logoSvg.trim();
    if (logoSvgSource) {
      const sanitizedLogo = sanitizeOperatorSvgSource(logoSvgSource);
      if (!sanitizedLogo.ok) return undefined;
      return parseOperatorAssetMarkup({ svg: sanitizedLogo.svg }, undefined);
    }
    const crop = readCrop(selectedDraft);
    if (!crop || !wordmarkSanitized.ok) return undefined;
    return parseOperatorAssetMarkup({ cropFromWordmark: crop }, wordmarkSanitized.svg);
  }, [selectedDraft, wordmarkSanitized]);

  const boundLineCount = Object.values(bindingsByLine).filter((operatorId) =>
    drafts.some((draft) => draft.id === operatorId),
  ).length;

  const buildOperators = (): BuildOperatorsResult => {
    if (!drafts.length) {
      return {
        ok: false,
        message: pick('至少需要 1 个运营单位。', 'At least one operator is required.'),
      };
    }
    const builtOperators: MaterialTransitOperatorProfile[] = [];
    for (const draft of drafts) {
      const name = draft.name.trim();
      if (!name) {
        return {
          ok: false,
          operatorId: draft.id,
          message: pick('运营单位中文名必填。', 'The Chinese name is required.'),
        };
      }
      const wordmarkSource = draft.wordmarkSvg.trim();
      if (!wordmarkSource) {
        return {
          ok: false,
          operatorId: draft.id,
          message: t('transitNetworkSource.operator.invalidSvg', {
            message: pick('请粘贴 wordmark SVG 源码。', 'Paste the wordmark SVG source.'),
          }),
        };
      }
      const sanitizedWordmark = sanitizeOperatorSvgSource(wordmarkSource);
      if (!sanitizedWordmark.ok) {
        return {
          ok: false,
          operatorId: draft.id,
          message: t('transitNetworkSource.operator.invalidSvg', {
            message: sanitizedWordmark.message,
          }),
        };
      }
      let logoAsset: MaterialTransitSvgAsset | undefined;
      const logoSvgSource = draft.logoSvg.trim();
      if (logoSvgSource) {
        const sanitizedLogo = sanitizeOperatorSvgSource(logoSvgSource);
        if (!sanitizedLogo.ok) {
          return {
            ok: false,
            operatorId: draft.id,
            message: t('transitNetworkSource.operator.invalidSvg', {
              message: sanitizedLogo.message,
            }),
          };
        }
        logoAsset = { svg: sanitizedLogo.svg };
      } else if (draft.cropEnabled) {
        const crop = readCrop(draft);
        if (!crop) {
          return {
            ok: false,
            operatorId: draft.id,
            message: pick(
              '裁剪框必须为有效数字，且宽高大于 0。',
              'The crop box needs finite numbers and a positive width and height.',
            ),
          };
        }
        logoAsset = { cropFromWordmark: crop };
      }
      builtOperators.push({
        id: draft.id,
        name,
        ...(draft.nameEn.trim() ? { nameEn: draft.nameEn.trim() } : {}),
        ...(draft.shortName.trim() ? { shortName: draft.shortName.trim() } : {}),
        ...(draft.url.trim() ? { url: draft.url.trim() } : {}),
        wordmark: { svg: sanitizedWordmark.svg },
        ...(logoAsset ? { logo: logoAsset } : {}),
      });
    }
    const knownOperatorIds = new Set(builtOperators.map((operator) => operator.id));
    const lineOperators = lineOptions.flatMap((line) => {
      const operatorId = bindingsByLine[line.lineKey];
      return operatorId && knownOperatorIds.has(operatorId)
        ? [{ lineKey: line.lineKey, operatorIds: [operatorId] }]
        : [];
    });
    return {
      ok: true,
      operators: {
        operators: builtOperators,
        ...(lineOperators.length ? { lineOperators } : {}),
      },
    };
  };

  const save = async (): Promise<void> => {
    if (readOnly || saving) return;
    const result = buildOperators();
    if (!result.ok) {
      if (result.operatorId) setSelectedOperatorId(result.operatorId);
      setNotice('');
      setErrorMessage(result.message);
      return;
    }
    if (!projectId) {
      setErrorMessage(t('transitNetworkSource.operator.readOnly'));
      return;
    }
    setSaving(true);
    clearMessages();
    try {
      const response = await fetch(
        appPath(`/api/materials/transit-network-projects/${projectId}`),
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operators: result.operators }),
        },
      );
      if (publishLoginRequiredForResponse(response)) {
        setErrorMessage(
          pick(
            '登录状态已失效，请重新登录后再保存运营单位。',
            'Your session expired. Sign in again to save operators.',
          ),
        );
        return;
      }
      const data = (await response.json().catch(() => ({}))) as {
        message?: string;
        supplement?: { operators?: MaterialTransitNetworkOperators };
      };
      if (!response.ok) {
        throw new Error(data.message ?? pick('保存运营单位失败。', 'Failed to save operators.'));
      }
      const saved = data.supplement?.operators ?? result.operators;
      setDrafts(toDrafts(saved));
      setBindingsByLine(toBindingMap(saved));
      setSelectedOperatorId((current) =>
        saved.operators.some((operator) => operator.id === current)
          ? current
          : (saved.operators[0]?.id ?? ''),
      );
      publishTransitNetworkOperatorsChanged({ studioId, operators: saved });
      onSave(saved);
      setNotice(pick('运营单位已保存。', 'Operators saved.'));
    } catch (error) {
      setErrorMessage(
        error instanceof Error
          ? error.message
          : pick('保存运营单位失败。', 'Failed to save operators.'),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <EditorDialogPortal>
      <Modal
        labelledBy={`${studioId}-transit-network-operator-title`}
        backdropClassName="transit-network-editor-backdrop"
        className="transit-network-operator-dialog"
        as="form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <header className="transit-network-profile-header">
          <div>
            <span>{t('transitNetworkSource.title')}</span>
            <h2 id={`${studioId}-transit-network-operator-title`}>
              {t('transitNetworkSource.operator.manage')}
            </h2>
          </div>
          <IconButton
            variant="icon"
            icon="close"
            label={t('transitNetworkSource.action.close')}
            onClick={onClose}
          />
        </header>

        <div className="transit-network-profile-summary">
          <span>{pick(`${drafts.length} 个运营单位`, `${drafts.length} operators`)}</span>
          <span>{pick(`${boundLineCount} 条线路已绑定`, `${boundLineCount} lines bound`)}</span>
          <span className="muted">
            {readOnly
              ? t('transitNetworkSource.operator.readOnly')
              : pick(
                  'logo 默认从 wordmark 裁剪；保存后导视牌编辑器可直接插入。',
                  'The logo is cropped from the wordmark; the signage editor can insert it after saving.',
                )}
          </span>
        </div>

        <div className="transit-network-profile-body">
          <aside className="transit-network-profile-sidebar">
            {!readOnly ? (
              <Button variant="secondary" type="button" icon="add" onClick={addOperator}>
                {t('transitNetworkSource.operator.add')}
              </Button>
            ) : null}
            <div
              className="transit-network-profile-list"
              role="listbox"
              aria-label={t('transitNetworkSource.operator.manage')}
            >
              {drafts.length ? (
                drafts.map((draft) => (
                  <button
                    key={draft.id}
                    type="button"
                    role="option"
                    aria-selected={draft.id === selectedDraft?.id}
                    className={
                      draft.id === selectedDraft?.id
                        ? 'transit-network-profile-station is-active'
                        : 'transit-network-profile-station'
                    }
                    onClick={() => setSelectedOperatorId(draft.id)}
                  >
                    <span>
                      <strong>
                        {draft.name.trim() || pick('未命名运营单位', 'Unnamed operator')}
                      </strong>
                      <small>{draft.nameEn.trim() || draft.id}</small>
                    </span>
                    <span className="transit-network-profile-badges">
                      {Object.values(bindingsByLine).filter((id) => id === draft.id).length ? (
                        <em>
                          {Object.values(bindingsByLine).filter((id) => id === draft.id).length} 线
                        </em>
                      ) : null}
                    </span>
                  </button>
                ))
              ) : (
                <p className="poi-visual-panel-empty">
                  {pick('还没有运营单位。', 'No operators yet.')}
                </p>
              )}
            </div>
          </aside>

          <section className="transit-network-profile-detail" aria-label="运营单位资料编辑">
            {selectedDraft ? (
              <>
                <div className="transit-network-profile-detail-heading">
                  <div>
                    <h3>
                      {selectedDraft.name.trim() || pick('未命名运营单位', 'Unnamed operator')}
                    </h3>
                    <span>{selectedDraft.id}</span>
                  </div>
                  <span className="muted">
                    {pick(
                      `${lineOptions.length} 条可选线路`,
                      `${lineOptions.length} selectable lines`,
                    )}
                  </span>
                </div>

                <div className="transit-network-profile-scroll">
                  <section className="transit-network-profile-section">
                    <div className="transit-network-profile-subheading">
                      <h4>{pick('运营单位资料', 'Operator profile')}</h4>
                      {!readOnly ? (
                        <Button
                          variant="secondary"
                          type="button"
                          icon="delete"
                          onClick={removeSelectedOperator}
                        >
                          {t('transitNetworkSource.operator.remove')}
                        </Button>
                      ) : null}
                    </div>
                    <div className="transit-network-profile-grid">
                      <label className="transit-network-profile-field">
                        <span>
                          {t('transitNetworkSource.operator.name')}
                          <span aria-hidden="true"> *</span>
                        </span>
                        <Input
                          value={selectedDraft.name}
                          maxLength={160}
                          required
                          disabled={readOnly}
                          onChange={(event) =>
                            updateDraft(selectedDraft.id, { name: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="transit-network-profile-field">
                        <span>{t('transitNetworkSource.operator.nameEn')}</span>
                        <Input
                          value={selectedDraft.nameEn}
                          maxLength={200}
                          disabled={readOnly}
                          onChange={(event) =>
                            updateDraft(selectedDraft.id, { nameEn: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="transit-network-profile-field">
                        <span>{t('transitNetworkSource.operator.shortName')}</span>
                        <Input
                          value={selectedDraft.shortName}
                          maxLength={80}
                          disabled={readOnly}
                          onChange={(event) =>
                            updateDraft(selectedDraft.id, { shortName: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="transit-network-profile-field">
                        <span>{t('transitNetworkSource.operator.url')}</span>
                        <Input
                          value={selectedDraft.url}
                          maxLength={400}
                          disabled={readOnly}
                          placeholder="https://"
                          onChange={(event) =>
                            updateDraft(selectedDraft.id, { url: event.currentTarget.value })
                          }
                        />
                      </label>
                      <label className="transit-network-profile-field">
                        <span>{t('transitNetworkSource.operator.preset')}</span>
                        <Select
                          value=""
                          disabled={readOnly}
                          onChange={(event) => {
                            applyBuiltinBrand(event.currentTarget.value);
                            event.currentTarget.value = '';
                          }}
                        >
                          <option value="">{t('transitNetworkSource.operator.builtin')}</option>
                          {builtinBrands.map((brand) => (
                            <option key={brand.id} value={brand.id}>
                              {brand.name}
                            </option>
                          ))}
                        </Select>
                      </label>
                    </div>
                  </section>

                  <section className="transit-network-profile-section">
                    <h4>{t('transitNetworkSource.operator.wordmark')}</h4>
                    <p className="transit-network-operator-wordmark-notice">
                      {t('transitNetworkSource.operator.wordmarkNotice')}
                    </p>
                    <Textarea
                      className="transit-network-operator-svg-input"
                      value={selectedDraft.wordmarkSvg}
                      rows={5}
                      maxLength={METRO_OPERATOR_SVG_MAX_LENGTH}
                      disabled={readOnly}
                      spellCheck={false}
                      placeholder={
                        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 96">…</svg>'
                      }
                      aria-label={t('transitNetworkSource.operator.wordmark')}
                      onChange={(event) =>
                        updateDraft(selectedDraft.id, {
                          wordmarkSvg: event.currentTarget.value,
                        })
                      }
                    />
                    <div className="transit-network-operator-wordmark-meta">
                      <small>
                        {selectedDraft.wordmarkSvg.trim().length} / {METRO_OPERATOR_SVG_MAX_LENGTH}
                      </small>
                      {wordmarkSanitized.ok ? (
                        <span className="transit-network-operator-preview">
                          {wordmarkMarkup ? (
                            <OperatorSvgPreview
                              markup={wordmarkMarkup}
                              label={t('transitNetworkSource.operator.wordmark')}
                              className="transit-network-operator-preview-svg"
                            />
                          ) : null}
                        </span>
                      ) : wordmarkSanitized.message ? (
                        <FieldErrorMessage>
                          {t('transitNetworkSource.operator.invalidSvg', {
                            message: wordmarkSanitized.message,
                          })}
                        </FieldErrorMessage>
                      ) : null}
                    </div>
                  </section>

                  <section className="transit-network-profile-section">
                    <div className="transit-network-profile-subheading">
                      <h4>{t('transitNetworkSource.operator.logo')}</h4>
                      {!readOnly ? (
                        <Button
                          variant="secondary"
                          type="button"
                          onClick={clearLogo}
                          disabled={!selectedDraft.logoSvg && !selectedDraft.cropEnabled}
                        >
                          {pick('清除徽标', 'Clear logo')}
                        </Button>
                      ) : null}
                    </div>
                    <label className="transit-network-operator-toggle">
                      <input
                        type="checkbox"
                        checked={selectedDraft.cropEnabled}
                        disabled={readOnly}
                        onChange={(event) => toggleCrop(event.currentTarget.checked)}
                      />
                      <span>{t('transitNetworkSource.operator.logoCrop')}</span>
                    </label>
                    {selectedDraft.cropEnabled ? (
                      <div className="transit-network-operator-crop-fields">
                        <label className="transit-network-profile-field">
                          <span>x</span>
                          <Input
                            type="number"
                            value={selectedDraft.cropX}
                            disabled={readOnly}
                            onChange={(event) =>
                              updateDraft(selectedDraft.id, {
                                cropX: event.currentTarget.value,
                              })
                            }
                          />
                        </label>
                        <label className="transit-network-profile-field">
                          <span>y</span>
                          <Input
                            type="number"
                            value={selectedDraft.cropY}
                            disabled={readOnly}
                            onChange={(event) =>
                              updateDraft(selectedDraft.id, {
                                cropY: event.currentTarget.value,
                              })
                            }
                          />
                        </label>
                        <label className="transit-network-profile-field">
                          <span>width</span>
                          <Input
                            type="number"
                            value={selectedDraft.cropWidth}
                            disabled={readOnly}
                            onChange={(event) =>
                              updateDraft(selectedDraft.id, {
                                cropWidth: event.currentTarget.value,
                              })
                            }
                          />
                        </label>
                        <label className="transit-network-profile-field">
                          <span>height</span>
                          <Input
                            type="number"
                            value={selectedDraft.cropHeight}
                            disabled={readOnly}
                            onChange={(event) =>
                              updateDraft(selectedDraft.id, {
                                cropHeight: event.currentTarget.value,
                              })
                            }
                          />
                        </label>
                      </div>
                    ) : selectedDraft.logoSvg ? (
                      <p className="muted">
                        {pick(
                          '该运营单位自带独立徽标 SVG（不是从字标裁剪）。',
                          'This operator ships a standalone logo SVG instead of a wordmark crop.',
                        )}
                      </p>
                    ) : null}
                    <div className="transit-network-operator-preview">
                      {logoMarkup ? (
                        <OperatorSvgPreview
                          markup={logoMarkup}
                          label={t('transitNetworkSource.operator.logo')}
                          className="transit-network-operator-preview-svg"
                        />
                      ) : (
                        <span className="muted">{pick('暂无徽标预览', 'No logo preview')}</span>
                      )}
                    </div>
                  </section>

                  <section className="transit-network-profile-section">
                    <h4>{t('transitNetworkSource.operator.lineBinding')}</h4>
                    {lineOptions.length ? (
                      <div className="transit-network-operator-lines">
                        {lineOptions.map((line) => {
                          const boundOperatorId = bindingsByLine[line.lineKey];
                          const checked = boundOperatorId === selectedDraft.id;
                          const boundName = boundOperatorId
                            ? drafts.find((draft) => draft.id === boundOperatorId)?.name.trim()
                            : undefined;
                          return (
                            <label
                              key={line.lineKey}
                              className={
                                checked
                                  ? 'transit-network-operator-line is-active'
                                  : 'transit-network-operator-line'
                              }
                            >
                              <input
                                type="checkbox"
                                checked={checked}
                                disabled={readOnly}
                                onChange={() => toggleLineBinding(line.lineKey)}
                              />
                              <i
                                style={{
                                  backgroundColor: line.color ?? 'var(--yct-color-border-strong)',
                                }}
                                aria-hidden="true"
                              />
                              <span>{line.label}</span>
                              {boundOperatorId && !checked ? (
                                <small>{boundName || boundOperatorId}</small>
                              ) : null}
                            </label>
                          );
                        })}
                      </div>
                    ) : (
                      <p className="poi-visual-panel-empty">
                        {pick(
                          '当前线网没有可绑定的线路。',
                          'The current network has no lines to bind.',
                        )}
                      </p>
                    )}
                  </section>
                </div>
              </>
            ) : (
              <p className="poi-visual-panel-empty">
                {pick(
                  '还没有运营单位，点击左侧「添加运营单位」。',
                  'No operators yet. Add one on the left.',
                )}
              </p>
            )}
          </section>
        </div>

        <footer className="transit-network-profile-footer">
          <div>
            {errorMessage ? (
              <FieldErrorMessage>{errorMessage}</FieldErrorMessage>
            ) : notice ? (
              <span className="transit-network-profile-notice">{notice}</span>
            ) : readOnly ? (
              <span className="muted">{t('transitNetworkSource.operator.readOnly')}</span>
            ) : !projectId ? (
              <span className="muted">{t('transitNetworkSource.operator.readOnly')}</span>
            ) : (
              <span className="muted">
                {pick(
                  '资料随线网项目保存；重新导入同一份线网不会丢。',
                  'Saved with the network project; re-importing the same network keeps it.',
                )}
              </span>
            )}
          </div>
          <div className="material-action-row">
            <Button variant="secondary" type="button" onClick={onClose}>
              {t('transitNetworkSource.action.cancel')}
            </Button>
            <Button
              type="submit"
              loading={saving}
              disabled={readOnly || !projectId || !drafts.length}
            >
              {saving
                ? t('transitNetworkSource.action.saving')
                : t('transitNetworkSource.operator.save')}
            </Button>
          </div>
        </footer>
      </Modal>
    </EditorDialogPortal>
  );
}
