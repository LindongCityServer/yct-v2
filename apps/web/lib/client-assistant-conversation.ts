import type { AssistantReference } from './assistant/retrieval';
import type { AssistantToolCard } from './assistant/tools/types';

export interface AssistantConversationMessage {
  role: 'user' | 'assistant';
  content: string;
  references?: AssistantReference[];
  cards?: AssistantToolCard[];
}

export interface AssistantConversationState {
  history: AssistantConversationMessage[];
  followUps: string[];
  /** 本对话是否已经看过问一问彩蛋，新对话时重置。 */
  easterEggSeen: boolean;
}

const storageKey = 'yct.assistant.conversation.v1';
const maximumMessages = 20;
const maximumContentLength = 4000;
const maximumReferences = 10;
const maximumCards = 4;
const maximumFollowUps = 6;

const createEmptyState = (): AssistantConversationState => ({
  history: [],
  followUps: [],
  easterEggSeen: false,
});

/**
 * 问一问对话保存在本地，刷新、误关页面后还能继续。
 * 只保存问答内容和引用入口，不保存模型 Key（Key 仍在会话存储里）。
 */
export function readAssistantConversation(): AssistantConversationState {
  if (typeof window === 'undefined') {
    return createEmptyState();
  }

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) {
      return createEmptyState();
    }

    const parsed = JSON.parse(raw) as {
      version?: unknown;
      history?: unknown;
      followUps?: unknown;
      easterEggSeen?: unknown;
    };
    if (parsed.version !== 1 || !Array.isArray(parsed.history)) {
      return createEmptyState();
    }

    return {
      history: parsed.history.slice(-maximumMessages).flatMap(normalizeMessage),
      followUps: Array.isArray(parsed.followUps)
        ? parsed.followUps
            .filter((item): item is string => typeof item === 'string')
            .map((item) => item.trim().slice(0, 40))
            .filter(Boolean)
            .slice(0, maximumFollowUps)
        : [],
      easterEggSeen: parsed.easterEggSeen === true,
    };
  } catch {
    return createEmptyState();
  }
}

export function writeAssistantConversation(state: AssistantConversationState): void {
  if (typeof window === 'undefined') {
    return;
  }

  if (state.history.length === 0) {
    clearAssistantConversation();
    return;
  }

  const history = state.history.slice(-maximumMessages).map((message) => ({
    role: message.role,
    content: message.content.slice(0, maximumContentLength),
    references: message.references
      ?.slice(0, maximumReferences)
      .map((reference) => ({ ...reference, snippet: reference.snippet?.slice(0, 400) })),
    cards: message.cards?.slice(0, maximumCards),
  }));
  // 在输入框改词、换一批追问时会先清空追问项；此时保留仍属于同一回答的旧追问。
  const previous = readAssistantConversation();
  const followUps =
    state.followUps.length > 0
      ? state.followUps
      : lastAssistantContent(history) &&
          lastAssistantContent(history) === lastAssistantContent(previous.history)
        ? previous.followUps
        : [];

  try {
    window.localStorage.setItem(
      storageKey,
      JSON.stringify({
        version: 1,
        updatedAt: new Date().toISOString(),
        history,
        followUps: followUps.slice(0, maximumFollowUps),
        easterEggSeen: state.easterEggSeen === true,
      }),
    );
  } catch {
    // 存储空间不足或被禁用时不影响当前对话。
  }
}

export function clearAssistantConversation(): void {
  if (typeof window === 'undefined') {
    return;
  }

  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // 忽略存储异常。
  }
}

function lastAssistantContent(history: AssistantConversationMessage[]): string {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const message = history[index];
    if (message?.role === 'assistant') {
      return message.content;
    }
  }
  return '';
}

function normalizeMessage(value: unknown): AssistantConversationMessage[] {
  if (!value || typeof value !== 'object') {
    return [];
  }

  const candidate = value as {
    role?: unknown;
    content?: unknown;
    references?: unknown;
    cards?: unknown;
  };
  if (
    (candidate.role !== 'user' && candidate.role !== 'assistant') ||
    typeof candidate.content !== 'string'
  ) {
    return [];
  }

  const content = candidate.content.trim().slice(0, maximumContentLength);
  if (!content) {
    return [];
  }

  return [
    {
      role: candidate.role,
      content,
      references: normalizeReferences(candidate.references),
      cards: normalizeCards(candidate.cards),
    },
  ];
}

