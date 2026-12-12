'use client';

import { useEffect, useId, useRef, useState } from 'react';
import {
  getPoiVolumeHeight,
  getPoiVolumeHeightInputError,
  withUniformPoiVolumeHeight,
  type PoiVolumeHeightBounds,
} from '../lib/poi-volume';

interface VolumeDraft {
  minY: string;
  maxY: string;
  height: string;
}

function formatDraftNumber(value: number): string {
  return String(Math.round(value * 1_000_000) / 1_000_000);
}

function toDrafts(bounds: PoiVolumeHeightBounds[]): VolumeDraft[] {
  return bounds.map(({ minY, maxY }) => ({
    minY: String(minY),
    maxY: String(maxY),
    height: formatDraftNumber(getPoiVolumeHeight({ minY, maxY })),
  }));
}

function parseDrafts(drafts: VolumeDraft[]): {
  bounds: PoiVolumeHeightBounds[];
  heights: number[];
} {
  const parse = (value: string) => (value.trim() ? Number(value) : Number.NaN);
  return {
    bounds: drafts.map(({ minY, maxY }) => ({ minY: parse(minY), maxY: parse(maxY) })),
    heights: drafts.map(({ height }) => parse(height)),
  };
}

/**
 * 体块高度编辑器：底部 Y（海拔）、高度、顶部 Y 三个字段同步；高度只移动顶部，
 * 底部 Y 只移动底部，遵循 #60 “不静默改写用户未编辑的字段”。
 */
