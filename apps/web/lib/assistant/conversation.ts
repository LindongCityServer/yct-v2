import type { AssistantChatMessage } from './chat';
import type { AssistantReference } from './retrieval';

export const maximumMessages = 8;
export const maximumMessageLength = 2000;
export const maximumTotalLength = 8000;
export const maximumPreviousReferences = 6;

export interface AssistantPreviousReference {
  title: string;
  source: string;
  snippet?: string;
  href?: string;
}

/**
 * 从最新消息往旧回填预算。旧实现从最旧开始累加，超预算后 break，会把当前问题丢掉。
 * 最新一条用户问题先预留，避免它被末尾超长 assistant 回答挤出窗口。
 */
export function normalizeMessages(value: unknown): AssistantChatMessage[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const normalized: AssistantChatMessage[] = [];
  for (const item of value.slice(-maximumMessages)) {
    if (!item || typeof item !== 'object') {
      continue;
    }

    const role = (item as { role?: unknown }).role;
    const content = (item as { content?: unknown }).content;
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') {
      continue;
    }

    const normalizedContent = sanitizeConversationText(content, maximumMessageLength);
    if (normalizedContent) {
      normalized.push({ role, content: normalizedContent });
    }
  }

  if (normalized.length === 0) {
    return [];
  }

  let latestUserIndex = -1;
  for (let index = normalized.length - 1; index >= 0; index -= 1) {
    if (normalized[index]?.role === 'user') {
      latestUserIndex = index;
      break;
    }
  }

  if (latestUserIndex < 0) {
    return [];
  }

  // 最新问题先预留；再从它之前的一条往旧回填，绝不把后续尾部消息排到当前问题之后。
  let firstSelectedIndex = latestUserIndex;
  let totalLength = normalized[latestUserIndex]!.content.length;
  for (let index = latestUserIndex - 1; index >= 0; index -= 1) {
    const message = normalized[index]!;
    if (totalLength + message.content.length > maximumTotalLength) {
      // 从新往旧遇到第一条放不下的消息即可停止；继续跳过它会留下断裂的对话片段。
      break;
    }
    totalLength += message.content.length;
    firstSelectedIndex = index;
  }

  return normalized.slice(firstSelectedIndex, latestUserIndex + 1);
}

/** 只接收上一轮引用的最小展示字段；不信任浏览器传入的 id、正文或任意深层对象。 */
export function normalizePreviousReferences(value: unknown): AssistantPreviousReference[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const references: AssistantPreviousReference[] = [];
  const seen = new Set<string>();
  for (const item of value.slice(-maximumPreviousReferences * 2)) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const candidate = item as Partial<AssistantReference>;
    const title = sanitizeConversationText(candidate.title ?? '', 160);
    const source = sanitizeConversationText(candidate.source ?? '', 60);
    if (!title || !source) {
      continue;
    }
    const key = `${source}:${title}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    references.push({
      title,
      source,
      snippet: sanitizeConversationText(candidate.snippet ?? '', 500) || undefined,
      href: sanitizeConversationText(candidate.href ?? '', 500) || undefined,
    });
    if (references.length >= maximumPreviousReferences) {
      break;
    }
  }
  return references;
}

/**
 * 追问“它/这条/刚才那个”时，把上一轮实体名称补进检索词。
 * 只补名称，不把上一轮整段回答重新检索，避免旧问题盖过当前问题。
 *
 * 只以“最新一条用户问题”判断是否追问：旧实现把最近两条用户消息拼在一起，
 * 前一条里出现“末班/附近”就会把上一轮实体塞进完全不同的话题。
 */
export function buildGroundedRetrievalQuery(
  messages: AssistantChatMessage[],
  previousReferences: AssistantPreviousReference[],
): string {
  const userMessages = messages.filter((message) => message.role === 'user');
  const base = userMessages.at(-1)?.content ?? '';
  if (!base || previousReferences.length === 0 || !isFollowUpReferenceQuery(base)) {
    return base;
  }

  const entityNames = previousReferences
    .slice(-4)
    .map((reference) => reference.title.replace(/\s*发车时刻$/u, '').trim())
    .filter(Boolean);
  return [base, ...entityNames].join(' ');
}

/** 明确的指代词/追问语气；单字“其”在“其实/其中/其他”里太常见，不能作为追问信号。 */
const explicitReferencePattern =
  /它|他|她|这个|那个|这条|那条|这班|那班|这家|那家|这里|那里|这站|那站|刚才|刚刚|上面|前面|上述|该线|该站|该地点|该班次/u;
const followUpTailPattern = /呢[？?]?$|还有(?:吗|没有|别的|哪些|哪几班)|然后呢/u;
const nearbyReferencePattern = /附近|周边|周围|沿线|沿途/u;
/** “机场附近/临东站周边”这类带明确锚点的问法不是追问，不能继承上一轮实体。 */
const anchoredNearbyPattern =
  /(?:^|[，。！？?、；;：:\s])[^，。！？?、；;：:\s]{2,12}(?:附近|周边|周围|沿线|沿途)/u;

export function isFollowUpReferenceQuery(query: string): boolean {
  const text = query.trim();
  if (!text) {
    return false;
  }
  if (explicitReferencePattern.test(text)) {
    return true;
  }
  if (followUpTailPattern.test(text)) {
    return true;
  }
  // 没有显式锚点的“附近/沿线”才视为指代上一轮对象。
  return nearbyReferencePattern.test(text) && !anchoredNearbyPattern.test(text);
}

function sanitizeConversationText(value: string, maximumLength: number): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, maximumLength);
}
