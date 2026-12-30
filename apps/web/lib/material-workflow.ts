import { createHash, randomUUID } from 'node:crypto';
import type {
  MaterialCanvasConfig,
  MaterialDraft,
  MaterialExportAuditRecord,
  MaterialSourceKind,
  MaterialTemplateRecord,
  MaterialTemplateVersion,
  YctEventPayloadMap,
  YctEventType,
} from '@yct/contracts';
import type {
  MaterialBatchReviewInput,
  MaterialDraftInput,
  MaterialExportRequestInput,
  MaterialPreviewRequestInput,
  MaterialServerSourceInput,
  MaterialTemplateDraftInput,
} from '@yct/schemas';
import { publishDomainEvent } from './app-event-bus';
import { ensureAdminActivityNotificationListenersRegistered } from './admin-activity-notification-listeners';
import {
  findMaterialDraft,
  findMaterialDraftByClientDraftId,
  listMaterialDrafts,
  writeMaterialDraft,
} from './material-draft-store';
import {
  appendMaterialExportAuditRecord,
  listMaterialExportAuditRecords,
} from './material-export-audit-store';
import {
  hashMaterialInput,
  MaterialInputError,
  MaterialTemplateSourceError,
  renderMaterialTemplateToPng,
  validateMaterialInput,
  validateMaterialTemplateSource,
} from './material-renderer';
import {
  createMaterialTemplateRecord,
  findMaterialTemplateRecord,
  findMaterialTemplateVersion,
  findPublishedMaterialTemplateVersion,
  listMaterialTemplateRecords,
  writeMaterialTemplateRecord,
} from './material-template-store';
import {
  resolveMaterialLocationInput,
  resolveRoadCoordinateMaterialInput,
} from './material-location-source';
import {
  resolveTransitLineMaterialInput,
  resolveTransitStationMaterialInput,
} from './material-transit-source';
import { collectMetroWayfindingTexts, parseMetroWayfindingLayout } from './metro-wayfinding';
import { buildMaterialTemplateTextSignature } from './material-text-signature';
import {
  describeMaterialCanvasLockError,
  describeMaterialCanvasSizeError,
} from './material-canvas-policy';

ensureAdminActivityNotificationListenersRegistered();

export type MaterialWorkflowResult = MaterialWorkflowSuccess | MaterialWorkflowFailure;

interface MaterialWorkflowSuccess {
  ok: true;
  created?: boolean;
  updated?: boolean;
}

export interface MaterialWorkflowFailure {
  ok: false;
  status?: number;
  error?: string;
  message?: string;
}

export type MaterialExportResult = MaterialWorkflowResult & {
  png?: Buffer;
  fileName?: string;
  audit?: MaterialExportAuditRecord;
};

export type MaterialPreviewResult = MaterialWorkflowResult & {
  png?: Buffer;
  widthPx?: number;
  heightPx?: number;
  previewId?: string;
  /** 本次出图的内容摘要，供下载文件名与响应头使用。 */
  contentSummary?: string;
};

type PublishedMaterialTemplateSummary = Omit<MaterialTemplateVersion, 'source'>;

const materialWatermarkTimestampFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export async function listPublishedMaterialTemplates(): Promise<
  Array<{ id: string; template: PublishedMaterialTemplateSummary }>
> {
  const records = await listMaterialTemplateRecords();
  return records
    .map((record) => ({ id: record.id, template: findPublishedMaterialTemplateVersion(record) }))
    .filter(
      (item): item is { id: string; template: MaterialTemplateVersion } =>
        item.template !== undefined,
    )
    .map(({ id, template }) => {
      const { source: _source, ...summary } = template;
      return { id, template: summary };
    })
    .sort((left, right) => left.template.title.localeCompare(right.template.title, 'zh-CN'));
}

/**
 * 已发布模板的 SVG 源码。
 *
 * 浏览器实时预览需要在本地合成 SVG，模板源码只在工作台初始化时取一次，
 * 之后字段变化不再请求服务端。
 */
export async function listPublishedMaterialTemplateSources(): Promise<
  Array<{ id: string; version: number; source: string }>
> {
  const records = await listMaterialTemplateRecords();
  return records.flatMap((record) => {
    const template = findPublishedMaterialTemplateVersion(record);
    return template ? [{ id: record.id, version: template.version, source: template.source }] : [];
  });
}

export async function listAdminMaterialState(): Promise<{
  templates: MaterialTemplateRecord[];
  drafts: MaterialDraft[];
  exports: MaterialExportAuditRecord[];
}> {
  const [templates, drafts, exports] = await Promise.all([
    listMaterialTemplateRecords(),
    listMaterialDrafts(),
    listMaterialExportAuditRecords(),
  ]);
  return { templates, drafts, exports };
}

export async function listMaterialDraftsForUser(actorId: string): Promise<MaterialDraft[]> {
  return (await listMaterialDrafts()).filter((draft) => draft.createdBy === actorId);
}

export async function createMaterialTemplateDraft(input: {
  template: MaterialTemplateDraftInput;
  actorId: string;
}): Promise<MaterialWorkflowResult & { record?: MaterialTemplateRecord }> {
  const validation = validateTemplatePayload(input.template);
  if (!validation.ok) {
    return validation;
  }
  const record = createMaterialTemplateRecord({ ...input.template, actorId: input.actorId });
  await writeMaterialTemplateRecord(record);
  return { ok: true, record };
}

