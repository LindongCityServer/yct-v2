import {
  METRO_WAYFINDING_COMBINATION_GAP,
  METRO_WAYFINDING_COMBINATION_STRIPE_TOP,
  METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH,
  METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING,
  METRO_WAYFINDING_DIVIDER_WIDTH,
  METRO_WAYFINDING_FOREGROUND,
  METRO_WAYFINDING_FRAME_STROKE_WIDTH,
  METRO_WAYFINDING_GAP,
  METRO_WAYFINDING_HEIGHT,
  METRO_WAYFINDING_ICON_FRAME_RADIUS,
  METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS,
  METRO_WAYFINDING_LARGE_TEXT_FRAME_CONTENT_INSET,
  METRO_WAYFINDING_LARGE_TEXT_FRAME_MIN_SCALE_X,
  METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE,
  METRO_WAYFINDING_LARGE_TEXT_SUFFIX_FONT_SIZE,
  METRO_WAYFINDING_LARGE_TEXT_UNFRAMED_FONT_SIZE,
  METRO_WAYFINDING_PADDING,
  METRO_WAYFINDING_TEXT_HEIGHT,
  applyMetroWayfindingBrandTint,
  estimateMetroWayfindingLargeTextWidth,
  estimateMetroWayfindingTextWidth,
  hasMetroWayfindingTextRowContent,
  measureMetroWayfindingMainSegments,
  measureMetroWayfindingMnLineAdvance,
  measureMetroWayfindingMnRowWidth,
  measureMetroWayfindingMnWordAdvance,
  measureMetroWayfindingSecondaryText,
  metroWayfindingIconOptions,
  normalizeColor,
  parseMetroWayfindingLayout,
  resolveMetroArrowIconAssetName,
  resolveMetroFacilityIconAssetName,
  resolveMetroFacilityMirrorTransform,
  resolveMetroWayfindingBrandAspectRatio,
  resolveMetroWayfindingBrandDisplayHeight,
  resolveMetroWayfindingCombinationSizing,
  resolveMetroWayfindingElementWidth,
  resolveMetroWayfindingFacilityDefaultDirection,
  resolveMetroWayfindingIconScaleFactor,
  resolveMetroWayfindingLargeTextContentWidth,
  resolveMetroWayfindingLargeTextFrameDynamicWidth,
  resolveMetroWayfindingLayoutPadding,
  resolveMetroWayfindingLayoutSizing,
  resolveMetroWayfindingMnColumnPitch,
  resolveMetroWayfindingMnColumnScaleY,
  resolveMetroWayfindingTextMetrics,
  resolveMetroWayfindingTextRowFontSize,
  resolveMetroWayfindingTextRowHeight,
  resolveMetroWayfindingVerticalLayoutSizing,
  sortMetroWayfindingTextRowsForLayout,
  splitMetroLargeTextRuns,
  splitMetroWayfindingMnWords,
  type MetroArrowIconAssetName,
  type MetroFacilityIconAssetName,
  type MetroWayfindingCombinationElement,
  type MetroWayfindingElement,
  type MetroWayfindingFrameFillMode,
  type MetroWayfindingFrameShape,
  type MetroWayfindingLargeTextElement,
  type MetroWayfindingLargeTextFrameShape,
  type MetroWayfindingMainSegment,
  type MetroWayfindingMnTextRow,
  type MetroWayfindingTextRow,
  type MetroWayfindingTextFontFamily,
} from './metro-wayfinding';

/**
 * 文字元素的字体栈：缺省 Arial（拉丁）/ HarmonyOS Sans（中文）；
 * `chill-jinshu-song` = 仓库打包的扁平宋体（怀旧楼栋地名模板同款，香港站名近似港铁宋体）。
 */
function resolveMetroTextFontStack(fontFamily?: MetroWayfindingTextFontFamily): string {
  // resvg 只认字体内部 family 名（这篇 OTF 的 typographic family = 「寒蝉锦书宋」），
  // 浏览器则用 @font-face 的别名 `YctChillJinshuSong`：两个都写，按引擎各自命中。
  return fontFamily === 'chill-jinshu-song'
    ? "'寒蝉锦书宋', 'YctChillJinshuSong', 'HarmonyOS Sans SC', serif"
    : "Arial, 'HarmonyOS Sans SC', sans-serif";
}

/**
 * 传统蒙古文字体栈：优先系统 **Mongolian Baiti**（Windows 自带、不进货），
 * 缺失时回退仓库内打包的 **Noto Sans Mongolian**（`app/fonts/noto-sans-mongolian`）。
 * 两段都没有时浏览器/resvg 会回落成不连写的「假蒙文」，故渲染前由数据侧保证只在
 * 拿得到蒙文时才插行。
 */
export const METRO_WAYFINDING_MN_FONT_FAMILY =
  "'Mongolian Baiti', 'Noto Sans Mongolian', sans-serif";

/** 渲染所需的 SVG 素材片段；服务端从文件读取，浏览器从 public 资源获取。 */
export interface MetroWayfindingSvgMarkup {
  viewBox: string;
  content: string;
}

export interface MetroWayfindingSvgAssets {
  getMaterialSymbolMarkup(symbol: string): MetroWayfindingSvgMarkup;
  getMetroFacilityAssetMarkup(
    assetName: MetroFacilityIconAssetName | 'frame',
    variant: 'framed' | 'plain',
  ): MetroWayfindingSvgMarkup;
  getMetroArrowAssetMarkup(assetName: MetroArrowIconAssetName): MetroWayfindingSvgMarkup;
}

/** 把单个 SVG 文件解析成可复用的 `viewBox + 内部片段`；服务端与浏览器共用。 */
export function parseSvgMarkup(source: string): MetroWayfindingSvgMarkup | undefined {
  const viewBox = source.match(/\bviewBox="([^"]+)"/u)?.[1];
  const content = source
    .replace(/^\s*<svg\b[^>]*>/u, '')
    .replace(/<\/svg>\s*$/u, '')
    .trim();
  return viewBox && content ? { viewBox, content } : undefined;
}

/**
 * 导视牌同构 SVG 渲染：服务端导出与浏览器预览共用同一份实现，
 * 只有素材来源通过 `assets` 注入，保证画布与导出图的比例、坐标完全一致。
 */
export function renderMetroWayfindingSvg(
  value: string,
  canvasWidth: number,
  canvasHeight: number,
  assets: MetroWayfindingSvgAssets,
): string {
  const layout = parseMetroWayfindingLayout(value);
  if (layout.mode === 'vertical') {
    return renderMetroWayfindingVertical(layout, canvasWidth, canvasHeight, assets);
  }
  const rowCount = layout.mode === 'double' ? 2 : 1;
  const scale = canvasHeight / (METRO_WAYFINDING_HEIGHT * rowCount);
  const width = canvasWidth / scale;
  const padding = resolveMetroWayfindingLayoutPadding(layout);
  const rows = Array.from({ length: rowCount }, (_unused, index) =>
    renderMetroWayfindingRow(layout, layout.rows[index] ?? [], width, index, assets, padding),
  ).join('');
  const rowDivider =
    rowCount === 2 && layout.dividerBetweenRows
      ? `<rect x="${formatNumber(padding.start)}" y="${formatNumber(METRO_WAYFINDING_HEIGHT - METRO_WAYFINDING_DIVIDER_WIDTH / 2)}" width="${formatNumber(Math.max(width - padding.start - padding.end, 0))}" height="${METRO_WAYFINDING_DIVIDER_WIDTH}" fill="${normalizeColor(layout.foregroundColor, METRO_WAYFINDING_FOREGROUND)}"/>`
      : '';
  return `<g transform="scale(${formatNumber(scale)})" data-metro-wayfinding="true" data-metro-wayfinding-mode="${layout.mode}"><rect width="${formatNumber(width)}" height="${METRO_WAYFINDING_HEIGHT * rowCount}" fill="${normalizeColor(layout.backgroundColor, '#262626')}"/>${rows}${rowDivider}</g>`;
}

function renderMetroWayfindingVertical(
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
  canvasWidth: number,
  canvasHeight: number,
  assets: MetroWayfindingSvgAssets,
): string {
  const width = Math.max(canvasWidth, 1);
  const height = Math.max(canvasHeight, METRO_WAYFINDING_HEIGHT);
  const elements = layout.rows[0] ?? [];
  const padding = resolveMetroWayfindingLayoutPadding(layout);
  const sizing = resolveMetroWayfindingVerticalLayoutSizing(elements, height, padding);
  let cursorY = padding.start;
  const children = elements.map((element, index) => {
    const intrinsicElementHeight =
      element.type === 'space' && element.mode === 'flex'
        ? sizing.flexHeight
        : sizing.elementHeights[index]!;
    const elementScaleY =
      element.type === 'text' && element.writingMode === 'vertical' ? sizing.textScaleY : 1;
    const elementHeight = intrinsicElementHeight * elementScaleY;
    const nextElement = elements[index + 1];
    const output = renderMetroWayfindingVerticalElement(
      element,
      cursorY,
      elementHeight,
      width,
      layout,
      assets,
      intrinsicElementHeight,
    );
    const gap =
      nextElement &&
      resolveMetroElementBackground(element, layout) ===
        resolveMetroElementBackground(nextElement, layout)
        ? `<rect x="0" y="${formatNumber(cursorY + elementHeight)}" width="${formatNumber(width)}" height="${METRO_WAYFINDING_GAP}" fill="${resolveMetroElementBackground(element, layout)}"/>`
        : '';
    cursorY += elementHeight + (nextElement ? METRO_WAYFINDING_GAP : 0);
    return `${output}${gap}`;
  });
  return `<g data-metro-wayfinding="true" data-metro-wayfinding-mode="vertical"><rect width="${formatNumber(width)}" height="${formatNumber(height)}" fill="${normalizeColor(layout.backgroundColor, '#262626')}"/>${children.join('')}</g>`;
}

