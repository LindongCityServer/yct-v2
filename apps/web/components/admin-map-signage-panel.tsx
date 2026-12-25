'use client';

import { useEffect, useMemo, useState } from 'react';
import type { MapSignageSnapshot } from '@yct/contracts';
import { appPath } from '../lib/app-paths';
import { publishAdminDataChanged } from '../lib/client-admin-data-events';
import { moveMapSignLane } from '../lib/map-signage-renderer';
import { Button } from './ui/button';

interface SignageDraft {
  snapshot: MapSignageSnapshot;
  activeTab: 'signs' | 'junctions';
}

type PointMarker = {
  id: string;
  label: string;
  geometry: { type: 'Point'; coordinates: [number, number] };
  spatial?: { defaultY?: number };
};
type MapMarkersResponse = { snapshot?: { markers?: PointMarker[] } };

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
  const [markers, setMarkers] = useState<PointMarker[]>([]);
  const [status, setStatus] = useState('正在读取方向标志和地图地点…');
  const [busy, setBusy] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadKind, setUploadKind] = useState<'place_direction' | 'exit_direction'>(
    'place_direction',
  );
  const [uploadFile, setUploadFile] = useState<File | null>(null);

  const load = async () => {
    setBusy(true);
    try {
      const [signageResponse, markerResponse] = await Promise.all([
        fetch(appPath('/api/admin/map/signage'), { cache: 'no-store' }),
        fetch(appPath('/api/map/markers'), { cache: 'no-store' }),
      ]);
      const signage = (await signageResponse.json()) as {
        snapshot?: MapSignageSnapshot;
        message?: string;
      };
      const markerData = (await markerResponse.json()) as MapMarkersResponse;
      if (!signageResponse.ok || !signage.snapshot)
        throw new Error(signage.message ?? '方向标志数据暂不可用');
      setDraft((current) => ({ ...current, snapshot: signage.snapshot! }));
      setMarkers(
        (markerData.snapshot?.markers ?? []).filter((marker) => marker.geometry.type === 'Point'),
      );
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

  const updateSnapshot = (patch: Partial<MapSignageSnapshot>) =>
    setDraft((current) => ({ ...current, snapshot: { ...current.snapshot, ...patch } }));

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
        message?: string;
      };
      if (!response.ok || !result.asset) throw new Error(result.message ?? '方向标志图片上传失败');
      setDraft((current) => ({
        ...current,
        snapshot: {
          ...current.snapshot,
          revision: result.snapshotRevision ?? current.snapshot.revision,
          assets: current.snapshot.assets.some((asset) => asset.id === result.asset!.id)
            ? current.snapshot.assets.map((asset) =>
                asset.id === result.asset!.id ? result.asset! : asset,
              )
            : [...current.snapshot.assets, result.asset!],
        },
      }));
      setUploadFile(null);
      setUploadTitle('');
      setStatus(`牌面图片已保存为草稿，${result.asset.pixelWidth}×${result.asset.pixelHeight}px。`);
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
    if (!asset) return setStatus('请先上传地点方向标志或出口方向标志图片。');
    const x = 0;
    const z = 0;
    const y = 64;
    updateSnapshot({
      placements: [
        ...draft.snapshot.placements,
        {
          id: createId('sign_place'),
          title: `${asset.title}摆放`,
          assetId: asset.id,
          worldId: 'lindong-overworld',
          x,
          z,
          y,
          groundY: 64,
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
          worldId: 'lindong-overworld',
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
          <h1 id="map-signage-title">方向标志与路口车道</h1>
          <p className="muted">
            管理游戏内现有地点方向、出口方向标志的图片与摆放，并登记路口进口车道分布。此工作台不自动生成预告标志。
          </p>
        </div>
        <div className="admin-content-actions">
          <span className="muted" role="status">
            {status}
          </span>
          <Button type="button" onClick={() => void load()} disabled={busy}>
            刷新
          </Button>
          <Button type="button" variant="primary" onClick={() => void save()} disabled={busy}>
            保存修订 {draft.snapshot.revision}
          </Button>
        </div>
      </div>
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
      </div>
      {draft.activeTab === 'signs' ? (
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
                  <option value="place_direction">地点方向标志</option>
                  <option value="exit_direction">出口方向标志</option>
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
                <img src={asset.imageUrl} alt={asset.title} width={160} />
                <div>
                  <strong>{asset.title}</strong>
                  <div>
                    {asset.kind === 'exit_direction' ? '出口方向标志' : '地点方向标志'} ·{' '}
                    {asset.pixelWidth}×{asset.pixelHeight}px · {asset.status}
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
                            ? { ...item, status: event.currentTarget.value as typeof asset.status }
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
                  onClick={() =>
                    updateSnapshot({
                      placements: draft.snapshot.placements.filter(
                        (placement) => placement.assetId !== asset.id,
                      ),
                      assets: draft.snapshot.assets.filter((item) => item.id !== asset.id),
                    })
                  }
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
                  <code>{placement.id}</code>
                  <label>
                    资产
                    <select
                      value={placement.assetId}
                      onChange={(event) => set('assetId', event.currentTarget.value)}
                    >
                      {draft.snapshot.assets.map((option) => (
                        <option value={option.id} key={option.id}>
                          {option.title} · {option.status}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    关联地点（可选）
                    <select
                      value={placement.markerId ?? ''}
                      onChange={(event) => set('markerId', event.currentTarget.value || undefined)}
                    >
                      <option value="">不关联</option>
                      {markers.map((marker) => (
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
                    <Numeric label="X" value={placement.x} onChange={(value) => set('x', value)} />
                    <Numeric
                      label="Y 中心"
                      value={placement.y}
                      onChange={(value) => set('y', value)}
                    />
                    <Numeric label="Z" value={placement.z} onChange={(value) => set('z', value)} />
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
                    <img src={asset.imageUrl} alt="" width={240} />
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
                  onChange={(event) => updateJunction(index, { title: event.currentTarget.value })}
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
                          })
                        }
                      >
                        <option value="">选择道路</option>
                        {markers
                          .filter((marker) => marker.label)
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
