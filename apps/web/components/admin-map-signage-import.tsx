'use client';

import { useMemo, useRef, useState } from 'react';
import type { MapSignageSnapshot, MapDirectionSignPlacement } from '@yct/contracts';
import { appPath } from '../lib/app-paths';
import { previewSignageImport, SIGNAGE_IMPORT_MAX_BYTES } from '../lib/map-signage-import';
import { Button } from './ui/button';

export function AdminMapSignageImport({
  snapshot,
  worldId,
  onAppend,
}: {
  snapshot: MapSignageSnapshot;
  worldId: string;
  onAppend: (drafts: MapDirectionSignPlacement[]) => void;
}) {
  const request = useRef(0);
  const [file, setFile] = useState<{ value: unknown; name: string } | null>(null);
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const result = useMemo(() => {
    if (!file) return null;
    try {
      return { preview: previewSignageImport(file.value, snapshot, worldId) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : '无法解析清单' };
    }
  }, [file, snapshot, worldId]);
  const preview = result?.preview;
  const assets = new Map(snapshot.assets.map((a) => [a.id, a]));
  async function readFile(next?: File) {
    const token = ++request.current;
    setError('');
    setConfirmed(false);
    setFile(null);
    if (!next) return;
    if (next.size > SIGNAGE_IMPORT_MAX_BYTES) {
      setError('清单不能超过 4 MB，请分批导出。');
      return;
    }
    try {
      const value: unknown = JSON.parse(await next.text());
      if (request.current === token) setFile({ value, name: next.name });
    } catch {
      if (request.current === token) setError('文件无法读取或不是有效 JSON。');
    }
  }
  return (
    <section className="admin-detail-card admin-signage-import" aria-label="模组离线导入">
      <h2>导入游戏内设施</h2>
      <p>
        先在「方向标志」上传有权使用的成品图，复制图片 ID
        到清单。选择文件后先在本机预览，确认后只新增草稿，不覆盖已有摆放。
      </p>
      <p className="muted">
        支持 LDSign 1.22.14 指路牌与五格站牌、LDSignal 1.4.4 / 1.6.7
        静态信号设备。请勿上传世界存档、日志、原始资源包或含实时相位的图片。
      </p>
      <label>
        离线清单（yct.facilities.v1，最多 500 条）
        <input
          type="file"
          accept="application/json,.json"
          disabled={!worldId}
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            e.currentTarget.value = '';
            void readFile(f);
          }}
        />
      </label>
      {!worldId ? <p role="alert">未取得当前地图世界，暂不能导入。请刷新后重试。</p> : null}
      {error || result?.error ? <p role="alert">{error || result?.error}</p> : null}
      {preview ? (
        <>
          <h3>
            {file?.name} · {preview.drafts.length} 个新摆放
          </h3>
          <p>
            {preview.dimension} → {preview.worldId} · {preview.license.attribution} ·{' '}
            <a href={preview.license.licenseUrl} target="_blank" rel="noreferrer">
              {preview.license.licenseName}
            </a>
          </p>
          <ol className="admin-signage-preview">
            {preview.drafts.map((p) => (
              <li key={p.id}>
                <div>
                  {[p.assetId, p.backAssetId].map((key, i) =>
                    key ? (
                      <img
                        loading="lazy"
                        key={i}
                        src={appPath(assets.get(key)!.imageUrl)}
                        alt={i ? '背面' : '正面'}
                        width={100}
                        height={62}
                      />
                    ) : null,
                  )}
                </div>
                <div>
                  <strong>{p.title}</strong> · <SourceSummary placement={p} />
                  <div>
                    中心 ({p.x}, {p.y}, {p.z}) · 朝向 {p.yawDegrees}° · {p.widthBlocks} ×{' '}
                    {p.heightBlocks} 格
                  </div>
                </div>
              </li>
            ))}
          </ol>
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.currentTarget.checked)}
            />{' '}
            我已核对世界、摆放与图片，并确认已取得展示这些图片的许可
          </label>
          <Button disabled={!confirmed} onClick={() => onAppend(preview.drafts)}>
            追加到待保存草稿
          </Button>
        </>
      ) : null}
    </section>
  );
}

export function SourceSummary({ placement }: { placement: MapDirectionSignPlacement }) {
  const s = placement.source;
  if (!s) return null;
  return (
    <span>
      {s.moduleId} {s.moduleVersion} ·{' '}
      {s.type === 'guide'
        ? `版式 ${s.templateId}`
        : s.type === 'bus'
          ? `${s.station} · ${s.intercity ? '城际' : '普通'} · ${s.services.length} 个线路方向`
          : `${s.blockId}${s.channel ? ` · 通道 ${s.channel}` : ''} · 非实时`}
    </span>
  );
}