function normalizeCards(value: unknown): AssistantToolCard[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }
  const cards: AssistantToolCard[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const raw = item as Record<string, unknown>;
    if (raw.type === 'station' && typeof raw.name === 'string') {
      cards.push({
        type: 'station',
        name: raw.name.slice(0, 40),
        code: String(raw.code ?? '').slice(0, 8),
        pinyin: String(raw.pinyin ?? '').slice(0, 60),
        short: String(raw.short ?? '').slice(0, 60),
        city: String(raw.city ?? '').slice(0, 40),
        cityCode: String(raw.cityCode ?? '').slice(0, 12),
        province: String(raw.province ?? '').slice(0, 40),
        bureau: String(raw.bureau ?? '').slice(0, 40),
        tmis: String(raw.tmis ?? '').slice(0, 20),
        sameCityCount: Number.isFinite(raw.sameCityCount) ? Number(raw.sameCityCount) : 0,
        sameCityName: String(raw.sameCityName ?? '').slice(0, 40),
        source: String(raw.source ?? '铁路车站').slice(0, 40),
        snapshotVersion: String(raw.snapshotVersion ?? '').slice(0, 20),
      });
      continue;
    }
    if (raw.type === 'train' && typeof raw.trainCode === 'string') {
      const stops = Array.isArray(raw.stops) ? raw.stops : [];
      cards.push({
        type: 'train',
        trainCode: raw.trainCode.slice(0, 20),
        date: String(raw.date ?? '').slice(0, 10),
        from: String(raw.from ?? '').slice(0, 30),
        to: String(raw.to ?? '').slice(0, 30),
        depart: String(raw.depart ?? '').slice(0, 10),
        arrive: String(raw.arrive ?? '').slice(0, 10),
        trainType: String(raw.trainType ?? '').slice(0, 20),
        carType: String(raw.carType ?? '').slice(0, 30),
        runner: String(raw.runner ?? '').slice(0, 40),
        source: String(raw.source ?? '铁路').slice(0, 40),
        delaysKnown: raw.delaysKnown === true,
        stops: stops.slice(0, 80).map((stop) => {
          const row = stop && typeof stop === 'object' ? (stop as Record<string, unknown>) : {};
          return {
            station: String(row.station ?? '').slice(0, 30),
            arrive: String(row.arrive ?? '').slice(0, 10),
            depart: String(row.depart ?? '').slice(0, 10),
            stopTime: Number.isFinite(row.stopTime) ? Number(row.stopTime) : 0,
            delay: String(row.delay ?? '').slice(0, 20),
          };
        }),
      });
      continue;
    }
    if (raw.type === 'board' && typeof raw.stationName === 'string') {
      const rows = Array.isArray(raw.rows) ? raw.rows : [];
      cards.push({
        type: 'board',
        stationName: raw.stationName.slice(0, 30),
        stationCode: String(raw.stationCode ?? '').slice(0, 8),
        date: String(raw.date ?? '').slice(0, 10),
        direction:
          raw.direction === 'arrival' || raw.direction === 'all' ? raw.direction : 'departure',
        total: Number.isFinite(raw.total) ? Number(raw.total) : rows.length,
        source: String(raw.source ?? '铁路车站大屏').slice(0, 40),
        rows: rows.slice(0, 24).map((row) => {
          const itemRow = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
          return {
            time: String(itemRow.time ?? '').slice(0, 10),
            trainCode: String(itemRow.trainCode ?? '').slice(0, 20),
            kind: itemRow.kind === 'arrival' ? 'arrival' : 'departure',
            otherStation: String(itemRow.otherStation ?? '').slice(0, 30),
            platform: String(itemRow.platform ?? '').slice(0, 20),
            status: String(itemRow.status ?? '—').slice(0, 20),
            tone: String(itemRow.tone ?? 'unknown').slice(0, 20),
          };
        }),
      });
      continue;
    }
    if (raw.type === 'weather' && typeof raw.place === 'string') {
      const current =
        raw.current && typeof raw.current === 'object'
          ? (raw.current as Record<string, unknown>)
          : {};
      const days = Array.isArray(raw.days) ? raw.days : [];
      const alerts = Array.isArray(raw.alerts) ? raw.alerts : [];
      const yesterday =
        raw.yesterday && typeof raw.yesterday === 'object'
          ? (raw.yesterday as Record<string, unknown>)
          : undefined;
      cards.push({
        type: 'weather',
        place: raw.place.slice(0, 60),
        regionLabel: String(raw.regionLabel ?? '').slice(0, 40),
        updatedAt: String(raw.updatedAt ?? '').slice(0, 40),
        source: String(raw.source ?? '天气').slice(0, 40),
        current: {
          temp: String(current.temp ?? '--').slice(0, 10),
          condition: String(current.condition ?? '').slice(0, 20),
          feels: String(current.feels ?? '').slice(0, 10),
          humidity: String(current.humidity ?? '').slice(0, 10),
          wind: String(current.wind ?? '').slice(0, 40),
        },
        days: days.slice(0, 7).map((day) => {
          const item = day && typeof day === 'object' ? (day as Record<string, unknown>) : {};
          return {
            label: String(item.label ?? '').slice(0, 10),
            low: String(item.low ?? '').slice(0, 8),
            high: String(item.high ?? '').slice(0, 8),
            condition: String(item.condition ?? '').slice(0, 20),
          };
        }),
        alerts: alerts.slice(0, 5).map((alert) => {
          const item = alert && typeof alert === 'object' ? (alert as Record<string, unknown>) : {};
          return {
            title: String(item.title ?? '').slice(0, 200),
            level: String(item.level ?? '').slice(0, 10),
            type: String(item.type ?? '').slice(0, 20),
            issuedAt: String(item.issuedAt ?? '').slice(0, 40),
          };
        }),
        ...(yesterday
          ? {
              yesterday: {
                low: String(yesterday.low ?? '').slice(0, 8),
                high: String(yesterday.high ?? '').slice(0, 8),
                condition: String(yesterday.condition ?? '').slice(0, 20),
              },
            }
          : {}),
      });
      continue;
    }
    if (raw.type === 'list' && typeof raw.title === 'string') {
      const rows = Array.isArray(raw.rows) ? raw.rows : [];
      const meta = Array.isArray(raw.meta) ? raw.meta : [];
      cards.push({
        type: 'list',
        title: raw.title.slice(0, 60),
        eyebrow: String(raw.eyebrow ?? '').slice(0, 80),
        meta: meta.slice(0, 6).map((item) => String(item ?? '').slice(0, 80)),
        rows: rows.slice(0, 30).map((row) => {
          const itemRow = row && typeof row === 'object' ? (row as Record<string, unknown>) : {};
          return {
            label: String(itemRow.label ?? '').slice(0, 80),
            detail: String(itemRow.detail ?? '').slice(0, 120),
            value: String(itemRow.value ?? '').slice(0, 60),
          };
        }),
        footer: String(raw.footer ?? '').slice(0, 120),
      });
    }
  }
  return cards.length > 0 ? cards.slice(0, maximumCards) : undefined;
}

function normalizeReferences(value: unknown): AssistantReference[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const references = value
    .flatMap((item, index) => {
      if (!item || typeof item !== 'object') {
        return [];
      }
      const candidate = item as Partial<AssistantReference>;
      if (typeof candidate.title !== 'string' || typeof candidate.source !== 'string') {
        return [];
      }
      return [
        {
          id: typeof candidate.id === 'number' ? candidate.id : index + 1,
          title: candidate.title.slice(0, 200),
          source: candidate.source.slice(0, 40),
          href: typeof candidate.href === 'string' ? candidate.href.slice(0, 500) : undefined,
          asOf: typeof candidate.asOf === 'string' ? candidate.asOf : undefined,
          snippet:
            typeof candidate.snippet === 'string' ? candidate.snippet.slice(0, 400) : undefined,
          color: typeof candidate.color === 'string' ? candidate.color : undefined,
          cardColor: typeof candidate.cardColor === 'string' ? candidate.cardColor : undefined,
          tone: typeof candidate.tone === 'string' ? candidate.tone : undefined,
        },
      ];
    })
    .slice(0, maximumReferences);

  return references.length > 0 ? references : undefined;
}