export async function createMaterialTemplateRevision(input: {
  templateId: string;
  baseVersion: number;
  template: MaterialTemplateDraftInput;
  actorId: string;
}): Promise<MaterialWorkflowResult & { record?: MaterialTemplateRecord }> {
  const record = await findMaterialTemplateRecord(input.templateId);
  if (!record || !findMaterialTemplateVersion(record, input.baseVersion)) {
    return notFound('模板或基准版本不存在。');
  }
  const validation = validateTemplatePayload(input.template);
  if (!validation.ok) {
    return validation;
  }
  const now = new Date().toISOString();
  const nextVersion = Math.max(...record.versions.map((item) => item.version)) + 1;
  const nextRecord: MaterialTemplateRecord = {
    ...record,
    versions: [
      ...record.versions,
      {
        version: nextVersion,
        status: 'draft',
        title: input.template.title,
        description: input.template.description,
        family: input.template.family,
        source: input.template.source,
        fields: input.template.fields,
        typographyProfile: input.template.typographyProfile,
        defaultCanvas: input.template.defaultCanvas,
        createdBy: input.actorId,
        createdAt: now,
      },
    ],
  };
  await writeMaterialTemplateRecord(nextRecord);
  return { ok: true, record: nextRecord };
}

export async function publishMaterialTemplateVersion(input: {
  templateId: string;
  version: number;
  actorId: string;
}): Promise<MaterialWorkflowResult & { record?: MaterialTemplateRecord }> {
  const record = await findMaterialTemplateRecord(input.templateId);
  const version = record && findMaterialTemplateVersion(record, input.version);
  if (!record || !version) {
    return notFound('模板版本不存在。');
  }
  if (version.status !== 'draft') {
    return invalidState('只有草稿模板可以发布。');
  }
  const now = new Date().toISOString();
  const nextRecord: MaterialTemplateRecord = {
    ...record,
    versions: record.versions.map((item) => {
      if (item.version === input.version) {
        return { ...item, status: 'published', publishedBy: input.actorId, publishedAt: now };
      }
      return item.status === 'published' ? { ...item, status: 'archived', archivedAt: now } : item;
    }),
  };
  await writeMaterialTemplateRecord(nextRecord);
  await emitEvent('MaterialTemplatePublished', 'admin', input.actorId, {
    templateId: input.templateId,
    version: input.version,
    family: version.family,
    publishedBy: input.actorId,
    publishedAt: now,
  });
  return { ok: true, record: nextRecord };
}

export async function createManualMaterialDraft(input: {
  draft: MaterialDraftInput;
  actorId: string;
}): Promise<MaterialWorkflowResult & { draft?: MaterialDraft }> {
  const template = await resolveTemplateVersion({
    templateId: input.draft.templateId,
    version: input.draft.templateVersion,
    publishedOnly: true,
  });
  if (!template.ok) {
    return template;
  }
  const draftCanvasError = describeMaterialCanvasExportError({
    templateId: input.draft.templateId,
    defaultCanvas: template.template.defaultCanvas,
    canvas: input.draft.canvas,
    layout: input.draft.input.layout,
  });
  if (draftCanvasError) {
    return invalidInputMessage(draftCanvasError);
  }
  let values: Record<string, string>;
  try {
    values = validateMaterialInput(template.template.fields, input.draft.input);
  } catch (error) {
    return invalidInput(error);
  }
  const now = new Date().toISOString();
  const existingDraft = input.draft.clientDraftId
    ? await findMaterialDraftByClientDraftId(input.actorId, input.draft.clientDraftId)
    : undefined;
  if (existingDraft) {
    if (existingDraft.status !== 'draft' && existingDraft.status !== 'rejected') {
      return invalidState('服务端已有一份待审核或已通过的同一草稿，请先处理它。');
    }
    const updatedDraft: MaterialDraft = {
      ...existingDraft,
      clientDraftId: input.draft.clientDraftId,
      templateId: input.draft.templateId,
      templateVersion: input.draft.templateVersion,
      input: values,
      canvas: input.draft.canvas,
      status: 'draft',
      submittedAt: undefined,
      reviewedBy: undefined,
      reviewedAt: undefined,
      reviewReason: undefined,
      updatedAt: now,
    };
    await writeMaterialDraft(updatedDraft);
    await emitEvent('MaterialDraftUpdated', 'user', input.actorId, {
      draftId: updatedDraft.id,
      clientDraftId: updatedDraft.clientDraftId,
      templateId: updatedDraft.templateId,
      templateVersion: updatedDraft.templateVersion,
      updatedBy: input.actorId,
      changedFields: ['templateId', 'templateVersion', 'input', 'canvas'],
      updatedAt: now,
    });
    return { ok: true, draft: updatedDraft, updated: true };
  }

  const draft: MaterialDraft = {
    id: `material_draft_${randomUUID()}`,
    clientDraftId: input.draft.clientDraftId,
    templateId: input.draft.templateId,
    templateVersion: input.draft.templateVersion,
    input: values,
    canvas: input.draft.canvas,
    status: 'draft',
    createdBy: input.actorId,
    createdAt: now,
    updatedAt: now,
  };
  await writeMaterialDraft(draft);
  await emitEvent('MaterialDraftCreated', 'user', input.actorId, {
    draftId: draft.id,
    clientDraftId: draft.clientDraftId,
    templateId: draft.templateId,
    templateVersion: draft.templateVersion,
    createdBy: input.actorId,
    createdAt: now,
  });
  return { ok: true, draft, created: true };
}