function renderMetroWayfindingVerticalElement(
  element: MetroWayfindingElement,
  y: number,
  height: number,
  width: number,
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
  assets: MetroWayfindingSvgAssets,
  contentHeight = height,
): string {
  const background = resolveMetroElementBackground(element, layout);
  const foreground = normalizeColor(
    element.foregroundColor,
    layout.foregroundColor || METRO_WAYFINDING_FOREGROUND,
  );
  if (element.type === 'space') {
    return `<rect x="0" y="${formatNumber(y)}" width="${formatNumber(width)}" height="${formatNumber(height)}" fill="${background}"/>`;
  }
  if (element.type === 'divider') {
    return `<g transform="translate(0 ${formatNumber(y)})"><rect width="${formatNumber(width)}" height="${formatNumber(height)}" fill="${background}"/><rect x="28" width="${formatNumber(Math.max(width - 56, 0))}" height="${METRO_WAYFINDING_DIVIDER_WIDTH}" fill="${foreground}"/></g>`;
  }
  if (element.type === 'text' && element.writingMode === 'vertical') {
    const content = renderMetroVerticalTextRows(element, width, foreground, background, height);
    return `<g transform="translate(0 ${formatNumber(y)})"><rect width="${formatNumber(width)}" height="${formatNumber(height)}" fill="${background}"/>${content}</g>`;
  }

  const naturalWidth =
    element.type === 'facility' || element.type === 'arrow'
      ? 85
      : Math.max(resolveMetroWayfindingElementWidth(element), 1);
  const availableWidth = Math.max(width - METRO_WAYFINDING_PADDING * 2, 1);
  const usesRowWidthCompression = element.type === 'text';
  const contentWidth = usesRowWidthCompression
    ? Math.min(naturalWidth, availableWidth)
    : naturalWidth;
  const scaleX =
    element.type === 'combination'
      ? 1
      : usesRowWidthCompression
        ? 1
        : Math.min(1, availableWidth / naturalWidth);
  const displayWidth = contentWidth * scaleX;
  const x = (width - displayWidth) / 2;
  const centeredElement =
    element.type === 'text' ? { ...element, align: 'center' as const } : element;
  const content = renderMetroWayfindingElement(
    centeredElement,
    x,
    contentWidth,
    layout,
    scaleX,
    1,
    assets,
    element.type === 'text',
    contentHeight,
    element.type === 'facility' || element.type === 'arrow' ? -21.5 : 0,
    false,
  );
  return `<g transform="translate(0 ${formatNumber(y)})"><rect width="${formatNumber(width)}" height="${formatNumber(height)}" fill="${background}"/>${content}</g>`;
}

function renderMetroWayfindingRow(
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
  elements: MetroWayfindingElement[],
  width: number,
  rowIndex: number,
  assets: MetroWayfindingSvgAssets,
  padding: { start: number; end: number },
): string {
  const sizing = resolveMetroWayfindingLayoutSizing(elements, width, padding);
  const contentWidth = Math.max(0, width - padding.start - padding.end);
  let cursor = padding.start + (contentWidth - sizing.totalDisplayWidth) / 2;
  const contentStart = cursor;
  const contentEnd = contentStart + sizing.totalDisplayWidth;
  const backgroundColor = normalizeColor(layout.backgroundColor, '#262626');
  const firstElementBackground = elements[0]
    ? resolveMetroElementBackground(elements[0], layout)
    : backgroundColor;
  const lastElement = elements.at(-1);
  const lastElementBackground = lastElement
    ? resolveMetroElementBackground(lastElement, layout)
    : backgroundColor;
  const edgeBackgrounds = [
    firstElementBackground !== backgroundColor
      ? `<rect width="${formatNumber(Math.max(contentStart, 0))}" height="128" fill="${firstElementBackground}"/>`
      : '',
    lastElementBackground !== backgroundColor
      ? `<rect x="${formatNumber(contentEnd)}" width="${formatNumber(Math.max(width - contentEnd, 0))}" height="128" fill="${lastElementBackground}"/>`
      : '',
  ].join('');
  const children = elements.map((element, index) => {
    const intrinsicElementWidth =
      element.type === 'space' && element.mode === 'flex'
        ? sizing.flexWidth
        : sizing.elementWidths[index]!;
    const elementWidth =
      element.type === 'text'
        ? (sizing.textFixedWidths[index] ?? 0) +
          (sizing.textFlexibleWidths[index] ?? 0) * sizing.textScaleX
        : intrinsicElementWidth;
    const isFrameElement =
      element.type === 'combination' ||
      (element.type === 'largeText' && element.frameShape !== 'none');
    // 组合框 / 带框大文字按「框本身」决定尺寸：动态宽度随内容增长、固定宽度在框内压缩，
    // 两者都不参与行级横向压缩（textScaleX 只作用于普通文字与无框大文字）。
    const elementScaleX = isFrameElement
      ? 1
      : sizing.layoutScale * (element.type === 'largeText' ? sizing.textScaleX : 1);
    const elementScaleY = isFrameElement ? 1 : sizing.layoutScale;
    const displayWidth = elementWidth * elementScaleX;
    const output = renderMetroWayfindingElement(
      element,
      cursor,
      elementWidth,
      layout,
      elementScaleX,
      elementScaleY,
      assets,
      false,
      METRO_WAYFINDING_HEIGHT,
      0,
      false,
    );
    const nextElement = elements[index + 1];
    const gap = nextElement
      ? renderMetroWayfindingGap(
          element,
          nextElement,
          cursor + displayWidth,
          layout,
          sizing.layoutScale,
        )
      : '';
    cursor +=
      displayWidth + (index < elements.length - 1 ? METRO_WAYFINDING_GAP * sizing.layoutScale : 0);
    return `${output}${gap}`;
  });
  return `<g transform="translate(0 ${rowIndex * METRO_WAYFINDING_HEIGHT})" data-metro-wayfinding-row="${rowIndex + 1}"><rect width="${formatNumber(width)}" height="128" fill="${backgroundColor}"/>${edgeBackgrounds}${children.join('')}</g>`;
}

function renderMetroWayfindingGap(
  leftElement: MetroWayfindingElement,
  rightElement: MetroWayfindingElement,
  x: number,
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
  scale: number,
): string {
  const leftBackground = resolveMetroElementBackground(leftElement, layout);
  const rightBackground = resolveMetroElementBackground(rightElement, layout);
  if (leftBackground !== rightBackground) {
    return '';
  }
  return `<rect x="${formatNumber(x)}" width="${formatNumber(METRO_WAYFINDING_GAP * scale)}" height="${formatNumber(METRO_WAYFINDING_HEIGHT * scale)}" fill="${leftBackground}"/>`;
}

function resolveMetroElementBackground(
  element: MetroWayfindingElement,
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
): string {
  return normalizeColor(element.backgroundColor, layout.backgroundColor);
}

