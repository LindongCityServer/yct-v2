'use client';

import { useMemo, useRef, useState } from 'react';
import type { MapSignageSnapshot, MapDirectionSignPlacement } from '@yct/contracts';
import { appPath } from '../lib/app-paths';
import {
  getGuideSemantics,
  previewSignageImport,
  SIGNAGE_IMPORT_MAX_BYTES,
} from '../lib/map-signage-import';
import { auditId, parseGuideAudit, previewGuideAudit } from '../lib/map-signage-audit';
import { ldSignVersions, ldGuideAssetKind } from '@yct/schemas';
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
  const [file, setFile] = useState<{
    value: unknown;
    name: string;
    audit?: ReturnType<typeof parseGuideAudit>;
  } | null>(null);
  const [selection, setSelection] = useState<Parameters<typeof previewGuideAudit>[1]>();
  const audit = file?.audit;
  const [error, setError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const result = useMemo(() => {
    if (!file) return null;
    try {
      if (file.audit)
        return selection
          ? { preview: previewGuideAudit(file.audit, selection, snapshot, worldId) }
          : null;
      return { preview: previewSignageImport(file.value, snapshot, worldId) };
    } catch (err) {
      return { error: err instanceof Error ? err.message : '无法解析清单' };
    }
  }, [file, snapshot, worldId, selection]);
  const preview = result?.preview;
  const assets = useMemo(() => new Map(snapshot.assets.map((a) => [a.id, a])), [snapshot.assets]);
  function resetAudit() {
    setSelection(undefined);
    setConfirmed(false);
  }
  async function readFile(next?: File) {
    const token = ++request.current;
    setError('');
    resetAudit();
    setFile(null);
    if (!next) return;
    if (next.size > SIGNAGE_IMPORT_MAX_BYTES) {
      setError('清单不能超过 4 MB，请分批导出。');
      return;
    }
    try {
      const value: unknown = JSON.parse(await next.text());
      if (request.current !== token) return;
      if (value && typeof value === 'object' && 'signs' in value && !('format' in value)) {
        setFile({ value: null, name: next.name, audit: parseGuideAudit(value) });
      } else setFile({ value, name: next.name });
    } catch (err) {
      if (request.current === token)
        setError(
          err instanceof Error && !(err instanceof SyntaxError)
            ? err.message
            : '文件无法读取或不是有效 JSON。',
        );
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
        支持 LDSign 1.22.14 / 1.22.17 指路牌与五格站牌、LDSignal 1.4.4 / 1.6.7 / 1.6.17 / 1.8.7
        静态信号设备。请勿上传世界存档、日志、原始资源包或含实时相位的图片。
      </p>
      <label>
        离线清单（yct.facilities.v1，最多 500 条）或 gb_city 巡检报告（report.json，最多 4 MiB）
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
      {audit ? (
        <AuditForm
          key={request.current}
          audit={audit}
          snapshot={snapshot}
          onReset={resetAudit}
          onPreview={(s) => {
            setConfirmed(false);
            setSelection(s);
          }}
        />
      ) : null}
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
          <Button
            disabled={!confirmed}
            onClick={() => {
              if (audit) resetAudit();
              onAppend(preview.drafts);
            }}
          >
            追加到待保存草稿
          </Button>
        </>
      ) : null}
    </section>
  );
}

