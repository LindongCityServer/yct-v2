import { NextRequest, NextResponse } from 'next/server';
import { materialPreviewRequestSchema } from '@yct/schemas';
import { requireActiveLdpassUser } from '../../../../lib/user-auth';
import { prepareMaterialPreview } from '../../../../lib/material-workflow';
import { resolveMaterialOutputSize } from '../../../../lib/material-renderer';
import { resolveClientIp } from '../../../../lib/request-client-ip';
import { resolveClientIpLocation } from '../../../../lib/client-ip-location';
import {
  consumePublicRenderRateLimit,
  exceedsPixelBudget,
  publicRenderAnonymousMaxPixels,
  publicRenderVerifiedMaxPixels,
  tryAcquirePublicRenderSlot,
  withPublicRenderDeadline,
} from '../../../../lib/public-render-guard';
import { formatValidationErrorMessage } from '../../../../lib/validation-error-message';

export async function POST(request: NextRequest) {
  const parsed = materialPreviewRequestSchema.safeParse(await request.json());
  if (!parsed.success) {
    return NextResponse.json(
      {
        error: 'invalid_material_preview',
        message: formatValidationErrorMessage('物料预览参数不符合要求', parsed.error),
        issues: parsed.error.issues,
      },
      { status: 400 },
    );
  }
  const user = await requireActiveLdpassUser(request);
  const ipAddress = resolveClientIp(request.headers);
  // 自动预览是匿名可打的高频渲染入口：先按来源 IP 限流，再占用全局渲染并发槽。
  const rateLimit = consumePublicRenderRateLimit('materials-preview', ipAddress, {
    windowMs: 60_000,
    maximum: 30,
  });
  if (!rateLimit.allowed) {
    return NextResponse.json(
      {
        error: 'material_preview_rate_limited',
        message: `预览过于频繁，请 ${rateLimit.retryAfterSeconds} 秒后再试。`,
      },
      { status: 429, headers: { 'Retry-After': String(rateLimit.retryAfterSeconds) } },
    );
  }
  // 像素预算是成本闸门：未登录通道额度更低，超出在渲染前直接拒绝，不进 resvg。
  const outputSize = resolveMaterialOutputSize(parsed.data.canvas);
  const pixelBudget = user.ok ? publicRenderVerifiedMaxPixels : publicRenderAnonymousMaxPixels;
  if (exceedsPixelBudget(outputSize.widthPx, outputSize.heightPx, pixelBudget)) {
    return NextResponse.json(
      {
        error: 'material_preview_too_large',
        message: `预览尺寸 ${outputSize.widthPx}×${outputSize.heightPx} 超出当前通道上限，请降低每米像素数或缩小画布。`,
      },
      { status: 413 },
    );
  }
  // 自动预览很频繁，属地查询用更短超时；结果会缓存 6 小时。
  const ipLocation = await resolveClientIpLocation(ipAddress, 800);
  const release = tryAcquirePublicRenderSlot();
  if (!release) {
    return NextResponse.json(
      {
        error: 'material_preview_busy',
        message: '预览渲染繁忙，请稍后重试。',
      },
      { status: 429, headers: { 'Retry-After': '1' } },
    );
  }
  let result: Awaited<ReturnType<typeof prepareMaterialPreview>>;
  try {
    // 释放并发槽挂在底层渲染 Promise 上：响应超时返回 504 时，底层渲染仍会占用槽位直到真正结束。
    const renderPromise = prepareMaterialPreview({
      request: parsed.data,
      actor: user.ok ? { id: user.ldpassUserId, label: user.username } : undefined,
      anonymousLabel: ipAddress,
      ipAddress,
      ipLocation,
      signal: request.signal,
    }).finally(release);
    result = await withPublicRenderDeadline(renderPromise);
  } catch (error) {
    if (error instanceof Error && error.name === 'PublicRenderTimeoutError') {
      return NextResponse.json(
        { error: 'material_preview_timeout', message: '预览渲染超时，请缩小画布后重试。' },
        { status: 504 },
      );
    }
    throw error;
  }
  if (!result.ok) {
    return NextResponse.json(result, { status: result.status ?? 400 });
  }
  if (!result.png || !result.widthPx || !result.heightPx) {
    return NextResponse.json(
      { error: 'material_preview_unavailable', message: '物料预览结果不可用。' },
      { status: 500 },
    );
  }
  return new NextResponse(new Uint8Array(result.png), {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'no-store',
      'X-Yct-Material-Preview-Width': String(result.widthPx),
      'X-Yct-Material-Preview-Height': String(result.heightPx),
      'X-Yct-Material-Preview-Id': result.previewId ?? '',
      'X-Yct-Material-Content-Summary': encodeURIComponent(result.contentSummary ?? ''),
    },
  });
}
