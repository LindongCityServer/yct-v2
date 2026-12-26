import { NextRequest, NextResponse } from 'next/server';
import { materialPreviewRequestSchema } from '@yct/schemas';
import { readApiJsonBody, withApiHandler } from '../../../../lib/api-response';
import { requireActiveLdpassUser } from '../../../../lib/user-auth';
import { prepareMaterialPreview } from '../../../../lib/material-workflow';
import { resolveClientIp } from '../../../../lib/request-client-ip';
import { resolveClientIpLocation } from '../../../../lib/client-ip-location';
import { formatValidationErrorMessage } from '../../../../lib/validation-error-message';

export const POST = withApiHandler(async (request: NextRequest) => {
  const body = await readApiJsonBody(request);
  if (!body.ok) {
    return body.response;
  }

  const parsed = materialPreviewRequestSchema.safeParse(body.data);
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
  // 自动预览很频繁，属地查询用更短超时；结果会缓存 6 小时。
  const ipLocation = await resolveClientIpLocation(ipAddress, 800);
  const result = await prepareMaterialPreview({
    request: parsed.data,
    actor: user.ok ? { id: user.ldpassUserId, label: user.username } : undefined,
    anonymousLabel: ipAddress,
    ipAddress,
    ipLocation,
    signal: request.signal,
  });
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
});
