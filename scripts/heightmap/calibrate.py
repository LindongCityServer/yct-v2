#!/usr/bin/env python3
"""用 uNmINeD Heightmap 瓦片校准生产端 POI 高度，并提取水域多边形。

色标（来自 uNmINeD 导出设置截图）：
  - Base style：黑 → 白 线性渐变，表示世界最低高度 → 最高高度；
  - Water style：Heightmap，黑 → #0000FF，表示水域深度方向上的高度值。

因此单个像素的归一化高度 v 为：
  - 陆地：v = (R+G+B)/3；
  - 水域：v = B；
  世界坐标 Y = minY + v / 255 * (maxY - minY)。默认 minY=-64、maxY=320（1.18+ 世界高度）。

导出图在高度突变处会画高光/阴影描边，本脚本用邻域中位数 + 离群剔除来抑制这些装饰，
并在水域掩膜上做多数滤波，避免描边被当成水。

用法：
  python scripts/heightmap/calibrate.py \
      --tiles .tmp/heightmap-z0 \
      --data artifacts/production-pull-20261213-1820 \
      --out artifacts/heightmap-calibration-20261213
"""
from __future__ import annotations

import argparse
import json
import math
import os
import re
import statistics
import sys

import numpy as np
from PIL import Image, ImageDraw

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

TILE = 256
TILE_PATTERN = re.compile(r'^tile\.(-?\d+)\.(-?\d+)\.(?:jpeg|png)$')


# ---------------------------------------------------------------------------
# 瓦片访问与高度解码
# ---------------------------------------------------------------------------


class TileStore:
    def __init__(self, root: str):
        self.root = root
        self.index = {}
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in filenames:
                match = TILE_PATTERN.match(name)
                if match:
                    self.index[(int(match.group(1)), int(match.group(2)))] = os.path.join(
                        dirpath, name
                    )
        self.cache: dict[tuple[int, int], np.ndarray | None] = {}
        self.missing: set[tuple[int, int]] = set()

    def tile(self, tx: int, tz: int) -> np.ndarray | None:
        key = (tx, tz)
        if key in self.cache:
            return self.cache[key]
        path = self.index.get(key)
        if path is None:
            self.cache[key] = None
            self.missing.add(key)
            return None
        raw = np.asarray(Image.open(path).convert('RGBA')).astype(np.int16)
        array = np.concatenate([raw[:, :, :3], raw[:, :, 3:4]], axis=2)
        self.cache[key] = array
        return array

    def rgb(self, x: float, z: float):
        x, z = int(math.floor(x)), int(math.floor(z))
        tx, tz = math.floor(x / TILE), math.floor(z / TILE)
        array = self.tile(tx, tz)
        if array is None:
            return None
        pixel = array[z - tz * TILE, x - tx * TILE]
        if pixel[3] < 128:
            return None
        return pixel

    def water_mask(self, tx: int, tz: int) -> np.ndarray | None:
        array = self.tile(tx, tz)
        if array is None:
            return None
        return (
            (array[:, :, 2] - array[:, :, 0] >= 25)
            & (array[:, :, 2] - array[:, :, 1] >= 25)
            & (array[:, :, 0] <= 40)
            & (array[:, :, 2] >= 10)
            & (array[:, :, 3] >= 128)
        )


def is_water_rgb(px) -> bool:
    r, g, b = int(px[0]), int(px[1]), int(px[2])
    return b - r >= 25 and b - g >= 25 and r <= 40 and g <= 40 and b >= 10


def decode_value(px) -> tuple[float, bool] | None:
    if px is None:
        return None
    if is_water_rgb(px):
        return float(px[2]), True
    return float((int(px[0]) + int(px[1]) + int(px[2])) / 3.0), False


