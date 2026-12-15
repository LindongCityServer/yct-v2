import { MapNavigationLoader } from '../../../components/map-navigation-loader';
import { getPageMetadata } from '../../../lib/site-metadata';

export const dynamic = 'force-dynamic';

export async function generateMetadata() {
  return getPageMetadata('navigate');
}

export default function MapNavigatePage() {
  return <MapNavigationLoader />;
}
