import { NextRequest, NextResponse } from 'next/server';
import { requireYctAdmin } from '../../../../../lib/admin-auth';
import {
  executeRemoteAdminOperations,
  parseRemoteAdminOperations,
  publishRemoteAdminBatchEvent,
  remoteAdminMaxOperations,
  remoteAdminResourceCatalog,
} from '../../../../../lib/admin-remote-api';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  return NextResponse.json({
    version: 1,
    maxOperations: remoteAdminMaxOperations,
    resources: remoteAdminResourceCatalog,
    usage:
      'POST /api/admin/remote/batch，body: { operations: [{ method, path, body? }], dryRun?: boolean }；支持 Bearer Token 或后台登录会话。',
  });
}

export async function POST(request: NextRequest) {
  const admin = await requireYctAdmin(request);
  if (!admin.ok) {
    return admin.response;
  }
  const rawBody = await request.json().catch(() => null);
  const parsed = parseRemoteAdminOperations(rawBody);
  if (!parsed.ok) {
    return NextResponse.json(
      { error: 'invalid_remote_admin_batch', message: parsed.message },
      { status: 400 },
    );
  }
  const dryRun = Boolean(
    rawBody && typeof rawBody === 'object' && (rawBody as { dryRun?: unknown }).dryRun === true,
  );
  const results = await executeRemoteAdminOperations(request, parsed.operations, { dryRun });
  if (!dryRun) {
    await publishRemoteAdminBatchEvent({ actorId: admin.ldpassUserId, results }).catch(
      () => undefined,
    );
  }
  const succeeded = results.filter((result) => result.ok).length;
  return NextResponse.json({
    ok: succeeded === results.length,
    dryRun,
    summary: {
      total: results.length,
      succeeded,
      failed: results.length - succeeded,
    },
    results,
  });
}
