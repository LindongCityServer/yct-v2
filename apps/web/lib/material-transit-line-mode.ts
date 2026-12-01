/**
 * CGo OpenMap 线网的线路类型判定 + 按线路过滤快照（2026-12-01 用户要求）。
 *
 * 「从官方源加载城市」默认只勾选**地铁线路**；如果该城市只有有轨线路，则默认勾选有轨线路。
 * OpenMap 快照本身没有 `mode` 字段，线路类型只能按线路名 / 英文名归类：
 * - `tram`：有轨电车、电车、轻轨（Tram / Light Rail 等英文名）；
 * - `other`：国铁、磁浮、索道、轮渡、缆车等明显不是城市轨道地铁的线路；
 * - `metro`：其余（默认勾选）。
 */
import type {
  MaterialTransitNetworkEdge,
  MaterialTransitNetworkLineName,
  MaterialTransitNetworkSnapshot,
} from '@yct/contracts';

export type MaterialTransitLineMode = 'metro' | 'tram' | 'other';

const MATERIAL_TRANSIT_TRAM_PATTERN = /有轨|电车|电车线|tram|light\s*rail|輕軌|轻轨/iu;
const MATERIAL_TRANSIT_OTHER_PATTERN =
  /中国铁路|国铁|铁路|高铁|城际|磁浮|磁悬|索道|轮渡|缆车|缆车|crh|intercity|maglev|ferry|cable/iu;

export function resolveMaterialTransitLineMode(
  label: string,
  secondaryLabel?: string,
): MaterialTransitLineMode {
  const haystack = `${label ?? ''} ${secondaryLabel ?? ''}`;
  if (MATERIAL_TRANSIT_OTHER_PATTERN.test(haystack)) return 'other';
  if (MATERIAL_TRANSIT_TRAM_PATTERN.test(haystack)) return 'tram';
  return 'metro';
}

/** 默认勾选：优先地铁；没有地铁时退而有轨；两者都没有时全选（避免空列表）。 */
export function resolveDefaultMaterialTransitLineKeys(
  lines: ReadonlyArray<{ lineKey: string; mode: MaterialTransitLineMode }>,
): string[] {
  const metro = lines.filter((line) => line.mode === 'metro').map((line) => line.lineKey);
  if (metro.length) return metro;
  const tram = lines.filter((line) => line.mode === 'tram').map((line) => line.lineKey);
  if (tram.length) return tram;
  return lines.map((line) => line.lineKey);
}

function filterMaterialTransitEdge(
  edge: MaterialTransitNetworkEdge,
  lineKeys: ReadonlySet<string>,
): MaterialTransitNetworkEdge | null {
  const keptIndices: number[] = [];
  edge.lineKeys.forEach((lineKey, index) => {
    if (lineKeys.has(lineKey)) keptIndices.push(index);
  });
  if (!keptIndices.length) return null;
  return {
    ...edge,
    lineKeys: keptIndices.map((index) => edge.lineKeys[index]!),
    colors: keptIndices.map((index) => edge.colors[index] ?? edge.colors[0] ?? '#888888'),
  };
}

function filterTopology(
  topology: Pick<MaterialTransitNetworkSnapshot, 'nodes' | 'edges'>,
  lineKeys: ReadonlySet<string>,
): Pick<MaterialTransitNetworkSnapshot, 'nodes' | 'edges'> {
  const edges = topology.edges
    .map((edge) => filterMaterialTransitEdge(edge, lineKeys))
    .filter((edge): edge is MaterialTransitNetworkEdge => Boolean(edge));
  const nodeIds = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
  return {
    nodes: topology.nodes.filter((node) => nodeIds.has(node.id)),
    edges,
  };
}

/**
 * 按选中的线路键过滤线网快照：只保留这些线路的边 / 站点 / 线路名，
 * 未开通拓扑同步过滤；没有任何选中线路时返回空快照（调用方应先拦空选择）。
 */
export function filterMaterialTransitNetworkSnapshotByLineKeys(
  snapshot: MaterialTransitNetworkSnapshot,
  lineKeys: readonly string[],
): MaterialTransitNetworkSnapshot {
  const selected = new Set(lineKeys);
  const topology = filterTopology(snapshot, selected);
  const lineNames: MaterialTransitNetworkLineName[] | undefined = snapshot.lineNames
    ?.filter((line) => selected.has(line.lineKey))
    .map((line) => ({ ...line }));
  return {
    ...snapshot,
    nodes: topology.nodes,
    edges: topology.edges,
    ...(lineNames ? { lineNames } : {}),
    ...(snapshot.unopenedTopology
      ? { unopenedTopology: filterTopology(snapshot.unopenedTopology, selected) }
      : {}),
  };
}
