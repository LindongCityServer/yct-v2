import type {
  MapGeometry,
  MapMarkerSpatialMetadata,
  LocalizedLabelMap,
  PoiCategory,
  TileFreshness,
  TileProviderDescriptor,
  TransitLine,
  TransitOperationStatus,
  TransitStation,
  TransportMode,
  YctProfileId,
} from './domain';
import type { LdpassClientSessionResponse } from './ldpass';

export interface TileProvider {
  id: string;
  name: string;
  describe(profileId: YctProfileId): Promise<TileProviderDescriptor>;
  getTileTemplate(profileId: YctProfileId): Promise<string>;
  getAttribution(profileId: YctProfileId): Promise<string | null>;
  getFreshness?(profileId: YctProfileId): Promise<TileFreshness>;
}

export interface MapMarkerSnapshot {
  fetchedAt: string;
  markers: Array<{
    id: string;
    label: string;
    localizedLabels?: LocalizedLabelMap;
    categoryId?: string;
    geometry: MapGeometry;
    spatial?: MapMarkerSpatialMetadata;
    iconFileName?: string;
    symbolIcon?: string;
    accentColor?: string;
    description?: string;
    href?: string;
    imageUrls?: string[];
    /** @deprecated 兼容旧地图数据，值应等于 imageUrls 的第一项。 */
    imageUrl?: string;
    parentLabel?: string;
    secondaryLabel?: string;
    parentMarkerId?: string;
    floorLabel?: string;
    boundRegionMarkerIds?: string[];
    openingHours?: string;
    address?: string;
    addressRoadMarkerId?: string;
    /** 地铁出入口可选绑定的接驳路径（独立线性 POI）。 */
    accessPathMarkerId?: string;
    facilities?: Array<{
      symbolIcon: string;
      description: string;
    }>;
    playerLocation?: MapPlayerLocationMetadata;
    /** 交通对象的运营状态；closed 仅作路线几何锚点，公开地图默认不渲染。 */
    transitOperationStatus?: TransitOperationStatus;
    /**
     * 线路标记的交通方式（仅 `categoryId === 'transit-line'` 的标记有值）。
     * 渲染端据此决定默认可见性、线宽与站点类别，不再从标记 id 前缀反推。
     */
    transitLineMode?: Exclude<TransportMode, 'walk'>;
    transitLineSegments?: Array<{
      coordinates: Array<[number, number]>;
      operationStatus: 'operating' | 'planned';
    }>;
  }>;
}

export interface MapPlayerLocationMetadata {
  serverAccountName: string;
  avatarUrl?: string;
  presence: 'online' | 'offline';
  isCurrentAccount: boolean;
  observedAt: string;
  lastSeenAt: string;
  /** BDSLM-compatible marker rotation in radians, when the source exposes it. */
  rotationRadians?: number;
  /** Player-facing heading in degrees. 0 is north (-Z), negative values turn east. */
  heading?: number;
}

export interface MarkerProvider {
  id: string;
  name: string;
  fetchMarkers(profileId: YctProfileId): Promise<MapMarkerSnapshot>;
  fetchCategories?(profileId: YctProfileId): Promise<PoiCategory[]>;
}

export interface TransitDataProvider {
  id: string;
  name: string;
  fetchLines(profileId: YctProfileId): Promise<TransitLine[]>;
  fetchStations(profileId: YctProfileId): Promise<TransitStation[]>;
}

export interface LoginRedirectInput {
  redirectUri: string;
  state: string;
}

export interface ClientSessionInput {
  clientId: string;
  cookieHeader?: string;
}

export interface IdentityProvider {
  id: string;
  name: string;
  buildLoginUrl(input: LoginRedirectInput): Promise<string>;
  readClientSession(input: ClientSessionInput): Promise<LdpassClientSessionResponse>;
}
