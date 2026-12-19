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
      loadingLabel={t('mapStageLoader.loading')}
    />
  );
}

export function MapStageLoader() {
  return <LazyMapStage />;
}