export async function submitManualMaterialDraft(input: {
  draftId: string;
  actorId: string;
}): Promise<MaterialWorkflowResult & { draft?: MaterialDraft }> {
  const draft = await findMaterialDraft(input.draftId);
  if (!draft) {
    return notFound('物料草稿不存在。');
  }
  if (draft.createdBy !== input.actorId) {
    return forbidden('不能提交其他用户的物料草稿。');
  }
  if (draft.status !== 'draft' && draft.status !== 'rejected') {
    return invalidState('当前物料草稿不能提交审核。');
  }
  const submittedAt = new Date().toISOString();
  const nextDraft: MaterialDraft = {
    ...draft,
    status: 'pending_review',
    submittedAt,
    reviewedBy: undefined,
    reviewedAt: undefined,
    reviewReason: undefined,
    updatedAt: submittedAt,
  };
  await writeMaterialDraft(nextDraft);
  await emitEvent('MaterialDraftSubmitted', 'user', input.actorId, {
    draftId: nextDraft.id,
    templateId: nextDraft.templateId,
    templateVersion: nextDraft.templateVersion,
    submittedBy: input.actorId,
    submittedAt,
  });
  return { ok: true, draft: nextDraft };
}

export async function reviewManualMaterialDraft(input: {
  draftId: string;
  actorId: string;
  decision: 'approved' | 'rejected';
  reason?: string;
}): Promise<MaterialWorkflowResult & { draft?: MaterialDraft }> {
  const draft = await findMaterialDraft(input.draftId);
  if (!draft) {
    return notFound('物料草稿不存在。');
  }
  if (draft.status !== 'pending_review') {
    return invalidState('只有待审核物料草稿可以审核。');
  }
  const reviewedAt = new Date().toISOString();
  const nextDraft: MaterialDraft = {
    ...draft,
    status: input.decision,
    reviewedBy: input.actorId,
    reviewedAt,
    reviewReason: input.reason?.trim() || undefined,
    updatedAt: reviewedAt,
  };
  await writeMaterialDraft(nextDraft);
  await emitEvent('MaterialDraftReviewed', 'admin', input.actorId, {
    draftId: nextDraft.id,
    decision: input.decision,
    reviewerId: input.actorId,
    reviewedAt,
    reason: nextDraft.reviewReason,
  });
  return { ok: true, draft: nextDraft };
}

export interface MaterialBatchReviewFailureItem {
  draftId: string;
  message: string;
}

export interface MaterialBatchReviewResult {
  ok: true;
  decision: 'approved' | 'rejected';
  reviewed: MaterialDraft[];
  failed: MaterialBatchReviewFailureItem[];
}

/**
 * 批量审核物料草稿。
 *
 * 逐条顺序复用 `reviewManualMaterialDraft`，因此状态校验、写入与 `MaterialDraftReviewed`
 * 事件的口径和单条审核完全一致。单条草稿不存在或已不在待审核状态时只记入 `failed`，
 * 不影响其余草稿继续审核；返回的 `reviewed` 按去重后的提交顺序排列。
 */
export async function reviewManualMaterialDrafts(
  input: MaterialBatchReviewInput & { actorId: string },
): Promise<MaterialBatchReviewResult> {
  const reviewed: MaterialDraft[] = [];
  const failed: MaterialBatchReviewFailureItem[] = [];
  const seenDraftIds = new Set<string>();
  for (const draftId of input.draftIds) {
    if (seenDraftIds.has(draftId)) {
      continue;
    }
    seenDraftIds.add(draftId);
    try {
      const result = await reviewManualMaterialDraft({
        draftId,
        actorId: input.actorId,
        decision: input.decision,
        reason: input.reason,
      });
      if (!result.ok) {
        failed.push({ draftId, message: result.message ?? '物料草稿审核失败。' });
        continue;
      }
      if (!result.draft) {
        failed.push({ draftId, message: '物料草稿审核结果不可用。' });
        continue;
      }
      reviewed.push(result.draft);
    } catch (error) {
      // 批量审核按草稿隔离失败：单条异常只报告该条，不中断整批。
      failed.push({
        draftId,
        message: error instanceof Error ? error.message : '物料草稿审核失败。',
      });
    }
  }
  return { ok: true, decision: input.decision, reviewed, failed };
}

