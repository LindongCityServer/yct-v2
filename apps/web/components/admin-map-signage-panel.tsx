'use client';

import { useEffect, useMemo, useState } from 'react';
import type {
  MapSignageSnapshot,
  MapDirectionSignKind,
  MapMarkerSnapshot,
  MapSpatialProfile,
} from '@yct/contracts';
import { getRepresentativePointMarkers } from '../lib/map-point-markers';
import { isMapRoadGeometryMarker } from '../lib/map-road-geometry';
import { AdminMapSignageImport, SourceSummary } from './admin-map-signage-import';
import { appPath } from '../lib/app-paths';
import { publishAdminDataChanged } from '../lib/client-admin-data-events';
import { moveMapSignLane } from '../lib/map-signage-renderer';
import { Button } from './ui/button';

interface SignageDraft {
  snapshot: MapSignageSnapshot;
  activeTab: 'signs' | 'junctions' | 'import';
}

const kindLabels: Record<MapDirectionSignKind, string> = {
  place_direction: '地点方向标志',
  exit_direction: '出口方向标志',
  road_guide: '指路牌（路口及其他版式）',
  bus_stop: '公交站牌',
  traffic_signal: '交通信号设备（静态）',
};
type MapMarkersResponse = { snapshot?: MapMarkerSnapshot };

const createId = (prefix: string) => `${prefix}_${crypto.randomUUID()}`;
const nowIso = () => new Date().toISOString();
const emptySnapshot: MapSignageSnapshot = {
  revision: 0,
  assets: [],
  placements: [],
  junctions: [],
};

