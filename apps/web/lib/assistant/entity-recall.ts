import { matchEntityNames, normalizeEntityText } from './entity-normalize';

/**
 * 实体召回的类型约束。
 *
 * 用户写“花城广场地铁站”时，“地铁站”是实体名的一部分，不是普通文本：
 * 它同时限定了要查的实体类别。地图里同名的公交站和地铁站是两个对象，
 * 不约束类别就会把两者混在一起回答。
 */
export type AssistantEntityCategory = 'metro-station' | 'bus-stop' | 'railway-station' | 'parking';

interface EntityTypeRule {
  suffix: string;
  category: AssistantEntityCategory;
  label: string;
  categoryIds: string[];
}

const entityTypeRules: EntityTypeRule[] = [
  {
    suffix: '地铁站',
    category: 'metro-station',
    label: '地铁站',
    categoryIds: ['metro-station'],
  },
  { suffix: '公交站', category: 'bus-stop', label: '公交站', categoryIds: ['bus-stop'] },
  {
    suffix: '火车站',
    category: 'railway-station',
    label: '火车站',
    categoryIds: ['railway-station'],
  },
  { suffix: '停车场', category: 'parking', label: '停车场', categoryIds: ['parking'] },
];

export interface AssistantEntityTypeConstraint {
  /** 用户原句里带类型后缀的完整实体名，例如“花城广场地铁站”。 */
  term: string;
  /** 去掉类型后缀的名称，例如“花城广场”。 */
  baseName: string;
  category: AssistantEntityCategory;
  label: string;
  categoryIds: string[];
}

/** 这些前缀说明类型词是在描述“有什么”，不是实体名后缀，不能据此约束类别。 */
const categoryPhrasePrefixPattern =
  /(?:有|有没有|哪些|哪个|这个|那个|这些|那些|附近|周边|周围|什么)$/u;
const entityPrefixPattern = /^[\p{Script=Han}A-Za-z0-9·]{2,10}$/u;

/**
 * 识别“X地铁站/公交站/火车站/停车场”这类带类型后缀的实体。
 *
 * 只有后缀紧跟在实体名后面才返回约束；像“附近有停车场吗”里的“停车场”
 * 是类别词，交给地点分类检索，不在这里把“有”当成实体名。
 */
export function detectEntityTypeConstraint(
  query: string,
): AssistantEntityTypeConstraint | undefined {
  const compact = query.replace(/[\s\u3000]+/gu, '');
  for (const rule of entityTypeRules) {
    let index = compact.indexOf(rule.suffix);
    while (index >= 0) {
      const rawPrefix = compact
        .slice(0, index)
        .replace(/^(?:请问|问一下|我想问|想问|麻烦问一下|麻烦问下)/u, '')
        .replace(/[，。！？?、；;：:（）()]/gu, '')
        .replace(/^(?:去|到|在)/u, '');
      if (
        rawPrefix.length >= 2 &&
        rawPrefix.length <= 10 &&
        entityPrefixPattern.test(rawPrefix) &&
        !categoryPhrasePrefixPattern.test(rawPrefix)
      ) {
        return {
          term: `${rawPrefix}${rule.suffix}`,
          baseName: rawPrefix,
          category: rule.category,
          label: rule.label,
          categoryIds: rule.categoryIds,
        };
      }
      index = compact.indexOf(rule.suffix, index + rule.suffix.length);
    }
  }
  return undefined;
}

/**
 * 只有带疑问/检索意图的句子才允许“一个错别字”的模糊实体兜底。
 * “万达广场”“中心站”这种裸实体名一旦允许近名，就会被“飞达广场”
 * “松山湖会展中心”填满引用，零结果结论不再可信。
 */
export function allowsFuzzyEntityRecall(query: string): boolean {
  return /怎么|怎样|如何|哪|什么|几点|多少|附近|周边|周围|有哪些|有没有|吗|呢|换乘|路线|首班|末班|多久/u.test(
    query,
  );
}