export async function prepareMaterialExport(input: {
  request: MaterialExportRequestInput;
  actorId: string;
  actorName?: string;
  ipAddress?: string;
  ipLocation?: string;
  serverAccountVerified: boolean;
  /**
   * 标准清晰度通道：未登录或未验证服务器账号时走这里。
   * 只允许「文本未修改」的地铁导视，并按 128 px/m 上限渲染。
   */
  standardTier?: boolean;
  /** 事件里的操作者类型：未登录导出记为 anonymous，登录用户记为 user。 */
  actorType?: 'user' | 'anonymous';
}): Promise<MaterialExportResult> {
  if (input.standardTier && input.request.mode !== 'manual') {
    return forbidden('未登录或未验证服务器账号时，只能导出文本未修改的地铁导视物料。');
  }
  if (requiresVerifiedServerAccount(input.request) && !input.serverAccountVerified) {
    return {
      ok: false,
      status: 403,
      error: 'server_account_not_verified_for_material_export',
      message: '使用服务器线网生成无水印图片前，需要先验证服务器账号。',
    };
  }
  const source = await resolveMaterialExportSource(
    input.request,
    input.actorId,
    input.serverAccountVerified,
    input.standardTier === true,
  );
  if (!source.ok) {
    return source;
  }
  try {
    const canvas = input.standardTier ? clampAnonymousExportCanvas(source.canvas) : source.canvas;
    const rendered = await renderMaterialTemplateToPng({
      template: source.template,
      values: source.values,
      canvas,
      // 值已按数据来源口径校验过一次，渲染前复核必须沿用同一口径，
      // 否则派生字段（导入项目没有的运营时间）会在这一道被重新判为空而报错。
      validation:
        source.sourceKind === 'manual' ? undefined : { allowMissingServerDerivedValues: true },
    });
    const now = new Date().toISOString();
    const contentSummary = buildMaterialContentSummary(source.template, source.values);
    const audit: MaterialExportAuditRecord = {
      id: `material_export_${randomUUID()}`,
      kind: 'export',
      actorId: input.actorId,
      actorName: input.actorName,
      ipAddress: input.ipAddress,
      ipLocation: input.ipLocation,
      templateId: source.templateId,
      templateVersion: source.template.version,
      templateTitle: source.template.title,
      contentSummary,
      watermark: false,
      sourceKind: source.sourceKind,
      sourceRef: source.sourceRef,
      draftId: source.draftId,
      inputHash: hashMaterialInput(source.values),
      canvas,
      outputWidthPx: rendered.widthPx,
      outputHeightPx: rendered.heightPx,
      outputSha256: createHash('sha256').update(rendered.png).digest('hex'),
      requestedAt: now,
    };
    await appendMaterialExportAuditRecord(audit);
    await emitEvent('MaterialExportRequested', input.actorType ?? 'user', input.actorId, {
      exportId: audit.id,
      actorId: input.actorId,
      templateId: audit.templateId,
      templateVersion: audit.templateVersion,
      sourceKind: audit.sourceKind,
      sourceRef: audit.sourceRef,
      draftId: audit.draftId,
      canvas: audit.canvas,
      outputWidthPx: audit.outputWidthPx,
      outputHeightPx: audit.outputHeightPx,
    });
    return {
      ok: true,
      png: rendered.png,
      fileName: buildMaterialExportFileName(source.template, contentSummary, audit.id),
      audit,
    };
  } catch (error) {
    return invalidInput(error);
  }
}

function requiresVerifiedServerAccount(request: MaterialExportRequestInput): boolean {
  if (request.mode !== 'server' || !request.source) {
    return false;
  }
  if (request.source.kind === 'transit_line') {
    return true;
  }
  return request.source.kind === 'transit_station' && 'stationMarkerId' in request.source;
}

function describeMaterialCanvasExportError(input: {
  templateId: string;
  defaultCanvas: MaterialCanvasConfig;
  canvas: MaterialCanvasConfig;
  layout?: string;
}): string | undefined {
  return describeMaterialCanvasLockError(input) ?? describeMaterialCanvasSizeError(input.canvas);
}

const anonymousExportMaxPxPerMeter = 128;
const anonymousExportMaxLongSidePx = 2048;

/**
 * 未登录导出统一压到标准清晰度：不超过 128 px/m，且长边不超过 2048 px。
 * 客户端可以请求更高分辨率，但匿名通道一律按此口径渲染，避免把服务端当高清出图机。
 */
function clampAnonymousExportCanvas(canvas: MaterialCanvasConfig): MaterialCanvasConfig {
  const longSideM = Math.max(canvas.widthM, canvas.heightM, 1);
  const fitPxPerMeter = Math.floor(anonymousExportMaxLongSidePx / longSideM);
  return {
    ...canvas,
    pxPerMeter: Math.max(
      16,
      Math.min(canvas.pxPerMeter, anonymousExportMaxPxPerMeter, fitPxPerMeter),
    ),
    alignToTile: false,
  };
}

