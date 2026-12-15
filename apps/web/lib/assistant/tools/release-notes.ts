import {
  readReleaseManifest,
  type ReleaseChange,
  type ReleaseChangeCategory,
  type ReleaseRecord,
} from '../../release-manifest';
import { emptyToolResult, type AssistantTool, type AssistantToolResult } from './types';

interface SearchReleaseNotesInput {
  /** 关键词（可多个，用空格分隔），匹配版本号、主题与变更摘要。 */
  query?: string;
  /** 版本号筛选；支持 “2.33.0” 精确匹配或 “2.33” 前缀匹配。 */
  version?: string;
  /** 返回的版本数量，默认 5。 */
  limit?: number;
}

const categoryLabels: Record<ReleaseChangeCategory, string> = {
  feat: '新增',
  fix: '修复',
  perf: '性能',
  style: '样式',
};

const versionLikePattern = /^v?\d+(?:\.\d+)*$/iu;

const maximumChangesPerRelease = 20;

/** 发布说明的 releasedAt 含时区偏移；统一按北京时间日期展示，避免 UTC 日期跨天。 */
function formatBeijingDate(value: string): string {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) {
    return value.slice(0, 10);
  }
  return new Date(time + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function normalizeVersionFilter(value: string | undefined): string | undefined {
  const normalized = value?.trim().replace(/^v/iu, '');
  return normalized || undefined;
}

function matchesVersionFilter(releaseVersion: string, filter: string): boolean {
  return releaseVersion === filter || releaseVersion.startsWith(`${filter}.`);
}

function changeHaystack(release: ReleaseRecord, change: ReleaseChange): string {
  return [
    release.version,
    release.themes?.join(' ') ?? '',
    change.category,
    change.scope ?? '',
    change.summary,
  ]
    .join(' ')
    .toLocaleLowerCase('zh-CN');
}

function formatChange(change: ReleaseChange): string {
  const breaking = change.breaking ? '（不兼容变更）' : '';
  return `[${categoryLabels[change.category]}] ${change.summary}${breaking}`;
}

/**
 * 检索站内版本更新日志。
 * 发布清单与 /services/changelog 页使用同一份 release-manifest（构建时由 release-notes.json +
 * release-history.json 合并），问一问与 MCP 通过同一工具读取，不另行爬页面或读 Git。
 */
export const searchReleaseNotesTool: AssistantTool<SearchReleaseNotesInput> = {
  name: 'search_release_notes',
  scope: 'basics',
  title: '版本更新日志',
  description:
    '检索站内版本更新日志（/services/changelog），按版本号或关键词返回新增功能、问题修复、性能与样式改进的摘要。适合“最近更新了什么”“某个功能是哪个版本加的”“2.33.0 改了什么”这类问题；返回结果包含版本、发布时间和变更条目。',
  inputSchema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: '关键词，例如“导航”“3D 地图”“西安路”；多个词用空格分隔。留空表示最近版本。',
      },
      version: {
        type: 'string',
        description: '版本号筛选，例如“2.33.0”；也支持“2.33”匹配该系列的所有版本。',
      },
      limit: { type: 'number', description: '返回的版本数量，默认 5。', minimum: 1, maximum: 20 },
    },
    required: [],
    additionalProperties: false,
  },
  async run(input): Promise<AssistantToolResult> {
    let version = normalizeVersionFilter(input.version);
    let query = input.query?.trim() ?? '';
    // 用户直接问“2.33.0 改了什么”时，模型可能把版本号放在 query 里，这里兜底当版本筛选。
    if (!version && versionLikePattern.test(query)) {
      version = normalizeVersionFilter(query);
      query = '';
    }
    const tokens = query.toLocaleLowerCase('zh-CN').split(/\s+/u).filter(Boolean);
    const limit = input.limit ?? 5;

    const manifest = readReleaseManifest();
    if (manifest.releases.length === 0) {
      return emptyToolResult('当前构建没有加载可用的版本更新清单。');
    }

    const releases = [...manifest.releases].sort(
      (left, right) => new Date(right.releasedAt).getTime() - new Date(left.releasedAt).getTime(),
    );
    const matches: Array<{ release: ReleaseRecord; changes: ReleaseChange[] }> = [];
    for (const release of releases) {
      if (version && !matchesVersionFilter(release.version, version)) {
        continue;
      }
      const changes =
        tokens.length === 0
          ? release.changes
          : release.changes.filter((change) => {
              const haystack = changeHaystack(release, change);
              return tokens.every((token) => haystack.includes(token));
            });
      if (changes.length === 0) {
        continue;
      }
      matches.push({ release, changes });
      if (matches.length >= limit) {
        break;
      }
    }

    if (matches.length === 0) {
      if (version) {
        return emptyToolResult(
          `没有找到版本 ${version} 的更新记录。当前最新版本是 ${manifest.currentVersion}。`,
        );
      }
      return emptyToolResult(`没有找到与“${query}”相关的版本更新。`);
    }

    const header = [
      `版本更新（当前版本 ${manifest.currentVersion}${
        version ? `，版本筛选 ${version}` : ''
      }${query ? `，关键词“${query}”` : ''}）：`,
    ];
    const lines = [...header];
    for (const { release, changes } of matches) {
      const date = formatBeijingDate(release.releasedAt);
      const themeText = release.themes?.length ? ` · ${release.themes.join('/')}` : '';
      lines.push(`${release.version}（${date}${themeText}）：`);
      const shown = changes.slice(0, maximumChangesPerRelease);
      for (const change of shown) {
        lines.push(`  - ${formatChange(change)}`);
      }
      if (changes.length > shown.length) {
        lines.push(
          `  - …共 ${changes.length} 项，其余 ${changes.length - shown.length} 项见版本更新页。`,
        );
      }
    }

    return {
      summary: lines.join('\n'),
      references: matches.map(({ release, changes }) => {
        const changeSnippet =
          changes
            .slice(0, 3)
            .map((change) => change.summary)
            .join('；') + (changes.length > 3 ? ` 等共 ${changes.length} 项` : '');
        return {
          title: `版本 ${release.version}`,
          source: '版本更新',
          href: '/services/changelog',
          asOf: release.releasedAt,
          snippet: [
            formatBeijingDate(release.releasedAt),
            release.themes?.join(' / '),
            changeSnippet,
          ]
            .filter(Boolean)
            .join(' · '),
          tone: 'page',
        };
      }),
    };
  },
};
