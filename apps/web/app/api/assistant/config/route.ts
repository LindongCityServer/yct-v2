import { resolveAssistantSiteDefault } from '../../../../lib/assistant/default-key';
import { readWebAssistantAccess } from '../../../../lib/assistant/web-access';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

/**
 * 问一问的公开模型配置：只告诉浏览器“站点有没有默认模型、用哪个服务商和模型、当前是否已登录”，
 * 不返回 Key。前端据此决定是直接提问、使用自己的 Key，还是引导访客配置自己的 Key。
 *
 * 站点默认 Key 只对登录用户开放；匿名用户必须自带模型 Key 才能使用模型回答/语音能力。
 */
export async function GET(request: Request) {
  const site = resolveAssistantSiteDefault();
  const access = await readWebAssistantAccess(request);
  return Response.json(
    {
      defaultKeyAvailable: site.available,
      providerId: site.providerId,
      model: site.model,
      signedIn: access.ok,
    },
    {
      headers: {
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
      },
    },
  );
}