/** 裸实体名：去掉标点后只剩一个短名称，没有疑问词或类别词。 */
/** “那个/这条/刚才”这类追问没有实体名，只能靠上下文接地，不能拿近名地点凑数。 */
export function isAnaphoricEntityQuery(query: string): boolean {
  return /^(?:那个|这个|这条|那条|那辆|这辆|刚才|刚刚|它)/u.test(
    query.replace(/[\s\u3000，。！？?、；;：:（）()]/gu, ''),
  );
}

/**
 * 裸实体名查询：短句且没有明确类别词。
 * 类别词（停车场/超市/医院/工厂）由调用方显式关闭严格模式，走宽召回；
 * 公告、服务、FAQ、站点也由各自调用方关闭，避免误杀正文命中。
 */
export function isBareEntityQuery(query: string): boolean {
  const compact = query.replace(/[\s\u3000，。！？?、；;：:（）()]/gu, '');
  return compact.length >= 2 && compact.length <= 12;
}

const categoryLabels: Record<string, string> = {
  'metro-station': '地铁站',
  'bus-stop': '公交站',
  'railway-station': '火车站',
  parking: '停车场',
};

export interface EntityCategoryCandidate {
  label: string;
  categoryId?: string;
  description?: string;
}

export interface EntityTypeDisambiguation {
  note: string;
  /** 需要优先加入引用的同名词条：用户点名的对象 + 同名另一类别对象。 */
  candidates: EntityCategoryCandidate[];
}

function matchesCategory(
  candidate: EntityCategoryCandidate,
  constraint: AssistantEntityTypeConstraint,
): boolean {
  return constraint.categoryIds.includes(candidate.categoryId ?? '');
}

function describeCategory(candidate: EntityCategoryCandidate): string {
  const id = candidate.categoryId ?? '';
  return categoryLabels[id] ?? id ?? '未标注类别';
}

/**
 * 同名不同类型消歧：回答里先说明“点名的对象是什么、同名对象是什么”，
 * 再让模型基于结构化实体回答，而不是照抄某条 POI 描述。
 */
export function buildEntityTypeDisambiguation(input: {
  constraint: AssistantEntityTypeConstraint;
  markers: EntityCategoryCandidate[];
  lines?: Array<{ name: string; stationNames: string[] }>;
}): EntityTypeDisambiguation {
  const { constraint, markers, lines = [] } = input;
  const candidates: EntityCategoryCandidate[] = [];
  const notes: string[] = [];

  const exact = markers.find((marker) => marker.label === constraint.term);
  if (exact) {
    candidates.push(exact);
    if (!matchesCategory(exact, constraint)) {
      notes.push(
        `「${constraint.term}」在站内登记为${describeCategory(exact)}，不是${constraint.label}。`,
      );
    }
  } else {
    notes.push(`站内没有找到与「${constraint.term}」完全同名的地点，不能用近名地点代替。`);
  }

  const sameBase = markers.filter((marker) => marker.label === constraint.baseName);
  for (const marker of sameBase) {
    if (candidates.some((candidate) => candidate.label === marker.label)) {
      continue;
    }
    candidates.push(marker);
  }
  const desiredSameBase = sameBase.filter((marker) => matchesCategory(marker, constraint));
  if (desiredSameBase.length > 0) {
    const lineNames = lines
      .filter((line) => line.stationNames.includes(constraint.baseName))
      .map((line) => line.name);
    const suffix = lineNames.length > 0 ? `（${lineNames.join('、')}）` : '';
    notes.push(
      `同名${constraint.label}是「${constraint.baseName}」${suffix}，与「${constraint.term}」不是同一个对象。`,
    );
  }

  return { note: notes.join(''), candidates };
}

/**
 * 没有精确命中时，只返回一条近名候选供模型说明“不是同一对象”。
 * 近名绝不参与打分或引用排序，避免把无关地点当成答案。
 */
export function findSimilarEntityName(query: string, names: Iterable<string>): string | undefined {
  const normalizedQuery = normalizeEntityText(query);
  const candidates = [...new Set(names)].filter(
    (name) => name.trim().length >= 2 && name.trim() !== query.trim(),
  );
  const matches = matchEntityNames(
    normalizedQuery,
    candidates.map((name) => ({ name })),
  );
  return matches.find((match) => match.kind === 'fuzzy')?.name;
}
