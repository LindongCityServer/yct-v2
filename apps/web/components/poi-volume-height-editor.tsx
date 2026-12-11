'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { getPoiVolumeHeightError, type PoiVolumeHeightBounds } from '../lib/poi-volume';

function parseDrafts(drafts: Array<{ minY: string; maxY: string }>): PoiVolumeHeightBounds[] {
  const parse = (value: string) => (value.trim() ? Number(value) : Number.NaN);
  return drafts.map(({ minY, maxY }) => ({ minY: parse(minY), maxY: parse(maxY) }));
}

export function PoiVolumeHeightEditor({
  bounds,
  onChange,
  onValidityChange,
}: Readonly<{
  bounds: PoiVolumeHeightBounds[];
  onChange: (bounds: PoiVolumeHeightBounds[]) => void;
  onValidityChange: (valid: boolean) => void;
}>) {
  const errorId = useId();
  const incomingKey = JSON.stringify(bounds);
  const lastEmittedKey = useRef(incomingKey);
  const [drafts, setDrafts] = useState(() =>
    bounds.map(({ minY, maxY }) => ({ minY: String(minY), maxY: String(maxY) })),
  );
  const numericDrafts = parseDrafts(drafts);
  const error = getPoiVolumeHeightError(numericDrafts);

  useEffect(() => {
    onValidityChange(!error);
  }, [error, onValidityChange]);

  useEffect(() => {
    if (incomingKey !== lastEmittedKey.current) {
      lastEmittedKey.current = incomingKey;
      const next = JSON.parse(incomingKey) as PoiVolumeHeightBounds[];
      setDrafts(next.map(({ minY, maxY }) => ({ minY: String(minY), maxY: String(maxY) })));
      onValidityChange(!getPoiVolumeHeightError(next));
    }
  }, [incomingKey, onValidityChange]);

  const update = (index: number, field: 'minY' | 'maxY', value: string) => {
    const next = drafts.map((item, current) =>
      current === index ? { ...item, [field]: value } : item,
    );
    setDrafts(next);
    const parsed = parseDrafts(next);
    onValidityChange(!getPoiVolumeHeightError(parsed));
    // Empty/intermediate input remains a local draft and cannot be saved.
    if (parsed.every(({ minY, maxY }) => Number.isFinite(minY) && Number.isFinite(maxY))) {
      lastEmittedKey.current = JSON.stringify(parsed);
      onChange(parsed);
    }
  };

  return (
    <div className="admin-poi-volume-shape-list">
      {drafts.map((draft, index) => (
        <div className="admin-poi-edit-coordinate-fields" key={index}>
          {(['minY', 'maxY'] as const).map((field) => (
            <label key={field}>
              <span>
                {drafts.length > 1 ? `形状 ${index + 1} ` : '体块'}
                {field === 'minY' ? '底部 Y' : '顶部 Y'}
              </span>
              <input
                type="number"
                step="any"
                required
                value={draft[field]}
                aria-invalid={Boolean(error)}
                aria-describedby={error ? errorId : undefined}
                onChange={(event) => update(index, field, event.currentTarget.value)}
              />
            </label>
          ))}
        </div>
      ))}
      {error ? (
        <p id={errorId} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
