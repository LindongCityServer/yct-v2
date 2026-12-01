import { resolveAssistantSiteDefault } from '../../../../lib/assistant/default-key';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * 问一问的公开模型配置：只告诉浏览器“站点有没有默认模型、用哪个服务商和模型”，
 * 不返回 Key。前端据此决定是直接提问，还是引导访客配置自己的 Key。
 */
export function GET() {
  const site = resolveAssistantSiteDefault();
  return Response.json(
    {
      defaultKeyAvailable: site.available,
      providerId: site.providerId,
      model: site.model,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    },
  );
}
