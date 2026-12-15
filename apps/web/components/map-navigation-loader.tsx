'use client';

import dynamic from 'next/dynamic';
import { Suspense } from 'react';
import { useI18n } from '../lib/client-i18n';

const LazyMapNavigationStage = dynamic(
  () => import('./map-navigation-stage').then((module) => module.MapNavigationStage),
  {
    ssr: false,
    loading: () => <NavigationLoadingFallback />,
  },
);

function NavigationLoadingFallback() {
  const { t } = useI18n();
  return (
    <main className="map-navigation-stage map-navigation-stage-loading">
      <div className="map-navigation-loading-panel" role="status">
        <span className="material-symbols-outlined" aria-hidden="true">
          route
        </span>
        <p>{t('map.navigation.loading')}</p>
      </div>
    </main>
  );
}

export function MapNavigationLoader() {
  return (
    <Suspense fallback={<NavigationLoadingFallback />}>
      <LazyMapNavigationStage />
    </Suspense>
  );
}
