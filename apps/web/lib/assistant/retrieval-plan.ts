/**
 * 预检索来源裁剪：按问题意图只读需要的数据源。
 * 班次/时刻问题不需要 Wiki、社交动态和地图 POI；
 * 公告问题不需要 Wiki 和社交动态。这样既降低首字延迟，也减少无关上下文。
 */
export interface RetrievalSourcePlan {
  wiki: boolean;
  social: boolean;
  markers: boolean;
  categories: boolean;
  administrativeAreas: boolean;
  services: boolean;
}

const fullPlan: RetrievalSourcePlan = {
  wiki: true,
  social: true,
  markers: true,
  categories: true,
  administrativeAreas: true,
  services: true,
};

const timetablePattern = /首班|末班|发车|时刻|几点|多久一班|几分钟一班|班次|timetable|departure/iu;
const routePattern = /怎么走|怎么去|怎么到|路线|换乘|途经|前往|导航/u;
const announcementPattern = /停运|停开|调整|绕行|改道|施工|封路|限行|公告|通知/u;
const wikiPattern = /wiki|维基|历史|由来|来历/iu;
const nearbyPattern = /附近|周边|周围|离.*最近|沿线|沿途/u;

export type RetrievalQueryKind =
  'timetable' | 'nearby' | 'route' | 'announcement' | 'wiki' | 'general';

export function classifyRetrievalQuery(input: {
  query: string;
  nearbyIntent?: boolean;
  scheduleDomain?: 'transit' | 'travel';
}): RetrievalQueryKind {
  const query = input.query;
  if (
    timetablePattern.test(query) &&
    (input.scheduleDomain !== 'travel' || /首班|末班|发车|时刻/u.test(query))
  ) {
    return 'timetable';
  }
  if (input.nearbyIntent || nearbyPattern.test(query)) {
    return 'nearby';
  }
  if (routePattern.test(query)) {
    return 'route';
  }
  if (announcementPattern.test(query)) {
    return 'announcement';
  }
  if (wikiPattern.test(query)) {
    return 'wiki';
  }
  return 'general';
}

/** 返回本轮需要读取的数据源；未列出的来源直接跳过，不再为泛问题读取全部语料。 */
export function planRetrievalSources(input: {
  query: string;
  nearbyIntent?: boolean;
  scheduleDomain?: 'transit' | 'travel';
}): RetrievalSourcePlan {
  switch (classifyRetrievalQuery(input)) {
    case 'timetable':
      return {
        wiki: false,
        social: false,
        markers: false,
        categories: false,
        administrativeAreas: false,
        services: false,
      };
    case 'nearby':
      return {
        ...fullPlan,
        wiki: false,
        social: false,
      };
    case 'route':
      return {
        ...fullPlan,
        wiki: false,
        social: false,
        services: false,
      };
    case 'announcement':
      return {
        ...fullPlan,
        wiki: false,
        social: false,
        categories: false,
      };
    case 'wiki':
      return {
        ...fullPlan,
        social: false,
        markers: false,
        categories: false,
        administrativeAreas: false,
        services: false,
      };
    default:
      return fullPlan;
  }
}
