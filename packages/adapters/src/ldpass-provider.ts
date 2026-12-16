import type {
  ClientSessionInput,
  IdentityProvider,
  LdpassClientSessionResponse,
  LoginRedirectInput,
} from '@yct/contracts';

export interface LdpassIdentityProviderConfig {
  baseUrl: string;
  clientId: string;
  /**
   * 读取临东通会话的超时时间，默认 8000 ms。
   *
   * 上游无响应时不能让登录链路一直挂着：超时后抛错，由调用方返回明确的 502/503 降级提示。
   */
  fetchTimeoutMs?: number;
}

export class LdpassIdentityProvider implements IdentityProvider {
  readonly id = 'ldpass';
  readonly name = '临东通';

  constructor(private readonly config: LdpassIdentityProviderConfig) {}

  async buildLoginUrl(input: LoginRedirectInput): Promise<string> {
    const url = new URL('/login', this.config.baseUrl);
    url.searchParams.set('client_id', this.config.clientId);
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  async readClientSession(input: ClientSessionInput): Promise<LdpassClientSessionResponse> {
    const url = new URL('/api/auth/client-session', this.config.baseUrl);
    url.searchParams.set('client_id', input.clientId);

    const response = await fetch(url, {
      headers: input.cookieHeader ? { cookie: input.cookieHeader } : undefined,
      credentials: 'include',
      // AbortSignal.timeout 到点直接中断请求，避免上游无响应时把 Node 连接与请求一起堆住。
      signal: AbortSignal.timeout(this.config.fetchTimeoutMs ?? 8_000),
    });

    if (!response.ok) {
      throw new Error(`ldpass client-session failed: ${response.status}`);
    }

    return (await response.json()) as LdpassClientSessionResponse;
  }
}
