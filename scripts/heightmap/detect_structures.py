#!/usr/bin/env python3
"""从 uNmINeD 高度图里找出「明显但生产数据里没有」的建筑体块，生成候选 POI。

判定思路（全部基于 0..255 的归一化高度 v）：
  1. 8×8 方块取块内中值，抑制高光/阴影描边和单个装饰像素；
  2. 在块网格上取 64×64 方块中值作为「地面」，城市街道通常占多数；
  3. `above = 块中值 - 地面`，明显高出地面（默认 ≥3）的块视为屋顶候选；
  4. 像素级再要求：3×3 极差小（平顶）、与地面高差在 3~40 格之间；
  5. 连通域过滤面积、填充率、形状，再排除与现有 POI 重叠的部分；
  6. 输出候选清单、可直接提交的 POI 载荷，以及叠在高度图上的预览图。

用法：
  python scripts/heightmap/detect_structures.py \
      --tiles .tmp/heightmap-z0 \
      --data artifacts/production-pull-20261213-1820 \
      --out artifacts/heightmap-structures-20261213 \
      --bbox=-3500,-4000,4500,5000
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
from PIL import Image, ImageDraw, ImageFilter

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')

TILE = 256
Y_MIN = -64.0
Y_MAX = 320.0
WHITE = 250
FACTOR = 8


class TileStore:
    def __init__(self, root: str):
        import re
        pattern = re.compile(r'^tile\.(-?\d+)\.(-?\d+)\.(?:jpeg|png)$')
        self.index = {}
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in filenames:
                match = pattern.match(name)
                if match:
                    self.index[(int(match.group(1)), int(match.group(2)))] = os.path.join(dirpath, name)
        self.cache = {}
        self.raw = {}

    def tile(self, tx, tz):
        key = (tx, tz)
        if key in self.cache:
            return self.cache[key]
        path = self.index.get(key)
        array = None
        if path:
            array = np.asarray(Image.open(path).convert('RGBA')).astype(np.int16)
        self.cache[key] = array
        return array

    def rgb_window(self, x0: int, z0: int, width: int, height: int):
        canvas = np.zeros((height, width, 4), dtype=np.uint8)
        for tz in range(math.floor(z0 / TILE), math.floor((z0 + height - 1) / TILE) + 1):
            for tx in range(math.floor(x0 / TILE), math.floor((x0 + width - 1) / TILE) + 1):
                array = self.tile(tx, tz)
                if array is None:
                    continue
                bx, bz = tx * TILE, tz * TILE
                wx0, wz0 = max(bx, x0), max(bz, z0)
                wx1, wz1 = min(bx + TILE, x0 + width), min(bz + TILE, z0 + height)
                if wx0 >= wx1 or wz0 >= wz1:
                    continue
                canvas[wz0 - z0:wz1 - z0, wx0 - x0:wx1 - x0] = array[
                    wz0 - bz:wz1 - bz, wx0 - bx:wx1 - bx
                ].astype(np.uint8)
        return canvas


def read_window(store: TileStore, x0: int, z0: int, width: int, height: int):
    rgba = store.rgb_window(x0, z0, width, height)
    rgb = rgba[:, :, :3]
    alpha = rgba[:, :, 3]
    r = rgb[:, :, 0].astype(np.int16)
    g = rgb[:, :, 1].astype(np.int16)
    b = rgb[:, :, 2].astype(np.int16)
    water = (b - r >= 25) & (b - g >= 25) & (r <= 40) & (b >= 10)
    white = (r > WHITE) & (g > WHITE) & (b > WHITE)
    valid = (alpha >= 128) & (~white) & ~((r == 0) & (g == 0) & (b == 0))
    v = np.where(water, b, (r + g + b) // 3).astype(np.uint8)
    return rgb, v, valid, water


def block_median(v: np.ndarray, valid: np.ndarray):
    hh, ww = v.shape[0] // FACTOR, v.shape[1] // FACTOR
    blk = v[:hh * FACTOR, :ww * FACTOR].reshape(hh, FACTOR, ww, FACTOR).astype(np.uint16)
    blkv = valid[:hh * FACTOR, :ww * FACTOR].reshape(hh, FACTOR, ww, FACTOR)
    blk = np.where(blkv, blk, 255)
    med = np.full((hh, ww), 255, np.uint8)
    for j in range(hh):
        for i in range(ww):
            vals = blk[j, :, i, :].ravel()
            vals = vals[vals < 255]
            if vals.size:
                med[j, i] = int(np.median(vals))
    return med


def ground_grid(med: np.ndarray, window: int = 16, percentile: float = 20.0):
    """在块网格上取大窗口低分位作为地面，避开屋顶、平台和挡土墙。"""
    hh, ww = med.shape
    pad = window // 2
    padded = np.pad(med, pad, mode='edge')
    win = sliding_window_view(padded, (window, window))[:hh, :ww].reshape(hh, ww, -1)
    values = np.where(win >= 255, np.nan, win)
    ground = np.nanpercentile(values, percentile, axis=2)
    ground = np.where(np.isnan(ground), 255, ground)
    return ground.astype(np.int16)


def label_components(mask: np.ndarray):
    height, width = mask.shape
    parent: list[int] = []

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    runs_by_row = []
    previous = []
    for y in range(height):
        row = mask[y]
        if not row.any():
            runs_by_row.append([])
            previous = []
            continue
        flags = row.astype(np.int8)
        diff = np.diff(flags)
        starts = list(np.where(diff == 1)[0] + 1)
        ends = list(np.where(diff == -1)[0] + 1)
        if row[0]:
            starts.insert(0, 0)
        if row[-1]:
            ends.append(width)
        current = []
        for start, end in zip(starts, ends):
            index = len(parent)
            parent.append(index)
            current.append((int(start), int(end), index))
        i = j = 0
        while i < len(previous) and j < len(current):
            ps, pe, pid = previous[i]
            cs, ce, cid = current[j]
            if ps < ce and cs < pe:
                union(pid, cid)
            if pe <= ce:
                i += 1
            else:
                j += 1
        runs_by_row.append(current)
        previous = current

    components: dict[int, dict] = {}
    for y, runs in enumerate(runs_by_row):
        for start, end, index in runs:
            root = find(index)
            comp = components.get(root)
            if comp is None:
                comp = {'area': 0, 'minx': start, 'maxx': end, 'miny': y, 'maxy': y, 'runs': []}
                components[root] = comp
            comp['runs'].append((y, start, end))
            comp['area'] += end - start
            comp['minx'] = min(comp['minx'], start)
            comp['maxx'] = max(comp['maxx'], end)
            comp['miny'] = min(comp['miny'], y)
            comp['maxy'] = max(comp['maxy'], y)
    return list(components.values())


def component_mask(component, width, height):
    mask = np.zeros((height, width), dtype=bool)
    for y, start, end in component['runs']:
        mask[y, start:end] = True
    return mask


def marching_squares(mask: np.ndarray, ox: float, oz: float):
    height, width = mask.shape
    padded = np.zeros((height + 2, width + 2), dtype=np.uint8)
    padded[1:-1, 1:-1] = mask.astype(np.uint8)
    a, b = padded[:-1, :-1], padded[:-1, 1:]
    c, d = padded[1:, 1:], padded[1:, :-1]
    case = a * 8 + b * 4 + c * 2 + d * 1
    segments = []

    def add(x1, z1, x2, z2):
        segments.append((x1, z1, x2, z2))

    for j, i in np.argwhere((case > 0) & (case < 15)):
        value = int(case[j, i])
        top = (2 * i + 1, 2 * j)
        bottom = (2 * i + 1, 2 * j + 2)
        left = (2 * i, 2 * j + 1)
        right = (2 * i + 2, 2 * j + 1)
        if value == 1:
            add(*bottom, *left)
        elif value == 2:
            add(*right, *bottom)
        elif value == 3:
            add(*right, *left)
        elif value == 4:
            add(*top, *right)
        elif value == 5:
            add(*top, *right)
            add(*bottom, *left)
        elif value == 6:
            add(*top, *bottom)
        elif value == 7:
            add(*top, *left)
        elif value == 8:
            add(*left, *top)
        elif value == 9:
            add(*bottom, *top)
        elif value == 10:
            add(*left, *top)
            add(*right, *bottom)
        elif value == 11:
            add(*right, *top)
        elif value == 12:
            add(*left, *right)
        elif value == 13:
            add(*bottom, *right)
        elif value == 14:
            add(*left, *bottom)
    if not segments:
        return []
    starts = {}
    for index, (x1, z1, _x2, _z2) in enumerate(segments):
        starts.setdefault((x1, z1), index)
    used = [False] * len(segments)
    rings = []
    for index in range(len(segments)):
        if used[index]:
            continue
        ring = []
        current = index
        while not used[current]:
            used[current] = True
            x1, z1, x2, z2 = segments[current]
            ring.append((ox + x1 / 2.0, oz + z1 / 2.0))
            nxt = starts.get((x2, z2))
            if nxt is None:
                break
            current = nxt
        if len(ring) >= 4:
            rings.append(ring + [ring[0]])
    return rings


def simplify(points, tolerance):
    if len(points) <= 4:
        return points
    pts = points[:-1] if points[0] == points[-1] else points[:]
    if len(pts) <= 3:
        return pts + [pts[0]]

    def rdp(points, tolerance):
        if len(points) < 3:
            return points
        x1, z1 = points[0]
        x2, z2 = points[-1]
        denom = math.hypot(x2 - x1, z2 - z1)
        best, index = 0.0, 0
        for i in range(1, len(points) - 1):
            x, z = points[i]
            distance = (math.hypot(x - x1, z - z1) if denom == 0
                        else abs((x2 - x1) * (z1 - z) - (x1 - x) * (z2 - z1)) / denom)
            if distance > best:
                best, index = distance, i
        if best > tolerance:
            return rdp(points[:index + 1], tolerance)[:-1] + rdp(points[index:], tolerance)
        return [points[0], points[-1]]

    anchor = max(range(1, len(pts)), key=lambda i: math.hypot(pts[i][0] - pts[0][0], pts[i][1] - pts[0][1]))
    return rdp(pts[:anchor + 1], tolerance)[:-1] + rdp(pts[anchor:] + [pts[0]], tolerance)


def signed_area(ring):
    area = 0.0
    for index in range(len(ring) - 1):
        x1, z1 = ring[index]
        x2, z2 = ring[index + 1]
        area += x1 * z2 - x2 * z1
    return area / 2.0


def to_y(v):
    return Y_MIN + v * (Y_MAX - Y_MIN) / 255.0


def marker_index(markers):
    points = []
    polygons = []
    for marker in markers:
        geometry = marker.get('geometry') or {}
        vertices = []

        def walk(coordinates):
            if not isinstance(coordinates, list):
                return
            if coordinates and isinstance(coordinates[0], (int, float)):
                vertices.append((float(coordinates[0]), float(coordinates[1])))
                return
            for item in coordinates:
                walk(item)

        if geometry.get('type') == 'GeometryCollection':
            for sub in geometry.get('geometries') or []:
                walk(sub.get('coordinates'))
        else:
            walk(geometry.get('coordinates'))
        points.extend(vertices)
        if geometry.get('type') in ('Polygon', 'MultiPolygon', 'Rectangle', 'MultiRectangle'):
            polygons.append(vertices)
    return points, polygons


def point_in_ring(x, z, ring):
    inside = False
    for index in range(len(ring) - 1):
        x1, z1 = ring[index]
        x2, z2 = ring[index + 1]
        if (z1 > z) != (z2 > z):
            if x < x1 + (z - z1) * (x2 - x1) / (z2 - z1):
                inside = not inside
    return inside


def detect_window(store, wx, wz, win_w, win_h, args, marker_points, marker_polygons):
    rgb, v, valid, water = read_window(store, wx, wz, win_w, win_h)
    med = block_median(v, valid & (~water))
    # 先粗化到 32 方块一格，再在 128 方块窗口上取低分位，兼顾速度与稳定性
    coarse = med[::4, ::4]
    coarse_ground = ground_grid(coarse, window=max(2, args.ground_window // 4),
                                percentile=args.ground_percentile)
    ground = np.repeat(np.repeat(coarse_ground, 4, axis=0), 4, axis=1)
    ground = ground[:med.shape[0], :med.shape[1]]

    up_ground = np.repeat(np.repeat(ground.astype(np.uint8), FACTOR, axis=0), FACTOR, axis=1)
    base = np.zeros_like(v)
    gh = min(up_ground.shape[0], v.shape[0])
    gw = min(up_ground.shape[1], v.shape[1])
    base[:gh, :gw] = up_ground[:gh, :gw]
    above = v.astype(np.int16) - base.astype(np.int16)

    low = np.asarray(Image.fromarray(v, 'L').filter(ImageFilter.MinFilter(3))).astype(np.int16)
    high = np.asarray(Image.fromarray(v, 'L').filter(ImageFilter.MaxFilter(3))).astype(np.int16)
    flat = (high - low) <= args.flat_range

    roof = valid & (~water) & flat & (above >= args.min_above)
    margin = args.halo
    roof[:margin, :] = False
    roof[-margin:, :] = False
    roof[:, :margin] = False
    roof[:, -margin:] = False

    results = []
    for component in label_components(roof):
        area = component['area']
        if area < args.min_area:
            continue
        bw = max(1, component['maxx'] - component['minx'])
        bh = max(1, component['maxy'] - component['miny'])
        fill = area / (bw * bh)
        if fill < args.min_fill:
            continue
        if max(bw, bh) / min(bw, bh) > args.max_aspect:
            continue
        mask = component_mask(component, win_w, win_h)
        if float(valid[mask].mean()) < 0.95:
            continue
        values = v[mask]
        if values.size == 0 or float(values.std()) > 2.5:
            continue
        inside_v = float(np.median(values))
        cx0 = max(0, component['minx'] - 8)
        cz0 = max(0, component['miny'] - 8)
        cx1 = min(win_w, component['maxx'] + 8)
        cz1 = min(win_h, component['maxy'] + 8)
        crop = mask[cz0:cz1, cx0:cx1]
        dilated = np.asarray(
            Image.fromarray(crop.astype(np.uint8)).filter(ImageFilter.MaxFilter(11))
        ).astype(bool)
        inner = np.asarray(
            Image.fromarray(crop.astype(np.uint8)).filter(ImageFilter.MaxFilter(5))
        ).astype(bool)
        ring = dilated & (~inner) & valid[cz0:cz1, cx0:cx1]
        if ring.sum() < 12:
            continue
        outside_v = float(np.median(v[cz0:cz1, cx0:cx1][ring]))
        step = inside_v - outside_v
        if step < args.min_step:
            continue
        height_blocks = to_y(inside_v) - to_y(outside_v)
        if height_blocks < args.min_height or height_blocks > args.max_height:
            continue
        bx0 = wx + component['minx']
        bx1 = wx + component['maxx']
        bz0 = wz + component['miny']
        bz1 = wz + component['maxy']
        occupied = any(bx0 - 3 <= px <= bx1 + 3 and bz0 - 3 <= pz <= bz1 + 3 for px, pz in marker_points)
        if not occupied:
            cx = (bx0 + bx1) / 2.0
            cz = (bz0 + bz1) / 2.0
            occupied = any(ring_ and point_in_ring(cx, cz, ring_) for ring_ in marker_polygons if ring_)
        if occupied:
            continue
        # 掩膜本身就是 1 方块/像素，直接矢量化；不要再放大，否则轮廓会 ×8 偏移
        rings = marching_squares(mask, wx, wz)
        if not rings:
            continue
        outer = max(rings, key=lambda r: abs(signed_area(r)))
        outer = simplify(outer, args.simplify)
        tolerance = args.simplify
        while len(outer) > args.max_vertices and tolerance < 64:
            tolerance *= 1.5
            outer = simplify(outer, tolerance)
        if abs(signed_area(outer)) < args.min_area * 0.6:
            continue
        results.append({
            'bbox': [bx0, bz0, bx1, bz1],
            'area': area,
            'fill': round(fill, 2),
            'groundY': round(to_y(outside_v), 1),
            'roofY': round(to_y(inside_v), 1),
            'height': round(height_blocks, 1),
            'footprint': [[round(x, 1), round(z, 1)] for x, z in outer],
        })
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--tiles', default='.tmp/heightmap-z0')
    parser.add_argument('--data', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--bbox', required=True, help='x0,z0,x1,z1')
    parser.add_argument('--window', type=int, default=512)
    parser.add_argument('--halo', type=int, default=24)
    parser.add_argument('--min-area', type=int, default=64)
    parser.add_argument('--min-above', type=int, default=3, help='高于地面的最小 v 差')
    parser.add_argument('--flat-range', type=int, default=4, help='3×3 邻域允许的高度极差（v）')
    parser.add_argument('--min-step', type=float, default=3.0, help='边界处最小高度差（v）')
    parser.add_argument('--ground-window', type=int, default=16, help='地面估计窗口（块，8 格/块）')
    parser.add_argument('--ground-percentile', type=float, default=20.0)
    parser.add_argument('--max-aspect', type=float, default=8.0)
    parser.add_argument('--min-height', type=float, default=3.0, help='最小层高（格）')
    parser.add_argument('--max-height', type=float, default=45.0)
    parser.add_argument('--min-fill', type=float, default=0.5)
    parser.add_argument('--min-flat', type=float, default=0.75)
    parser.add_argument('--simplify', type=float, default=2.5, help='轮廓简化容差（方块）')
    parser.add_argument('--max-vertices', type=int, default=200, help='单个轮廓最大顶点数')
    args = parser.parse_args()

    x0, z0, x1, z1 = (int(value) for value in args.bbox.split(','))
    os.makedirs(args.out, exist_ok=True)
    store = TileStore(args.tiles)
    print(f'瓦片 {len(store.index)} 个，区域 x {x0}~{x1} z {z0}~{z1}')

    markers = json.load(open(os.path.join(args.data, 'data', 'poi', 'markers.json'),
                             encoding='utf-8'))['markers']
    marker_points, marker_polygons = marker_index(markers)

    candidates = []
    seen = set()
    step = args.window
    windows = 0
    for wz in range(z0, z1, step):
        for wx in range(x0, x1, step):
            win_w = min(step + 2 * args.halo, x1 - wx + args.halo)
            win_h = min(step + 2 * args.halo, z1 - wz + args.halo)
            if win_w < 64 or win_h < 64:
                continue
            read_x = wx - args.halo
            read_z = wz - args.halo
            for item in detect_window(store, read_x, read_z, win_w, win_h, args,
                                      marker_points, marker_polygons):
                key = (round(item['bbox'][0] / 8), round(item['bbox'][1] / 8), round(item['area'] / 32))
                if key in seen:
                    continue
                seen.add(key)
                cx = (item['bbox'][0] + item['bbox'][2]) / 2.0
                cz = (item['bbox'][1] + item['bbox'][3]) / 2.0
                item['center'] = [round(cx, 1), round(cz, 1)]
                score = 0.0
                score += min(1.0, item['area'] / 600.0) * 0.45
                score += min(1.0, item['height'] / 12.0) * 0.25
                score += (item['fill'] - 0.4) * 0.3
                item['confidence'] = round(max(0.0, min(1.0, score)), 2)
                if item['area'] >= 900 and item['height'] >= 6:
                    item['suggestedCategory'] = 'commerce'
                elif item['area'] >= 300:
                    item['suggestedCategory'] = 'facility'
                else:
                    item['suggestedCategory'] = 'residence'
                candidates.append(item)
            windows += 1
    print(f'窗口 {windows}，候选 {len(candidates)}')
    candidates.sort(key=lambda item: -item['confidence'])

    json.dump(candidates, open(os.path.join(args.out, 'structure-candidates.json'), 'w',
                               encoding='utf-8'), ensure_ascii=False, indent=1)
    payload = []
    for index, item in enumerate(candidates):
        if item['confidence'] < 0.35:
            continue
        payload.append({
            'title': f"待命名建筑 {index + 1}",
            'categoryId': item['suggestedCategory'],
            'description': (f"高度图识别：面积 {item['area']} 格²，高 {item['height']} 格，"
                            f"地面 Y {item['groundY']}，屋顶 Y {item['roofY']}，置信度 {item['confidence']}。"),
            'geometry': {'type': 'Polygon', 'coordinates': [item['footprint']]},
            'spatial': {
                'areaKind': 'building',
                'defaultY': int(round(item['groundY'])),
                'volume': {
                    'type': 'ExtrudedPolygon',
                    'coordinates': [item['footprint']],
                    'minY': int(round(item['groundY'])),
                    'maxY': int(round(item['roofY'])),
                },
            },
        })
    json.dump(payload, open(os.path.join(args.out, 'structure-poi-payload.json'), 'w',
                            encoding='utf-8'), ensure_ascii=False, indent=1)

    # 预览：高度图 + 候选轮廓 + 现有 POI
    scale = 2
    width = (x1 - x0) // scale
    height = (z1 - z0) // scale
    rgb = store.rgb_window(x0, z0, (x1 - x0), (z1 - z0))
    image = Image.fromarray(rgb[:, :, :3], 'RGB').resize((width, height), Image.BILINEAR).convert('RGBA')
    draw = ImageDraw.Draw(image, 'RGBA')
    for item in candidates:
        points = [((x - x0) / scale, (z - z0) / scale) for x, z in item['footprint']]
        if len(points) >= 3:
            draw.polygon(points, fill=(255, 80, 0, 60), outline=(255, 120, 0, 220))
    for px, pz in marker_points[::5]:
        if x0 <= px < x1 and z0 <= pz < z1:
            draw.point(((px - x0) / scale, (pz - z0) / scale), fill=(0, 200, 255, 200))
    image.save(os.path.join(args.out, 'structure-preview.png'))
    print(f'输出 {len(candidates)} 个候选，{len(payload)} 个载荷；预览 structure-preview.png')
    if candidates:
        heights = sorted(item['height'] for item in candidates)
        areas = sorted(item['area'] for item in candidates)
        print(f'面积 p50={areas[len(areas) // 2]} 最大={areas[-1]}；'
              f'高度 p50={heights[len(heights) // 2]} 最大={heights[-1]}')


if __name__ == '__main__':
    main()
