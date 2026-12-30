'use client';

import { getIiiaLevel, type IiiaRating } from '@yct/contracts';
import { useI18n } from '../lib/client-i18n';

/** IIIA 规范说明页；标签按 IIIA 1.1 的文本形式「IIIA4」展示。 */
const IIIA_STANDARD_URL = 'https://ersansan233.github.io/IIIA/';

export function IiaRatingBadge({
  rating,
  label,
  className = '',
}: Readonly<{ rating: IiiaRating; label?: string; className?: string }>) {
  const { t } = useI18n();
  const accessibleLabel = label ?? t('iiia.ratingLabel', { rating });

  return (
    <a
      className={['iia-rating-badge', className].filter(Boolean).join(' ')}
      data-iiia-level={getIiiaLevel(rating)}
      href={IIIA_STANDARD_URL}
      target="_blank"
      rel="noreferrer"
      aria-label={accessibleLabel}
      title={accessibleLabel}
    >
      {rating}
    </a>
  );
}

/** 运营消息卡片内的静态标签；卡片整体可能已经是链接，不能嵌套可点击徽章。 */
export function IiaRatingTag({
  rating,
  className = '',
}: Readonly<{ rating: IiiaRating; className?: string }>) {
  const { t } = useI18n();
  const accessibleLabel = t('iiia.ratingLabel', { rating });

  return (
    <abbr
      className={['iia-rating-badge', className].filter(Boolean).join(' ')}
      data-iiia-level={getIiiaLevel(rating)}
      title={accessibleLabel}
    >
      {rating}
    </abbr>
  );
}