export function AdminMapSignagePanel() {
  const [draft, setDraft] = useState<SignageDraft>({ snapshot: emptySnapshot, activeTab: 'signs' });
  const [allMarkers, setMarkers] = useState<MapMarkerSnapshot['markers']>([]);
  const markers = useMemo(() => getRepresentativePointMarkers(allMarkers), [allMarkers]);
  const roads = useMemo(() => allMarkers.filter(isMapRoadGeometryMarker), [allMarkers]);
  const [profile, setProfile] = useState<MapSpatialProfile>();
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState('正在读取方向标志和地图地点…');
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadKind, setUploadKind] = useState<MapDirectionSignKind>('place_direction');
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  const load = async () => {
    if (dirty && !window.confirm('刷新将丢弃未保存的修改和导入草稿，确定刷新？')) return;
    setBusy(true);
    try {
      const [signageResponse, markerData, profileData] = await Promise.all([
        fetch(appPath('/api/admin/map/signage'), { cache: 'no-store' }),
        fetch(appPath('/api/map/markers'), { cache: 'no-store' })
          .then((r) => r.json() as Promise<MapMarkersResponse>)
          .catch(() => null),
        fetch(appPath('/api/map/spatial-profile'), { cache: 'no-store' })
          .then((r) => (r.ok ? (r.json() as Promise<{ profile: MapSpatialProfile }>) : null))
          .catch(() => null),
      ]);
      const signage = (await signageResponse.json()) as {
        snapshot?: MapSignageSnapshot;
        message?: string;
      };
      if (!signageResponse.ok || !signage.snapshot)
        throw new Error(signage.message ?? '方向标志数据暂不可用');
      setDraft((current) => ({ ...current, snapshot: signage.snapshot! }));
      setProfile(profileData?.profile);
      setMarkers(markerData?.snapshot?.markers ?? []);
      setPendingIds(new Set());
      setDirty(false);
      setLoaded(true);
      setStatus(
        `已读取修订 ${signage.snapshot.revision}，${signage.snapshot.assets.length} 张图片，${signage.snapshot.placements.length} 个牌面实例，${signage.snapshot.junctions.length} 个路口。`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '方向标志读取失败');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const updateSnapshot = (patch: Partial<MapSignageSnapshot>) => {
    setDirty(true);
    setDraft((current) => ({ ...current, snapshot: { ...current.snapshot, ...patch } }));
  };
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const uploadAsset = async () => {
    if (!uploadFile || !uploadTitle.trim()) return setStatus('请填写牌面名称并选择图片。');
    setBusy(true);
    try {
      const body = new FormData();
      body.set('title', uploadTitle.trim());
      body.set('kind', uploadKind);
      body.set('file', uploadFile);
      const response = await fetch(appPath('/api/admin/map/signage/upload'), {
        method: 'POST',
        body,
      });
      const result = (await response.json()) as {
        asset?: MapSignageSnapshot['assets'][number];
        snapshotRevision?: number;
        created?: boolean;
        message?: string;
      };
      if (!response.ok || !result.asset) throw new Error(result.message ?? '方向标志图片上传失败');
      if (result.snapshotRevision !== draft.snapshot.revision + (result.created ? 1 : 0))
        throw Error('图片已存储，但其他管理员更新过数据。请保留本地修改，刷新后再合并。');
      setDraft((current) => ({
        ...current,
        snapshot: {
          ...current.snapshot,
          revision: result.snapshotRevision ?? current.snapshot.revision,
          assets: current.snapshot.assets.some((asset) => asset.id === result.asset!.id)
            ? current.snapshot.assets
            : [...current.snapshot.assets, result.asset!],
        },
      }));
      setUploadFile(null);
      setUploadTitle('');
      setStatus(
        `${result.created ? '图片已保存为草稿' : '已复用同类图片，原状态不变'} · ${result.asset.pixelWidth}×${result.asset.pixelHeight}px。`,
      );
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '方向标志图片上传失败');
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    setBusy(true);
    setStatus('正在校验并保存方向标志数据…');
    try {
      const response = await fetch(appPath('/api/admin/map/signage'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseRevision: draft.snapshot.revision, ...draft.snapshot }),
      });
      const result = (await response.json()) as { snapshot?: MapSignageSnapshot; message?: string };
      if (!response.ok || !result.snapshot)
        throw new Error(result.message ?? '方向标志数据保存失败');
      setDraft((current) => ({ ...current, snapshot: result.snapshot! }));
      setDirty(false);
      setPendingIds(new Set());
      setStatus(`已保存修订 ${result.snapshot.revision}。`);
      publishAdminDataChanged({
        resource: 'map-signage',
        reason: 'record_updated',
        occurredAt: nowIso(),
      });
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '方向标志数据保存失败');
    } finally {
      setBusy(false);
    }
  };

  const addPlacement = () => {
    const asset =
      draft.snapshot.assets.find((item) => item.kind === uploadKind) ?? draft.snapshot.assets[0];
    if (!asset) return setStatus('请先上传设施图片。');
    const x = 0;
    const z = 0;
    const groundY = profile?.defaultY ?? 64;
    const y = groundY + 4;
    updateSnapshot({
      placements: [
        ...draft.snapshot.placements,
        {
          id: createId('sign_place'),
          title: `${asset.title}摆放`,
          assetId: asset.id,
          worldId: profile?.worldId ?? 'lindong-overworld',
          x,
          z,
          y,
          groundY,
          yawDegrees: 0,
          widthBlocks: 8,
          heightBlocks: 4,
          mountKind: 'pole',
          status: 'draft',
          createdAt: nowIso(),
          createdBy: 'current-admin',
          updatedAt: nowIso(),
          updatedBy: 'current-admin',
        },
      ],
    });
  };

  const addJunction = () => {
    updateSnapshot({
      junctions: [
        ...draft.snapshot.junctions,
        {
          id: createId('junction'),
          title: '新建路口',
          worldId: profile?.worldId ?? 'lindong-overworld',
          x: 0,
          z: 0,
          status: 'draft',
          approaches: [
            {
              id: createId('approach'),
              roadMarkerId: '',
              headingDegrees: 0,
              lanes: [{ id: createId('lane'), movements: ['straight'] }],
            },
          ],
          createdAt: nowIso(),
          createdBy: 'current-admin',
          updatedAt: nowIso(),
          updatedBy: 'current-admin',
        },
      ],
    });
  };

  const updatePlacement = (
    index: number,
    patch: Partial<MapSignageSnapshot['placements'][number]>,
  ) =>
    updateSnapshot({
      placements: draft.snapshot.placements.map((item, current) =>
        current === index ? { ...item, ...patch } : item,
      ),
    });
  const updateJunction = (index: number, patch: Partial<MapSignageSnapshot['junctions'][number]>) =>
    updateSnapshot({
      junctions: draft.snapshot.junctions.map((item, current) =>
        current === index ? { ...item, ...patch } : item,
      ),
    });

  const updateApproach = (
    junctionIndex: number,
    approachIndex: number,
    patch: Partial<MapSignageSnapshot['junctions'][number]['approaches'][number]>,
  ) => {
    setDraft((current) => ({
      ...current,
      snapshot: {
        ...current.snapshot,
        junctions: current.snapshot.junctions.map((junction, index) =>
          index !== junctionIndex
            ? junction
            : {
                ...junction,
                approaches: junction.approaches.map((approach, itemIndex) =>
                  itemIndex === approachIndex ? { ...approach, ...patch } : approach,
                ),
              },
        ),
      },
    }));
  };
  const updateLane = (
    junctionIndex: number,
    approachIndex: number,
    laneIndex: number,
    patch: Partial<MapSignageSnapshot['junctions'][number]['approaches'][number]['lanes'][number]>,
  ) => {
    const junction = draft.snapshot.junctions[junctionIndex];
    const approach = junction?.approaches[approachIndex];
    if (!approach) return;
    updateApproach(junctionIndex, approachIndex, {
      lanes: approach.lanes.map((lane, index) =>
        index === laneIndex ? { ...lane, ...patch } : lane,
      ),
    });
  };
  const assetsById = useMemo(
    () => new Map(draft.snapshot.assets.map((asset) => [asset.id, asset])),
    [draft.snapshot.assets],
  );

  return (
    <section className="module-panel admin-operations-panel" aria-labelledby="map-signage-title">
      <div className="section-heading">
        <div>
          <h1 id="map-signage-title">道路设施与路口车道</h1>
          <p className="muted">
            管理指路标志、公交站牌和静态信号设备。图片和摆放都发布后才会在 3D 近景显示。
            {profile ? `当前世界：${profile.worldId}` : null}
          </p>
        </div>
        <div className="admin-content-actions">
          <span className="muted" role="status">
            {status}
          </span>
          <Button type="button" onClick={() => void load()} disabled={busy}>
            刷新
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={() => void save()}
            disabled={busy || !loaded || !dirty}
          >
            保存修订 {draft.snapshot.revision}
            {dirty ? ' · 有更改' : ''}
          </Button>
        </div>
      </div>
      <fieldset className="admin-signage-workbench" disabled={busy || !loaded}>
        <div className="material-studio-toolbar">
          <Button
            type="button"
            onClick={() => setDraft((current) => ({ ...current, activeTab: 'signs' }))}
            aria-pressed={draft.activeTab === 'signs'}
          >
            方向标志
          </Button>
          <Button
            type="button"
            onClick={() => setDraft((current) => ({ ...current, activeTab: 'junctions' }))}
            aria-pressed={draft.activeTab === 'junctions'}
          >
            路口进口车道
          </Button>
          <Button
            type="button"
            variant="secondary"
            aria-pressed={draft.activeTab === 'import'}
            onClick={() => setDraft((current) => ({ ...current, activeTab: 'import' }))}
          >
            模组离线导入
          </Button>
        </div>
        {draft.activeTab === 'import' ? (
          <AdminMapSignageImport
            snapshot={draft.snapshot}
            worldId={profile?.worldId ?? ''}
            onAppend={(items) => {
              setPendingIds((old) => new Set([...old, ...items.map((p) => p.id)]));
              setDirty(true);
              setDraft((current) => ({
                ...current,
                activeTab: 'signs',
                snapshot: {
                  ...current.snapshot,
                  placements: [...items, ...current.snapshot.placements],
                },
              }));
              setStatus(`已追加 ${items.length} 个摆放。请先保存草稿，核对后另行发布。`);
            }}
          />
        ) : draft.activeTab === 'signs' ? (
          <div className="admin-map-signage-editor">
            <section className="admin-detail-card" aria-label="标志图片资产">
              <h2>标志图片资产</h2>
              <p className="muted">
                图片必须能辨认全部字样；像素上限 8192×8192，大小不超过
                8MB。图片初始为草稿，发布后才显示在地图上。
              </p>
              <div className="admin-map-signage-fields">
                <label>
                  标志名称
                  <input
                    value={uploadTitle}
                    maxLength={240}
                    onChange={(event) => setUploadTitle(event.currentTarget.value)}
                  />
                </label>
                <label>
                  标志类型
                  <select
                    value={uploadKind}
                    onChange={(event) =>
                      setUploadKind(event.currentTarget.value as typeof uploadKind)
                    }
                  >
                    {Object.entries(kindLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  选择图片
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(event) => setUploadFile(event.currentTarget.files?.[0] ?? null)}
                  />
                </label>
                <Button type="button" onClick={() => void uploadAsset()} disabled={busy}>
                  上传为草稿
                </Button>
              </div>
              {draft.snapshot.assets.map((asset) => (
                <article className="admin-map-signage-record" key={asset.id}>
                  <img loading="lazy" src={appPath(asset.imageUrl)} alt={asset.title} width={160} />
                  <div>
                    <strong>{asset.title}</strong>
                    <div>
                      {kindLabels[asset.kind]} · {asset.pixelWidth}×{asset.pixelHeight}px ·{' '}
                      {asset.status}
                    </div>
                    <code>{asset.id}</code>
                  </div>
                  <label>
                    发布状态
                    <select
                      value={asset.status}
                      onChange={(event) =>
                        updateSnapshot({
                          assets: draft.snapshot.assets.map((item) =>
                            item.id === asset.id
                              ? {
                                  ...item,
                                  status: event.currentTarget.value as typeof asset.status,
                                }
                              : item,
                          ),
                        })
                      }
                    >
                      <option value="draft">草稿</option>
                      <option value="published">发布</option>
                      <option value="archived">归档</option>
                    </select>
                  </label>
                  <Button
                    type="button"
                    onClick={() => {
                      if (!window.confirm('删除该图片和所有引用它的正面、背面摆放？保存后生效。'))
                        return;
                      updateSnapshot({
                        placements: draft.snapshot.placements.filter(
                          (placement) =>
                            placement.assetId !== asset.id && placement.backAssetId !== asset.id,
                        ),
                        assets: draft.snapshot.assets.filter((item) => item.id !== asset.id),
                      });
                    }}
                  >
                    删除图片与关联摆放
                  </Button>
                </article>
              ))}
            </section>
            <section className="admin-detail-card" aria-label="地图方向标志摆放">
              <h2>牌面摆放实例</h2>
              <p className="muted">
                保存世界 X/Y/Z、地面
                Y、正面朝向和实测尺寸。近景显示依赖真实摆放校准数据；不会根据车道自动生成标志。
              </p>
              <Button type="button" onClick={addPlacement}>
                添加摆放实例
              </Button>
              {draft.snapshot.placements.map((placement, index) => {
                const asset = assetsById.get(placement.assetId);
                const set = <K extends keyof typeof placement>(
                  field: K,
                  value: (typeof placement)[K],
                ) => updatePlacement(index, { [field]: value } as Pick<typeof placement, K>);
                return (
                  <article className="admin-map-signage-record" key={placement.id}>
                    <label>
                      摆放名称
                      <input
                        value={placement.title}
                        onChange={(event) => set('title', event.currentTarget.value)}
                      />
                    </label>
                    <code>
                      {placement.id} · {placement.worldId}
                    </code>
                    {placement.source ? (
                      <div>
                        <SourceSummary placement={placement} /> · {placement.source.attribution} ·{' '}
                        <a href={placement.source.licenseUrl} rel="noreferrer" target="_blank">
                          {placement.source.licenseName}
                        </a>
                      </div>
                    ) : null}
                    <label>
                      正面资产
                      <select
                        value={placement.assetId}
                        disabled={!!placement.source}
                        onChange={(event) =>
                          updatePlacement(index, {
                            assetId: event.currentTarget.value,
                            backAssetId: undefined,
                          })
                        }
                      >
                        {draft.snapshot.assets.map((option) => (
                          <option value={option.id} key={option.id}>
                            {option.title} · {option.status}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      背面资产（可选）
                      <select
                        value={placement.backAssetId ?? ''}
                        disabled={!!placement.source}
                        onChange={(event) =>
                          set('backAssetId', event.currentTarget.value || undefined)
                        }
                      >
                        <option value="">不显示背面</option>
                        {draft.snapshot.assets
                          .filter((a) => a.kind === asset?.kind)
                          .map((a) => (
                            <option value={a.id} key={a.id}>
                              {a.title} · {a.status}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      关联地点（可选）
                      <select
                        value={placement.markerId ?? ''}
                        onChange={(event) =>
                          set('markerId', event.currentTarget.value || undefined)
                        }
                      >
                        <option value="">不关联</option>
                        {markers
                          .filter(
                            (m) => !m.spatial?.worldId || m.spatial.worldId === placement.worldId,
                          )
                          .map((marker) => (
                            <option value={marker.id} key={marker.id}>
                              {marker.label} · {marker.id}
                            </option>
                          ))}
                      </select>
                    </label>
                    {placement.markerId ? (
                      <Button
                        type="button"
                        onClick={() => {
                          const marker = markers.find((item) => item.id === placement.markerId);
                          if (!marker) return;
                          updatePlacement(index, {
                            x: marker.geometry.coordinates[0],
                            z: marker.geometry.coordinates[1],
                            y:
                              placement.y +
                              (marker.spatial?.defaultY ?? placement.groundY) -
                              placement.groundY,
                            groundY: marker.spatial?.defaultY ?? placement.groundY,
                          });
                        }}
                      >
                        复制地点坐标
                      </Button>
                    ) : null}
                    <div className="admin-map-signage-fields">
                      <Numeric
                        label="X"
                        value={placement.x}
                        onChange={(value) => set('x', value)}
                      />
                      <Numeric
                        label="Y 中心"
                        value={placement.y}
                        onChange={(value) => set('y', value)}
                      />
                      <Numeric
                        label="Z"
                        value={placement.z}
                        onChange={(value) => set('z', value)}
                      />
                      <Numeric
                        label="地面 Y"
                        value={placement.groundY}
                        onChange={(value) => set('groundY', value)}
                      />
                      <Numeric
                        label="正面朝向（度，北起顺时针）"
                        value={placement.yawDegrees}
                        onChange={(value) => set('yawDegrees', ((value % 360) + 360) % 360)}
                      />
                      <Numeric
                        label="牌面宽（方块）"
                        value={placement.widthBlocks}
                        onChange={(value) => set('widthBlocks', value)}
                      />
                      <Numeric
                        label="牌面高（方块）"
                        value={placement.heightBlocks}
                        onChange={(value) => set('heightBlocks', value)}
                      />
                    </div>
                    <label>
                      支撑方式
                      <select
                        value={placement.mountKind}
                        onChange={(event) =>
                          set('mountKind', event.currentTarget.value as typeof placement.mountKind)
                        }
                      >
                        <option value="pole">立柱</option>
                        <option value="wall">墙面</option>
                        <option value="cantilever">悬臂</option>
                        <option value="gantry">门架</option>
                        <option value="unknown">未知</option>
                      </select>
                    </label>
                    <label>
                      发布状态
                      <select
                        disabled={pendingIds.has(placement.id)}
                        value={placement.status}
                        onChange={(event) =>
                          set('status', event.currentTarget.value as typeof placement.status)
                        }
                      >
                        <option value="draft">草稿</option>
                        <option value="published">发布</option>
                        <option value="archived">归档</option>
                      </select>
                    </label>
                    {asset ? (
                      <img loading="lazy" src={appPath(asset.imageUrl)} alt="" width={240} />
                    ) : (
                      <span>关联图片不存在</span>
                    )}
                    <Button
                      type="button"
                      onClick={() =>
                        updateSnapshot({
                          placements: draft.snapshot.placements.filter(
                            (_, current) => current !== index,
                          ),
                        })
                      }
                    >
                      删除摆放
                    </Button>
                  </article>
                );
              })}
            </section>
          </div>
        ) : (
          <section className="admin-detail-card" aria-label="路口进口车道">
            <h2>路口进口车道分布</h2>
            <p className="muted">
              每个进口按驾驶人视角从左至右记录车道与箭头去向。此信息目前用于管理和标志核对，不改变路线连通或转向选择。
            </p>
            <Button type="button" onClick={addJunction}>
              添加路口
            </Button>
            {draft.snapshot.junctions.map((junction, index) => (
              <article className="admin-map-signage-record" key={junction.id}>
                <label>
                  路口名称
                  <input
                    value={junction.title}
                    onChange={(event) =>
                      updateJunction(index, { title: event.currentTarget.value })
                    }
                  />
                </label>
                <code>{junction.id}</code>
                <div className="admin-map-signage-fields">
                  <Numeric
                    label="路口 X"
                    value={junction.x}
                    onChange={(value) => updateJunction(index, { x: value })}
                  />
                  <Numeric
                    label="路口 Z"
                    value={junction.z}
                    onChange={(value) => updateJunction(index, { z: value })}
                  />
                </div>
                {junction.approaches.map((approach, approachIndex) => (
                  <div className="admin-map-signage-approach" key={approach.id}>
                    <strong>
                      进口 {approachIndex + 1}（稳定 ID {approach.id}）
                    </strong>
                    <div className="admin-map-signage-fields">
                      <label>
                        道路
                        <select
                          value={approach.roadMarkerId}
                          onChange={(event) =>
                            updateApproach(index, approachIndex, {
                              roadMarkerId: event.currentTarget.value,
                              roadShapeId: undefined,
                            })
                          }
                        >
                          <option value="">选择道路</option>
                          {roads
                            .filter(
                              (marker) =>
                                !marker.spatial?.worldId ||
                                marker.spatial.worldId === junction.worldId,
                            )
                            .map((marker) => (
                              <option key={marker.id} value={marker.id}>
                                {marker.label} · {marker.id}
                              </option>
                            ))}
                        </select>
                      </label>
                      <Numeric
                        label="驶向路口的方向（北起顺时针）"
                        value={approach.headingDegrees}
                        onChange={(value) =>
                          updateApproach(index, approachIndex, {
                            headingDegrees: ((value % 360) + 360) % 360,
                          })
                        }
                      />
                    </div>
                    {approach.lanes.map((lane, laneIndex) => (
                      <div className="admin-map-signage-lane" key={lane.id}>
                        <strong>车道 {laneIndex + 1}（左至右）</strong>
                        <label>
                          去向
                          <select
                            multiple
                            value={lane.movements}
                            onChange={(event) =>
                              updateLane(index, approachIndex, laneIndex, {
                                movements:
                                  Array.from(
                                    event.currentTarget.selectedOptions,
                                    (option) => option.value as (typeof lane.movements)[number],
                                  ).length > 0
                                    ? Array.from(
                                        event.currentTarget.selectedOptions,
                                        (option) => option.value as (typeof lane.movements)[number],
                                      )
                                    : lane.movements,
                              })
                            }
                          >
                            <option value="left">左转</option>
                            <option value="straight">直行</option>
                            <option value="right">右转</option>
                            <option value="uturn">掉头</option>
                            <option value="merge_left">左并</option>
                            <option value="merge_right">右并</option>
                          </select>
                        </label>
                        <label>
                          目的地文字（逗号分隔）
                          <input
                            value={lane.destinationLabels?.join('，') ?? ''}
                            onChange={(event) =>
                              updateLane(index, approachIndex, laneIndex, {
                                destinationLabels: event.currentTarget.value
                                  .split(/[，,]/)
                                  .map((value) => value.trim())
                                  .filter(Boolean),
                              })
                            }
                          />
                        </label>
                        <Button
                          type="button"
                          disabled={laneIndex === 0}
                          onClick={() => {
                            updateApproach(index, approachIndex, {
                              lanes: moveMapSignLane(approach.lanes, laneIndex, -1),
                            });
                          }}
                        >
                          向左移动
                        </Button>
                        <Button
                          type="button"
                          disabled={laneIndex === approach.lanes.length - 1}
                          onClick={() => {
                            updateApproach(index, approachIndex, {
                              lanes: moveMapSignLane(approach.lanes, laneIndex, 1),
                            });
                          }}
                        >
                          向右移动
                        </Button>
                        <Button
                          type="button"
                          onClick={() =>
                            updateApproach(index, approachIndex, {
                              lanes: approach.lanes.filter((_, current) => current !== laneIndex),
                            })
                          }
                        >
                          删除车道
                        </Button>
                      </div>
                    ))}
                    <Button
                      type="button"
                      onClick={() =>
                        updateApproach(index, approachIndex, {
                          lanes: [
                            ...approach.lanes,
                            { id: createId('lane'), movements: ['straight'] },
                          ],
                        })
                      }
                    >
                      向最右侧添加车道
                    </Button>
                    <Button
                      type="button"
                      onClick={() =>
                        updateJunction(index, {
                          approaches: junction.approaches.filter(
                            (_, current) => current !== approachIndex,
                          ),
                        })
                      }
                    >
                      删除进口
                    </Button>
                  </div>
                ))}
                <Button
                  type="button"
                  onClick={() =>
                    updateJunction(index, {
                      approaches: [
                        ...junction.approaches,
                        {
                          id: createId('approach'),
                          roadMarkerId: '',
                          headingDegrees: 0,
                          lanes: [{ id: createId('lane'), movements: ['straight'] }],
                        },
                      ],
                    })
                  }
                >
                  添加进口
                </Button>
                <label>
                  发布状态
                  <select
                    value={junction.status}
                    onChange={(event) =>
                      updateJunction(index, {
                        status: event.currentTarget.value as typeof junction.status,
                      })
                    }
                  >
                    <option value="draft">草稿</option>
                    <option value="published">发布</option>
                    <option value="archived">归档</option>
                  </select>
                </label>
                <Button
                  type="button"
                  onClick={() =>
                    updateSnapshot({
                      junctions: draft.snapshot.junctions.filter((_, current) => current !== index),
                    })
                  }
                >
                  删除路口
                </Button>
              </article>
            ))}
          </section>
        )}
      </fieldset>
    </section>
  );
}

function Numeric({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        value={value}
        step="0.1"
        onChange={(event) => onChange(Number(event.currentTarget.value))}
      />
    </label>
  );
}
