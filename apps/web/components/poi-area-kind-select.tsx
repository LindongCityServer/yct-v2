'use client';

import type { MapAreaKind } from '@yct/contracts';
import { FieldGroup } from './ui/field';
import { SegmentedControl } from './ui/segmented-control';

/**
 * 区域 POI 的显式类型选择：自动（启发式）/ 院落（平面）/ 楼栋（挤出）。
 * 只应在区域几何的编辑入口渲染；非区域几何由 schema 拒绝 areaKind。
 *
 * 外壳与分段控件都走展示板登记的标准控件（FieldGroup + SegmentedControl），
 * 不再自绘 `.admin-segmented-field` 包装。
 */
export function PoiAreaKindSelect({
  disabled = false,
  onChange,
  value,
}: Readonly<{
  disabled?: boolean;
  onChange: (value: MapAreaKind | undefined) => void;
  value?: MapAreaKind;
}>) {
  return (
    <FieldGroup label="区域类型">
      <SegmentedControl
        ariaLabel="区域类型"
        disabled={disabled}
        value={value ?? ''}
        onChange={(next) =>
          onChange(next === 'courtyard' || next === 'building' ? next : undefined)
        }
        options={[
          { value: '', label: '自动' },
          { value: 'courtyard', label: '院落（平面）' },
          { value: 'building', label: '楼栋（挤出）' },
        ]}
        wrapperClassName=""
      />
    </FieldGroup>
  );
}