class HeightModel:
    def __init__(self, store: TileStore, y_min: float, y_max: float):
        self.store = store
        self.y_min = y_min
        self.y_max = y_max

    def to_y(self, v: float) -> float:
        return self.y_min + v * (self.y_max - self.y_min) / 255.0

    def sample(self, x: float, z: float, radius: int = 2) -> dict | None:
        """采样一个方块邻域，返回去装饰后的高度估计。"""
        values = []
        water = 0
        total = 0
        for dz in range(-radius, radius + 1):
            for dx in range(-radius, radius + 1):
                px = self.store.rgb(x + dx, z + dz)
                if px is None:
                    continue
                total += 1
                decoded = decode_value(px)
                values.append(decoded[0])
                water += 1 if decoded[1] else 0
        if not values:
            return None
        median = statistics.median(values)
        kept = [v for v in values if abs(v - median) <= 6]
        if len(kept) < max(3, len(values) // 4):
            ordered = sorted(values)
            trim = len(ordered) // 4
            kept = ordered[trim:len(ordered) - trim] or ordered
        center = statistics.median(kept)
        return {
            'value': center,
            'y': self.to_y(center),
            'water_ratio': water / total if total else 0.0,
            'spread': (max(kept) - min(kept)) if kept else 0.0,
            'samples': len(kept),
        }


# ---------------------------------------------------------------------------
# 几何辅助
# ---------------------------------------------------------------------------


def geometry_points(geometry: dict | None) -> list[tuple[float, float]]:
    if not geometry:
        return []
    out: list[tuple[float, float]] = []

    def walk(coordinates):
        if not isinstance(coordinates, list):
            return
        if coordinates and isinstance(coordinates[0], (int, float)):
            out.append((float(coordinates[0]), float(coordinates[1])))
            return
        for item in coordinates:
            walk(item)

    if geometry.get('type') == 'GeometryCollection':
        for sub in geometry.get('geometries') or []:
            walk(sub.get('coordinates'))
    else:
        walk(geometry.get('coordinates'))
    return out


def rectangle_rings(geometry: dict) -> list[list[tuple[float, float]]]:
    """矩形/多矩形转成环列表，便于区域采样。"""
    rings: list[list[tuple[float, float]]] = []

    def add_bounds(bounds):
        if not isinstance(bounds, dict):
            return
        x0, z0 = float(bounds['minX']), float(bounds['minZ'])
        x1, z1 = float(bounds['maxX']), float(bounds['maxZ'])
        rings.append([(x0, z0), (x1, z0), (x1, z1), (x0, z1), (x0, z0)])

    kind = geometry.get('type')
    if kind == 'Rectangle':
        add_bounds(geometry.get('bounds'))
    elif kind == 'MultiRectangle':
        for bounds in geometry.get('bounds') or []:
            add_bounds(bounds)
    return rings


def polygon_rings(geometry: dict) -> list[list[tuple[float, float]]]:
    kind = geometry.get('type')
    if kind == 'Polygon':
        return [[(float(x), float(z)) for x, z in ring] for ring in geometry.get('coordinates') or []]
    if kind == 'MultiPolygon':
        rings = []
        for polygon in geometry.get('coordinates') or []:
            for ring in polygon:
                rings.append([(float(x), float(z)) for x, z in ring])
        return rings
    return []


def point_in_ring(x: float, z: float, ring: list[tuple[float, float]]) -> bool:
    inside = False
    count = len(ring)
    for index in range(count - 1):
        x1, z1 = ring[index]
        x2, z2 = ring[index + 1]
        if (z1 > z) != (z2 > z):
            x_intersect = x1 + (z - z1) * (x2 - x1) / (z2 - z1)
            if x < x_intersect:
                inside = not inside
    return inside


def sample_area(model: HeightModel, rings: list[list[tuple[float, float]]], step: int = 2) -> dict | None:
    """在区域内部按网格采样地面高度与屋顶高度。"""
    if not rings:
        return None
    xs = [p[0] for ring in rings for p in ring]
    zs = [p[1] for ring in rings for p in ring]
    x0, x1 = max(-30_000_000, int(math.floor(min(xs)))), min(30_000_000, int(math.ceil(max(xs))))
    z0, z1 = max(-30_000_000, int(math.floor(min(zs)))), min(30_000_000, int(math.ceil(max(zs))))
    samples: list[float] = []
    water = 0
    total = 0
    # 大区域自动降采样，避免上百万次点在多边形内判断
    area = max(1, (x1 - x0) * (z1 - z0))
    step = max(step, int(math.ceil(math.sqrt(area / 2000.0))))
    for z in range(z0, z1 + 1, step):
        for x in range(x0, x1 + 1, step):
            if not any(point_in_ring(x + 0.5, z + 0.5, ring) for ring in rings):
                continue
            px = model.store.rgb(x, z)
            if px is None:
                continue
            total += 1
            decoded = decode_value(px)
            samples.append(decoded[0])
            water += 1 if decoded[1] else 0
    if not samples:
        return None
    ordered = sorted(samples)
    trim = max(0, len(ordered) // 20)
    core = ordered[trim:len(ordered) - trim] or ordered
    ground_v = float(np.percentile(core, 10))
    roof_v = float(np.percentile(core, 92))
    median_v = float(np.median(core))
    return {
        'ground_y': model.to_y(ground_v),
        'median_y': model.to_y(median_v),
        'roof_y': model.to_y(roof_v),
        'water_ratio': water / total if total else 0.0,
        'samples': len(samples),
    }


def build_volume_geometry(geometry: dict, min_y: int, max_y: int):
    """按现有几何生成同构的立体体块；类型不支持时返回 None。"""
    kind = geometry.get('type')
    if kind == 'Rectangle':
        if max_y - min_y < 2:
            return None
        return {
            'type': 'ExtrudedRectangle',
            'bounds': geometry['bounds'],
            'minY': min_y,
            'maxY': max_y,
        }
    if kind == 'MultiRectangle':
        rings = geometry.get('bounds') or []
        if not rings or max_y - min_y < 2:
            return None
        return {
            'type': 'MultiExtrudedRectangle',
            'volumes': [
                {'bounds': bounds, 'minY': min_y, 'maxY': max_y} for bounds in rings
            ],
        }
    if kind == 'Polygon':
        if max_y - min_y < 2:
            return None
        return {
            'type': 'ExtrudedPolygon',
            'coordinates': geometry['coordinates'],
            'minY': min_y,
            'maxY': max_y,
        }
    if kind == 'MultiPolygon':
        if max_y - min_y < 2:
            return None
        return {
            'type': 'MultiExtrudedPolygon',
            'volumes': [
                {'coordinates': polygon, 'minY': min_y, 'maxY': max_y}
                for polygon in geometry['coordinates']
            ],
        }
    return None


def sample_line(model: HeightModel, points: list[tuple[float, float]], spacing: float = 4.0) -> dict | None:
    if len(points) < 2:
        return None
    samples: list[float] = []
    water = 0
    for index in range(len(points) - 1):
        (x1, z1), (x2, z2) = points[index], points[index + 1]
        distance = math.hypot(x2 - x1, z2 - z1)
        steps = max(1, int(distance // spacing))
        for step in range(steps):
            t = step / steps
            x, z = x1 + (x2 - x1) * t, z1 + (z2 - z1) * t
            point = model.sample(x, z, radius=1)
            if point is None:
                continue
            samples.append(point['value'])
            water += point['water_ratio']
    if not samples:
        return None
    ordered = sorted(samples)
    trim = max(0, len(ordered) // 20)
    core = ordered[trim:len(ordered) - trim] or ordered
    return {
        'y_min': model.to_y(float(np.percentile(core, 5))),
        'y_median': model.to_y(float(np.median(core))),
        'y_max': model.to_y(float(np.percentile(core, 95))),
        'water_ratio': water / len(samples),
        'samples': len(samples),
    }


# ---------------------------------------------------------------------------
# 水域掩膜与多边形
# ---------------------------------------------------------------------------


def build_water_mask(store: TileStore, bbox, scale: int) -> np.ndarray:
    x0, z0, x1, z1 = bbox
    width = (x1 - x0) // scale
    height = (z1 - z0) // scale
    mask = np.zeros((height, width), dtype=bool)
    for tz in range(math.floor(z0 / TILE), math.floor((z1 - 1) / TILE) + 1):
        for tx in range(math.floor(x0 / TILE), math.floor((x1 - 1) / TILE) + 1):
            water = store.water_mask(tx, tz)
            if water is None:
                continue
            if scale > 1:
                usable = TILE // scale * scale
                water = water[:usable, :usable]
                water = water.reshape(TILE // scale, scale, TILE // scale, scale).mean(axis=(1, 3)) > 0.5
            bx, bz = tx * TILE, tz * TILE
            mx0, mz0 = max(bx, x0), max(bz, z0)
            mx1, mz1 = min(bx + TILE, x1), min(bz + TILE, z1)
            if mx0 >= mx1 or mz0 >= mz1:
                continue
            mask[(mz0 - z0) // scale:(mz1 - z0) // scale,
                 (mx0 - x0) // scale:(mx1 - x0) // scale] = water[
                (mz0 - bz) // scale:(mz1 - bz) // scale,
                (mx0 - bx) // scale:(mx1 - bx) // scale,
            ]
    return mask


def marching_squares(mask: np.ndarray, origin, scale: int):
    """二值掩膜 → 环列表（世界坐标）。使用中点法，端点用整数网格坐标表示。"""
    height, width = mask.shape
    padded = np.zeros((height + 2, width + 2), dtype=np.uint8)
    padded[1:-1, 1:-1] = mask.astype(np.uint8)
    a = padded[:-1, :-1]
    b = padded[:-1, 1:]
    c = padded[1:, 1:]
    d = padded[1:, :-1]
    case = a * 8 + b * 4 + c * 2 + d * 1

    # 网格顶点坐标：x2 = 2*(i) 边界，2*i+1 为格内中点
    segments: list[tuple[int, int, int, int]] = []

    def add(x1, z1, x2, z2):
        segments.append((x1, z1, x2, z2))

    # 局部变量加速
    top = lambda i, j: (2 * i + 1, 2 * j)
    bottom = lambda i, j: (2 * i + 1, 2 * j + 2)
    left = lambda i, j: (2 * i, 2 * j + 1)
    right = lambda i, j: (2 * i + 2, 2 * j + 1)

    coords = np.argwhere((case > 0) & (case < 15))
    for j, i in coords:
        value = int(case[j, i])
        if value == 1:      # d 左下
            add(*bottom(i, j), *left(i, j))
        elif value == 2:    # c 右下
            add(*right(i, j), *bottom(i, j))
        elif value == 3:    # c+d
            add(*right(i, j), *left(i, j))
        elif value == 4:    # b 右上
            add(*top(i, j), *right(i, j))
        elif value == 5:    # b+d 对角
            add(*top(i, j), *right(i, j))
            add(*bottom(i, j), *left(i, j))
        elif value == 6:    # b+c
            add(*top(i, j), *bottom(i, j))
        elif value == 7:    # b+c+d
            add(*top(i, j), *left(i, j))
        elif value == 8:    # a 左上
            add(*left(i, j), *top(i, j))
        elif value == 9:    # a+d
            add(*bottom(i, j), *top(i, j))
        elif value == 10:   # a+c 对角
            add(*left(i, j), *top(i, j))
            add(*right(i, j), *bottom(i, j))
        elif value == 11:   # a+c+d
            add(*right(i, j), *top(i, j))
        elif value == 12:   # a+b
            add(*left(i, j), *right(i, j))
        elif value == 13:   # a+b+d
            add(*bottom(i, j), *right(i, j))
        elif value == 14:   # a+b+c
            add(*left(i, j), *bottom(i, j))
    if not segments:
        return []
    # 拼接
    start_map: dict[tuple[int, int], int] = {}
    for index, (x1, z1, _x2, _z2) in enumerate(segments):
        start_map[(x1, z1)] = index
    used = [False] * len(segments)
    rings: list[list[tuple[float, float]]] = []
    for index in range(len(segments)):
        if used[index]:
            continue
        ring = []
        current = index
        while not used[current]:
            used[current] = True
            x1, z1, x2, z2 = segments[current]
            ring.append((x1 / 2.0, z1 / 2.0))
            nxt = start_map.get((x2, z2))
            if nxt is None:
                break
            current = nxt
        if len(ring) >= 4:
            rings.append(ring)
    ox, oz = origin
    # ring 中已是网格坐标（半格已由 {x,z}/2 记录），乘以 scale 得到方块坐标
    rings = [[(ox + x * scale, oz + z * scale) for (x, z) in ring] for ring in rings]
    # 闭合环，便于计算面积与做点在多边形内判断
    return [ring + [ring[0]] for ring in rings]


def simplify_ring(ring: list[tuple[float, float]], tolerance: float) -> list[tuple[float, float]]:
    if len(ring) <= 3:
        return ring
    # 闭合环先去重
    points = ring[:]
    if points[0] == points[-1]:
        points = points[:-1]
    if len(points) <= 3:
        return points + [points[0]]

    def rdp(points, tolerance):
        if len(points) < 3:
            return points
        x1, z1 = points[0]
        x2, z2 = points[-1]
        denom = math.hypot(x2 - x1, z2 - z1)
        best = 0.0
        index = 0
        for i in range(1, len(points) - 1):
            x, z = points[i]
            if denom == 0:
                distance = math.hypot(x - x1, z - z1)
            else:
                distance = abs((x2 - x1) * (z1 - z) - (x1 - x) * (z2 - z1)) / denom
            if distance > best:
                best, index = distance, i
        if best > tolerance:
            left = rdp(points[:index + 1], tolerance)
            right = rdp(points[index:], tolerance)
            return left[:-1] + right
        return [points[0], points[-1]]

    # 首尾重合时以最远点拆分，避免 RDP 退化
    anchor = max(range(1, len(points)), key=lambda i: math.hypot(points[i][0] - points[0][0],
                                                                 points[i][1] - points[0][1]))
    first = rdp(points[:anchor + 1], tolerance)
    second = rdp(points[anchor:] + [points[0]], tolerance)
    simplified = first[:-1] + second[:-1]
    if simplified[0] != simplified[-1]:
        simplified.append(simplified[0])
    return simplified


def signed_area(ring: list[tuple[float, float]]) -> float:
    area = 0.0
    for index in range(len(ring) - 1):
        x1, z1 = ring[index]
        x2, z2 = ring[index + 1]
        area += x1 * z2 - x2 * z1
    return area / 2.0


def assemble_polygons(rings: list[list[tuple[float, float]]], min_area: float, min_hole: float):
    """按环的方向分组：面积最大的环视为外环，其方向即外环方向；反向环作为孔洞挂接。"""
    if not rings:
        return []
    areas = [signed_area(ring) for ring in rings]
    largest = max(range(len(rings)), key=lambda i: abs(areas[i]))
    outer_sign = 1 if areas[largest] > 0 else -1
    outers = []
    holes = []
    for ring, area in zip(rings, areas):
        if abs(area) < 1e-9:
            continue
        if (area > 0) == (outer_sign > 0):
            outers.append((abs(area), ring))
        else:
            holes.append((abs(area), ring))
    outers.sort(key=lambda item: -item[0])
    polygons = [[ring] for _area, ring in outers]
    outer_rings = [ring for _area, ring in outers]
    for hole_area, hole in holes:
        if hole_area < min_hole:
            continue
        point = hole[0]
        for index, outer in enumerate(outer_rings):
            if point_in_ring(point[0], point[1], outer):
                polygons[index].append(hole)
                break
    result = []
    for rings_of_polygon in polygons:
        outer = rings_of_polygon[0]
        area = abs(signed_area(outer))
        if area < min_area:
            continue
        result.append(rings_of_polygon)
    return result


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def parse_bbox(text: str):
    parts = [float(item) for item in text.split(',')]
    if len(parts) != 4:
        raise argparse.ArgumentTypeError('bbox 需要 x0,z0,x1,z1')
    return tuple(int(round(v)) for v in parts)


def write_report(args, rows, bbox, mask, polygons, total_area, water_dir):
    import datetime

    now = datetime.datetime.now().astimezone().isoformat(timespec='seconds')
    with_data = [r for r in rows if r.get('suggestedDefaultY') is not None]
    no_data = [r for r in rows if r.get('suggestedDefaultY') is None]
    water_rows = [r for r in with_data if (r.get('waterRatio') or 0) > 0.5]
    tall = [r for r in with_data if r.get('note', '').startswith('立体高度')]
    ys = sorted(r['suggestedDefaultY'] for r in with_data)
    lines = [
        '# 高度图校准与水域提取报告', '',
        f'- 生成时间：{now}',
        f'- 瓦片目录：`{args.tiles}`（{args.water_scale} 方块/像素用于水域）',
        f'- 数据目录：`{args.data}`',
        f'- 高度换算：Y = {args.y_min:g} + v / 255 × ({args.y_max:g} − {args.y_min:g})，v 为灰度或水域蓝通道',
        '',
        '## 高度校准', '',
        f'- 参与采样标记：{len(rows)}，有高度结果 {len(with_data)}，无瓦片 {len(no_data)}',
    ]
    if ys:
        lines.append(f'- 建议 Y 中位数 {statistics.median(ys):.1f}，范围 {ys[0]} ~ {ys[-1]}')
    if water_rows:
        lines.append(f'- 水域占比 > 50% 的标记：{len(water_rows)} 个（多为码头/水上设施，需人工复核）')
    if tall:
        lines.append(f'- 地面与屋顶高差 ≥ 3 格的区域：{len(tall)} 个')
    lines += [
        '',
        '| 标记 | 分类 | 类型 | 建议 defaultY | 原 defaultY | 地面 Y | 屋顶 Y |',
        '| --- | --- | --- | --- | --- | --- | --- |',
    ]
    for r in sorted(with_data, key=lambda x: -(x.get('vertexCount') or 0))[:40]:
        lines.append(
            f"| {r.get('label') or ''} | {r.get('categoryId') or ''} | {r.get('geometryType') or ''} "
            f"| {r.get('suggestedDefaultY')} | {r.get('currentDefaultY') or '—'} "
            f"| {r.get('groundY') or '—'} | {r.get('roofY') or '—'} |"
        )
    lines += [
        '', '## 水域', '',
        f'- 提取范围：x {bbox[0]} ~ {bbox[2]}，z {bbox[1]} ~ {bbox[3]}',
        f'- 水域像素：{int(mask.sum())}（占比 {float(mask.mean()) * 100:.2f}%）',
        f'- 多边形：{len(polygons)} 个，合计约 {total_area:.0f} 格²',
        f'- 文件：`water/water-areas.geojson`、`water/water-poi-payload.json`、`water/water-mask.png`',
        '',
        '## 说明', '',
        '- 高度取自高度图的最高方块，因此建筑区域得到的是屋顶高度，`groundY` 用区域内低分位近似地面；',
        '- 高度图在高度突变处有高光/阴影描边，采样时用邻域中位数并剔除离群值，水域掩膜做了多数滤波；',
        '- 水域按蓝通道判定，浅水与岸边混合像素可能被裁掉，窄河道建议人工复核；',
        '- `patches/` 下的文件为远程接口 dry-run 格式，默认不写生产端。',
        '',
    ]
    open(os.path.join(args.out, 'report.md'), 'w', encoding='utf-8').write('\n'.join(lines))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tiles', default='.tmp/heightmap-z0', help='zoom.0 瓦片根目录')
    parser.add_argument('--data', required=True, help='生产端拉取目录（含 data/poi 与 data/routes）')
    parser.add_argument('--out', required=True, help='输出目录')
    parser.add_argument('--y-min', type=float, default=-64.0)
    parser.add_argument('--y-max', type=float, default=320.0)
    parser.add_argument('--water-bbox', type=parse_bbox, default=None,
                        help='水域提取范围 x0,z0,x1,z1；缺省按标记外扩 256')
    parser.add_argument('--water-scale', type=int, default=4, help='水域掩膜每像素方块数')
    parser.add_argument('--water-min-area', type=float, default=256.0)
    parser.add_argument('--water-simplify', type=float, default=2.0, help='简化容差（方块）')
    parser.add_argument('--radius', type=int, default=2, help='点采样邻域半径')
    parser.add_argument('--skip-water', action='store_true', help='只做高度校准，不提取水域')
    args = parser.parse_args()

    os.makedirs(args.out, exist_ok=True)
    store = TileStore(args.tiles)
    model = HeightModel(store, args.y_min, args.y_max)
    print(f'瓦片索引：{len(store.index)} 个')

    markers = json.load(open(os.path.join(args.data, 'data', 'poi', 'markers.json'), encoding='utf-8'))['markers']
    published = []
    published_path = os.path.join(args.data, 'data', 'poi', 'published.json')
    if os.path.exists(published_path):
        published = json.load(open(published_path, encoding='utf-8'))['items']
    published_by_id = {item.get('poiId') or item.get('id'): item for item in published}

    rows = []
    xmin = zmin = math.inf
    xmax = zmax = -math.inf
    for marker in markers:
        geometry = marker.get('geometry') or {}
        points = geometry_points(geometry)
        if not points:
            continue
        xs = [p[0] for p in points]
        zs = [p[1] for p in points]
        xmin, xmax = min(xmin, min(xs)), max(xmax, max(xs))
        zmin, zmax = min(zmin, min(zs)), max(zmax, max(zs))
        kind = geometry.get('type')
        entry = {
            'markerId': marker['id'],
            'label': marker.get('label'),
            'categoryId': marker.get('categoryId'),
            'geometryType': kind,
            'vertexCount': len(points),
            'currentDefaultY': (marker.get('spatial') or {}).get('defaultY'),
            'publishedPoiId': None,
            '_geometry': geometry,
        }
        if kind in ('Rectangle', 'MultiRectangle'):
            rings = rectangle_rings(geometry)
            stats = sample_area(model, rings, step=max(1, args.radius))
            if stats:
                entry.update({
                    'groundY': round(stats['ground_y'], 1),
                    'medianY': round(stats['median_y'], 1),
                    'roofY': round(stats['roof_y'], 1),
                    'waterRatio': round(stats['water_ratio'], 2),
                    'samples': stats['samples'],
                })
        elif kind in ('Polygon', 'MultiPolygon'):
            rings = polygon_rings(geometry)
            stats = sample_area(model, rings, step=max(1, args.radius))
            if stats:
                entry.update({
                    'groundY': round(stats['ground_y'], 1),
                    'medianY': round(stats['median_y'], 1),
                    'roofY': round(stats['roof_y'], 1),
                    'waterRatio': round(stats['water_ratio'], 2),
                    'samples': stats['samples'],
                })
        elif kind in ('LineString', 'MultiPoint', 'Point'):
            if kind == 'Point':
                stats = model.sample(points[0][0], points[0][1], radius=args.radius)
                if stats:
                    entry.update({
                        'groundY': round(stats['y'], 1),
                        'medianY': round(stats['y'], 1),
                        'roofY': round(stats['y'], 1),
                        'waterRatio': round(stats['water_ratio'], 2),
                        'samples': stats['samples'],
                    })
            else:
                stats = sample_line(model, points, spacing=4.0)
                if stats:
                    entry.update({
                        'groundY': round(stats['y_min'], 1),
                        'medianY': round(stats['y_median'], 1),
                        'roofY': round(stats['y_max'], 1),
                        'waterRatio': round(stats['water_ratio'], 2),
                        'samples': stats['samples'],
                    })
        poi_id = marker['id'][4:] if marker['id'].startswith('poi-') else None
        poi = published_by_id.get(poi_id) if poi_id else None
        if poi is None:
            for candidate_id, candidate in published_by_id.items():
                if candidate.get('geometry') == geometry:
                    poi, poi_id = candidate, candidate_id
                    break
        if poi is not None:
            entry['publishedPoiId'] = poi_id
            entry['currentDefaultY'] = (poi.get('spatial') or {}).get(
                'defaultY', entry['currentDefaultY']
            )
            entry['_poiRecord'] = {
                key: poi.get(key)
                for key in ('title', 'categoryId', 'description', 'iconFileName', 'geometry')
                if poi.get(key) is not None
            }
            entry['_poiSpatial'] = poi.get('spatial') or {}
        entry['_markerSpatial'] = marker.get('spatial') or {}
        rows.append(entry)

    # 高度校准建议
    for entry in rows:
        ground = entry.get('groundY')
        if ground is None:
            entry['suggestedDefaultY'] = None
            entry['note'] = '高度图无数据'
            continue
        entry['suggestedDefaultY'] = int(round(ground))
        current = entry.get('currentDefaultY')
        if current is None:
            entry['deltaFromCurrent'] = None
            entry['deltaFromGlobal64'] = entry['suggestedDefaultY'] - 64
        else:
            entry['deltaFromCurrent'] = round(entry['suggestedDefaultY'] - current, 1)
            entry['deltaFromGlobal64'] = None
        if entry['waterRatio'] and entry['waterRatio'] > 0.5:
            entry['note'] = '水域占比高，可能是水域/码头'
        elif entry.get('roofY') is not None and entry.get('groundY') is not None \
                and entry['roofY'] - entry['groundY'] >= 3:
            entry['note'] = f"立体高度 {round(entry['roofY'] - entry['groundY'], 1)} 格"

    json.dump(rows, open(os.path.join(args.out, 'poi-heights.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, indent=1)

    # 高度补丁：按资源分成 legacy 标记与已发布 POI
    legacy_ops = []
    poi_ops = []
    for entry in rows:
        y = entry.get('suggestedDefaultY')
        if y is None:
            continue
        current = entry.get('currentDefaultY')
        if current is not None and abs(current - y) < 0.5:
            continue
        geometry = entry.get('_poiRecord', {}).get('geometry') or entry.get('geometry')
        if entry['markerId'].startswith('poi-') and entry.get('publishedPoiId'):
            record = entry.get('_poiRecord') or {}
            spatial = dict(entry.get('_poiSpatial') or {})
            spatial['defaultY'] = y
            if not spatial.get('volume') and entry.get('roofY') is not None \
                    and geometry is not None:
                volume = build_volume_geometry(
                    geometry, int(round(entry['groundY'])), int(round(entry['roofY']))
                )
                if volume:
                    spatial['volume'] = volume
                    spatial['areaKind'] = 'building'
            body = {
                'title': record.get('title') or entry.get('label'),
                'categoryId': record.get('categoryId'),
                'description': record.get('description') or '',
                'geometry': record.get('geometry') or entry.get('geometry'),
                'spatial': spatial,
            }
            if record.get('iconFileName'):
                body['iconFileName'] = record['iconFileName']
            poi_ops.append({
                'method': 'PATCH',
                'path': f"/api/admin/map/poi-submissions/{entry['publishedPoiId']}",
                'body': body,
            })
        else:
            spatial = dict(entry.get('_markerSpatial') or {})
            spatial['defaultY'] = y
            if not spatial.get('volume') and entry.get('roofY') is not None \
                    and entry.get('_geometry') is not None \
                    and entry['roofY'] - (entry.get('groundY') or 0) >= 2:
                volume = build_volume_geometry(
                    entry['_geometry'], int(round(entry['groundY'])), int(round(entry['roofY']))
                )
                if volume:
                    spatial['volume'] = volume
                    spatial['areaKind'] = 'building'
            legacy_ops.append({
                'method': 'PATCH',
                'path': f"/api/admin/map/legacy-markers/{entry['markerId']}",
                'body': {'label': entry['label'], 'spatial': spatial},
            })
    os.makedirs(os.path.join(args.out, 'patches'), exist_ok=True)
    json.dump({'dryRun': True, 'operations': legacy_ops},
              open(os.path.join(args.out, 'patches', 'legacy-marker-defaultY.json'), 'w',
                   encoding='utf-8'), ensure_ascii=False, indent=1)
    json.dump({'dryRun': True, 'operations': poi_ops},
              open(os.path.join(args.out, 'patches', 'poi-submission-defaultY.json'), 'w',
                   encoding='utf-8'), ensure_ascii=False, indent=1)
    print(f'高度补丁：legacy {len(legacy_ops)} 条，POI {len(poi_ops)} 条')

    if args.skip_water:
        print('跳过水域提取（保留已有 water/ 与 report.md）')
        return

    # 水域
    bbox = args.water_bbox or (
        int(math.floor(xmin / 256) * 256),
        int(math.floor(zmin / 256) * 256),
        int(math.ceil(xmax / 256) * 256),
        int(math.ceil(zmax / 256) * 256),
    )
    print('水域范围', bbox, 'scale', args.water_scale)
    mask = build_water_mask(store, bbox, args.water_scale)
    print('水域像素', int(mask.sum()), '占比', round(float(mask.mean()), 4))
    rings = marching_squares(mask, (bbox[0], bbox[1]), args.water_scale)
    print('原始环', len(rings))
    simplified = [simplify_ring(ring, args.water_simplify) for ring in rings]
    polygons = assemble_polygons(simplified, args.water_min_area, args.water_min_area)
    print('多边形', len(polygons), '内含孔洞', sum(len(p) - 1 for p in polygons))

    water_dir = os.path.join(args.out, 'water')
    os.makedirs(water_dir, exist_ok=True)
    features = []
    total_area = 0.0
    poi_payload = []
    for index, polygon in enumerate(polygons):
        outer = polygon[0]
        area = abs(signed_area(outer))
        total_area += area
        # 应用端 Polygon 上限 2000 点/环，超限时放宽简化容差
        tolerance = args.water_simplify
        rings_out = polygon
        while any(len(ring) > 2000 for ring in rings_out) and tolerance < 64:
            tolerance *= 1.6
            rings_out = [simplify_ring(ring, tolerance) for ring in polygon]
        features.append({
            'type': 'Feature',
            'properties': {
                'id': f'water-{index + 1}',
                'areaBlocks': round(area, 1),
                'holes': len(rings_out) - 1,
            },
            'geometry': {
                'type': 'Polygon' if len(rings_out) == 1 else 'MultiPolygon',
                'coordinates': (
                    [[[round(x, 1), round(z, 1)] for x, z in rings_out[0]]]
                    if len(rings_out) == 1
                    else [[[round(x, 1), round(z, 1)] for x, z in ring] for ring in rings_out]
                ),
            },
        })
        poi_payload.append({
            'title': f'水域-{index + 1}',
            'categoryId': 'water',
            'description': f'由 uNmINeD Heightmap 水域色带提取，面积约 {round(area)} 格²。',
            'geometry': {
                'type': 'Polygon' if len(rings_out) == 1 else 'MultiPolygon',
                'coordinates': (
                    [[[round(x, 1), round(z, 1)] for x, z in rings_out[0]]]
                    if len(rings_out) == 1
                    else [[[round(x, 1), round(z, 1)] for x, z in ring] for ring in rings_out]
                ),
            },
            'spatial': {
                'areaKind': 'courtyard',
                'traversalBarrier': {
                    'kind': 'blocked_area',
                    'blockedModes': ['walk', 'taxi', 'bus', 'coach'],
                },
            },
        })
    geojson = {'type': 'FeatureCollection', 'features': features}
    json.dump(geojson, open(os.path.join(water_dir, 'water-areas.geojson'), 'w', encoding='utf-8'),
              ensure_ascii=False)
    json.dump({
        'generatedAt': None,
        'bbox': bbox,
        'scale': args.water_scale,
        'polygonCount': len(polygons),
        'totalAreaBlocks': round(total_area, 1),
        'holeCount': sum(len(p) - 1 for p in polygons),
        'source': 'uNmINeD Heightmap water style (blue channel = height value)',
    }, open(os.path.join(water_dir, 'water-summary.json'), 'w', encoding='utf-8'),
        ensure_ascii=False, indent=1)
    json.dump(poi_payload, open(os.path.join(water_dir, 'water-poi-payload.json'), 'w',
                                encoding='utf-8'), ensure_ascii=False, indent=1)

    # 预览：掩膜 + 叠加
    preview = Image.fromarray((mask * 255).astype(np.uint8), 'L').convert('RGB')
    preview.save(os.path.join(water_dir, 'water-mask.png'))
    pixels = np.zeros((mask.shape[0], mask.shape[1], 4), dtype=np.uint8)
    pixels[mask] = [0, 0, 255, 160]
    Image.fromarray(pixels, 'RGBA').save(os.path.join(water_dir, 'water-overlay.png'))

    write_report(args, rows, bbox, mask, polygons, total_area, water_dir)
    print('完成：', args.out)


if __name__ == '__main__':
    main()
