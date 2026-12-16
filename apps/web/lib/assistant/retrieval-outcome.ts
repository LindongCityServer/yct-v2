import { normalizeSearchText } from '../text-search';

/**
 * 检索结果状态：让“真没有”“名称相近”“需要澄清”“数据源降级”分开表达，
 * 不再全部压成一句“没有查到”或一堆无关引用。
 */
export type AssistantRetrievalOutcome =
  'found' | 'empty' | 'name_similar' | 'clarification' | 'degraded' | 'unavailable';

/** 口语里的“那个广场/哪个商场”没有唯一对象，需要先澄清。 */
const vagueCategoryPattern =
  /(?:那个|这个|哪个|哪一个|哪一个)(广场|公园|商场|车站|超市|医院|酒店|餐厅|景点|停车场)/u;

export interface ClarificationState {
  category: string;
  candidates: string[];
}

/** 识别含糊指代，并从同类地点中给出最多 3 个候选。 */
export function detectClarificationState(
  query: string,
  labels: string[],
): ClarificationState | undefined {
  const match = vagueCategoryPattern.exec(query);
  const category = match?.[1];
  if (!category) {
    return undefined;
  }
  const candidates = [...new Set(labels)]
    .filter((label) => label !== category && label.includes(category))
    .slice(0, 3);
  return candidates.length > 0 ? { category, candidates } : undefined;
}

/** 名称相近但不相同：按二元片段重合度判断，供“不是同一对象”提示使用。 */
export function findSimilarEntityNames(query: string, names: string[], limit = 3): string[] {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length < 2) {
    return [];
  }
  const queryGrams = new Set<string>();
  for (let index = 0; index + 2 <= normalizedQuery.length; index += 1) {
    queryGrams.add(normalizedQuery.slice(index, index + 2));
  }
  if (queryGrams.size === 0) {
    return [];
  }

  return [...new Set(names)]
    .filter((name) => {
      const normalizedName = normalizeSearchText(name);
      return normalizedName.length >= 2 && !normalizedName.includes(normalizedQuery);
    })
    .map((name) => {
      const normalizedName = normalizeSearchText(name);
      let overlap = 0;
      for (let index = 0; index + 2 <= normalizedName.length; index += 1) {
        if (queryGrams.has(normalizedName.slice(index, index + 2))) {
          overlap += 1;
        }
      }
      return { name, score: overlap / queryGrams.size };
    })
    .filter((entry) => entry.score >= 0.5)
    .sort((left, right) => right.score - left.score || left.name.length - right.name.length)
    .slice(0, limit)
    .map((entry) => entry.name);
}

/** 检索层决定话术骨架，模型只负责把它说自然；降级/超时禁止说“没有收录”。 */
export function buildOutcomeGuidance(input: {
  outcome: AssistantRetrievalOutcome;
  similarNames?: string[];
  clarification?: ClarificationState;
  failedSources?: string[];
}): string {
  const failed = input.failedSources?.join('、');
  switch (input.outcome) {
    case 'degraded':
      return `本轮部分数据源${
        failed ? `（${failed}）` : ''
      }超时或不可用，但已取得部分资料：回答要说明资料可能不完整，不能说“站内没有收录”。`;
    case 'unavailable':
      return `本轮数据源${
        failed ? `（${failed}）` : ''
      }超时或不可用：明确告诉用户暂时无法检索、建议稍后重试，不能说“站内没有收录”。`;
    case 'name_similar':
      return `站内没有与问句完全同名的对象；相近名称是${
        input.similarNames?.join('、') ?? ''
      }。必须先说明“不是同一对象”，不要把它当作答案。`;
    case 'clarification':
      return `问句里的“${input.clarification?.category ?? '对象'}”不唯一：先问用户具体指哪一个，列出候选${
        input.clarification?.candidates.join('、') ?? ''
      }，不要直接给营业时间或结论。`;
    case 'empty':
      return '检索已完成且数据源正常，但没有匹配资料：只有这种情况下才能说“站内暂未收录/没有匹配”。';
    default:
      return '';
  }
}