export async function prepareMaterialPreview(input: {
  request: MaterialPreviewRequestInput;
  actor?: {
    id: string;
    label: string;
  };
  anonymousLabel: string;
  ipAddress?: string;
  ipLocation?: string;
  /** 客户端已取消（被下一次编辑替换）的预览不写入审计。 */
  signal?: AbortSignal;
}): Promise<MaterialPreviewResult> {
  const source = await resolveMaterialPreviewSource(input.request);
  if (!source.ok) {
    return source;
  }
  try {
    const previewId = `material_preview_${randomUUID()}`;
    const generatedAt = new Date().toISOString();
    const actorLabel = input.actor?.label.trim() || input.anonymousLabel;
    const materialId = compactMaterialWatermarkId(previewId.slice('material_preview_'.length));
    const rendered = await renderMaterialTemplateToPng({
      template: source.template,
      values: source.values,
      canvas: source.canvas,
      watermark: {
        traceLines: [
          `${actorLabel} | ${materialId}`,
          formatMaterialWatermarkTimestamp(generatedAt),
        ],
      },
      // 与导出同理：数据来源模式下缺失的派生字段在这里不能再次被判为空。
      validation:
        source.sourceKind === 'manual' ? undefined : { allowMissingServerDerivedValues: true },
    });
    await emitEvent(
      'MaterialPreviewGenerated',
      input.actor ? 'user' : 'anonymous',
      input.actor?.id,
      {
        previewId,
        actorId: input.actor?.id,
        actorLabel,
        templateId: source.templateId,
        templateVersion: source.template.version,
        sourceKind: source.sourceKind,
        sourceRef: source.sourceRef,
        inputHash: hashMaterialInput(source.values),
        canvas: source.canvas,
        outputWidthPx: rendered.widthPx,
        outputHeightPx: rendered.heightPx,
        generatedAt,
      },
    );
    const contentSummary = buildMaterialContentSummary(source.template, source.values);
    // 预览被下一次编辑取消时，图片不会真正展示，也就不该留下一条可溯源记录。
    if (!input.signal?.aborted) {
      await appendMaterialExportAuditRecord({
        id: previewId,
        kind: 'preview',
        actorId: input.actor?.id ?? 'anonymous',
        actorName: actorLabel,
        ipAddress: input.ipAddress,
        ipLocation: input.ipLocation,
        templateId: source.templateId,
        templateVersion: source.template.version,
        templateTitle: source.template.title,
        contentSummary,
        watermark: true,
        sourceKind: source.sourceKind,
        sourceRef: source.sourceRef,
        inputHash: hashMaterialInput(source.values),
        canvas: source.canvas,
        outputWidthPx: rendered.widthPx,
        outputHeightPx: rendered.heightPx,
        outputSha256: createHash('sha256').update(rendered.png).digest('hex'),
        requestedAt: generatedAt,
      });
    }
    return {
      ok: true,
      png: rendered.png,
      widthPx: rendered.widthPx,
      heightPx: rendered.heightPx,
      previewId,
      contentSummary,
    };
  } catch (error) {
    return invalidInput(error);
  }
}

export type AdminMaterialDraftPreviewResult =
  { ok: true; png: Buffer; widthPx: number; heightPx: number } | MaterialWorkflowFailure;

/**
 * 后台审核用的草稿预览图。
 *
 * 草稿可能引用尚未发布的模板版本，因此按 `publishedOnly: false` 解析模板；
 * 这是管理员审核视图，不加用户水印、不写导出审计，也不发事件。
 * 画布与字段仍按导出同一口径复核，避免审核时看到的图与用户最终导出的不一致。
 */
export async function prepareAdminMaterialDraftPreview(input: {
  draftId: string;
}): Promise<AdminMaterialDraftPreviewResult> {
  const draft = await findMaterialDraft(input.draftId);
  if (!draft) {
    return notFound('物料草稿不存在。');
  }
  const template = await resolveTemplateVersion({
    templateId: draft.templateId,
    version: draft.templateVersion,
    publishedOnly: false,
  });
  if (!template.ok) {
    return template;
  }
  const canvasError = describeMaterialCanvasExportError({
    templateId: draft.templateId,
    defaultCanvas: template.template.defaultCanvas,
    canvas: draft.canvas,
    layout: draft.input.layout,
  });
  if (canvasError) {
    return invalidInputMessage(canvasError);
  }
  try {
    const rendered = await renderMaterialTemplateToPng({
      template: template.template,
      values: validateMaterialInput(template.template.fields, draft.input),
      canvas: draft.canvas,
    });
    return { ok: true, png: rendered.png, widthPx: rendered.widthPx, heightPx: rendered.heightPx };
  } catch (error) {
    return invalidInput(error);
  }
}

async function resolveMaterialExportSource(
  request: MaterialExportRequestInput,
  actorId: string,
  serverAccountVerified: boolean,
  standardTier = false,
): Promise<
  | {
      ok: true;
      templateId: string;
      template: MaterialTemplateVersion;
      values: Record<string, string>;
      canvas: MaterialCanvasConfig;
      sourceKind:
        'manual' | 'transit_line' | 'transit_station' | 'map_location' | 'road_coordinate';
      sourceRef?: string;
      draftId?: string;
    }
  | MaterialWorkflowFailure