function renderMetroWayfindingElement(
  element: MetroWayfindingElement,
  x: number,
  width: number,
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
  scaleX: number,
  scaleY: number,
  assets: MetroWayfindingSvgAssets,
  textTopAligned = false,
  elementHeight = METRO_WAYFINDING_HEIGHT,
  iconOffsetY = 0,
  suppressInheritedBackground = false,
): string {
  const foreground = normalizeColor(
    element.foregroundColor,
    layout.foregroundColor || METRO_WAYFINDING_FOREGROUND,
  );
  /**
   * 外框颜色取「上一级元素的前景色」（行 / 布局；组合框内为组合框内容色）：
   * 元素自身的 `foregroundColor` 只染色图形 / 文字，不再连带把描边一起改色。
   *
   * 依据：北京经典规格「组合框 / 车头标外框恒为白描边、框内字形各自取可读色」；
   * 本地样式下会出现「线路色填充 + 深色可读字」的框，如果描边也取可读色（深色），
   * 在深色画布上边框会消失，观感与当地「白 / 浅色描边」的牌面不符。
   */
  const parentForeground = normalizeColor(layout.foregroundColor, METRO_WAYFINDING_FOREGROUND);
  const background = normalizeColor(element.backgroundColor, layout.backgroundColor);
  const backgroundRect =
    suppressInheritedBackground && element.backgroundColor === undefined
      ? ''
      : `<rect width="${formatNumber(width)}" height="${formatNumber(elementHeight)}" fill="${background}"/>`;
  const uniformFramedLargeTextScale =
    element.type === 'largeText' &&
    element.frameShape !== 'none' &&
    Math.abs(scaleX - scaleY) < 0.0001
      ? scaleY
      : 1;
  const uniformScaleOffsetY =
    uniformFramedLargeTextScale < 1
      ? (elementHeight - elementHeight * uniformFramedLargeTextScale) / 2
      : 0;
  const transform = `translate(${formatNumber(x)} ${formatNumber(uniformScaleOffsetY)}) scale(${formatNumber(scaleX)} ${formatNumber(scaleY)})`;
  if (element.type === 'space') {
    return suppressInheritedBackground && element.backgroundColor === undefined
      ? ''
      : `<rect x="${formatNumber(x)}" width="${formatNumber(width * scaleX)}" height="${formatNumber(elementHeight)}" fill="${background}"/>`;
  }
  if (element.type === 'divider') {
    return `<g><rect x="${formatNumber(x)}" width="${formatNumber(METRO_WAYFINDING_DIVIDER_WIDTH * scaleX)}" height="128" fill="${background}"/><rect x="${formatNumber(x)}" y="28" width="${formatNumber(METRO_WAYFINDING_DIVIDER_WIDTH * scaleX)}" height="72" fill="${foreground}"/></g>`;
  }
  if (element.type === 'facility' || element.type === 'arrow') {
    const hasFrame = element.type === 'arrow' ? element.framed : element.frameShape !== 'none';
    const frameFillColor =
      element.frameFillMode === 'color'
        ? normalizeColor(element.frameFillColor, foreground)
        : foreground;
    const graphicForeground =
      hasFrame && element.frameFillMode === 'inverse' ? background : foreground;
    const icon =
      metroWayfindingIconOptions.find((option) => option.id === element.iconId) ??
      metroWayfindingIconOptions[0]!;
    const graphic =
      element.type === 'arrow'
        ? element.style === 'classic'
          ? renderMetroClassicArrow(
              element.iconId,
              graphicForeground,
              element.id,
              element.framed,
              element.frameFillMode,
              frameFillColor,
              element.frameStroke,
              assets,
              parentForeground,
            )
          : renderMetroArrowAsset(
              resolveMetroArrowIconAssetName(element.iconId) ?? 'south-west',
              graphicForeground,
              element.id,
              element.framed,
              element.frameFillMode,
              frameFillColor,
              element.frameStroke,
              assets,
              parentForeground,
            )
        : renderMetroIcon(
            icon.symbol,
            icon.id,
            graphicForeground,
            element.id,
            assets,
            element.direction,
            element.frameShape,
            element.frameFillMode,
            frameFillColor,
            element.frameStroke,
            element.variant,
            parentForeground,
          );
    const dataAttribute =
      element.type === 'arrow'
        ? `data-metro-arrow="${escapeXml(element.iconId)}"`
        : `data-material-symbol="${escapeXml(icon.symbol)}"`;
    const iconScaleFactor = resolveMetroWayfindingIconScaleFactor(element.scale);
    const positionedGraphic =
      Math.abs(iconScaleFactor - 1) < 0.0001 && Math.abs(elementHeight / 2 - 64) < 0.0001
        ? graphic
        : `<g transform="translate(${formatNumber(width / 2 - 42.5 * iconScaleFactor)} ${formatNumber(
            elementHeight / 2 - 64 * iconScaleFactor,
          )}) scale(${formatNumber(iconScaleFactor)})">${graphic}</g>`;
    return `<g transform="${transform}" ${dataAttribute}>${backgroundRect}${positionedGraphic}</g>`;
  }
  if (element.type === 'largeText') {
    const frameFillColor =
      element.frameFillMode === 'color'
        ? normalizeColor(element.frameFillColor, foreground)
        : foreground;
    const contentColor =
      element.frameShape !== 'none' && element.frameFillMode === 'inverse'
        ? background
        : foreground;
    const text = renderMetroLargeText(element, width, contentColor, elementHeight);
    const frame = renderMetroLargeTextFrame(
      element.frameShape,
      width,
      parentForeground,
      element.frameFillMode,
      frameFillColor,
      elementHeight,
      element.frameStroke,
    );
    return `<g transform="${transform}">${backgroundRect}${frame}${text}</g>`;
  }
  if (element.type === 'combination') {
    return renderMetroWayfindingCombination(
      element,
      x,
      width,
      layout,
      scaleX,
      scaleY,
      elementHeight,
      assets,
    );
  }
  if (element.type === 'brand') {
    const aspectRatio = resolveMetroWayfindingBrandAspectRatio(element.svgViewBox);
    const naturalHeight = resolveMetroWayfindingBrandDisplayHeight(element.scale);
    const naturalWidth = naturalHeight * aspectRatio;
    // 宽度受元素盒限制时按比例整体缩小，保证 viewBox 比例不变（横向压缩交给外层 scale）。
    const fitScale = naturalWidth > 0 ? Math.min(1, Math.max(width, 0) / naturalWidth) : 1;
    const displayWidth = naturalWidth * fitScale;
    const displayHeight = naturalHeight * fitScale;
    const offsetX = Math.max(0, (width - displayWidth) / 2);
    const offsetY = Math.max(0, (elementHeight - displayHeight) / 2);
    const brandContent = namespaceMetroFacilityAssetMarkup(
      element.tint === true
        ? applyMetroWayfindingBrandTint(element.svgContent)
        : element.svgContent,
      `metro-brand-${element.id}`,
    );
    // 素材自带品牌色时保留原色；文字等 `currentColor` 元素由嵌套 svg 的 color 注入牌面前景色。
    const brand = `<svg x="${formatNumber(offsetX)}" y="${formatNumber(offsetY)}" width="${formatNumber(displayWidth)}" height="${formatNumber(displayHeight)}" viewBox="${escapeXml(element.svgViewBox)}" preserveAspectRatio="xMidYMid meet" color="${foreground}" fill="currentColor" overflow="hidden" aria-hidden="true">${brandContent}</svg>`;
    return `<g transform="${transform}">${backgroundRect}${brand}</g>`;
  }
  const textAlign =
    element.align === 'left' ? 'start' : element.align === 'right' ? 'end' : 'middle';
  const textX = element.align === 'left' ? 0 : element.align === 'right' ? width : width / 2;
  const rows = renderMetroTextRows(
    element,
    width,
    foreground,
    background,
    textX,
    textAlign,
    textTopAligned,
    elementHeight,
  );
  return `<g transform="${transform}">${backgroundRect}${rows}</g>`;
}

