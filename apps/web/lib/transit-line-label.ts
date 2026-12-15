/** 线路标签只保留一段线路的简写/编号：去掉「（高速）」这类分支说明。 */
export function formatTransitLineShortLabel(label: string): string {
  const normalized = label.trim();
  if (!normalized) {
    return normalized;
  }
  const shortened = normalized.replace(/（[^）]*）|\([^)]*\)/g, '').trim();
  return shortened || normalized;
}
