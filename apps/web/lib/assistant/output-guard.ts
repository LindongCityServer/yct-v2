import type { AssistantReference } from './retrieval';

/**
 * 回答输出后校验：
 * - URL 只允许站内相对路径、站点同源地址和已登记的外部域名；
 * - “Wiki 没有”这类断言必须有 Wiki 资料支撑；
 * - “未收录/没找到”的否定句不挂无关引用。
 */

const defaultExternalHosts = ['wiki.shangxiaoguan.top'];

function configuredExternalHosts(): string[] {
  return (process.env.YCT_ASSISTANT_OUTPUT_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim().toLocaleLowerCase())
    .filter(Boolean);
}

function hostOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    return url.host.toLocaleLowerCase();
  } catch {
    return undefined;
  }
}

function pathOf(value: string): string | undefined {
  try {
    const url = new URL(value);
    return `${url.pathname}${url.search}`;
  } catch {
    return undefined;
  }
}

/** 只允许站内路径、同源地址、默认/环境变量白名单，以及与本轮引用同域的外部地址。 */
function buildAllowedHosts(references: AssistantReference[]): Set<string> {
  const hosts = new Set([...defaultExternalHosts, ...configuredExternalHosts()]);
  for (const reference of references) {
    const host = reference.href ? hostOf(reference.href) : undefined;
    if (host) {
      hosts.add(host);
    }
  }
  return hosts;
}

function findReferenceHref(references: AssistantReference[], value: string): string | undefined {
  const path = pathOf(value);
  if (!path) {
    return undefined;
  }
  return references.find((reference) => reference.href === path)?.href;
}

function isAllowedUrl(value: string, hosts: Set<string>): boolean {
  if (value.startsWith('/')) {
    return true;
  }
  const host = hostOf(value);
  return Boolean(host && hosts.has(host));
}

export interface AssistantOutputGuardResult {
  text: string;
  changed: boolean;
  /** 便于日志与测试观察被修正的类型，不包含用户正文。 */
  issues: string[];
}

/**
 * 修正 URL 与引用断言。只改可判定的结构性问题，不重写正常句子。
 */
export function sanitizeAssistantOutput(
  input: string,
  references: AssistantReference[],
): AssistantOutputGuardResult {
  const issues: string[] = [];
  const hosts = buildAllowedHosts(references);

  // Markdown 链接：白名单外优先回填对应的站内引用，否则只保留链接文字。
  let text = input.replace(
    /\[([^\]\n]{1,80})\]\((https?:\/\/[^)\s]+)\)/gu,
    (match, label: string, url: string) => {
      if (isAllowedUrl(url, hosts)) {
        return match;
      }
      const href = findReferenceHref(references, url);
      issues.push('external_url');
      return href ? `[${label}](${href})` : label;
    },
  );

  // 裸 URL：同域名白名单外只保留可对应的站内入口，否则剥离。
  text = text.replace(/https?:\/\/[^\s)\]>]+/gu, (url) => {
    if (isAllowedUrl(url, hosts)) {
      return url;
    }
    const href = findReferenceHref(references, url);
    issues.push('external_url');
    return href ?? '';
  });

  const hasWikiReference = references.some(
    (reference) => reference.source === 'Wiki' || reference.href?.includes('wiki') === true,
  );
  if (!hasWikiReference) {
    text = text.replace(
      /(?:Wiki|维基)\s*(?:中|里)?\s*(?:也|都)?\s*(?:没有|没|未)\s*(?:找到|收录|查到|检索到)/giu,
      () => {
        issues.push('unsupported_wiki_claim');
        return '站内没有找到';
      },
    );
  }

  // 否定断言（未收录/没找到）不挂引用编号，避免用地点资料支撑“没有”。
  text = text.replace(
    /[^\n。！？!?]*?(?:没有|未)(?:收录|找到|查到)[^\n。！？!?]*/gu,
    (sentence) => {
      const stripped = sentence.replace(/\s*\[\d+\]/gu, '');
      if (stripped !== sentence) {
        issues.push('citation_on_negative_claim');
      }
      return stripped;
    },
  );

  return { text, changed: text !== input, issues: [...new Set(issues)] };
}