function renderMetroWayfindingCombination(
  element: MetroWayfindingCombinationElement,
  x: number,
  width: number,
  layout: ReturnType<typeof parseMetroWayfindingLayout>,
  scaleX: number,
  scaleY: number,
  elementHeight: number,
  assets: MetroWayfindingSvgAssets,
): string {
  const foreground = normalizeColor(
    element.foregroundColor,
    layout.foregroundColor || METRO_WAYFINDING_FOREGROUND,
  );
  // 组合框外框描边取上一级前景色（行 / 布局；嵌套时为外层组合框的内容色），
  // 框内子元素仍按 `contentColor` 各自染色（北京经典：白描边 + 深 / 浅可读字）。
  const frameForeground = normalizeColor(layout.foregroundColor, METRO_WAYFINDING_FOREGROUND);
  const background = normalizeColor(element.backgroundColor, layout.backgroundColor);
  const fillColor = normalizeColor(element.frameFillColor, foreground);
  const frameBackground =
    element.frameFillMode === 'inverse'
      ? foreground
      : element.frameFillMode === 'color'
        ? fillColor
        : background;
  const contentColor = element.frameFillMode === 'inverse' ? background : foreground;
  const childLayout = {
    ...layout,
    backgroundColor: frameBackground,
    foregroundColor: contentColor,
  };
  const combinationScale = Math.max(0.25, Math.min(1, element.scale));
  // 组合框也支持动态宽度 / 宽高比（默认 128 × 1 固定正方形基底，动态宽度时随内容增长）。
  const sizing = resolveMetroWayfindingCombinationSizing(element, width / combinationScale);
  const baseWidth = sizing.width;
  const baseHeight = METRO_WAYFINDING_HEIGHT;
  // 上下边距参考带框大文本；组合框外框高度（128 × scale）不变。
  const childHeight = baseHeight - METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING * 2;
  const childY = METRO_WAYFINDING_COMBINATION_VERTICAL_PADDING;
  const combinationY = Math.max(0, (elementHeight - baseHeight * combinationScale) / 2);
  const hasFlexibleSpace = element.children.some(
    (child) => child.type === 'space' && child.mode === 'flex',
  );
  // 先按未压缩宽度排布；关闭动态宽度且内容超宽时，整组围绕内容中心做水平压缩。
  const contentDisplayWidth = sizing.totalDisplayWidth * sizing.textScaleX;
  let cursor =
    sizing.contentX +
    (hasFlexibleSpace ? 0 : Math.max(0, sizing.contentWidth - contentDisplayWidth) / 2);
  const children = element.children.map((child, index) => {
    const intrinsicWidth =
      child.type === 'space' && child.mode === 'flex'
        ? sizing.flexWidth
        : sizing.elementWidths[index]!;
    const output = renderMetroWayfindingElement(
      child,
      cursor,
      intrinsicWidth,
      childLayout,
      sizing.layoutScale,
      1,
      assets,
      false,
      childHeight,
      0,
      true,
    );
    cursor +=
      intrinsicWidth +
      (index < element.children.length - 1
        ? METRO_WAYFINDING_COMBINATION_GAP * sizing.layoutScale
        : 0);
    return output;
  });
  const contentCenterX = sizing.contentX + sizing.contentWidth / 2;
  const contentMarkup =
    sizing.textScaleX < 1
      ? `<g transform="translate(${formatNumber(contentCenterX)} 0) scale(${formatNumber(sizing.textScaleX)} 1) translate(${formatNumber(-contentCenterX)} 0)">${children.join('')}</g>`
      : children.join('');
  const totalScaleX = Math.max(Math.abs(scaleX * combinationScale), Number.EPSILON);
  const totalScaleY = Math.max(Math.abs(scaleY * combinationScale), Number.EPSILON);
  // 圆角参照图标边框：填充外圆角 8.5 / 有描边时描边中心线圆角 7。
  const fillRadiusX = METRO_WAYFINDING_ICON_FRAME_RADIUS / totalScaleX;
  const fillRadiusY = METRO_WAYFINDING_ICON_FRAME_RADIUS / totalScaleY;
  const outlineRadiusX = METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS / totalScaleX;
  const outlineRadiusY = METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS / totalScaleY;
  const frame =
    element.frameFillMode === 'inverse' || element.frameFillMode === 'color'
      ? `<rect width="${formatNumber(baseWidth)}" height="${formatNumber(baseHeight)}" rx="${formatNumber(fillRadiusX)}" ry="${formatNumber(fillRadiusY)}" fill="${frameBackground}"/>`
      : '';
  const shouldStroke = element.frameStroke;
  // 描边宽度参照图标边框（统一 3px）：组合框外框会随 combinationScale 一起缩放，
  // 因此按 1 / scale 反算基础描边宽度，保证画布上的最终描边与图标边框同宽。
  const outlineStrokeWidth = METRO_WAYFINDING_FRAME_STROKE_WIDTH / combinationScale;
  const outlineInset = outlineStrokeWidth / 2;
  const outline = shouldStroke
    ? `<rect x="${formatNumber(outlineInset)}" y="${formatNumber(outlineInset)}" width="${formatNumber(Math.max(baseWidth - outlineStrokeWidth, 0))}" height="${formatNumber(Math.max(baseHeight - outlineStrokeWidth, 0))}" rx="${formatNumber(outlineRadiusX)}" ry="${formatNumber(outlineRadiusY)}" fill="none" stroke="${frameForeground}" stroke-width="${formatNumber(outlineStrokeWidth)}"/>`
    : '';
  const stripe =
    element.frameFillMode === 'stripe'
      ? element.stripePosition === 'bottom'
        ? `<rect y="${formatNumber(baseHeight - METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH)}" width="${formatNumber(baseWidth)}" height="${METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH}" fill="${fillColor}"/>`
        : `<rect x="${formatNumber(element.stripePosition === 'right' ? baseWidth - METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH : 0)}" y="${METRO_WAYFINDING_COMBINATION_STRIPE_TOP}" width="${METRO_WAYFINDING_COMBINATION_STRIPE_WIDTH}" height="${formatNumber(baseHeight - METRO_WAYFINDING_COMBINATION_STRIPE_TOP)}" fill="${fillColor}"/>`
      : '';
  const clipId = `metro-combination-clip-${element.id}`;
  const roundedBackdrop = `<defs><clipPath id="${escapeXml(clipId)}"><rect width="${formatNumber(baseWidth)}" height="${formatNumber(baseHeight)}" rx="${formatNumber(fillRadiusX)}" ry="${formatNumber(fillRadiusY)}"/></clipPath></defs><g clip-path="url(#${escapeXml(clipId)})"><rect width="${formatNumber(baseWidth)}" height="${formatNumber(baseHeight)}" fill="${background}"/>${frame}${stripe}</g>`;
  const squareBackdrop = `<rect width="${formatNumber(baseWidth)}" height="${formatNumber(baseHeight)}" fill="${background}"/>${frame}${stripe}`;
  const backdrop = element.frameFillMode === 'none' ? squareBackdrop : roundedBackdrop;
  const transform = `translate(${formatNumber(x)} ${formatNumber(combinationY)}) scale(${formatNumber(scaleX * combinationScale)} ${formatNumber(scaleY * combinationScale)})`;
  return `<g transform="${transform}">${backdrop}<g transform="translate(0 ${formatNumber(childY)})">${contentMarkup}</g>${outline}</g>`;
}

function renderMetroVerticalTextRows(
  element: Extract<MetroWayfindingElement, { type: 'text' }>,
  width: number,
  color: string,
  background: string,
  maxHeight = Number.POSITIVE_INFINITY,
): string {
  // 竖排元素的行 = 列。蒙文行在这里排成**一根竖列**（整句连写），不按词分列：
  // 128px 宽的竖向牌面放不下「一词一列」的蒙文块。
  // 竖排列自左向右：数组顺序即「右 → 左」的落列顺序，故蒙文行放到数组末尾 = 最左一列
  //（传统蒙文行文即列自左向右，蒙文排在中 / 英文左侧才符合阅读方向）。
  const orderedRows = [
    ...element.rows.filter((row) => row.kind !== 'mn'),
    ...element.rows.filter((row) => row.kind === 'mn'),
  ];
  const rows = orderedRows.filter(hasMetroWayfindingTextRowContent);
  if (rows.length === 0) {
    return '';
  }
  const metrics = resolveMetroWayfindingTextMetrics(rows, element.scale);
  const columns = rows.map((row) => {
    const fontSize = resolveMetroWayfindingTextRowFontSize(row, metrics);
    const height =
      row.kind === 'mn'
        ? measureMetroWayfindingMnLineAdvance(row.value, fontSize)
        : row.kind === 'main'
          ? measureMetroWayfindingMainSegments(row.segments, metrics.mainFontSize)
          : measureMetroWayfindingSecondaryText(row.value, metrics.secondaryFontSize, row.bold);
    return { row, fontSize, height };
  });
  const contentWidth =
    columns.reduce((total, column) => total + column.fontSize, 0) +
    Math.max(columns.length - 1, 0) * metrics.spacing;
  const availableWidth = Math.max(width - METRO_WAYFINDING_PADDING * 2, 1);
  const scaleX = contentWidth > 0 ? Math.min(1, availableWidth / contentWidth) : 1;
  const contentX = (width - contentWidth * scaleX) / 2;
  let cursorRight = contentWidth;
  const markup = columns
    .map(({ row, fontSize, height }) => {
      const x = cursorRight - fontSize / 2;
      cursorRight -= fontSize + metrics.spacing;
      const columnMarkup =
        row.kind === 'mn'
          ? renderMetroVerticalMnRun(row.value, fontSize, color, x)
          : row.kind === 'main'
            ? renderMetroVerticalMainSegments(
                row.segments,
                fontSize,
                color,
                background,
                x,
                element.fontFamily,
              )
            : renderMetroVerticalTextRun(row.value, fontSize, color, x, 0, 400);
      const columnScaleY = height > maxHeight && height > 0 ? maxHeight / height : 1;
      return `<g transform="scale(1 ${formatNumber(columnScaleY)})">${columnMarkup}</g>`;
    })
    .join('');
  return `<g transform="translate(${formatNumber(contentX)} 0) scale(${formatNumber(scaleX)} 1)">${markup}</g>`;
}

/**
 * 竖排文本元素里的蒙文列：整句连写、旋转 90° 自上而下。
 *
 * 只排一列（列宽 = 字号），超出牌面高度由外层 `scale(1 k)` 压缩 —— 与横排的
 * 「一词一列」不同，原因见 `renderMetroMnColumns` 上方的说明。
 */
function renderMetroVerticalMnRun(
  value: string,
  fontSize: number,
  color: string,
  centerX: number,
): string {
  const text = value.trim();
  if (!text) return '';
  // 旋转后基线落在列中心偏左（字形在基线上方向右展开），与竖排拉丁字母同一处理。
  const baselineX = centerX - fontSize * 0.3;
  return `<text transform="translate(${formatNumber(baselineX)} 0) rotate(90)" fill="${color}" font-family="${METRO_WAYFINDING_MN_FONT_FAMILY}" font-size="${formatNumber(fontSize)}" font-weight="400" data-metro-mn-column="0">${escapeXml(text)}</text>`;
}

