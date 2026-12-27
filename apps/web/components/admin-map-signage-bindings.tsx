'use client';

import type {
  MapDirectionSignPlacement,
  MapJunctionApproach,
  MapRoadJunction,
} from '@yct/contracts';
import {
  selectSignageRoad,
  signageRoadBindingIssue,
  type SignageRoad,
} from '../lib/map-signage-bindings';

type RoadIndex = ReadonlyMap<string, SignageRoad>;
const statusNames = { published: '已发布', draft: '草稿', archived: '已归档' };
const roleNames = { main: '主路', auxiliary: '辅路', ramp: '匝道' };
const directionNames = { both: '双向', forward: '正向', reverse: '反向' };

export function PlacementBindings({
  placement,
  junctions,
  roads,
  onChange,
}: {
  placement: MapDirectionSignPlacement;
  junctions: readonly MapRoadJunction[];
  roads?: RoadIndex;
  onChange: (patch: Pick<MapDirectionSignPlacement, 'junctionId' | 'approachId'>) => void;
}) {
  const { junctionId, approachId } = placement;
  const choices = junctions.filter(
    (j) => j.worldId === placement.worldId && j.status !== 'archived',
  );
  const junction = choices.find((j) => j.id === junctionId);
  const approach = junction?.approaches.find((a) => a.id === approachId);
  return (
    <div className="admin-signage-binding">
      <div className="admin-map-signage-fields">
        <label>
          关联路口（同世界）
          <select
            value={junctionId ?? ''}
            onChange={(event) =>
              onChange({
                junctionId: event.currentTarget.value || undefined,
                approachId: undefined,
              })
            }
          >
            <option value="">不关联路口</option>
            {junctionId && !junction ? (
              <option disabled value={junctionId}>
                原路口不可用 · {junctionId}
              </option>
            ) : null}
            {choices.map((j) => (
              <option key={j.id} value={j.id}>
                {j.title} · ({j.x}, {j.z}) · {statusNames[j.status]} · {j.id}
              </option>
            ))}
          </select>
        </label>
        <label>
          关联进口
          <select
            value={approachId ?? ''}
            disabled={!junction && !approachId}
            onChange={(event) => onChange({ approachId: event.currentTarget.value || undefined })}
          >
            <option value="">不关联进口</option>
            {approachId && !approach ? (
              <option disabled value={approachId}>
                原进口不可用 · {approachId}
              </option>
            ) : null}
            {junction?.approaches.map((a, i) => {
              const road = roads?.get(a.roadMarkerId);
              return (
                <option key={a.id} value={a.id}>
                  进口 {i + 1} · {road?.marker.label ?? '道路待核实'} · {a.roadMarkerId}{' '}
                  {a.roadShapeId ? ` / ${a.roadShapeId}` : ''} · {a.headingDegrees}° · {a.id}
                </option>
              );
            })}
          </select>
        </label>
      </div>
      {(junctionId && !junction) || (approachId && !approach) ? (
        <p role="alert">原绑定已归档、缺失或不在当前世界。请核对后重新选择或解除。</p>
      ) : null}
      {junction?.status === 'draft' ? (
        <p className="muted">此路口仍是草稿，关联摆放需等路口发布后才会显示。</p>
      ) : null}
      {junction && junction.groundY === undefined ? (
        <p className="muted">请在「路口进口车道」补录路口地面 Y，否则不参与导航。</p>
      ) : null}
      {junction && !approachId ? <p className="muted">仅关联路口，不指定进口方向。</p> : null}
      {approach ? (
        <p className="muted">
          驶向路口 {approach.headingDegrees}° ·{' '}
          {approach.lanesPending ? '车道待核实' : `${approach.lanes.length} 条车道`}
          。请核对牌面是否面向来车。
        </p>
      ) : null}
    </div>
  );
}

export function ApproachRoadBindings({
  approach,
  roads,
  onChange,
}: {
  approach: MapJunctionApproach;
  roads?: RoadIndex;
  onChange: (patch: Partial<Pick<MapJunctionApproach, 'roadMarkerId' | 'roadShapeId'>>) => void;
}) {
  const { roadMarkerId, roadShapeId } = approach;
  const road = roads?.get(roadMarkerId);
  const shapes = road?.shapes ?? [];
  const legacy = shapes.length === 1 && !shapes[0]?.id;
  const issue = roads ? signageRoadBindingIssue(approach, road) : undefined;
  const choices = shapes.filter((shape) => shape.id && !shape.problem);
  const staleShape = roadShapeId && !choices.some((s) => s.id === roadShapeId);
  return (
    <div className="admin-signage-binding">
      <div className="admin-map-signage-fields">
        <label>
          进口道路
          <select
            value={roadMarkerId}
            disabled={!roads}
            onChange={(event) => onChange(selectSignageRoad(roads?.get(event.currentTarget.value)))}
          >
            <option value="">选择道路</option>
            {roadMarkerId && !road ? (
              <option value={roadMarkerId} disabled>
                原道路待核实 · {roadMarkerId}
              </option>
            ) : null}
            {roads
              ? Array.from(roads.values(), ({ marker }) => (
                  <option key={marker.id} value={marker.id}>
                    {marker.label} · {marker.id}
                  </option>
                ))
              : null}
          </select>
        </label>
        <label>
          进口子线
          <select
            value={roadShapeId ?? ''}
            disabled={!roads || (!roadShapeId && !choices.length)}
            onChange={(event) => onChange({ roadShapeId: event.currentTarget.value || undefined })}
          >
            <option value="">
              {!road
                ? '请先选择道路'
                : shapes.length > 1
                  ? '请选择具体子线'
                  : legacy
                    ? '旧式单线（按道路绑定）'
                    : '按整条单线道路绑定'}
            </option>
            {staleShape ? (
              <option disabled value={roadShapeId}>
                原子线待核实 · {roadShapeId}
              </option>
            ) : null}
            {choices.map((s) => (
              <option key={s.id} value={s.id}>
                {roleNames[s.roadRole]} · {directionNames[s.direction]}
                {s.isLoop ? ' · 环线' : ''} · ({s.first.join(', ')}) → ({s.last?.join(', ')}) ·{' '}
                {s.id}
              </option>
            ))}
          </select>
        </label>
      </div>
      {issue ? <p className="admin-signage-binding-note">{issue}</p> : null}
      {legacy && !issue ? (
        <p className="muted">
          {road?.marker.geometry.type === 'MultiPoint' ? '旧式道路点组' : '单线道路'}无稳定子线
          ID，可按道路兼容；请在 POI 编辑器补录。
        </p>
      ) : null}
      {choices.length > 0 && choices.length < shapes.length ? (
        <p className="muted">部分子线缺少有效的唯一 ID，已从选项中排除。请先在 POI 编辑器修复。</p>
      ) : null}
    </div>
  );
}
