import { describe, expect, it, vi } from 'vitest';
import { createDesktopOAuthFlow } from '../useDesktopOAuth';
import type { DesktopOAuthStartOptions } from '@/api/mcpApi';

const options: DesktopOAuthStartOptions = {
  config_id: 'config-1',
  resource: 'https://resource.example/mcp',
  preregistered_client_id: 'public-client',
  scopes: ['read'],
};

describe('createDesktopOAuthFlow', () => {
  it('starts authorization, connects the MCP resource after callback, and reports completion', async () => {
    const api = {
      authorizeDesktop: vi.fn(async () => ({
        transaction_id: 'tx-1', redirect_uri: 'http://127.0.0.1:6274/oauth/callback', authorization_started: true,
      })),
      desktopOAuthStatus: vi.fn()
        .mockResolvedValueOnce({ transaction_id: 'tx-1', state: 'waiting-for-callback', error: null })
        .mockResolvedValueOnce({ transaction_id: 'tx-1', state: 'authorized', error: null }),
      cancelDesktopOAuth: vi.fn(async () => undefined),
    };
    const connectAfterAuthorization = vi.fn(async () => undefined);
    const flow = createDesktopOAuthFlow(api, { pollIntervalMs: 0 }, connectAfterAuthorization);

    await flow.start(options);

    expect(connectAfterAuthorization).toHaveBeenCalledOnce();
    expect(connectAfterAuthorization).toHaveBeenCalledWith({ config_id: options.config_id, resource: options.resource });
    expect(flow.state.value).toBe('authorized');
    expect(api.authorizeDesktop).toHaveBeenCalledWith(options);
    expect(api.desktopOAuthStatus).toHaveBeenCalledTimes(2);
    expect(flow.redirectUri.value).toBe('http://127.0.0.1:6274/oauth/callback');
  });

  it('surfaces the post-authorization MCP connection failure safely, keeping the grant usable', async () => {
    const api = {
      authorizeDesktop: vi.fn(async () => ({
        transaction_id: 'tx-connect-failure', redirect_uri: 'http://127.0.0.1:6274/oauth/callback', authorization_started: true,
      })),
      desktopOAuthStatus: vi.fn(async () => ({ transaction_id: 'tx-connect-failure', state: 'authorized' as const, error: null })),
      cancelDesktopOAuth: vi.fn(async () => undefined),
    };
    const flow = createDesktopOAuthFlow(api, { pollIntervalMs: 0 }, async () => {
      throw new Error('access_token=private');
    });

    await flow.start(options);

    expect(flow.error.value).not.toContain('private');
    expect(flow.error.value).toContain('MCP 握手连接失败');

    flow.clearError();

    expect(flow.state.value).toBe('authorized');
    expect(flow.error.value).toBeNull();
  });
  it('cancels the pending server transaction and clears its public state', async () => {
    let releasePoll!: (value: { transaction_id: string; state: 'waiting-for-callback'; error: null }) => void;
    const api = {
      authorizeDesktop: vi.fn(async () => ({ transaction_id: 'tx-2', redirect_uri: 'http://127.0.0.1:6274/oauth/callback', authorization_started: true })),
      desktopOAuthStatus: vi.fn(() => new Promise<import('@/api/mcpApi').DesktopOAuthStatus>((resolve) => { releasePoll = resolve; })),
      cancelDesktopOAuth: vi.fn(async () => undefined),
    };
    const flow = createDesktopOAuthFlow(api, { pollIntervalMs: 0 });
    const starting = flow.start(options);
    await vi.waitFor(() => expect(api.desktopOAuthStatus).toHaveBeenCalled());

    await flow.cancel();
    releasePoll({ transaction_id: 'tx-2', state: 'waiting-for-callback', error: null });
    await starting;

    expect(api.cancelDesktopOAuth).toHaveBeenCalledWith('tx-2');
    expect(flow.state.value).toBe('idle');
    expect(flow.redirectUri.value).toBeNull();
  });


  it('reports the backend timeout at the waiting step and drops its launch URL', async () => {
    const api = {
      authorizeDesktop: vi.fn(async () => ({ transaction_id:'tx', authorization_started:true, redirect_uri:'loopback', authorization_url:'https://issuer.test/authorize' })),
      desktopOAuthStatus: vi.fn(async () => ({transaction_id:'tx', state:'failed' as const, exchanging:false, error:'timeout'})),
      cancelDesktopOAuth: vi.fn(),
    };
    const flow = createDesktopOAuthFlow(api);
    await flow.start(options);
    expect(flow.error.value).toContain('超时');
    expect(flow.launchUrl.value).toBe('');
    expect(flow.exchanging.value).toBe(false);
  });
  it('does not expose raw backend error details in the UI', async () => {
    const api = {
      authorizeDesktop: vi.fn(async () => { throw new Error('token=very-secret'); }),
      desktopOAuthStatus: vi.fn(),
      cancelDesktopOAuth: vi.fn(async () => undefined),
    };
    const flow = createDesktopOAuthFlow(api);

    await flow.start(options);

    expect(flow.state.value).toBe('failed');
    expect(flow.error.value).toBe('OAuth 授权未能启动，请检查服务器与客户端配置。');
    expect(flow.error.value).not.toContain('very-secret');
  });
});