export function PoiVolumeHeightEditor({
  bounds,
  onChange,
  onValidityChange,
  onClear,
  showUniform = true,
}: Readonly<{
  bounds: PoiVolumeHeightBounds[];
  onChange: (bounds: PoiVolumeHeightBounds[]) => void;
  onValidityChange: (valid: boolean) => void;
  /** 提供后显示“恢复默认高度”，由父级移除 spatial.volume。 */
  onClear?: () => void;
  /** 多形状时显示“应用到全部形状”；工作台逐形状编辑时关闭。 */
  showUniform?: boolean;
}>) {
  const errorId = useId();
  const uniformErrorId = useId();
  const incomingKey = JSON.stringify(bounds);
  const lastEmittedKey = useRef(incomingKey);
  const validityCallbackRef = useRef(onValidityChange);
  validityCallbackRef.current = onValidityChange;
  const [drafts, setDrafts] = useState(() => toDrafts(bounds));
  const [uniformHeight, setUniformHeight] = useState('');
  const [uniformError, setUniformError] = useState('');
  const parsed = parseDrafts(drafts);
  const error = getPoiVolumeHeightInputError(parsed.bounds, parsed.heights);
  const uniformPlaceholder = (() => {
    const heights = parsed.heights;
    if (heights.length === 0 || heights.some((height) => !Number.isFinite(height))) {
      return '输入高度';
    }
    const first = heights[0]!;
    return heights.every((height) => Math.abs(height - first) < 0.001)
      ? `当前 ${formatDraftNumber(first)}`
      : '各形状不同';
  })();

  useEffect(() => {
    onValidityChange(!error);
  }, [error, onValidityChange]);

  // 编辑器被卸载（切换选项卡 / 切换形状）时，不要把无效草稿的阻塞状态留给表单。
  useEffect(
    () => () => {
      validityCallbackRef.current(true);
    },
    [],
  );

  useEffect(() => {
    if (incomingKey !== lastEmittedKey.current) {
      lastEmittedKey.current = incomingKey;
      const next = JSON.parse(incomingKey) as PoiVolumeHeightBounds[];
      setDrafts(toDrafts(next));
      setUniformHeight('');
      setUniformError('');
    }
  }, [incomingKey]);

  const applyDrafts = (next: VolumeDraft[]) => {
    setDrafts(next);
    const parsedNext = parseDrafts(next);
    onValidityChange(!getPoiVolumeHeightInputError(parsedNext.bounds, parsedNext.heights));
    // Empty/intermediate input remains a local draft and cannot be saved.
    if (
      parsedNext.bounds.every(({ minY, maxY }) => Number.isFinite(minY) && Number.isFinite(maxY))
    ) {
      lastEmittedKey.current = JSON.stringify(parsedNext.bounds);
      onChange(parsedNext.bounds);
    }
  };

  const updateBound = (index: number, field: 'minY' | 'maxY', value: string) => {
    applyDrafts(
      drafts.map((draft, current) => {
        if (current !== index) {
          return draft;
        }
        const next = { ...draft, [field]: value };
        const minY = Number(next.minY);
        const maxY = Number(next.maxY);
        next.height =
          next.minY.trim() && next.maxY.trim() && Number.isFinite(minY) && Number.isFinite(maxY)
            ? formatDraftNumber(maxY - minY)
            : '';
        return next;
      }),
    );
  };

  const updateHeight = (index: number, value: string) => {
    applyDrafts(
      drafts.map((draft, current) => {
        if (current !== index) {
          return draft;
        }
        const next = { ...draft, height: value };
        const minY = Number(next.minY);
        const height = Number(value);
        if (next.minY.trim() && value.trim() && Number.isFinite(minY) && Number.isFinite(height)) {
          next.maxY = formatDraftNumber(minY + height);
        }
        return next;
      }),
    );
  };

  const applyUniformHeight = () => {
    const height = Number(uniformHeight);
    if (!uniformHeight.trim() || !Number.isFinite(height) || height <= 0) {
      setUniformError('统一高度必须是大于 0 的数字。');
      return;
    }
    if (parsed.bounds.some(({ minY }) => !Number.isFinite(minY))) {
      setUniformError('请先填写每个形状的底部 Y。');
      return;
    }
    const nextBounds = withUniformPoiVolumeHeight(parsed.bounds, height);
    setDrafts(toDrafts(nextBounds));
    setUniformHeight('');
    setUniformError('');
    onValidityChange(true);
    lastEmittedKey.current = JSON.stringify(nextBounds);
    onChange(nextBounds);
  };

  return (
    <div className="admin-poi-volume-shape-list">
      {showUniform && drafts.length > 1 ? (
        <fieldset className="poi-editor-subsection admin-poi-volume-uniform">
          <legend>统一高度</legend>
          <div className="admin-poi-volume-uniform-row">
            <label>
              <span>全部形状统一高度</span>
              <input
                type="number"
                min="0.1"
                step="any"
                value={uniformHeight}
                placeholder={uniformPlaceholder}
                aria-invalid={Boolean(uniformError)}
                aria-describedby={uniformError ? uniformErrorId : undefined}
                onChange={(event) => {
                  setUniformHeight(event.currentTarget.value);
                  setUniformError('');
                }}
              />
            </label>
            <button type="button" onClick={applyUniformHeight}>
              应用到全部形状
            </button>
          </div>
          <p className="muted">保持每个形状自己的底部 Y，只把顶部 Y 设为底部 Y + 统一高度。</p>
          {uniformError ? (
            <p id={uniformErrorId} role="alert">
              {uniformError}
            </p>
          ) : null}
        </fieldset>
      ) : null}
      {drafts.map((draft, index) => (
        <div className="admin-poi-edit-coordinate-fields admin-poi-volume-shape-row" key={index}>
          <label>
            <span>{drafts.length > 1 ? `形状 ${index + 1} 底部 Y` : '体块底部 Y'}</span>
            <input
              type="number"
              step="any"
              required
              value={draft.minY}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => updateBound(index, 'minY', event.currentTarget.value)}
            />
          </label>
          <label>
            <span>{drafts.length > 1 ? `形状 ${index + 1} 高度` : '体块高度'}</span>
            <input
              type="number"
              min="0.1"
              step="any"
              required
              value={draft.height}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => updateHeight(index, event.currentTarget.value)}
            />
          </label>
          <label>
            <span>{drafts.length > 1 ? `形状 ${index + 1} 顶部 Y` : '体块顶部 Y'}</span>
            <input
              type="number"
              step="any"
              required
              value={draft.maxY}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => updateBound(index, 'maxY', event.currentTarget.value)}
            />
          </label>
        </div>
      ))}
      {error ? (
        <p id={errorId} role="alert">
          {error}
        </p>
      ) : null}
      {onClear ? (
        <button type="button" onClick={onClear}>
          恢复默认高度（取消显式体块）
        </button>
      ) : null}
    </div>
  );
}

/** 尚未启用显式体块时，用一个高度输入创建体块；替代原来的“生成 2.5D 体块”复选框。 */
export function PoiVolumeEnableControl({
  defaultHeight = 4,
  onEnable,
  disabled = false,
}: Readonly<{
  defaultHeight?: number;
  onEnable: (height: number) => void;
  disabled?: boolean;
}>) {
  const [height, setHeight] = useState(String(defaultHeight));
  const [error, setError] = useState('');
  const errorId = useId();
  const apply = () => {
    const parsed = Number(height);
    if (!height.trim() || !Number.isFinite(parsed) || parsed <= 0) {
      setError('体块高度必须是大于 0 的数字。');
      return;
    }
    setError('');
    onEnable(parsed);
  };
  return (
    <div className="admin-poi-volume-enable">
      <div className="admin-poi-volume-uniform-row">
        <label>
          <span>体块高度</span>
          <input
            type="number"
            min="0.1"
            step="any"
            value={height}
            disabled={disabled}
            aria-invalid={Boolean(error)}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => {
              setHeight(event.currentTarget.value);
              setError('');
            }}
          />
        </label>
        <button type="button" disabled={disabled} onClick={apply}>
          启用显式体块
        </button>
      </div>
      {error ? (
        <p id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
