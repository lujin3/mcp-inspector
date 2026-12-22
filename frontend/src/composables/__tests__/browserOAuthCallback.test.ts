import { describe, expect, it, vi } from 'vitest';
import type { McpApiService } from '@/api/mcpApi';
import { handleBrowserOAuthCallback } from '../browserOAuthCallback';

function fixture(callbackPath = '/oauth/callback') {
  const values = new Map<string, string>([['mcp-browser-oauth-transaction', '{"transaction_id":"tx-1"}']]);
  const storage = {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
  };
  const location = {
    origin: 'https://inspector.example',
    pathname: callbackPath,
    href: `https://inspector.example${callbackPath}?code=secret&state=secret`,
    search: '?code=secret&state=secret',
    hash: '',
  };
  const history = { replaceState: vi.fn() };
  const api = { completeBrowserOAuth: vi.fn(async () => ({ connected: true })) } as unknown as Pick<McpApiService, 'completeBrowserOAuth'>;
  return { values, storage, location, history, api };
}

describe('handleBrowserOAuthCallback', () => {
  it('cleans sensitive callback parameters before exchanging the code once', async () => {
    const context = fixture();
    await expect(handleBrowserOAuthCallback(context.api, context.location, context.history, context.storage)).resolves.toBe('completed');
    expect(context.history.replaceState).toHaveBeenCalledOnce();
    expect(context.history.replaceState.mock.calls[0]?.[2]).toBe('https://inspector.example/oauth/callback');
    expect(context.api.completeBrowserOAuth).toHaveBeenCalledOnce();
    expect(vi.mocked(context.api.completeBrowserOAuth).mock.calls[0]?.[0]).toBe(context.location.href);
    expect(context.storage.getItem).not.toHaveBeenCalled();
    expect(context.storage.removeItem).not.toHaveBeenCalled();
  });

  it('returns not-callback without touching state on other paths', async () => {
    const context = fixture('/');
    await expect(handleBrowserOAuthCallback(context.api, context.location, context.history, context.storage)).resolves.toBe('not-callback');
    expect(context.api.completeBrowserOAuth).not.toHaveBeenCalled();
    expect(context.history.replaceState).not.toHaveBeenCalled();
  });

  it('rejects the callback processor failure without leaking callback data', async () => {
    const context = fixture();
    vi.mocked(context.api.completeBrowserOAuth).mockRejectedValue(new Error('token secret-code verifier'));
    await expect(handleBrowserOAuthCallback(context.api, context.location, context.history, context.storage)).rejects.not.toThrow(/secret-code|verifier/);
  });
});