> {
  if (request.mode === 'manual') {
    const baseline = request.unmodifiedTemplateBaseline;
    if (
      !baseline ||
      !request.templateId ||
      !request.templateVersion ||
      !request.canvas ||
      !request.input
    ) {
      return invalidInputMessage('手动物料导出参数不完整。');
    }
    const template = await resolveTemplateVersion({
      templateId: request.templateId,
      version: request.templateVersion,
      publishedOnly: true,
    });
    if (!template.ok) {
      return template;
    }
    if (!serverAccountVerified && !standardTier) {
      return {
        ok: false,
        status: 403,
        error: 'server_account_not_verified_for_material_export',
        message: '免审核下载无水印图片前，需要先验证服务器账号。',
      };
    }
    // 只比较模板定义的文本字段：画布尺寸、颜色、图标、空白等图形调整都视为未修改。
    // 文本基线由客户端在套用模板时保存；服务端按模板定义收集字段，不接受客户端字段清单。
    const baselineInput = baseline.input ?? (baseline.layout ? { layout: baseline.layout } : {});
    if (
      buildMaterialTemplateTextSignature(template.template, request.input) !==
      buildMaterialTemplateTextSignature(template.template, baselineInput)
    ) {
      return forbidden('模板文本已修改，未修改标签已失效。');
    }
    const canvasError = describeMaterialCanvasExportError({
      templateId: request.templateId,
      defaultCanvas: template.template.defaultCanvas,
      canvas: request.canvas,
      layout: request.input.layout,
    });
    if (canvasError) {
      return invalidInputMessage(canvasError);
    }
    try {
      return {
        ok: true,
        templateId: request.templateId,
        template: template.template,
        values: validateMaterialInput(template.template.fields, request.input),
        canvas: request.canvas,
        sourceKind: 'manual',
      };
    } catch (error) {
      return invalidInput(error);
    }
  }

  if (request.mode === 'custom') {
    const draft = request.draftId ? await findMaterialDraft(request.draftId) : undefined;
    if (!draft) {
      return notFound('物料草稿不存在。');
    }
    if (draft.createdBy !== actorId) {
      return forbidden('不能导出其他用户的物料草稿。');
    }
    if (draft.status !== 'approved') {
      return forbidden('自定义物料必须在管理员审核通过后下载。');
    }
    const template = await resolveTemplateVersion({
      templateId: draft.templateId,
      version: draft.templateVersion,
      publishedOnly: false,
    });
    if (!template.ok) {
      return template;
    }
    const customCanvasError = describeMaterialCanvasExportError({
      templateId: draft.templateId,
      defaultCanvas: template.template.defaultCanvas,
      canvas: draft.canvas,
      layout: draft.input.layout,
    });
    if (customCanvasError) {
      return invalidInputMessage(customCanvasError);
    }
    return {
      ok: true,
      templateId: draft.templateId,
      template: template.template,
      values: draft.input,
      canvas: draft.canvas,
      sourceKind: 'manual',
      draftId: draft.id,
    };
  }

  if (!request.templateId || !request.templateVersion || !request.source || !request.canvas) {
    return invalidInputMessage('服务器物料导出参数不完整。');
  }
  const template = await resolveTemplateVersion({
    templateId: request.templateId,
    version: request.templateVersion,
    publishedOnly: true,
  });
  if (!template.ok) {
    return template;
  }
  const serverCanvasError = describeMaterialCanvasExportError({
    templateId: request.templateId,
    defaultCanvas: template.template.defaultCanvas,
    canvas: request.canvas,
    layout: request.input?.layout,
  });
  if (serverCanvasError) {
    return invalidInputMessage(serverCanvasError);
  }
  try {
    const resolved = await resolveServerMaterialInput({
      source: request.source,
      fields: template.template.fields,
      networkGeometry: request.networkGeometry,
      overrides: request.input ?? {},
    });
    return {
      ok: true,
      templateId: request.templateId,
      template: template.template,
      values: validateMaterialInput(
        template.template.fields,
        applyMaterialServerOverrides(
          template.template.fields,
          resolved.values,
          request.input ?? {},
        ),
        // 导出同样走数据来源：导入项目没有运营时间这类信息时不能卡住整条链路。
        { allowMissingServerDerivedValues: true },
      ),
      canvas: request.canvas,
      sourceKind: resolved.sourceKind,
      sourceRef: resolved.sourceRef,
    };
  } catch (error) {
    return invalidInput(error);
  }
}

async function resolveMaterialPreviewSource(request: MaterialPreviewRequestInput): Promise<
  | {
      ok: true;
      templateId: string;
      template: MaterialTemplateVersion;
      values: Record<string, string>;
      canvas: MaterialCanvasConfig;
      sourceKind: MaterialSourceKind;
      sourceRef?: string;
    }
  | MaterialWorkflowFailure
> {
  const template = await resolveTemplateVersion({
    templateId: request.templateId,
    version: request.templateVersion,
    publishedOnly: true,
  });
  if (!template.ok) {
    return template;
  }
  const previewCanvasError = describeMaterialCanvasExportError({
    templateId: request.templateId,
    defaultCanvas: template.template.defaultCanvas,
    canvas: request.canvas,
    layout: request.input?.layout,
  });
  if (previewCanvasError) {
    return invalidInputMessage(previewCanvasError);
  }
  try {
    if (request.mode === 'manual') {
      return {
        ok: true,
        templateId: request.templateId,
        template: template.template,
        values: validateMaterialInput(template.template.fields, request.input ?? {}),
        canvas: request.canvas,
        sourceKind: 'manual',
      };
    }
    if (!request.source) {
      return invalidInputMessage('服务器预览参数不完整。');
    }
    const resolved = await resolveServerMaterialInput({
      source: request.source,
      fields: template.template.fields,
      networkGeometry: request.networkGeometry,
      overrides: request.input ?? {},
    });
    return {
      ok: true,
      templateId: request.templateId,
      template: template.template,
      values: validateMaterialInput(
        template.template.fields,
        applyMaterialServerOverrides(
          template.template.fields,
          resolved.values,
          request.input ?? {},
        ),
        // 数据来源模式下，用户填不了的字段（导入项目普遍没有的运营时间等）
        // 缺失时允许为空，否则预览永远失败且没有任何补救入口。
        { allowMissingServerDerivedValues: true },
      ),
      canvas: request.canvas,
      sourceKind: resolved.sourceKind,
      sourceRef: resolved.sourceRef,
    };
  } catch (error) {
    return invalidInput(error);
  }
}

