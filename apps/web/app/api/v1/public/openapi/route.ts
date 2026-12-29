import {
  createPublicJsonResponse,
  publicApiPath,
  publicSiteUrl,
} from '../../../../../lib/public-api';

export const dynamic = 'force-dynamic';

export function GET() {
  return createPublicJsonResponse(buildOpenApiDocument(), { cacheSeconds: 3600 });
}

export function OPTIONS() {
  return createPublicJsonResponse(null);
}

function buildOpenApiDocument() {
  const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` });
  const localeParameter = {
    in: 'query',
    name: 'locale',
    required: false,
    schema: { type: 'string', enum: ['zh-CN', 'zh-Hant', 'en'] },
    description: '响应元数据使用的语言标识。业务实体会保留正式译名字段。',
  } as const;
  const successResponse = (data: Record<string, unknown>) => ({
    description: '请求成功。',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['data', 'meta'],
          properties: { data, meta: ref('PublicApiMeta') },
        },
      },
    },
  });
  const errorResponse = {
    description: '请求失败。',
    content: {
      'application/json': {
        schema: ref('PublicApiErrorResponse'),
      },
    },
  };

  return {
    openapi: '3.1.0',
    info: {
      title: '雨城通公共只读 API',
      version: '1.0.0',
      description:
        '面向搜索引擎、AI 助手和第三方只读客户端的稳定接口。仅返回已发布或明确公开的数据。',
    },
    servers: [{ url: publicSiteUrl(publicApiPath()) }],
    paths: {
      '/operations': {
        get: {
          operationId: 'listOperations',
          summary: '获取已发布运营内容',
          parameters: [localeParameter],
          responses: {
            '200': successResponse({ type: 'array', items: ref('OperationSummary') }),
          },
        },
      },
      '/operations/{id}': {
        get: {
          operationId: 'getOperation',
          summary: '获取单条已发布运营内容',
          parameters: [
            {
              in: 'path',
              name: 'id',
              required: true,
              schema: { type: 'string' },
            },
            localeParameter,
          ],
          responses: {
            '200': successResponse(ref('OperationDetail')),
            '404': { ...errorResponse, description: '内容不存在或当前未公开。' },
          },
        },
      },
      '/services': {
        get: {
          operationId: 'listServices',
          summary: '获取已发布服务目录',
          parameters: [localeParameter],
          responses: {
            '200': successResponse({ type: 'array', items: ref('ServiceEntryGroup') }),
          },
        },
      },
      '/transit/overview': {
        get: {
          operationId: 'getTransitOverview',
          summary: '获取已发布公共交通概览',
          parameters: [localeParameter],
          responses: { '200': successResponse(ref('TransitOverview')) },
        },
      },
      '/transit/stations': {
        get: {
          operationId: 'listTransitStationDetails',
          summary: '获取公开站内设施详情',
          parameters: [localeParameter],
          responses: {
            '200': successResponse({ type: 'array', items: ref('TransitStationDetail') }),
          },
        },
      },
      '/map/markers': {
        get: {
          operationId: 'listMapMarkers',
          summary: '获取公开地图地点和线路标记',
          parameters: [localeParameter],
          responses: {
            '200': successResponse(ref('MapMarkerSnapshot')),
            '502': { ...errorResponse, description: '地图标记源暂不可用。' },
          },
        },
      },
      '/map/nearby': {
        get: {
          operationId: 'queryNearbyMapMarkers',
          summary: '按距离查询某个地点周边标记',
          parameters: [
            localeParameter,
            queryParameter('markerId', '锚点标记 ID，与 marker 二选一。'),
            queryParameter('marker', '锚点标记名称。'),
            queryParameter('x', '锚点 X 坐标，与 z 一起使用时替代锚点标记。'),
            queryParameter('z', '锚点 Z 坐标。'),
            queryParameter('radius', '搜索半径，单位地图格，默认 200。'),
            queryParameter('category', '分类 ID 或分类名，多值用逗号分隔。'),
            queryParameter('limit', '返回条数上限，默认 20。'),
            {
              in: 'query',
              name: 'scope',
              required: false,
              schema: { type: 'string', enum: ['all', 'inside', 'outside'] },
            },
          ],
          responses: {
            '200': successResponse({
              type: 'object',
              properties: {
                anchor: { type: 'object' },
                radius: { type: 'number' },
                items: { type: 'array', items: ref('SpatialPlaceItem') },
              },
            }),
            '400': { ...errorResponse, description: '锚点缺失或没有可用坐标。' },
            '404': { ...errorResponse, description: '没有找到锚点。' },
            '502': { ...errorResponse, description: '地图标记源暂不可用。' },
          },
        },
      },
      '/map/along-line': {
        get: {
          operationId: 'queryAlongLineMapMarkers',
          summary: '按沿线里程查询线路沿线标记',
          parameters: [
            localeParameter,
            queryParameter('lineId', '线路 ID，与 line 二选一。'),
            queryParameter('line', '线路名称，例如“170路”。'),
            queryParameter('corridor', '标记到线路中心线的最大垂距，单位地图格，默认 300。'),
            queryParameter('from', '沿线里程起点，单位地图格。'),
            queryParameter('to', '沿线里程终点，单位地图格。'),
            queryParameter('category', '分类 ID 或分类名，多值用逗号分隔。'),
            queryParameter('limit', '返回条数上限，默认 30。'),
          ],
          responses: {
            '200': successResponse({
              type: 'object',
              properties: {
                line: { type: 'object' },
                corridor: { type: 'number' },
                items: { type: 'array', items: ref('SpatialPlaceItem') },
              },
            }),
            '404': { ...errorResponse, description: '线路不存在或缺少路线坐标。' },
            '502': { ...errorResponse, description: '地图标记源暂不可用。' },
          },
        },
      },
      '/map/route-plan': {
        get: {
          operationId: 'planMapRoute',
          summary: '规划两个地图地点之间的步行、打车与公共交通路线',
          parameters: [
            localeParameter,
            queryParameter('origin', '起点地点名称，与 originId 二选一。'),
            queryParameter('originId', '起点地点 ID。'),
            queryParameter('destination', '终点地点名称，与 destinationId 二选一。'),
            queryParameter('destinationId', '终点地点 ID。'),
            queryParameter('modes', '允许的交通方式，多值用逗号分隔，例如 walk,bus,metro。'),
            queryParameter('limit', '返回方案数上限，默认 5，最大 10。'),
            queryParameter('time', '出行时刻，格式 HH:mm；缺省为当前时刻。'),
            queryParameter('timeMode', '时间口径：departure（默认）或 arrival。'),
          ],
          responses: {
            '200': successResponse(ref('MapRoutePlanResult')),
            '400': { ...errorResponse, description: '缺少起点或终点参数。' },
            '404': { ...errorResponse, description: '地点不存在或匹配到多个地点。' },
            '502': { ...errorResponse, description: '地图快照暂不可用。' },
          },
        },
      },
      '/travel/schedules': {
        get: {
          operationId: 'queryTravelSchedules',
          summary: '查询公开班次',
          parameters: [
            localeParameter,
            queryParameter('q', '按线路、车次或文本搜索。'),
            queryParameter('stationName', '筛选经过的站点。'),
            queryParameter('from', '筛选起点。'),
            queryParameter('to', '筛选终点。'),
            queryParameter('date', '服务日期，格式为 YYYY-MM-DD。'),
            {
              in: 'query',
              name: 'serviceKind',
              required: false,
              schema: {
                type: 'string',
                enum: ['all', 'coach', 'ferry', 'flight', 'railway', 'custom'],
              },
            },
            {
              in: 'query',
              name: 'timeScope',
              required: false,
              schema: { type: 'string', enum: ['all', 'upcoming', 'past'] },
            },
          ],
          responses: { '200': successResponse(ref('TravelScheduleQueryResult')) },
        },
      },
    },
    components: {
      schemas: {
        PublicApiMeta: {
          type: 'object',
          required: ['apiVersion', 'generatedAt', 'sourceStatus', 'locale', 'timezone'],
          properties: {
            apiVersion: { type: 'string', const: 'v1' },
            generatedAt: { type: 'string', format: 'date-time' },
            sourceStatus: {
              type: 'string',
              enum: ['ready', 'not_configured', 'unavailable'],
            },
            message: { type: 'string' },
            locale: { type: 'string', enum: ['zh-CN', 'zh-Hant', 'en'] },
            timezone: { type: 'string', const: 'Asia/Shanghai' },
            asOf: { type: 'string', format: 'date-time' },
            canonicalUrl: { type: 'string', format: 'uri' },
          },
        },
        PublicApiErrorResponse: {
          type: 'object',
          required: ['error', 'meta'],
          properties: {
            error: { $ref: '#/components/schemas/PublicApiError' },
            meta: { $ref: '#/components/schemas/PublicApiMeta' },
          },
        },
        PublicApiError: {
          type: 'object',
          required: ['code', 'message'],
          properties: {
            code: { type: 'string', enum: ['not_found', 'source_unavailable'] },
            message: { type: 'string' },
          },
        },
        OperationSummary: {
          type: 'object',
          required: ['id', 'title'],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
            status: { type: 'string' },
            publishedAt: { type: 'string', format: 'date-time' },
            canonicalUrl: { type: 'string', format: 'uri' },
            tags: { type: 'array', items: { type: 'string' } },
            iiiaRating: {
              type: 'string',
              description: '可选的运营内容自评 AI 参与指数（IIIA 1.1），如 IIIA4、IIIA13 或 IIIA4*。',
              example: 'IIIA4',
            },
          },
          additionalProperties: true,
        },
        OperationDetail: {
          allOf: [
            { $ref: '#/components/schemas/OperationSummary' },
            {
              type: 'object',
              properties: {
                markdown: { type: 'string' },
                sourceKind: { type: 'string' },
              },
            },
          ],
        },
        ServiceEntry: {
          type: 'object',
          required: [
            'id',
            'title',
            'categoryId',
            'icon',
            'href',
            'openMode',
            'status',
            'sortOrder',
          ],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            description: { type: 'string' },
            categoryId: { type: 'string' },
            icon: { type: 'string' },
            href: { type: 'string', format: 'uri-reference' },
            openMode: { type: 'string', enum: ['same_tab', 'new_tab'] },
            status: { type: 'string' },
            sortOrder: { type: 'integer' },
            publishedAt: { type: 'string', format: 'date-time' },
          },
          additionalProperties: true,
        },
        ServiceEntryGroup: {
          type: 'object',
          required: ['categoryId', 'title', 'items'],
          properties: {
            categoryId: { type: 'string' },
            title: { type: 'string' },
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/ServiceEntry' },
            },
          },
        },
        TransitOverview: {
          type: 'object',
          required: ['lines'],
          properties: {
            lines: { type: 'array', items: { type: 'object', additionalProperties: true } },
            stations: { type: 'array', items: { type: 'object', additionalProperties: true } },
            sourceFiles: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: true,
        },
        TransitStationDetail: {
          type: 'object',
          required: [
            'sourceId',
            'lineName',
            'stationName',
            'layers',
            'facilities',
            'transfers',
            'exits',
          ],
          properties: {
            sourceId: { type: 'string' },
            lineName: { type: 'string' },
            stationName: { type: 'string' },
            layers: { type: 'array', items: { type: 'object', additionalProperties: true } },
            facilities: { type: 'array', items: { type: 'object', additionalProperties: true } },
            transfers: { type: 'array', items: { type: 'object', additionalProperties: true } },
            exits: { type: 'array', items: { type: 'object', additionalProperties: true } },
            surroundingStationNames: { type: 'array', items: { type: 'string' } },
          },
          additionalProperties: true,
        },
        MapMarkerSnapshot: {
          type: 'object',
          required: ['fetchedAt', 'markers', 'iconBaseUrl'],
          properties: {
            fetchedAt: { type: 'string', format: 'date-time' },
            iconBaseUrl: { type: 'string', format: 'uri-reference' },
            markers: { type: 'array', items: { $ref: '#/components/schemas/MapMarker' } },
          },
        },
        MapMarker: {
          type: 'object',
          required: ['id', 'label', 'geometry'],
          properties: {
            id: { type: 'string' },
            label: { type: 'string' },
            categoryId: { type: 'string' },
            geometry: { type: 'object', additionalProperties: true },
            description: { type: 'string' },
            href: { type: 'string', format: 'uri-reference' },
            imageUrls: { type: 'array', items: { type: 'string', format: 'uri-reference' } },
            transitOperationStatus: { type: 'string', enum: ['operating', 'planned', 'closed'] },
          },
          additionalProperties: true,
        },
        SpatialPlaceItem: {
          type: 'object',
          required: ['id', 'label', 'distance'],
          properties: {
            id: { type: 'string' },
            label: { type: 'string' },
            categoryId: { type: 'string' },
            categoryLabel: { type: 'string' },
            address: { type: 'string' },
            description: { type: 'string' },
            href: { type: 'string', format: 'uri-reference' },
            distance: {
              type: 'number',
              description: '到中心点或线路中心线的垂距，单位地图格。',
            },
            mileage: {
              type: 'number',
              description: '沿线搜索时从线路起点算起的里程，单位地图格。',
            },
          },
          additionalProperties: false,
        },
        MapRoutePlanResult: {
          type: 'object',
          required: [
            'origin',
            'destination',
            'timeMode',
            'requestedTime',
            'options',
            'searchedMarkerCount',
            'sourceStatus',
          ],
          properties: {
            origin: { $ref: '#/components/schemas/MapRoutePlanEndpoint' },
            destination: { $ref: '#/components/schemas/MapRoutePlanEndpoint' },
            timeMode: { type: 'string', enum: ['departure', 'arrival'] },
            requestedTime: { type: 'string', description: '本次规划使用的时刻，格式 HH:mm。' },
            options: { type: 'array', items: ref('MapRoutePlanOption') },
            searchedMarkerCount: { type: 'number' },
            asOf: { type: 'string', format: 'date-time' },
            sourceStatus: { type: 'string', enum: ['ready', 'unavailable'] },
            mapUrl: {
              type: 'string',
              format: 'uri-reference',
              description: '打开地图并自动重建最佳方案的站内深链。',
            },
          },
          additionalProperties: false,
        },
        MapRoutePlanEndpoint: {
          type: 'object',
          required: ['label', 'coordinate'],
          properties: {
            id: { type: 'string' },
            label: { type: 'string' },
            coordinate: {
              type: 'array',
              items: { type: 'number' },
              minItems: 2,
              maxItems: 2,
            },
            categoryId: { type: 'string' },
          },
          additionalProperties: false,
        },
        MapRoutePlanOption: {
          type: 'object',
          required: [
            'id',
            'title',
            'summary',
            'modes',
            'estimatedMinutes',
            'estimatedDistance',
            'walkingDistance',
            'transferCount',
            'note',
            'steps',
          ],
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            summary: { type: 'string' },
            modes: { type: 'array', items: { type: 'string' } },
            estimatedMinutes: { type: 'number' },
            estimatedDistance: { type: 'number' },
            walkingDistance: { type: 'number' },
            transferCount: { type: 'number' },
            serviceLabels: { type: 'array', items: { type: 'string' } },
            fare: { type: 'object', additionalProperties: true },
            note: { type: 'string' },
            scheduleStatus: { type: 'string', enum: ['scheduled', 'estimated'] },
            departureTime: { type: 'string', description: '从起点出发时刻，格式 HH:mm。' },
            departureDayOffset: { type: 'number' },
            boardTime: { type: 'string', description: '上车站实际发车时刻，格式 HH:mm。' },
            boardDayOffset: { type: 'number' },
            arrivalTime: { type: 'string', description: '到达终点时刻，格式 HH:mm。' },
            arrivalDayOffset: { type: 'number' },
            waitMinutes: { type: 'number', description: '等待上车分钟数。' },
            rideMinutes: { type: 'number', description: '车上分钟数。' },
            steps: { type: 'array', items: ref('MapRoutePlanStep') },
            mapUrl: { type: 'string', format: 'uri-reference' },
          },
          additionalProperties: false,
        },
        MapRoutePlanStep: {
          type: 'object',
          required: ['kind', 'label'],
          properties: {
            kind: { type: 'string' },
            label: { type: 'string' },
            role: { type: 'string' },
            details: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
          additionalProperties: false,
        },
        TravelScheduleQueryResult: {
          type: 'object',
          required: ['services', 'trips', 'stationOptions', 'sourceFiles'],
          properties: {
            services: { type: 'array', items: { type: 'object', additionalProperties: true } },
            trips: { type: 'array', items: { type: 'object', additionalProperties: true } },
            stationOptions: { type: 'array', items: { type: 'string' } },
            sourceFiles: { type: 'array', items: { type: 'string' } },
            serviceDate: { type: 'string', format: 'date' },
            notice: { type: 'string' },
          },
          additionalProperties: true,
        },
      },
    },
  };
}

function queryParameter(name: string, description: string) {
  return {
    in: 'query',
    name,
    required: false,
    schema: { type: 'string' },
    description,
  } as const;
}
