# 高度图校准与水域提取

更新时间：2026-12-13

> 相关：[生产端运行时数据同步](PRODUCTION_RUNTIME_DATA_SYNC.md)、[管理员远程批量接口](ADMIN_REMOTE_API.md)、
> [地图 POI 翻译与多形状区域](MAP_POI_TRANSLATIONS_AND_SHAPES.md)

## 1. 用途

用 uNmINeD 导出的 **Heightmap** 瓦片，给生产端地图数据补三类信息：

1. **高度**：POI / 旧标记点缺少 `spatial.defaultY` 时补真实地面高度；区域 POI 还能得到
   地面、中位、屋顶三档高度，并生成 `spatial.volume` 立体体块；
2. **水域**：把水域色带提取成多边形，用于地图展示与路线规划的不可通行区域；
3. **补全候选**：识别高度图上明显高出地面、边界清晰的平顶体块，输出可选的新 POI 候选。

脚本只读高度图与生产端拉取快照，不写生产端。

## 2. 色标与高度换算

uNmINeD Heightmap 有两个色带（导出设置里的 Heightmap 页可见）：

| 色带        | 含义                       | 像素 → 数值          |
| ----------- | -------------------------- | -------------------- |
| Base style  | 世界最低（黑）→ 最高（白） | 陆地 `v = (R+G+B)/3` |
| Water style | Heightmap，黑 → `#0000FF`  | 水域 `v = B`         |

`v` 是 0..255 的归一化高度：

```
Y = minY + v / 255 × (maxY - minY)
```

默认 `minY = -64`、`maxY = 320`（1.18+ 世界高度，可用 `--y-min/--y-max` 覆盖）。

**验证**：水域像素全部 `B = 84` → `Y ≈ 62.5`，与 Minecraft 海平面 62 一致；
城区陆地中位数 `v ≈ 88` → `Y ≈ 68`。

**导出设置**：请关闭高度图导出里的「边缘高光/边缘阴影」（Base style 边框效果）。
带描边的版本在高度突变处会出现 1–2 px 的亮/暗描边，会污染平坦度判断和边缘高差；
重新导出的无描边 PNG 版本更可靠，脚本按 `tile.*.png` / `tile.*.jpeg` 自动识别，
并把 `alpha < 128` 视为未探索区域。

## 3. 脚本

### 3.1 `scripts/heightmap/calibrate.py`

```bash
python scripts/heightmap/calibrate.py \
  --tiles .tmp/heightmap-z0-v2 \
  --data artifacts/production-pull-<时间戳> \
  --out artifacts/heightmap-calibration-<日期>
```

产物：

| 文件                                         | 内容                                                             |
| -------------------------------------------- | ---------------------------------------------------------------- |
| `poi-heights.json`                           | 每个标记的 `groundY`/`medianY`/`roofY`、建议 `defaultY` 与原值差 |
| `patches/legacy-marker-defaultY.json`        | 旧标记点高度/体块补丁（远程批量格式，`dryRun: true`）            |
| `patches/poi-submission-defaultY.json`       | 已发布 POI 高度/体块补丁（含必填字段）                           |
| `water/water-areas.geojson`                  | 水域多边形，坐标顺序 `[x, z]`                                    |
| `water/water-poi-payload.json`               | 可直接提交的 `categoryId=water` POI 载荷                         |
| `water/water-mask.png` / `water-overlay.png` | 掩膜与叠加预览                                                   |
| `report.md`                                  | 汇总报告                                                         |

补丁会合并原有 `spatial`，只覆盖 `defaultY`，并在原本没有 `volume` 时按几何类型
补 `ExtrudedRectangle` / `MultiExtrudedRectangle` / `ExtrudedPolygon` / `MultiExtrudedPolygon`。

### 3.2 `scripts/heightmap/detect_structures.py`

```bash
python scripts/heightmap/detect_structures.py \
  --tiles .tmp/heightmap-z0-v2 \
  --data artifacts/production-pull-<时间戳> \
  --out artifacts/heightmap-structures-<日期> \
  --bbox=-5000,-11000,8500,5500 --window 768
```

算法：

1. 8×8 方块取中值（排除水域与未探索像素），抑制单个装饰像素；
2. 粗化到 32 方块一格，在 128 方块窗口取 **20 分位** 作为地面高度；
3. `above = v - ground`，同时满足「3×3 极差 ≤ 4 v」与「above ≥ 3 v」的像素作为屋顶候选；
4. 连通域 + 面积 / 填充率 / 长宽比 / 边界高差（≥3 v）过滤；
5. 轮廓用 marching squares 矢量化，Douglas-Peucker 简化（`--simplify`，默认 2.5 格），
   单轮廓最多 `--max-vertices`（默认 200）个顶点；
6. 排除与现有 POI 重叠、以及压在水面上的候选。

输出 `structure-candidates.json`（含 `tier` A/B/C、`confidence`、`groundY`/`roofY`/`height`）、
`structure-poi-payload.json`（A 级，含 `spatial.volume`）、`structure-preview.png`。

**必须人工复核**：平台、挡土墙、连片台地、桥面仍可能被识别成屋顶；`title` 是占位名。

## 4. 瓦片准备

```bash
# 只取 zoom.0（1 方块 = 1 像素）
tar -xf "高度图.7z" -C .tmp/heightmap-z0-v2 tiles/zoom.0
```

目录结构：`tiles/zoom.0/<floor(x/10)>/<floor(z/10)>/tile.<x>.<z>.png`，
`tile.<x>.<z>` 覆盖方块 `x*256 .. x*256+255`、`z*256 .. z*256+255`（北在上，行号随 z 增大）。
未探索区域在 PNG 里是透明像素。

## 5. 落地流程

1. 高度补丁先 `dryRun: true` 校验路径与 body，再按 `deltaFromGlobal64` 抽查偏差最大的点；
2. 水域：先在后台补 `water` 分类，再导入 `water-poi-payload.json`（建议先导主要水体）；
3. 补全候选：在 `city-preview.png` / `candidate-samples.png` 上人工筛，按 `confidence` 从高到低改名导入。

## 6. 已知边界

- 高度图是「最高方块」，建筑区域得到屋顶而非地面，脚本用低分位近似地面；
- 连片高台或大型建筑群的地面估计会偏高，`groundY` 需要抽检；
- 世界高度换算依赖 `-64..320`，世界改过高度范围时需同步调整 `--y-min/--y-max`；
- 水域分辨率默认 4 方块/像素（`--water-scale`），窄河道可能被合并或截断。