export type MaterialResolvedInputResult =
  | {
      ok: true;
      values: Record<string, string>;
      sourceKind: MaterialSourceKind;
      sourceRef: string;
    }
  | { ok: false; status?: number; error?: string; message?: string };

/**
 * 只解析数据来源对应的字段值，不生成 PNG。
 * 工作台用它把「地点 / 坐标」套用成可本地编辑的字段，之后预览走浏览器本地合成。
 */
export async function resolveMaterialServerInputValues(input: {
  templateId: string;
  templateVersion: number;
  source: MaterialServerSourceInput;
  networkGeometry?: MaterialPreviewRequestInput['networkGeometry'];
}): Promise<MaterialResolvedInputResult> {
  const template = await resolveTemplateVersion({
    templateId: input.templateId,
    version: input.templateVersion,
    publishedOnly: true,
  });
  if (!template.ok) {
    return template;
  }
  try {
    const resolved = await resolveServerMaterialInput({
      source: input.source,
      fields: template.template.fields,
      networkGeometry: input.networkGeometry,
    });
    return {
      ok: true,
      values: resolved.values,
      sourceKind: resolved.sourceKind,
      sourceRef: resolved.sourceRef,
    };
  } catch (error) {
    return invalidInput(error);
  }
}

async function resolveServerMaterialInput(input: {
  source: MaterialServerSourceInput;
  fields: MaterialTemplateVersion['fields'];
  networkGeometry?: MaterialPreviewRequestInput['networkGeometry'];
  /** 用户覆盖值：派生下一站、终点等依赖行车方向的字段时需要提前读取。 */
  overrides?: Record<string, string>;
}): Promise<{
  sourceKind: 'transit_line' | 'transit_station' | 'map_location' | 'road_coordinate';
  values: Record<string, string>;
  sourceRef: string;
}> {
  if (input.source.kind === 'transit_line') {
    const resolved = await resolveTransitLineMaterialInput({
      lineId: input.source.lineId,
      stationSourceId: input.source.stationSourceId,
      networkLineKey: input.source.networkLineKey,
      networkNodeId: input.source.networkNodeId,
      fields: input.fields,
      networkGeometry: input.networkGeometry,
      overrides: input.overrides,
    });
    return { ...resolved, sourceKind: 'transit_line' };
  }
  if (input.source.kind === 'transit_station') {
    const resolved =
      'networkNodeId' in input.source
        ? await resolveTransitStationMaterialInput({
            networkNodeId: input.source.networkNodeId,
            lineSelections: input.source.lineSelections,
            terminalRole: input.source.terminalRole,
            fields: input.fields,
            networkGeometry: input.networkGeometry,
          })
        : await resolveTransitStationMaterialInput({
            stationMarkerId: input.source.stationMarkerId,
            direction: input.source.direction,
            lineIds: input.source.lineIds,
            terminalRole: input.source.terminalRole,
            fields: input.fields,
            networkGeometry: input.networkGeometry,
          });
    return { ...resolved, sourceKind: 'transit_station' };
  }
  if (input.source.kind === 'road_coordinate') {
    const resolved = await resolveRoadCoordinateMaterialInput({
      coordinate: [input.source.x, input.source.z],
      fields: input.fields,
    });
    return { ...resolved, sourceKind: 'road_coordinate' };
  }
  const resolved = await resolveMaterialLocationInput({
    locationId: input.source.locationId,
    fields: input.fields,
  });
  return { ...resolved, sourceKind: 'map_location' };
}

async function resolveTemplateVersion(input: {
  templateId: string;
  version: number;
  publishedOnly: boolean;
}): Promise<{ ok: true; template: MaterialTemplateVersion } | MaterialWorkflowFailure> {
  const record = await findMaterialTemplateRecord(input.templateId);
  const template = record && findMaterialTemplateVersion(record, input.version);
  if (!template) {
    return notFound('模板版本不存在。');
  }
  if (input.publishedOnly && template.status !== 'published') {
    return forbidden('只能使用已发布模板。');
  }
  return { ok: true, template };
}

function validateTemplatePayload(input: MaterialTemplateDraftInput): MaterialWorkflowResult {
  const keys = input.fields.map((field) => field.key);
  if (new Set(keys).size !== keys.length) {
    return invalidInputMessage('模板字段键不能重复。');
  }
  try {
    validateMaterialTemplateSource(input.source, input.fields);
  } catch (error) {
    return invalidInput(error);
  }
  return { ok: true };
}