function AuditForm({
  audit,
  snapshot,
  onReset,
  onPreview,
}: {
  audit: ReturnType<typeof parseGuideAudit>;
  snapshot: MapSignageSnapshot;
  onReset: () => void;
  onPreview: (s: Parameters<typeof previewGuideAudit>[1]) => void;
}) {
  const [query, setQuery] = useState('');
  const [id, setId] = useState('');
  const { skipped: s } = audit;
  const available = useMemo(() => {
    const existing = new Set(snapshot.placements.map((p) => p.id));
    return audit.signs.filter((sign) => !existing.has(`module:LDSign:${auditId(sign)}`));
  }, [snapshot.placements, audit]);
  const matches = useMemo(
    () =>
      available
        .map((sign) => {
          const names = getGuideSemantics(sign.row);
          const label = `槽 ${sign.slot} · (${sign.origin.slice(1).join(',')}) · 版式 ${sign.row[0]} · ${[names?.roadName, names?.straight, names?.left, names?.right].filter(Boolean).join('/')}`;
          return { sign, label };
        })
        .filter((item) => item.label.includes(query.trim())),
    [available, query],
  );
  const selected = available.find((sign) => auditId(sign) === id);
  const kind = selected && ldGuideAssetKind(selected.row[0]);
  const options = snapshot.assets.filter(
    (asset) => asset.status !== 'archived' && asset.kind === kind,
  );
  return (
    <>
      <p role="status">
        可选 {available.length} 条主世界固化牌，已添加 {audit.signs.length - available.length}{' '}
        条。跳过预览 {s.preview}、无坐标或仅索引 {s.index}、其他维度 {s.otherDimension}、格式异常{' '}
        {s.invalid}、重复原点 {s.duplicate}、受异常影响 {s.affected}。报告共 {audit.errors} 条异常。
      </p>
      {available.length > 0 ? (
        <form
          onChange={onReset}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            const read = (k: string) => String(data.get(k) ?? '').trim();
            onPreview({
              id,
              moduleVersion: read('moduleVersion'),
              assetId: read('assetId'),
              backAssetId: read('backAssetId') || undefined,
              groundY: read('groundY') ? Number(read('groundY')) : NaN,
              license: {
                licenseName: read('licenseName'),
                licenseUrl: read('licenseUrl'),
                attribution: read('attribution'),
                rightsConfirmed: data.has('rightsConfirmed'),
              },
            });
          }}
        >
          <div className="admin-map-signage-fields">
            <label>
              来源版本
              <select name="moduleVersion" required defaultValue="">
                <option value="">请核对本服 LDSign 版本</option>
                {ldSignVersions.options.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              筛选槽位、坐标或路名（匹配 {matches.length} 条，显示前 100 条）
              <input
                maxLength={80}
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setId('');
                }}
              />
            </label>
            <label>
              巡检记录
              <select required value={selected ? id : ''} onChange={(e) => setId(e.target.value)}>
                <option value="">选择固化牌</option>
                {matches.slice(0, 100).map(({ sign, label }) => (
                  <option key={auditId(sign)} value={auditId(sign)}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          {selected ? (
            <div className="admin-map-signage-fields" key={id}>
              {['assetId', ...(selected.row[7]?.back ? ['backAssetId'] : [])].map((field) => (
                <label key={field}>
                  {field === 'assetId' ? '正面图片' : '背面图片'}
                  <select name={field} required defaultValue="">
                    <option value="">请选择已上传的图片</option>
                    {options.map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.title} · {a.id}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <label>
                实测地面 Y
                <input name="groundY" type="number" min={-4096} max={4096} step="any" required />
              </label>
            </div>
          ) : null}
          <div className="admin-map-signage-fields">
            <label>
              许可名称
              <input name="licenseName" maxLength={120} required />
            </label>
            <label>
              许可链接
              <input name="licenseUrl" type="url" placeholder="https://" maxLength={512} required />
            </label>
            <label>
              图片署名
              <input name="attribution" maxLength={240} required />
            </label>
          </div>
          <label key={`rights:${id}`}>
            <input type="checkbox" name="rightsConfirmed" required /> 已核实所选正背面的展示授权
          </label>
          <Button type="submit" disabled={!selected}>
            预览巡检记录
          </Button>
        </form>
      ) : (
        <p>没有可导入的记录，请检查停服备份、索引和异常列表。</p>
      )}
    </>
  );
}

export function SourceSummary({ placement }: { placement: MapDirectionSignPlacement }) {
  const s = placement.source;
  if (!s) return null;
  const info = s.type === 'guide' ? s.semantics : undefined;
  const turns = { straight: '直行', left: '左转', right: '右转' };
  return (
    <span>
      {s.moduleId} {s.moduleVersion} ·{' '}
      {s.type === 'guide'
        ? `版式 ${s.templateId}`
        : s.type === 'bus'
          ? `${s.station} · ${s.intercity ? '城际' : '普通'} · ${s.services.length} 个线路方向`
          : `${s.blockId}${s.channel ? ` · 通道 ${s.channel}` : ''} · 非实时`}
      {info && (
        <>
          {info.roadName && ` · 路名 ${info.roadName}`}
          {info.backRoadName && ` · 背面 ${info.backRoadName}`}
          {(['straight', 'left', 'right'] as const).map((d) =>
            info[d] ? ` · ${turns[d]} ${info[d]}` : null,
          )}
          {info.crossRoads && ` · 交路 ${info.crossRoads.join('、')}`}
          {info.deadEnds && ` · ${info.deadEnds.map((d) => turns[d]).join('、')}不通`}
          {info.restrictedRoad && ` · 严管 ${info.restrictedRoad}`}
        </>
      )}
    </span>
  );
}