function renderMetroVerticalMainSegments(
  segments: MetroWayfindingMainSegment[],
  fontSize: number,
  color: string,
  background: string,
  x: number,
  fontFamily?: MetroWayfindingTextFontFamily,
): string {
  const segmentGap = fontSize * 0.12;
  let cursorY = 0;
  return segments
    .map((segment, index) => {
      const trailingGap = index < segments.length - 1 ? segmentGap : 0;
      if (segment.kind === 'line') {
        const diameter = fontSize * 1.12;
        const centerY = cursorY + diameter / 2;
        const lineColor = normalizeColor(segment.color, '#2F80ED');
        const shouldInvert = lineColor.toUpperCase() === background.toUpperCase();
        const badgeBackground = shouldInvert ? color : lineColor;
        const badgeForeground = shouldInvert ? lineColor : '#FFFFFF';
        const output = `<g transform="translate(${formatNumber(x)} ${formatNumber(centerY)})"><circle r="${formatNumber(diameter / 2)}" fill="${badgeBackground}"/><text x="${formatNumber(fontSize * -0.035)}" y="${formatNumber(fontSize * 0.9 * 0.34)}" transform="rotate(90)" fill="${badgeForeground}" font-family="Arial, 'HarmonyOS Sans SC', sans-serif" font-size="${formatNumber(fontSize * 0.9)}" font-weight="400" text-anchor="middle" letter-spacing="${formatNumber(fontSize * -0.07)}" data-yct-spacing="glyph-middle">${escapeXml(segment.value)}</text></g>`;
        cursorY += diameter + trailingGap;
        return output;
      }
      const textHeight = estimateMetroWayfindingTextWidth(segment.value, fontSize);
      const verticalPadding = segment.kind === 'boxed' ? fontSize * 0.16 : 0;
      const segmentHeight =
        segment.kind === 'boxed'
          ? Math.max(fontSize * 1.05, textHeight + verticalPadding * 2)
          : textHeight;
      const textY = cursorY + (segmentHeight - textHeight) / 2;
      const frame =
        segment.kind === 'boxed'
          ? `<rect x="${formatNumber(x - fontSize * 0.525)}" y="${formatNumber(cursorY + fontSize * 0.02)}" width="${formatNumber(fontSize * 1.05)}" height="${formatNumber(segmentHeight - fontSize * 0.04)}" rx="${formatNumber(fontSize * 0.11)}" fill="none" stroke="${color}" stroke-width="${formatNumber(Math.max(1, fontSize * 0.04))}"/>`
          : '';
      const output = `${frame}${renderMetroVerticalTextRun(segment.value, fontSize, color, x, textY, 400, fontFamily)}`;
      cursorY += segmentHeight + trailingGap;
      return output;
    })
    .join('');
}

function renderMetroVerticalTextRun(
  value: string,
  fontSize: number,
  color: string,
  x: number,
  startY: number,
  fontWeight: 400 | 700 = 400,
  fontFamily?: MetroWayfindingTextFontFamily,
): string {
  const nonLatinFontStack = resolveMetroTextFontStack(fontFamily);
  let cursorY = startY;
  return Array.from(value)
    .map((character) => {
      const shouldRotate = /[A-Za-z0-9]/u.test(character);
      const advance = estimateMetroWayfindingTextWidth(character, fontSize);
      const output = /\s/u.test(character)
        ? ''
        : shouldRotate
          ? `<text transform="translate(${formatNumber(x - fontSize * 0.3)} ${formatNumber(cursorY)}) rotate(90)" fill="${color}" font-family="Arial, 'HarmonyOS Sans SC', sans-serif" font-size="${formatNumber(fontSize)}" font-weight="${fontWeight}">${escapeXml(character)}</text>`
          : `<text x="${formatNumber(x)}" y="${formatNumber(cursorY + fontSize * 0.82)}" fill="${color}" font-family="${nonLatinFontStack}" font-size="${formatNumber(fontSize)}" font-weight="${fontWeight}" text-anchor="middle">${escapeXml(character)}</text>`;
      cursorY += advance;
      return output;
    })
    .join('');
}

function renderMetroTextRows(
  element: Extract<MetroWayfindingElement, { type: 'text' }>,
  width: number,
  color: string,
  background: string,
  textX: number,
  textAnchor: string,
  topAligned = false,
  elementHeight = METRO_WAYFINDING_HEIGHT,
): string {
  const sourceRows = topAligned
    ? element.rows.filter(hasMetroWayfindingTextRowContent)
    : element.rows;
  // 蒙文行钉在最上（蒙文 / 中文 / 英文）；旧工程没有蒙文行时顺序不变。
  const rows = sortMetroWayfindingTextRowsForLayout(sourceRows);
  if (rows.length === 0) {
    return '';
  }
  const metrics = resolveMetroWayfindingTextMetrics(rows, element.scale);
  // 主文本与副文本分别计算各自可压缩比例，避免短副文本跟着主文本一起被压扁。
  // 蒙文是竖排列：横向压缩会把整列字模压成细条，故不参与（由列高上限负责收敛）。
  // 扁平宋体（香港）字面比 HarmonyOS 宽约 1.1~1.15 倍：横排再压 0.88，避免文字溢出
  // 到相邻元素的实色背景上被遮住。
  const serifScaleX = element.fontFamily === 'chill-jinshu-song' ? 0.78 : 1;
  const rowScales = rows.map((row) => {
    if (row.kind === 'mn') return 1;
    const fontSize = resolveMetroWayfindingTextRowFontSize(row, metrics);
    if (row.kind === 'secondary') {
      const naturalWidth = measureMetroWayfindingSecondaryText(row.value, fontSize, row.bold);
      return naturalWidth > width && naturalWidth > 0 ? width / naturalWidth : 1;
    }
    let fixed = 0;
    let flexible = 0;
    row.segments.forEach((segment, index) => {
      if (index > 0) flexible += fontSize * 0.12;
      if (segment.kind === 'line') {
        fixed += fontSize * 1.12;
      } else if (segment.kind === 'boxed') {
        fixed += Math.max(
          fontSize * 1.05,
          estimateMetroWayfindingTextWidth(segment.value, fontSize) + fontSize * 0.32,
        );
      } else {
        flexible += estimateMetroWayfindingTextWidth(segment.value, fontSize);
      }
    });
    return (flexible > 0 ? Math.max(0, Math.min(1, (width - fixed) / flexible)) : 1) * serifScaleX;
  });
  const blockHeight = rows.reduce(
    (height, row, index) =>
      height +
      resolveMetroWayfindingTextRowHeight(row, metrics) +
      (index < rows.length - 1 ? metrics.spacing : 0),
    0,
  );
  let rowTop = topAligned ? 0 : Math.max(0, (elementHeight - blockHeight) / 2);
  return rows
    .map((row, index) => {
      const fontSize = resolveMetroWayfindingTextRowFontSize(row, metrics);
      const rowHeight = resolveMetroWayfindingTextRowHeight(row, metrics);
      let output: string;
      if (row.kind === 'mn') {
        // 蒙文：每词一列、列自左向右、整体旋转 90°，列高超限按 scaleY 上下压缩。
        output = renderMetroMnColumns(
          row.value,
          fontSize,
          metrics.mnColumnHeight,
          color,
          textX,
          textAnchor,
          rowTop,
        );
      } else if (row.kind === 'main') {
        const baseline = rowTop + fontSize * 0.82;
        output = renderMetroMainSegments(
          row.segments,
          fontSize,
          color,
          background,
          textX,
          textAnchor,
          baseline,
          rowScales[index] ?? 1,
          element.fontFamily,
        );
      } else {
        const baseline = rowTop + fontSize * 0.82;
        output = renderMetroText(
          row.value,
          fontSize,
          width,
          color,
          textAnchor,
          textX,
          baseline,
          rowScales[index] ?? 1,
          400,
        );
      }
      rowTop += rowHeight + (index < rows.length - 1 ? metrics.spacing : 0);
      return output;
    })
    .join('');
}

/**
 * 蒙文竖排列：**按词分列、列自左向右**，每列整体旋转 90° 自上而下书写。
 *
 * 几何口径（与已确认样张 `tmp/mn-sample.mjs` 一致）：
 * - 列距 pitch =（列墨迹宽 0.75 + 列间距 0.9）× 字号；
 * - 每列基线贴在列左缘，旋转后字身向右展开；
 * - 列的自然长度（词的书写长度）超过 `columnHeight` 时，以**列顶为基准**做 `scaleY`
 *   上下压缩，最多 3 轮收敛，不改字号、不断词。
 */