function notFound(message: string): MaterialWorkflowFailure {
  return { ok: false, status: 404, error: 'material_not_found', message };
}

function forbidden(message: string): MaterialWorkflowFailure {
  return { ok: false, status: 403, error: 'material_forbidden', message };
}

function invalidState(message: string): MaterialWorkflowFailure {
  return { ok: false, status: 409, error: 'invalid_material_state', message };
}

function invalidInput(error: unknown): MaterialWorkflowFailure {
  const message =
    error instanceof MaterialInputError ||
    error instanceof MaterialTemplateSourceError ||
    error instanceof Error
      ? error.message
      : '物料参数无法解析，请检查提交内容后重试。';
  return { ok: false, status: 400, error: 'invalid_material_input', message };
}

function invalidInputMessage(message: string): MaterialWorkflowFailure {
  return { ok: false, status: 400, error: 'invalid_material_input', message };
}

function safeFileName(value: string): string {
  return sanitizeFileNamePart(value, 80) || 'material';
}

function compactMaterialWatermarkId(value: string): string {
  const normalized = value.trim();
  return Array.from(normalized).slice(0, 12).join('');
}

function formatMaterialWatermarkTimestamp(value: string): string {
  const parts = Object.fromEntries(
    materialWatermarkTimestampFormatter
      .formatToParts(new Date(value))
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
}

function applyMaterialServerOverrides(
  fields: MaterialTemplateVersion['fields'],
  resolvedValues: Record<string, string>,
  overrides: Record<string, string>,
): Record<string, string> {
  const allowedKeys = new Set(
    fields.filter((field) => field.serverOverride).map((field) => field.key),
  );
  for (const key of Object.keys(overrides)) {
    if (allowedKeys.has(key)) {
      continue;
    }
    // 数据来源**没有解析出值**的字段（典型是项目线网不带首末班车时间），
    // 用户补录的是来源缺失的数据，不算覆盖服务器数据 —— 否则这类字段永远填不进去。
    if (!(resolvedValues[key] ?? '').trim()) {
      continue;
    }
    throw new MaterialInputError(`字段 ${key} 不允许覆盖服务器数据。`);
  }
  return { ...resolvedValues, ...overrides };
}

function sanitizeFileNamePart(value: string, maximumLength: number): string {
  return Array.from(
    value
      .replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[. ]+$/g, ''),
  )
    .slice(0, maximumLength)
    .join('');
}

const materialSummaryIgnoredFieldKeys = new Set([
  'currentStationIndex',
  'routeStations',
  'routeMapData',
  'roadNamePinyin',
  'postalCode',
  'signColor',
  'directionMode',
  'arrowMode',
  'accentColor',
]);

/** 提取用于文件名与审计的内容摘要（模板名之外还能分辨出具体内容）。 */
function buildMaterialContentSummary(
  template: MaterialTemplateVersion,
  values: Record<string, string>,
): string {
  if (template.fields.some((field) => field.glyph?.renderer === 'metro_wayfinding')) {
    return buildMetroWayfindingContentSummary(values.layout ?? '');
  }
  const contentParts: string[] = [];
  for (const field of template.fields) {
    if (
      materialSummaryIgnoredFieldKeys.has(field.key) ||
      (field.kind === 'select' && field.key !== 'terminalRole')
    ) {
      continue;
    }
    const value = sanitizeFileNamePart(values[field.key] ?? '', 20);
    if (!value || contentParts.includes(value)) {
      continue;
    }
    contentParts.push(value);
    if (contentParts.length >= 3) {
      break;
    }
  }
  return contentParts.join('_');
}

/** 地铁导视的字段值是一大段 layout JSON，改为从文本元素里提取可读内容。 */
function buildMetroWayfindingContentSummary(layoutValue: string): string {
  if (!layoutValue.trim()) {
    return '';
  }
  let layout: ReturnType<typeof parseMetroWayfindingLayout>;
  try {
    layout = parseMetroWayfindingLayout(layoutValue);
  } catch {
    return '';
  }
  const texts = collectMetroWayfindingTexts(layout);
  const seen = new Set<string>();
  const parts: string[] = [];
  for (const text of texts) {
    const value = sanitizeFileNamePart(text.trim(), 20);
    if (!value || seen.has(value)) {
      continue;
    }
    seen.add(value);
    parts.push(value);
    if (parts.length >= 3) {
      break;
    }
  }
  return parts.join('_');
}

function buildMaterialExportFileName(
  template: MaterialTemplateVersion,
  contentSummary: string,
  exportId: string,
): string {
  return (
    [sanitizeFileNamePart(template.title, 40) || 'material', contentSummary, exportId.slice(-8)]
      .filter(Boolean)
      .join('_') + '.png'
  );
}

async function emitEvent<TType extends YctEventType>(
  type: TType,
  actorType: 'anonymous' | 'user' | 'admin',
  actorId: string | undefined,
  payload: YctEventPayloadMap[TType],
): Promise<void> {
  await publishDomainEvent({
    eventId: `event_${randomUUID()}`,
    type,
    occurredAt: new Date().toISOString(),
    actor: actorId ? { type: actorType, id: actorId } : { type: actorType },
    payload,
  });
}
