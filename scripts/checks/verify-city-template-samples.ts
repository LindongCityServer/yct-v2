/**
 * 城市模板样例回归：北京经典样式 NaL v2 工程 → 导入 → 元素模型 → 原样式 / DB21/T 语义。
 *
 * 样例长期留档在 `assets/samples/`（按 NaL v2 公开格式手工构造，不含官方素材文件）：
 * - `beijing-classic-guide-nal-v2.json`：导向标志（箭头 / 车头标系列线路标 / 站名 / 出口编号 /
 *   出口 / 电梯 / 卫生间 / 下一站 / 开往）；
 * - `beijing-classic-station-nal-v2.json`：站名站牌（竖向）。
 *
 * 覆盖四件事：
 * 1. 北京经典系列可被识别（不误报「混合系列」）；
 * 2. 元素映射数量与类型（线路标 / 方框字母 / 设施 / 文本）；
 * 3. 原样式 vs 语义（DB21/T 2573-2023）两种转换结果；
 * 4. 画布长度对横向压缩的影响（8 格不足、加长后恢复 100%）——「模板差异清单」里
 *    「参数可调即可」一栏的客观依据。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseMetroWayfindingImportFiles,
  resolveMetroWayfindingImportPreview,
} from '../../apps/web/lib/metro-wayfinding-import';
import {
  resolveMetroWayfindingLayoutSizing,
  type MetroWayfindingLayout,
} from '../../apps/web/lib/metro-wayfinding';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed += 1;
    console.log(`✅ ${name}`);
  } else {
    failed += 1;
    console.log(`❌ ${name}`, detail === undefined ? '' : JSON.stringify(detail));
  }
}

function importSample(path: string) {
  const text = readFileSync(path, 'utf8');
  return parseMetroWayfindingImportFiles([
    { name: path.split('/').at(-1)!, size: Buffer.byteLength(text), text },
  ]);
}

const guide = importSample('assets/samples/beijing-classic-guide-nal-v2.json');
const station = importSample('assets/samples/beijing-classic-station-nal-v2.json');

// ---------------------------------------------------------------------------
// 1. 来源识别与画布
// ---------------------------------------------------------------------------
check('导向标志：识别为 NaL 导向标志设计器', guide.source === 'nal-vitool', guide.source);
check(
  '导向标志：识别为「北京地铁经典系列（车头标）」而非混合系列',
  guide.styleLabel === '北京地铁经典系列（车头标）',
  guide.styleLabel,
);
check(
  '导向标志：画布 8 × 1 米、单行版式',
  guide.canvas.widthM === 8 && guide.canvas.heightM === 1 && guide.layout.mode === 'single',
  { canvas: guide.canvas, mode: guide.layout.mode },
);
check(
  '导向标志：仅保留「风格近似」提示，无未识别素材告警',
  guide.warnings.length === 1 && guide.warnings[0]!.code === 'nal-style-approximation',
  guide.warnings.map((warning) => warning.code),
);

// ---------------------------------------------------------------------------
// 2. 元素映射
// ---------------------------------------------------------------------------
const guideRow = guide.layout.rows[0]!;
const guideTypes = guideRow.map((element) => element.type);
check('导向标志：11 个元素按原顺序映射', guideRow.length === 11, guideTypes.join(','));
check(
  '导向标志：元素类型序列（箭头/线路标/站名/字母框/3 设施/下一站/线路标/点/开往）',
  JSON.stringify(guideTypes) ===
    JSON.stringify([
      'arrow',
      'combination',
      'text',
      'largeText',
      'facility',
      'facility',
      'facility',
      'text',
      'combination',
      'text',
      'text',
    ]),
  guideTypes,
);

const lineBadge2 = guideRow[1]!;
check(
  '经典线路标 clss@02 → 填充组合框（编号 2 + 号线 / Line 2）',
  lineBadge2.type === 'combination' &&
    lineBadge2.frameFillMode === 'color' &&
    lineBadge2.children.some((child) => child.type === 'largeText' && child.value === '2') &&
    lineBadge2.children.some(
      (child) =>
        child.type === 'text' &&
        child.rows.some((row) =>
          row.kind === 'main'
            ? row.segments.some((segment) => segment.value.includes('号线'))
            : row.value.includes('Line 2'),
        ),
    ),
  lineBadge2,
);

const framedLetter = guideRow[3]!;
check(
  '出口编号 oth@cls01 → 方框大文字 A',
  framedLetter.type === 'largeText' &&
    framedLetter.value === 'A' &&
    framedLetter.frameShape === 'rectangle',
  framedLetter,
);

const facilityIds = guideRow
  .filter((element) => element.type === 'facility')
  .map((element) => element.iconId);
check(
  '设施：出口 / 无障碍电梯 / 卫生间',
  JSON.stringify(facilityIds) === JSON.stringify(['exit', 'elevator', 'restroom']),
  facilityIds,
);

const nextStation = guideRow[7]!;
check(
  '「下一站」way@23 → 文本元素（含 Next Station）',
  nextStation.type === 'text' &&
    nextStation.rows.some((row) =>
      row.kind === 'main'
        ? row.segments.some((segment) => segment.value.includes('下一站'))
        : row.value.includes('Next Station'),
    ),
  nextStation,
);

const lineBadge13 = guideRow[8]!;
check(
  '第二个经典线路标 clss@13 → 组合框（编号 13）',
  lineBadge13.type === 'combination' &&
    lineBadge13.children.some((child) => child.type === 'largeText' && child.value === '13'),
  lineBadge13,
);

const destination = guideRow[10]!;
check(
  '「开往 积水潭 / To JISHUITAN」→ 右对齐双语文本',
  destination.type === 'text' && destination.align === 'right',
  destination.type === 'text' ? destination.align : destination.type,
);

// ---------------------------------------------------------------------------
// 3. 原样式 / 语义（DB21/T）双模式
// ---------------------------------------------------------------------------
const semantic = resolveMetroWayfindingImportPreview(guide, 'semantic');
check(
  '语义模式：目标风格标注为 DB21/T 2573-2023',
  semantic.styleLabel === 'DB21/T 2573-2023 语义适配',
  semantic.styleLabel,
);
check(
  '语义模式：元素数量保持 11 个（只替换样式，不丢内容）',
  semantic.layout.rows[0]!.length === 11,
  semantic.layout.rows[0]!.length,
);
check(
  '语义模式：底色切到 DB21/T 深灰、前景白色',
  semantic.layout.backgroundColor === '#262626' && semantic.layout.foregroundColor === '#FFFFFF',
  { background: semantic.layout.backgroundColor, foreground: semantic.layout.foregroundColor },
);
check(
  '原样式模式：保留 NaL A 主题深蓝底 #092F52',
  guide.layout.backgroundColor === '#092F52',
  guide.layout.backgroundColor,
);

// ---------------------------------------------------------------------------
// 4. 画布长度与横向压缩（差异清单「参数可调」依据）
// ---------------------------------------------------------------------------
function rowSizing(layout: MetroWayfindingLayout, widthM: number) {
  return resolveMetroWayfindingLayoutSizing(layout.rows[0]!, widthM * 128);
}
const sizingAt8 = rowSizing(guide.layout, 8);
const sizingAt12 = rowSizing(guide.layout, 12);
check(
  '8 米画布：11 元素密度过高，横向压缩小于 1',
  sizingAt8.layoutScale < 1 || sizingAt8.textScaleX < 1,
  { layoutScale: sizingAt8.layoutScale, textScaleX: sizingAt8.textScaleX },
);
check(
  '加长到 12 米后恢复 100%（无需改字段，只调画布长度）',
  Math.abs(sizingAt12.layoutScale - 1) < 1e-6 && Math.abs(sizingAt12.textScaleX - 1) < 1e-6,
  { layoutScale: sizingAt12.layoutScale, textScaleX: sizingAt12.textScaleX },
);

// ---------------------------------------------------------------------------
// 5. 站名站牌样例（竖向）
// ---------------------------------------------------------------------------
check(
  '站名站牌：识别为北京站名站牌、竖向版式',
  station.source === 'nal-stasign' &&
    station.styleLabel === '站名站牌 · beijing' &&
    station.layout.mode === 'vertical',
  { source: station.source, styleLabel: station.styleLabel, mode: station.layout.mode },
);
const stationRow = station.layout.rows[0]!;
check(
  '站名站牌：4 个模块（站名 / 英文 / 线路标 / 下一站）',
  stationRow.length === 4 &&
    stationRow[0]!.type === 'largeText' &&
    stationRow[2]!.type === 'combination',
  stationRow.map((element) => element.type),
);
check(
  '站名站牌：线路标 02 → 2 号线组合框',
  stationRow[2]!.type === 'combination' &&
    stationRow[2]!.children.some((child) => child.type === 'largeText' && child.value === '2'),
  stationRow[2],
);

assert.equal(typeof guide.projectName, 'string');
console.log(`\n共 ${passed + failed} 项断言：通过 ${passed}，失败 ${failed}`);
if (failed > 0) process.exitCode = 1;