function renderMetroMnColumns(
  value: string,
  fontSize: number,
  columnHeight: number,
  color: string,
  textX: number,
  textAnchor: string,
  top: number,
): string {
  const words = splitMetroWayfindingMnWords(value);
  if (!words.length) {
    return '';
  }
  const pitch = resolveMetroWayfindingMnColumnPitch(fontSize);
  const totalWidth = measureMetroWayfindingMnRowWidth(value, fontSize);
  const startX =
    textAnchor === 'start'
      ? textX
      : textAnchor === 'end'
        ? textX - totalWidth
        : textX - totalWidth / 2;
  return words
    .map((word, index) => {
      const columnX = startX + index * pitch;
      const scaleY = resolveMetroWayfindingMnColumnScaleY(word, fontSize, columnHeight);
      // 列比上限短时在列高内**居中**（同 CGo hohhot：列短时盒内居中，行距预算统一），
      // 压到上限的列 offset 自然为 0。
      const visibleLength = measureMetroWayfindingMnWordAdvance(word, fontSize) * scaleY;
      const offsetY = Math.max(0, (columnHeight - visibleLength) / 2);
      // 先 rotate(90) 把这一列转成竖排，再用 scaleY 以列顶为锚点压短列长。
      return `<g transform="translate(${formatNumber(columnX)} ${formatNumber(top + offsetY)}) scale(1 ${formatNumber(scaleY)}) rotate(90)" data-metro-mn-column="${index}"><text x="0" y="0" fill="${color}" font-family="${METRO_WAYFINDING_MN_FONT_FAMILY}" font-size="${formatNumber(fontSize)}" font-weight="400">${escapeXml(word)}</text></g>`;
    })
    .join('');
}

function renderMetroMainSegments(
  segments: MetroWayfindingMainSegment[],
  fontSize: number,
  color: string,
  background: string,
  textX: number,
  textAnchor: string,
  baseline: number,
  flexScale: number,
  fontFamily?: MetroWayfindingTextFontFamily,
): string {
  const fontStack = resolveMetroTextFontStack(fontFamily);
  const segmentGap = fontSize * 0.12;
  const widths = segments.map((segment) => {
    if (segment.kind === 'line') return fontSize * 1.12;
    const textWidth = estimateMetroWayfindingTextWidth(segment.value, fontSize);
    if (segment.kind === 'boxed') {
      return Math.max(fontSize * 1.05, textWidth + fontSize * 0.32);
    }
    return textWidth;
  });
  const renderedWidth = segments.reduce((total, segment, index) => {
    const width = widths[index] ?? 0;
    const fixed = segment.kind !== 'text';
    return (
      total +
      (fixed ? width : width * flexScale) +
      (index < segments.length - 1 ? segmentGap * flexScale : 0)
    );
  }, 0);
  const startX =
    textAnchor === 'start'
      ? textX
      : textAnchor === 'end'
        ? textX - renderedWidth
        : textX - renderedWidth / 2;
  // 扁平宋体（香港）墨迹会越过 advance 宽度：右对齐时整段左移一点，
  // 避免最后一个字被相邻元素背景盖住（左/居中对齐已有自然留白）。
  const serifRightInset =
    fontFamily === 'chill-jinshu-song' && textAnchor === 'end' ? fontSize * 0.6 : 0;
  const textStartX = startX - serifRightInset;
  let cursor = 0;
  const content = segments
    .map((segment, index) => {
      const segmentWidth = widths[index] ?? 0;
      const trailingGap = index < segments.length - 1 ? segmentGap * flexScale : 0;
      if (segment.kind === 'line') {
        const diameter = segmentWidth;
        const centerX = cursor + diameter / 2;
        const lineColor = normalizeColor(segment.color, '#2F80ED');
        const shouldInvert = lineColor.toUpperCase() === background.toUpperCase();
        const badgeBackground = shouldInvert ? color : lineColor;
        const badgeForeground = shouldInvert ? lineColor : '#FFFFFF';
        cursor += diameter + trailingGap;
        return `<g transform="translate(${formatNumber(centerX)} ${formatNumber(baseline - fontSize * 0.32)})"><circle r="${formatNumber(diameter / 2)}" fill="${badgeBackground}"/><text x="${formatNumber(fontSize * -0.035)}" y="${formatNumber(fontSize * 0.9 * 0.34)}" fill="${badgeForeground}" font-family="Arial, 'HarmonyOS Sans SC', sans-serif" font-size="${formatNumber(fontSize * 0.9)}" font-weight="400" text-anchor="middle" letter-spacing="${formatNumber(fontSize * -0.07)}" data-yct-spacing="glyph-middle">${escapeXml(segment.value)}</text></g>`;
      }
      if (segment.kind === 'boxed') {
        const textWidth = estimateMetroWayfindingTextWidth(segment.value, fontSize);
        const textStartX = cursor + (segmentWidth - textWidth) / 2;
        const frame = `<rect x="${formatNumber(cursor + fontSize * 0.02)}" y="${formatNumber(baseline - fontSize * 0.84)}" width="${formatNumber(segmentWidth - fontSize * 0.04)}" height="${formatNumber(fontSize * 1.05)}" rx="${formatNumber(fontSize * 0.11)}" fill="none" stroke="${color}" stroke-width="${formatNumber(Math.max(1, fontSize * 0.04))}"/>`;
        const text = `<text x="${formatNumber(textStartX)}" y="${formatNumber(baseline)}" fill="${color}" font-family="${fontStack}" font-size="${formatNumber(fontSize)}" font-weight="400">${escapeXml(segment.value)}</text>`;
        cursor += segmentWidth + trailingGap;
        return `${frame}${text}`;
      }
      const output = `<g transform="translate(${formatNumber(cursor)} ${formatNumber(baseline)}) scale(${formatNumber(flexScale)} 1)"><text x="0" y="0" fill="${color}" font-family="${fontStack}" font-size="${formatNumber(fontSize)}" font-weight="400">${escapeXml(segment.value)}</text></g>`;
      cursor += segmentWidth * flexScale + trailingGap;
      return output;
    })
    .join('');
  return `<g transform="translate(${formatNumber(textStartX)} 0)">${content}</g>`;
}

function renderMetroText(
  value: string,
  fontSize: number,
  width: number,
  color: string,
  textAnchor: string,
  x = width / 2,
  y = 0,
  scale = 1,
  fontWeight: 400 | 700 = 400,
): string {
  return `<g transform="translate(${formatNumber(x)} 0) scale(${formatNumber(scale)} 1) translate(-${formatNumber(x)} 0)"><text x="${formatNumber(x)}" y="${formatNumber(y || fontSize)}" fill="${color}" font-family="Arial, 'HarmonyOS Sans SC', sans-serif" font-size="${formatNumber(fontSize)}" font-weight="${fontWeight}" text-anchor="${textAnchor}">${escapeXml(value)}</text></g>`;
}

/**
 * 大文本渲染：正文与**任意位置**的下角标交替排版。
 *
 * `dy` 是相对位移且会累积，所以进入下角标时 +13 下沉、离开时 -13 回到基线；
 * 相邻两个角标之间不再重复下沉。`dx` 只在「正文 ↔ 角标」交界处补 3px 间距。
 */
function renderMetroLargeText(
  element: MetroWayfindingLargeTextElement,
  width: number,
  color: string,
  height: number,
): string {
  const frameShape = element.frameShape;
  const metricScale = Math.max(0.25, Math.min(4, Number(element.scale) || 1));
  const mainFontSize =
    (frameShape !== 'none'
      ? METRO_WAYFINDING_LARGE_TEXT_FRAMED_FONT_SIZE
      : METRO_WAYFINDING_LARGE_TEXT_UNFRAMED_FONT_SIZE) * metricScale;
  const suffixFontSize = METRO_WAYFINDING_LARGE_TEXT_SUFFIX_FONT_SIZE * metricScale;
  const runs = splitMetroLargeTextRuns(element);
  let markup = '';
  let gapTotal = 0;
  let lowered = false;
  runs.forEach((run, index) => {
    const previous = runs[index - 1];
    const next = runs[index + 1];
    if (run.kind === 'suffix') {
      if (previous?.kind === 'text') gapTotal += 3 * metricScale;
      if (next?.kind === 'text') gapTotal += 3 * metricScale;
      const dx = previous?.kind === 'text' ? 3 * metricScale : 0;
      const dy = lowered ? 0 : 13 * metricScale;
      markup += renderMetroLargeTextRuns(run.value, suffixFontSize, 700, dx, dy);
      lowered = true;
      return;
    }
    const dx = previous?.kind === 'suffix' ? 3 * metricScale : 0;
    const dy = lowered ? -13 * metricScale : 0;
    markup += renderMetroLargeTextRuns(run.value, mainFontSize, 400, dx, dy);
    lowered = false;
  });
  const text = `<text x="${formatNumber(width / 2 - gapTotal / 2)}" y="${formatNumber(height / 2)}" fill="${color}" text-anchor="middle" dominant-baseline="central" letter-spacing="0">${markup}</text>`;
  // 圆框恒有固定内宽（72）；矩形只有在「关闭动态宽度」时宽度才固定，
  // 两种情况的可用内宽不足时，整段内容（正文 + 任意位置角标）做水平压缩。
  // 压缩围绕元素中心（cx）进行，不改变文字排布和上下角标的相对位置。
  const compressible =
    frameShape === 'circle' ||
    (frameShape === 'rectangle' && !resolveMetroWayfindingLargeTextFrameDynamicWidth(element));
  if (!compressible) {
    return text;
  }
  const contentWidth = resolveMetroWayfindingLargeTextContentWidth(element);
  const contentLimit =
    frameShape === 'circle'
      ? 72
      : Math.max(8, width - METRO_WAYFINDING_LARGE_TEXT_FRAME_CONTENT_INSET);
  const compressedScaleX = contentWidth > contentLimit ? contentLimit / contentWidth : 1;
  // 固定宽度的矩形设了压缩下限（0.4），超长内容宁可溢出也不压到不可读。
  const scaleX =
    frameShape === 'rectangle'
      ? Math.max(compressedScaleX, METRO_WAYFINDING_LARGE_TEXT_FRAME_MIN_SCALE_X)
      : compressedScaleX;
  return scaleX < 1
    ? `<g transform="translate(${formatNumber(width / 2)} 0) scale(${formatNumber(scaleX)} 1) translate(${formatNumber(-width / 2)} 0)">${text}</g>`
    : text;
}

