'use client';

import dynamic from 'next/dynamic';
import { useI18n } from '../lib/client-i18n';
import { MapStageSkeleton } from './map-stage-skeleton';

const LazyMapStage = dynamic(() => import('./map-stage').then((module) => module.MapStage), {
  ssr: false,
  loading: () => <MapStageLoadingFallback />,
});

function MapStageLoadingFallback() {
  const { t } = useI18n();
  return (
    <MapStageSkeleton
      ariaLabel={t('mapStageLoader.aria')}
      status={
        <p className="map-loading-panel map-skeleton-status" role="status">
          {t('mapStageLoader.loading')}
        </p>
      }
    />
  );
}

export function MapStageLoader() {
  return <LazyMapStage />;
}
