export function roadNameTranslationEntityId(roadName: string): string {
  const normalized = normalizeTranslationLabel(roadName);
  const directId = `road-name:${normalized}`;
  if (directId.length <= 128) {
    return directId;
  }
  return `road-name:${normalized.slice(0, 100)}:${hashRoadName(normalized)}`;
}

/**
 * 静态地图 POI 的稳定翻译键。
 *
 * uNmINeD 快照的 `unmined-marker-{index}-...` id 带有数组下标，生产端每次重拉
 * POI 或调整顺序都会变化。翻译记录必须能跨快照复用，因此非道路静态 POI 使用
 * 「名称」而不是快照 id 作为兜底键；本地投稿 POI（`poi-*`）和服务端下发的
 * 车站 id 仍保持原有 id。
 *
 * 道路继续使用 `road-name:` 键，避免与道路路牌拼音的既有记录分叉。
 */
export function mapMarkerLabelTranslationEntityId(label: string): string {
  const normalized = normalizeTranslationLabel(label);
  const directId = `label:${normalized}`;
  if (directId.length <= 128) {
    return directId;
  }
  return `label:${normalized.slice(0, 100)}:${hashRoadName(normalized)}`;
}

/**
 * 翻译键统一全角转半角、去掉 ™/®/©、归一化间隔号，避免生产快照里的
 * `ＳＢ大厦` 与后台录入的 `SB大厦` 被当成两个实体。
 */
export function normalizeTranslationLabel(value: string): string {
  return value
    .replace(/[\uFF01-\uFF5E]/gu, (character) => {
      const code = character.codePointAt(0) ?? 0;
      return String.fromCodePoint(code - 0xfee0);
    })
    .replace(/[™®©]/gu, '')
    .replace(/[•·]/gu, '·')
    .replace(/[\s\u3000]+/gu, ' ')
    .trim();
}

function hashRoadName(value: string): string {
  let hash = 0x811c9dc5;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    hash ^= codePoint;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