function renderMetroLargeTextFrame(
  frameShape: MetroWayfindingLargeTextFrameShape,
  width: number,
  color: string,
  frameFillMode: MetroWayfindingFrameFillMode,
  frameFillColor: string,
  height: number,
  frameStroke: boolean,
): string {
  const usesFill = frameFillMode !== 'none';
  const frameY = (height - METRO_WAYFINDING_TEXT_HEIGHT) / 2;
  // 矩形外框：高度恒为文字高 85、垂直居中，宽度由调用方的 width 参数给出
  // （宽 = 外框高 × 宽高比，动态宽度时再随内容增长）。
  if (frameShape === 'rectangle') {
    // 描边几何统一按共享描边宽度推导（半宽内缩），与图标边框同口径。
    const strokeHalf = METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2;
    return usesFill
      ? frameStroke
        ? `<rect x="${formatNumber(strokeHalf)}" y="${formatNumber(frameY + strokeHalf)}" width="${formatNumber(width - METRO_WAYFINDING_FRAME_STROKE_WIDTH)}" height="${formatNumber(METRO_WAYFINDING_TEXT_HEIGHT - METRO_WAYFINDING_FRAME_STROKE_WIDTH)}" rx="8.5" fill="${frameFillColor}" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`
        : `<rect x="0" y="${formatNumber(frameY)}" width="${formatNumber(width)}" height="${METRO_WAYFINDING_TEXT_HEIGHT}" rx="10" fill="${frameFillColor}"/>`
      : `<rect x="${formatNumber(strokeHalf)}" y="${formatNumber(frameY + strokeHalf)}" width="${formatNumber(width - METRO_WAYFINDING_FRAME_STROKE_WIDTH)}" height="${formatNumber(METRO_WAYFINDING_TEXT_HEIGHT - METRO_WAYFINDING_FRAME_STROKE_WIDTH)}" rx="8.5" fill="none" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`;
  }
  return frameShape === 'circle'
    ? usesFill
      ? frameStroke
        ? `<circle cx="${formatNumber(width / 2)}" cy="${formatNumber(height / 2)}" r="${formatNumber(42.5 - METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2)}" fill="${frameFillColor}" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`
        : `<circle cx="${formatNumber(width / 2)}" cy="${formatNumber(height / 2)}" r="42.5" fill="${frameFillColor}"/>`
      : `<circle cx="${formatNumber(width / 2)}" cy="${formatNumber(height / 2)}" r="${formatNumber(42.5 - METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2)}" fill="none" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`
    : '';
}

function renderMetroLargeTextRuns(
  value: string,
  fontSize: number,
  fontWeight: 400 | 700,
  firstDx = 0,
  firstDy = 0,
): string {
  const runs = Array.from(value).reduce<Array<{ value: string; usesArial: boolean }>>(
    (result, character) => {
      const usesArial = isBasicLatinCharacter(character);
      const previous = result.at(-1);
      if (previous?.usesArial === usesArial) {
        previous.value += character;
      } else {
        result.push({ value: character, usesArial });
      }
      return result;
    },
    [],
  );
  return runs
    .map((run, index) => {
      const offset =
        index === 0 ? ` dx="${formatNumber(firstDx)}" dy="${formatNumber(firstDy)}"` : '';
      const fontFamily = run.usesArial
        ? "Arial, 'HarmonyOS Sans SC', sans-serif"
        : "'HarmonyOS Sans SC', sans-serif";
      return `<tspan${offset} font-family="${fontFamily}" font-size="${formatNumber(fontSize)}" font-weight="${fontWeight}">${escapeXml(run.value)}</tspan>`;
    })
    .join('');
}

function renderMetroIcon(
  symbol: string,
  iconId: string,
  color: string,
  instanceId: string,
  assets: MetroWayfindingSvgAssets,
  direction?: 'left' | 'right' | 'up' | 'down',
  frameShape: MetroWayfindingFrameShape = 'none',
  frameFillMode: MetroWayfindingFrameFillMode = 'none',
  frameFillColor = color,
  frameStroke = false,
  variant?: 'two-way' | 'up' | 'down',
  /** 外框描边色（上一级元素前景色）；缺省与图形同色。 */
  frameColor: string = color,
): string {
  const assetName = resolveMetroFacilityIconAssetName(iconId, direction, variant);
  if (assetName) {
    const directionTransform = resolveMetroFacilityAssetDirectionTransform(
      iconId,
      direction,
      variant,
    );
    if (frameShape === 'rectangle' && frameFillMode === 'none') {
      // 「framed」素材把外框与图形画在同一张单色 SVG 里，无法单独改框色；
      // 保持同色（本地样式的无填充框图标不属于本次改色范围）。
      return renderMetroFacilityAsset(
        assetName,
        'framed',
        color,
        instanceId,
        assets,
        directionTransform,
      );
    }
    const frame = renderMetroFacilityFrame(
      frameShape,
      frameColor,
      instanceId,
      frameFillMode,
      frameFillColor,
      frameStroke,
      assets,
    );
    const icon = renderMetroFacilityAsset(
      assetName,
      'plain',
      color,
      instanceId,
      assets,
      directionTransform,
      frameShape === 'circle' ? 0.86 : frameShape === 'rectangle' ? 0.9 : 1.1,
    );
    return `${frame}${icon}`;
  }

  const frame = renderMetroFacilityFrame(
    frameShape,
    frameColor,
    instanceId,
    frameFillMode,
    frameFillColor,
    frameStroke,
    assets,
  );
  const { viewBox, content } = assets.getMaterialSymbolMarkup(symbol);
  const transform = resolveMetroIconDirectionTransform(iconId, direction);
  const scaleTransform = resolveMetroIconScaleTransform(
    frameShape === 'rectangle' ? 0.9 : frameShape === 'circle' ? 0.84 : 1,
  );
  return `${frame}<g transform="${transform}"><g transform="${scaleTransform}"><svg x="0" y="21.5" width="85" height="85" viewBox="${viewBox}" fill="${color}" aria-hidden="true">${content}</svg></g></g>`;
}

function renderMetroFacilityFrame(
  frameShape: MetroWayfindingFrameShape,
  color: string,
  instanceId: string,
  frameFillMode: MetroWayfindingFrameFillMode,
  frameFillColor: string,
  frameStroke: boolean,
  assets: MetroWayfindingSvgAssets,
): string {
  if (frameShape === 'rectangle') {
    // 图标外框描边几何与组合框 / 大文本共用同一描边宽度口径（3px）。
    const strokeHalf = METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2;
    return frameFillMode === 'none'
      ? renderMetroFacilityAsset('frame', 'framed', color, `${instanceId}-frame`, assets)
      : frameStroke
        ? `<rect x="${formatNumber(strokeHalf)}" y="${formatNumber(21.5 + strokeHalf)}" width="${formatNumber(85 - METRO_WAYFINDING_FRAME_STROKE_WIDTH)}" height="${formatNumber(85 - METRO_WAYFINDING_FRAME_STROKE_WIDTH)}" rx="${formatNumber(METRO_WAYFINDING_ICON_FRAME_STROKE_RADIUS)}" fill="${frameFillColor}" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`
        : `<rect x="0" y="21.5" width="85" height="85" rx="${formatNumber(METRO_WAYFINDING_ICON_FRAME_RADIUS)}" fill="${frameFillColor}"/>`;
  }
  return frameShape === 'circle'
    ? frameFillMode === 'none'
      ? `<circle cx="42.5" cy="64" r="${formatNumber(42.5 - METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2)}" fill="none" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`
      : frameStroke
        ? `<circle cx="42.5" cy="64" r="${formatNumber(42.5 - METRO_WAYFINDING_FRAME_STROKE_WIDTH / 2)}" fill="${frameFillColor}" stroke="${color}" stroke-width="${METRO_WAYFINDING_FRAME_STROKE_WIDTH}"/>`
        : `<circle cx="42.5" cy="64" r="42.5" fill="${frameFillColor}"/>`
    : '';
}

