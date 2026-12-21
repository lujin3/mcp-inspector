import { describe, expect, it, vi } from 'vitest';
import type { BrowserOAuthOptions, McpApiService } from '@/api/mcpApi';
import { createBrowserOAuthFlow } from '../useBrowserOAuth';

const options: BrowserOAuthOptions = {
  config_id: 'config-1',
  resource: 'https://resource.example/mcp',
  redirect_uri: 'https://inspector.example/oauth/callback',
  preregistered_client_id: 'public-client',
};

describe('createBrowserOAuthFlow', () => {
  it('stores the transaction and navigates to the returned authorization URL', async () => {
    const api = {
      beginBrowserOAuth: vi.fn(async () => ({ transaction_id: 'tx-1', authorization_url: 'https://as.example/authorize?state=opaque', redirect_uri: options.redirect_uri, state: 'opaque' })),
      completeBrowserOAuth: vi.fn(async () => ({ connected: true })),
      cancelBrowserOAuth: vi.fn(),
    } as unknown as Pick<McpApiService, 'beginBrowserOAuth' | 'completeBrowserOAuth' | 'cancelBrowserOAuth'>;
    const navigate = vi.fn();
    const flow = createBrowserOAuthFlow(api, { navigate, getBinding: () => ({ config_id: options.config_id, resource: options.resource }) });

    await flow.start(options);

    expect(navigate).toHaveBeenCalledWith('https://as.example/authorize?state=opaque');
    expect(flow.state.value).toBe('waiting-for-callback');
  });

  it('restores the saved config/resource binding after a top-level callback reload', async () => {
    const api = {
      beginBrowserOAuth: vi.fn(),
      completeBrowserOAuth: vi.fn(async () => ({ connected: true })),
      cancelBrowserOAuth: vi.fn(),
    } as unknown as Pick<McpApiService, 'beginBrowserOAuth' | 'completeBrowserOAuth' | 'cancelBrowserOAuth'>;
    const active = { config_id: 'config-1', resource: options.resource };
    const flow = createBrowserOAuthFlow(api, { navigate: vi.fn(), getBinding: () => active });
    flow.resume({ config_id: 'config-1', resource: options.resource });

    await expect(flow.completeCallback('https://inspector.example/oauth/callback?code=opaque&state=opaque')).resolves.toBe('completed');
    expect(api.completeBrowserOAuth).toHaveBeenCalledOnce();
    expect(flow.state.value).toBe('authorized');
  });

  it('reports authorization separately when the subsequent MCP handshake fails', async () => {
    const api = {
      beginBrowserOAuth: vi.fn(async () => ({ transaction_id: 'tx-1', authorization_url: 'https://as.example/authorize', redirect_uri: options.redirect_uri, state: 'opaque' })),
      completeBrowserOAuth: vi.fn(async () => ({ connected: true })),
      cancelBrowserOAuth: vi.fn(),
    } as unknown as Pick<McpApiService, 'beginBrowserOAuth' | 'completeBrowserOAuth' | 'cancelBrowserOAuth'>;
    const flow = createBrowserOAuthFlow(api, {
      navigate: vi.fn(),
      getBinding: () => ({ config_id: options.config_id, resource: options.resource }),
      onAuthorized: async () => { throw new Error('raw protocol details'); },
    });
    await flow.start(options);
    flow.resume({ config_id: options.config_id, resource: options.resource });

    await expect(flow.completeCallback('https://inspector.example/oauth/callback?code=opaque&state=opaque')).rejects.toThrow();
    expect(flow.state.value).toBe('failed');
    // Product decision (2026-12-18): the raw connection error is shown
    // verbatim on the OAuth panel (the same text the connection log shows).
    expect(flow.error.value).toBe('raw protocol details');
  });

  it('cancels the pending transaction and prevents a late callback from connecting', async () => {
    const api = {
      beginBrowserOAuth: vi.fn(async () => ({ transaction_id: 'tx-1', authorization_url: 'https://as.example/authorize', redirect_uri: options.redirect_uri, state: 'opaque' })),
      completeBrowserOAuth: vi.fn(async () => ({ connected: true })),
      cancelBrowserOAuth: vi.fn(),
    } as unknown as Pick<McpApiService, 'beginBrowserOAuth' | 'completeBrowserOAuth' | 'cancelBrowserOAuth'>;
    const navigate = vi.fn();
    const onAuthorized = vi.fn();
    const flow = createBrowserOAuthFlow(api, { navigate, getBinding: () => ({ config_id: options.config_id, resource: options.resource }), onAuthorized });
    await flow.start(options);

    flow.cancel();
    await expect(flow.completeCallback('https://inspector.example/oauth/callback?code=late&state=opaque')).rejects.toThrow();

    expect(api.cancelBrowserOAuth).toHaveBeenCalledTimes(2);
    expect(api.completeBrowserOAuth).not.toHaveBeenCalled();
    expect(onAuthorized).not.toHaveBeenCalled();
    expect(flow.state.value).toBe('failed');
  });

  it('rejects callback completion after the selected config or resource changes', async () => {
    const api = {
      beginBrowserOAuth: vi.fn(async () => ({ transaction_id: 'tx-1', authorization_url: 'https://as.example/authorize', redirect_uri: options.redirect_uri, state: 'opaque' })),
      completeBrowserOAuth: vi.fn(async () => ({ connected: true })),
      cancelBrowserOAuth: vi.fn(),
    } as unknown as Pick<McpApiService, 'beginBrowserOAuth' | 'completeBrowserOAuth' | 'cancelBrowserOAuth'>;
    const binding = { config_id: options.config_id, resource: options.resource };
    const flow = createBrowserOAuthFlow(api, { navigate: vi.fn(), getBinding: () => binding });
    await flow.start(options);
    binding.config_id = 'config-2';

    await expect(flow.completeCallback('https://inspector.example/oauth/callback?code=opaque&state=opaque')).rejects.toThrow();
    expect(api.completeBrowserOAuth).not.toHaveBeenCalled();
  });
});
