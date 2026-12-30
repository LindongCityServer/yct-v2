'use client';

import type { ContentAsset } from '@yct/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { appPath } from '../lib/app-paths';
import {
  publishAdminDataChanged,
  subscribeAdminDataChanged,
} from '../lib/client-admin-data-events';
import { requestConfirmation } from '../lib/client-dialog-events';
import type { ContentEditorDraft } from '../lib/content-editor-draft';
import {
  buildContentAssetIndex,
  createContentAssetUsageLookup,
  resolveContentAssetUsage,
} from '../lib/content-asset-usage';
import { publishToastRequested } from '../lib/client-toast-events';
import {
  contentAssetStatusLabel,
  fetchContentAssets,
  mergeAssetIds,
  uploadContentAsset,
  type AdminContentAssetRecord,
} from '../lib/content-assets-client';
import { Field, Input } from './ui/field';
import { Button, IconButton } from './ui/button';
import { SegmentedTabs } from './ui/segmented-control';

const assetAccept =
  'image/png,image/jpeg,image/gif,image/webp,image/svg+xml,image/avif,application/pdf,text/plain,text/markdown,.md';

type AssetFilter = 'article' | 'all' | 'unused' | 'issues';
const pageSize = 40;

/** 引用以当前未保存的正文、封面为准；关联但未引用的素材只作为备用。 */
export function MarkdownAssetSection({
  draft,
  reviewError,
  disabled,
  onAssetIdsChange,
  onInsert,
  onSetCover,
  onUploadingChange,
}: Readonly<{
  draft: ContentEditorDraft;
  reviewError?: string;
  disabled: boolean;
  onAssetIdsChange: (ids: string[]) => void;
  onInsert: (asset: ContentAsset) => void;
  onSetCover: (asset: ContentAsset) => void;
  onUploadingChange: (uploading: boolean) => void;
}>) {
  const {
    assetIds,
    markdown,
    metadata: { coverImageUrl },
  } = draft;
  const [filter, setFilter] = useState<AssetFilter>(reviewError ? 'issues' : 'article');
  const [limit, setLimit] = useState(pageSize);
  const [assets, setAssets] = useState<AdminContentAssetRecord[]>([]);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loadError, setLoadError] = useState('');
  const [query, setQuery] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [brokenImageIds, setBrokenImageIds] = useState<Set<string>>(() => new Set());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const requestId = useRef(0);

  const loadAssets = useCallback(async () => {
    const id = ++requestId.current;
    setLoadState('loading');
    try {
      const result = await fetchContentAssets();
      if (id !== requestId.current) return;
      if (!result.ok) throw new Error(result.message ?? '素材读取失败。');
      setAssets(result.items);
      setLoadError('');
      setLoadState('ready');
    } catch (error) {
      if (id !== requestId.current) return;
      setLoadState('error');
      setLoadError(error instanceof Error ? error.message : '素材读取失败，请刷新重试。');
    }
  }, []);

  useEffect(() => {
    void loadAssets();
    const unsubscribe = subscribeAdminDataChanged('operations', () => void loadAssets(), {
      includeSameWindow: false,
    });
    return () => {
      requestId.current++;
      unsubscribe();
    };
  }, [loadAssets]);

  const assetIndex = useMemo(
    () => buildContentAssetIndex(assets.map(({ asset }) => asset)),
    [assets],
  );
  const { groups, missingIds, missingPaths, blockers } = useMemo(() => {
    const usage = createContentAssetUsageLookup(markdown, coverImageUrl);
    const resolved = resolveContentAssetUsage(markdown, coverImageUrl, assetIndex);
    const unmatched = new Set(assetIds);
    const all = assets
      .map(({ asset }) => {
        const linked = unmatched.delete(asset.id);
        const { cover, bodyCount } = usage(asset.url);
        const used = cover || bodyCount > 0;
        return {
          asset,
          cover,
          bodyCount,
          used,
          linked,
          blocked: used && asset.status !== 'approved',
        };
      })
      .sort((a, b) => b.asset.uploadedAt.localeCompare(a.asset.uploadedAt));
    const article = all.filter((row) => row.linked || row.used);
    const unused = article.filter((row) => !row.used);
    const issues = article
      .filter((row) => row.asset.status !== 'approved')
      .sort((a, b) => Number(b.blocked) - Number(a.blocked));
    return {
      groups: { all, article, unused, issues },
      missingIds: [...unmatched],
      missingPaths: resolved.missingPaths,
      blockers: resolved.blockers.length,
    };
  }, [assets, assetIds, assetIndex, markdown, coverImageUrl]);
  const normalizedQuery = query.trim().toLowerCase();
  const matches = groups[filter].filter(
    ({ asset }) =>
      !normalizedQuery ||
      [asset.fileName, asset.id, asset.url].join(' ').toLowerCase().includes(normalizedQuery),
  );
  const visibleAssets = matches.slice(0, limit);
  const missing =
    filter === 'article' || filter === 'issues'
      ? missingIds.filter((id) => id.toLowerCase().includes(normalizedQuery))
      : [];
  const unresolved =
    filter === 'article' || filter === 'issues'
      ? missingPaths.filter((path) => path.toLowerCase().includes(normalizedQuery))
      : [];
  const missingCount = loadState === 'ready' ? missingIds.length + missingPaths.length : 0;

  const remove = (ids: string[]) => {
    const removeIds = new Set(ids);
    onAssetIdsChange(assetIds.filter((id) => !removeIds.has(id)));
    publishToastRequested({
      message: `已从本文移出 ${ids.length} 个素材，素材库文件保留。请保存文章。`,
      tone: 'success',
    });
  };
  const removeUnused = async () => {
    if (
      await requestConfirmation(
        `从本文移出全部 ${groups.unused.length} 个未使用素材？不删除素材库文件，不影响其他文章。`,
      )
    ) {
      remove(groups.unused.map((row) => row.asset.id));
    }
  };

  const upload = async () => {
    if (!selectedFile || uploading) {
      return;
    }
    setUploading(true);
    onUploadingChange(true);
    try {
      const result = await uploadContentAsset(selectedFile);
      if (!result.ok || !result.record) {
        publishToastRequested({ message: result.message ?? '上传素材失败。', tone: 'error' });
        return;
      }
      onAssetIdsChange(mergeAssetIds(assetIds, [result.record.asset.id]));
      setFilter('article');
      setLimit(pageSize);
      setQuery('');
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      publishToastRequested({
        message: `${result.reused ? '已复用' : '已上传'}：${result.record.asset.fileName} · ${contentAssetStatusLabel(result.record.asset.status)}。已关联本文。`,
        tone: result.record.asset.status === 'rejected' ? 'warning' : 'info',
      });
      publishAdminDataChanged({
        resource: 'operations',
        reason: 'record_created',
        occurredAt: new Date().toISOString(),
      });
      void loadAssets();
    } catch {
      publishToastRequested({ message: '上传素材失败，请稍后重试。', tone: 'error' });
    } finally {
      setUploading(false);
      onUploadingChange(false);
    }
  };

  const copyUrl = async (asset: ContentAsset) => {
    try {
      await navigator.clipboard.writeText(appPath(asset.url));
      publishToastRequested({ message: '素材链接已复制。', tone: 'success' });
    } catch {
      publishToastRequested({ message: '复制失败，请手动选择素材链接。', tone: 'error' });
    }
  };

  return (
    <div className="markdown-inspector-section markdown-asset-section">
      {reviewError ? (
        <p role="alert" className="markdown-asset-warning">
          上次保存：{reviewError}
        </p>
      ) : null}
      <div className="markdown-inspector-section-heading markdown-asset-filters">
        <SegmentedTabs<AssetFilter>
          as="div"
          ariaLabel="素材范围"
          options={[
            { value: 'article', label: `本文素材 ${groups.article.length + missingCount}` },
            { value: 'all', label: `全部素材 ${groups.all.length}` },
            { value: 'unused', label: `未使用 ${groups.unused.length}` },
            { value: 'issues', label: `审核异常 ${groups.issues.length + missingCount}` },
          ]}
          value={filter}
          onChange={(value) => {
            setFilter(value);
            setLimit(pageSize);
            setQuery('');
          }}
        />
        <IconButton
          icon="refresh"
          label="刷新素材"
          loading={loadState === 'loading'}
          onClick={() => void loadAssets()}
        />
      </div>
      <p className="muted" aria-live="polite">
        {loadState === 'ready' && blockers > 0 ? (
          <strong className="markdown-asset-warning">{blockers} 个在用素材需要处理。 </strong>
        ) : null}
        公开内容仅校验封面和正文引用。未使用的素材可留作备用，移出本文不会删除文件。
      </p>

      <Field label={<>搜索素材</>}>
        <Input
          placeholder="文件名 / 素材 ID"
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setLimit(pageSize);
          }}
        />
      </Field>

      <div className="markdown-asset-upload">
        <Field label={<>上传素材</>}>
          <Input
            ref={fileInputRef}
            accept={assetAccept}
            disabled={disabled || uploading}
            type="file"
            onChange={(event) => setSelectedFile(event.currentTarget.files?.[0] ?? null)}
          />
        </Field>
        <Button
          variant="secondary"
          icon="upload"
          loading={uploading}
          disabled={disabled || uploading || !selectedFile}
          onClick={() => void upload()}
        >
          {uploading ? '上传中' : '上传'}
        </Button>
      </div>

      {loadState === 'ready' &&
      groups.unused.length > 0 &&
      filter === 'unused' &&
      !normalizedQuery ? (
        <Button
          variant="secondary"
          icon="link_off"
          disabled={disabled}
          onClick={() => void removeUnused()}
        >
          移出全部未使用素材（{groups.unused.length}）
        </Button>
      ) : null}
      {loadState === 'ready' &&
        unresolved.map((path) => (
          <p key={path} className="markdown-asset-warning">
            找不到在用素材：{path}。请更换封面或修改正文引用。
          </p>
        ))}
      {loadState === 'ready' &&
        missing.map((id) => (
          <div key={id} className="markdown-asset-missing">
            <span>未找到记录：{id}</span>
            <Button variant="secondary" disabled={disabled} onClick={() => remove([id])}>
              移出失效关联
            </Button>
          </div>
        ))}
      {loadState === 'loading' ? (
        <p className="poi-visual-panel-empty">正在读取素材…</p>
      ) : loadState === 'error' ? (
        <p className="poi-visual-panel-empty">{loadError}</p>
      ) : visibleAssets.length === 0 ? (
        missing.length || unresolved.length ? null : (
          <p className="poi-visual-panel-empty">
            {normalizedQuery
              ? '没有匹配的素材。'
              : filter === 'article'
                ? '本文还没有素材。可上传文件或从“全部素材”中选择。'
                : filter === 'issues'
                  ? '未找到审核异常的素材记录。'
                  : '暂无素材。'}
          </p>
        )
      ) : (
        <ul className="markdown-asset-list">
          {visibleAssets.map(({ asset, cover, bodyCount, used, linked, blocked }) => {
            return (
              <li className="markdown-asset-row" key={asset.id}>
                <span className="markdown-asset-thumb" aria-hidden="true" title={asset.url}>
                  {asset.kind === 'image' && asset.url.trim() && !brokenImageIds.has(asset.id) ? (
                    <img
                      alt=""
                      loading="lazy"
                      referrerPolicy="no-referrer"
                      src={appPath(asset.url)}
                      onError={() => setBrokenImageIds((current) => new Set(current).add(asset.id))}
                    />
                  ) : (
                    <span className="material-symbols-outlined">
                      {asset.kind === 'image' ? 'broken_image' : 'description'}
                    </span>
                  )}
                </span>
                <span className="markdown-asset-info">
                  <strong title={asset.fileName}>{asset.fileName}</strong>
                  <small>
                    {[
                      contentAssetStatusLabel(asset.status),
                      formatFileSize(asset.sizeBytes),
                      cover && '当前封面',
                      bodyCount > 0 && `正文引用 ${bodyCount} 次`,
                      !used && linked && '未使用 · 备用',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </small>
                  {blocked ? (
                    <small className="markdown-asset-warning">阻止公开发布或更新</small>
                  ) : null}
                  {asset.status === 'rejected' && asset.reviewReason ? (
                    <small>驳回原因：{asset.reviewReason}</small>
                  ) : null}
                </span>
                <span className="markdown-asset-actions">
                  {asset.kind === 'image' && !cover ? (
                    <IconButton
                      icon="wallpaper"
                      label="设为封面"
                      disabled={disabled}
                      onClick={() => onSetCover(asset)}
                    />
                  ) : null}
                  <IconButton
                    icon={asset.kind === 'image' ? 'add_photo_alternate' : 'link'}
                    label={asset.kind === 'image' ? '插入图片' : '插入链接'}
                    disabled={disabled}
                    onClick={() => onInsert(asset)}
                  />
                  <IconButton
                    icon="content_copy"
                    label="复制链接"
                    onClick={() => void copyUrl(asset)}
                  />
                  {linked || used ? (
                    <IconButton
                      icon="link_off"
                      label="从本文移出"
                      disabled={disabled || used}
                      title={used ? '请先替换封面或删除正文中的引用' : '从本文移出，不删除素材'}
                      onClick={() => remove([asset.id])}
                    />
                  ) : (
                    <IconButton
                      icon="add"
                      label="关联到本文备用"
                      disabled={disabled}
                      onClick={() => onAssetIdsChange(mergeAssetIds(assetIds, [asset.id]))}
                    />
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {loadState === 'ready' && matches.length > limit ? (
        <Button variant="secondary" onClick={() => setLimit(limit + pageSize)}>
          加载更多（{limit}/{matches.length}）
        </Button>
      ) : null}
    </div>
  );
}

function formatFileSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    return '0 B';
  }
  if (sizeBytes < 1024) {
    return `${sizeBytes} B`;
  }
  if (sizeBytes < 1024 * 1024) {
    return `${(sizeBytes / 1024).toFixed(1)} KB`;
  }
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}
