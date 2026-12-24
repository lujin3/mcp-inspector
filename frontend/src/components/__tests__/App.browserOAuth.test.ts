// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const nativeInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', async (original) => ({ ...await original<object>(), invoke: nativeInvoke }));

const connectMock = vi.fn();
const completeBrowserOAuthMock = vi.fn();
const cancelBrowserOAuthMock = vi.fn();
const beginBrowserOAuthMock = vi.fn();
const clearAuthorizationMock = vi.fn();

vi.mock('@/api/mcpApi', async () => {
  const { reactive } = await import('vue');
  const mcpApi = reactive({
    connect: (...args: unknown[]) => connectMock(...args),
    disconnect: vi.fn(async () => {}),
    listTools: vi.fn(async () => []),
    listResources: vi.fn(async () => []),
    listResourcesPage: vi.fn(async () => ({ resources: [], nextCursor: null })),
    listResourceTemplatesPage: vi.fn(async () => ({ resource_templates: [], nextCursor: null })),
    listPrompts: vi.fn(async () => []),
    callTool: vi.fn(async () => ({})),
    beginBrowserOAuth: (...args: unknown[]) => beginBrowserOAuthMock(...args),
    completeBrowserOAuth: (...args: unknown[]) => completeBrowserOAuthMock(...args),
    cancelBrowserOAuth: () => cancelBrowserOAuthMock(),
    clearAuthorization: (...args: unknown[]) => clearAuthorizationMock(...args),
    setAuthorizationRequiredHandler: vi.fn(),
    onServerRequest: vi.fn(() => () => {}),
    onServerRequestCancelled: vi.fn(() => () => {}),
    respondServerRequest: vi.fn(),
    getPrompt: vi.fn(),
    completePromptArgument: vi.fn(),
  });
  return { mcpApi, isRunningInTauri: () => false };
});

import App from '../../App.vue';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement;
const configs = [
  { id: 'a', name: 'Alpha', url: 'https://alpha.test/mcp', headerCount: 0, headerNames: [], timestamp: 1 },
  { id: 'b', name: 'Beta', url: 'https://beta.test/mcp', headerCount: 0, headerNames: [], timestamp: 2 },
];

async function mountCallback(transaction: unknown, resolvedConfigs = configs) {
  localStorage.setItem('mcp-connection-configs', JSON.stringify(resolvedConfigs));
  if (transaction !== undefined) sessionStorage.setItem('mcp-browser-oauth-transaction', JSON.stringify(transaction));
  window.history.replaceState(null, '', '/oauth/callback?code=opaque-code&state=opaque-state');
  root = document.createElement('div'); document.body.append(root);
  app = createApp(App); app.mount(root); await nextTick(); await nextTick();
}
const workspaceVisible = () => {
  const item = root.querySelector<HTMLElement>('.inspector-workspace');
  return !!item && item.style.display !== 'none';
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear(); sessionStorage.clear();
  connectMock.mockImplementation(async (url: string) => ({
    connected: true, url, session_id: 'sess-b', protocol_version: '2026-07-28',
    capabilities: { tools: {}, resources: {}, prompts: {} },
    server_info: { name: 'Server B' }, client_info: { name: 'mcp-inspector', version: '0.0.9' },
  }));
  completeBrowserOAuthMock.mockResolvedValue({ connected: true });
  beginBrowserOAuthMock.mockResolvedValue({ transaction_id: 'tx', authorization_url: 'https://as.test/authorize', redirect_uri: 'http://localhost/oauth/callback', state: 'state' });
});
afterEach(() => {
  app?.unmount(); root?.remove(); app = undefined; root?.remove?.();
  window.history.replaceState(null, '', '/');
});

it('browser startup does not initialize a native tray or expose application quit', async () => {
  root = document.createElement('div'); document.body.append(root);
  app = createApp(App); app.mount(root); await nextTick();
  expect(nativeInvoke).not.toHaveBeenCalled();
  expect(root.textContent).not.toContain('退出应用');
});

describe('browser OAuth callback restoration', () => {
  it('restores the exact non-first transaction binding and opens only that workspace after handshake', async () => {
    await mountCallback({ config_id: 'b', resource: 'https://beta.test/mcp', expires_at: Date.now() + 60_000 });
    await vi.waitFor(() => expect(workspaceVisible()).toBe(true));
    expect(root.querySelector('[data-testid="agent-navigation"]')).toBeNull();
    expect(root.querySelector('#agent-pane')).toBeNull();
    expect(root.querySelector('.inspector-workspace')?.getAttribute('aria-label')).toContain('Beta');
    expect(completeBrowserOAuthMock).toHaveBeenCalledOnce();
    expect(completeBrowserOAuthMock.mock.calls[0]?.[1]).toBe('b');
    expect(connectMock).toHaveBeenCalledWith('https://beta.test/mcp', [], { oauth_config_id: 'b' });
    expect(connectMock).not.toHaveBeenCalledWith('https://alpha.test/mcp', expect.anything(), expect.anything());
    expect(sessionStorage.getItem('mcp-browser-oauth-transaction')).toBeNull();
  });

  it('cleans sensitive callback data and rejects an expired transaction without connecting any profile', async () => {
    await mountCallback({ config_id: 'b', resource: 'https://beta.test/mcp', expires_at: Date.now() - 1 });
    await vi.waitFor(() => expect(root.textContent).toContain('OAuth 回调已过期'));
    expect(completeBrowserOAuthMock).not.toHaveBeenCalled();
    expect(connectMock).not.toHaveBeenCalled();
    expect(window.location.search).toBe('');
    expect(window.location.pathname).toBe('/oauth/callback');
    expect(sessionStorage.getItem('mcp-browser-oauth-transaction')).toBeNull();
    expect(document.body.textContent).not.toContain('opaque-code');
  });

  it('does not fall back to the first profile when the saved callback target address changed', async () => {
    await mountCallback(
      { config_id: 'b', resource: 'https://old-beta.test/mcp', expires_at: Date.now() + 60_000 },
      [configs[0], { ...configs[1], url: 'https://new-beta.test/mcp' }],
    );
    await vi.waitFor(() => expect(root.textContent).toContain('地址已修改'));
    expect(completeBrowserOAuthMock).not.toHaveBeenCalled();
    expect(connectMock).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('mcp-browser-oauth-transaction')).toBeNull();
    expect(window.location.search).toBe('');
  });

  it('keeps the connection view without a workspace when authorization succeeds but the MCP handshake fails', async () => {
    connectMock.mockRejectedValueOnce(new Error('protocol negotiation failed'));
    await mountCallback({ config_id: 'b', resource: 'https://beta.test/mcp', expires_at: Date.now() + 60_000 });
    await vi.waitFor(() => expect(root.querySelector('.connection-outcome')?.textContent).toContain('协议握手失败'));
    expect(workspaceVisible()).toBe(false);
    expect(root.querySelector('.pending-workspace')).toBeTruthy();
    expect(root.textContent).toContain('Beta');
  });
});
