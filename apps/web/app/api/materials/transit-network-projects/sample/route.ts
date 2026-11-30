import { NextResponse } from 'next/server';
import { loadDefaultMaterialTransitNetworkSample } from '../../../../../lib/material-transit-network-sample';

/**
 * 默认示例线网：CGo OpenMap 官方源 · 沈阳（服务端缓存 1 小时，响应再带 5 分钟浏览器缓存）。
 * 返回几何快照 + 运营单位 + `supplement`（出入口/无障碍电梯等站内资料，按 nodeId 键）。
 * 示例线网切到 OpenMap 后不再拉取 RMP 画廊，RMP 只保留「导入工程」上传入口。
 */
export async function GET() {
  try {
    return NextResponse.json(await loadDefaultMaterialTransitNetworkSample(), {
      headers: {
        'Cache-Control': 'public, max-age=300, stale-while-revalidate=3600',
      },
    });
  } catch {
    return NextResponse.json(
      {
        error: 'material_transit_network_sample_unavailable',
        message: '默认示例线网暂时无法加载。',
      },
      { status: 502 },
    );
  }
}