function renderMetroFacilityAsset(
  assetName: MetroFacilityIconAssetName | 'frame',
  variant: 'framed' | 'plain',
  color: string,
  instanceId: string,
  assets: MetroWayfindingSvgAssets,
  transform = '',
  scale = 1,
): string {
  const { viewBox, content } = assets.getMetroFacilityAssetMarkup(assetName, variant);
  const namespacedContent = namespaceMetroFacilityAssetMarkup(
    content,
    `${instanceId}-${variant}-${assetName}`,
  );
  const scaleTransform = resolveMetroIconScaleTransform(scale);
  return `<g transform="${transform}"><g transform="${scaleTransform}"><svg x="0" y="21.5" width="85" height="85" viewBox="${viewBox}" color="${color}" fill="${color}" aria-hidden="true">${namespacedContent}</svg></g></g>`;
}

const metroClassicArrowPath =
  'M0.424316 20.8928L20.9401 0.369168L28.7222 0.306091L10.7137 17.6759L41.4243 17.6759L41.4243 23.4632L10.7137 23.4632L28.7222 41.4717L21.0347 41.5032L0.424316 20.8928Z';

const metroClassicArrowAngles: Record<string, number> = {
  west: 0,
  'north-west': 45,
  north: 90,
  'north-east': 135,
  east: 180,
  'south-east': 225,
  south: 270,
  'south-west': 315,
};

/** 8 方向箭头只有八个方位，直接复用横向线路图方向版式的箭头路径。 */
function renderMetroClassicArrow(
  iconId: string,
  color: string,
  instanceId: string,
  framed: boolean,
  frameFillMode: MetroWayfindingFrameFillMode,
  frameFillColor: string,
  frameStroke: boolean,
  assets: MetroWayfindingSvgAssets,
  /** 外框描边色（上一级元素前景色）。 */
  frameColor: string = color,
): string {
  const frame = framed
    ? renderMetroFacilityFrame(
        'rectangle',
        frameColor,
        instanceId,
        frameFillMode,
        frameFillColor,
        frameStroke,
        assets,
      )
    : '';
  const angle = metroClassicArrowAngles[iconId] ?? 0;
  const scaleTransform = resolveMetroIconScaleTransform(framed ? 0.9 : 1);
  return `${frame}<g transform="${scaleTransform}"><g transform="translate(42.5 64) rotate(${angle}) scale(1.55) translate(-20.92 -20.92)"><path d="${metroClassicArrowPath}" fill="${color}"/></g></g>`;
}

/**
 * 15 方向箭头（`public/metro-arrows/*.svg`）。
 *
 * 资源里的**箭柄已统一缩短到原长 90%**（箭头头部几何不变），2026-12-01 一次性改在 SVG 里，
 * 所有使用 15 方向箭头的样式（沈阳标准 / 哈尔滨 / 呼和浩特 / 大连 / 长春）随之生效；
 * 8 方向箭头（`style: 'classic'`）走 `metroClassicArrowPath`，不受影响。
 */
function renderMetroArrowAsset(
  assetName: MetroArrowIconAssetName,
  color: string,
  instanceId: string,
  framed: boolean,
  frameFillMode: MetroWayfindingFrameFillMode,
  frameFillColor: string,
  frameStroke: boolean,
  assets: MetroWayfindingSvgAssets,
  /** 外框描边色（上一级元素前景色）。 */
  frameColor: string = color,
): string {
  const frame = framed
    ? renderMetroFacilityFrame(
        'rectangle',
        frameColor,
        instanceId,
        frameFillMode,
        frameFillColor,
        frameStroke,
        assets,
      )
    : '';
  const { viewBox, content } = assets.getMetroArrowAssetMarkup(assetName);
  const namespacedContent = namespaceMetroFacilityAssetMarkup(
    content,
    `${instanceId}-arrow-${assetName}`,
  );
  const scaleTransform = resolveMetroIconScaleTransform(framed ? 0.9 : 1);
  return `${frame}<g transform="${scaleTransform}"><svg x="0" y="21.5" width="85" height="85" viewBox="${viewBox}" color="${color}" fill="${color}" aria-hidden="true">${namespacedContent}</svg></g>`;
}

function resolveMetroIconScaleTransform(scale: number): string {
  return scale === 1 ? '' : `translate(42.5 64) scale(${scale}) translate(-42.5 -64)`;
}

function resolveMetroFacilityAssetDirectionTransform(
  iconId: string,
  direction: 'left' | 'right' | 'up' | 'down' | undefined,
  variant?: 'two-way' | 'up' | 'down',
): string {
  // 楼梯：每个「变种 × 方向」都有独立素材（-right 后缀为朝右版），
  // 翻转已经烘焙在素材自身（双向 / 向上为水平镜像，向下为垂直镜像），因此这里不再叠加变换。
  // 其余声明了 assetNameByDirection 的图标（扶梯 / 轮椅升降机 / 轮椅）素材只有朝右一份，
  // 朝左时靠镜像复用，因此这里继续往下走镜像分支。
  if (iconId === 'stairs' || iconId === 'stairs-down') {
    return '';
  }
  if (iconId === 'escalator' || iconId === 'wheelchair-lift' || iconId === 'wheelchair') {
    const effectiveDirection =
      direction ?? resolveMetroWayfindingFacilityDefaultDirection(iconId) ?? 'left';
    // 素材原始朝向为“朝右”，朝左时按图标声明的镜像轴翻转。
    return effectiveDirection === 'left'
      ? resolveMetroFacilityMirrorTransform(iconId, effectiveDirection, variant)
      : '';
  }
  if (iconId !== 'exit') {
    return '';
  }
  const effectiveDirection =
    direction ?? resolveMetroWayfindingFacilityDefaultDirection(iconId) ?? 'up';
  if (effectiveDirection === 'left') return 'rotate(-90 42.5 64)';
  if (effectiveDirection === 'up') return '';
  if (effectiveDirection === 'down') return 'rotate(180 42.5 64)';
  return 'rotate(90 42.5 64)';
}

function resolveMetroIconDirectionTransform(
  iconId: string,
  direction: 'left' | 'right' | 'up' | 'down' | undefined,
): string {
  if (iconId === 'no-entry') {
    return 'rotate(-45 42.5 64)';
  }
  // 声明了 assetNameByDirection 的图标（如楼梯三向）由图形本身决定朝向，不再做镜像。
  if (metroWayfindingIconOptions.find((option) => option.id === iconId)?.assetNameByDirection) {
    return '';
  }
  if (iconId === 'turn-left-up' || iconId === 'turn-left-down') {
    return 'rotate(-90 42.5 64)';
  }
  if (iconId === 'turn-right-up' || iconId === 'turn-right-down') {
    return 'rotate(90 42.5 64)';
  }
  const fallbackDirection = resolveMetroWayfindingFacilityDefaultDirection(iconId);
  if (!fallbackDirection) {
    return '';
  }
  const effectiveDirection = direction ?? fallbackDirection;
  if (iconId !== 'exit') {
    return effectiveDirection === 'left' ? 'translate(85 0) scale(-1 1)' : '';
  }
  if (effectiveDirection === 'left') return 'translate(85 0) scale(-1 1)';
  if (effectiveDirection === 'up') return 'rotate(-90 42.5 64)';
  if (effectiveDirection === 'down') return 'rotate(90 42.5 64)';
  return '';
}

function namespaceMetroFacilityAssetMarkup(content: string, instanceId: string): string {
  const prefix = instanceId.replace(/[^a-zA-Z0-9_-]/gu, '-');
  const ids = Array.from(content.matchAll(/\bid="([^"]+)"/gu), (match) => match[1]!);
  return ids.reduce(
    (markup, id) =>
      markup
        .replaceAll(`id="${id}"`, `id="${prefix}-${id}"`)
        .replaceAll(`url(#${id})`, `url(#${prefix}-${id})`)
        .replaceAll(`href="#${id}"`, `href="#${prefix}-${id}"`)
        .replaceAll(`xlink:href="#${id}"`, `xlink:href="#${prefix}-${id}"`),
    content,
  );
}

export function formatNumber(value: number): string {
  return String(Math.round(value * 1_000) / 1_000);
}

export function isBasicLatinCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0) ?? 0;
  return codePoint >= 0x20 && codePoint <= 0x7e;
}

export function escapeXml(value: string): string {
  return value.replace(/[<>&"']/g, (character) => {
    const entityByCharacter: Record<string, string> = {
      '<': '&lt;',
      '>': '&gt;',
      '&': '&amp;',
      '"': '&quot;',
      "'": '&apos;',
    };
    return entityByCharacter[character];
  });
}
