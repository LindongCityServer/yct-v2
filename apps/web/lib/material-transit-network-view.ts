import type { MaterialTransitNetworkSnapshot } from '@yct/contracts';

/**
 * 线网快照「已开通视图 / 完整拓扑」的切换工具。
 *
 * OpenMap 来源的快照里 `nodes/edges` 始终只含已开通区段，未开通（暂缓开通）区段
 * 收在 `unopenedTopology` 里。默认渲染链路继续直接读 `nodes/edges` 即可；
 * 只有需要为未开通线路/车站制作物料时，才用 `withUnopenedTransitNetworkTopology`
 * 把快照换成完整拓扑（换完仍是同一 `MaterialTransitNetworkSnapshot`，
 * 渲染、站序、换乘等所有既有工具都无需改）。
 *
 * 本模块不依赖 React / Next，客户端与服务端可共用。
 */
export function hasUnopenedTransitNetworkTopology(
  snapshot: MaterialTransitNetworkSnapshot | undefined,
): boolean {
  return Boolean(snapshot?.unopenedTopology);
}

/**
 * 有 `unopenedTopology` 时返回 nodes/edges 换成完整拓扑的新快照
 * （format/version/lineNames 等字段原样保留，不修改入参）；否则原样返回。
 *
 * 站名维护在「已开通视图」（项目重命名接口只写 `snapshot.nodes`），完整拓扑只负责
 * 提供未开通车站与相邻边，因此合并时以已开通节点为站名真源：完整拓扑里与已开通视图
 * 同 id 的节点，`names` 用已开通节点的覆盖（其余字段仍取完整拓扑的，尤其是未开通站的
 * `operationStatus` 与 `lineKeys`）；未开通站没有同名节点，原样保留。
 */
export function withUnopenedTransitNetworkTopology(
  snapshot: MaterialTransitNetworkSnapshot,
): MaterialTransitNetworkSnapshot {
  const topology = snapshot.unopenedTopology;
  if (!topology) return snapshot;
  const openedNodeById = new Map(snapshot.nodes.map((node) => [node.id, node] as const));
  const nodes = topology.nodes.map((node) => {
    const openedNode = openedNodeById.get(node.id);
    if (!openedNode) return node;
    if (openedNode.names.join('\n') === node.names.join('\n')) return node;
    return { ...node, names: openedNode.names };
  });
  return { ...snapshot, nodes, edges: topology.edges };
}

/**
 * 供模板库提示：unopenedTopology 中 operationStatus==='planned' 的车站数，
 * 以及这些车站涉及的线路数（按节点 lineKeys 去重，换乘站被多条线路共享时只算一次）。
 */
export function summarizeUnopenedTransitNetworkTopology(snapshot: MaterialTransitNetworkSnapshot): {
  stations: number;
  lines: number;
} {
  const topology = snapshot.unopenedTopology;
  if (!topology) return { stations: 0, lines: 0 };
  const lineKeys = new Set<string>();
  let stations = 0;
  for (const node of topology.nodes) {
    if (node.operationStatus !== 'planned') continue;
    stations += 1;
    for (const lineKey of node.lineKeys) lineKeys.add(lineKey);
  }
  return { stations, lines: lineKeys.size };
}
