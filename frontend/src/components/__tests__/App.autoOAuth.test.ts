// @vitest-environment jsdom
// App-level wiring test: a 401 "authorization required" from the desktop
// connect command must start the automatic OAuth flow even though the
// connection attempt is still in flight (isConnecting === true), because the
// handler fires inside the connect await. Regression guard for a guard that
// silently skipped authorization during the connecting phase.
import { createApp, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connectMock = vi.fn();
const authorizeDesktopMock = vi.fn();
const desktopOAuthStatusMock = vi.fn();
// Mirrors the real service: a "authorization required" connect error invokes
// the handler registered via setAuthorizationRequiredHandler before
// rethrowing a sanitized error.
let authorizationRequiredHandler: ((context: { config_id: string | null; resource: string; challenge: string | null }) => Promise<void> | void) | undefined;

vi.mock('@/api/mcpApi', async () => {
  const { reactive } = await import('vue');
  const mcpApi = reactive({
    connect: async (...args: unknown[]) => {
      try {
        return await connectMock(...args);
      } catch (error) {
        if (error instanceof Error && error.message === 'authorization required') {
          const [url, , options] = args as [string, unknown, { oauth_config_id?: string } | undefined];
          await authorizationRequiredHandler?.({
            config_id: options?.oauth_config_id ?? null,
            resource: url,
            challenge: null,
          });
          throw new Error('OAuth authorization required');
        }
        throw error;
      }
    },
    disconnect: vi.fn(async () => {}),
    listTools: vi.fn(async () => []),
    listResources: vi.fn(async () => []),
    listPrompts: vi.fn(async () => []),
    listPromptsPage: vi.fn(async () => null),
    callTool: vi.fn(async () => ({})),
    authorizeDesktop: (...args: unknown[]) => authorizeDesktopMock(...args),
    desktopOAuthStatus: (...args: unknown[]) => desktopOAuthStatusMock(...args),
    cancelDesktopOAuth: vi.fn(async () => {}),
    setAuthorizationRequiredHandler: (handler?: typeof authorizationRequiredHandler) => {
      authorizationRequiredHandler = handler;
    },
    onServerRequest: vi.fn(),
    onServerRequestCancelled: vi.fn(),
    respondServerRequest: vi.fn(),
    clearAuthorization: vi.fn(async () => 'local'),
    cancelBrowserOAuth: vi.fn(),
  });
  return { mcpApi, isRunningInTauri: () => true };
});

import App from '../../App.vue';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement | undefined;

async function mountApp() {
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(App);
  app.mount(root);
  await nextTick();
}

function findButton(text: string): HTMLButtonElement {
  const buttons = [...document.querySelectorAll('button')];
  const match = buttons.find((button) => button.textContent?.includes(text));
  if (!match) {
    const labels = buttons.map((button) => button.textContent?.trim());
    throw new Error(`button "${text}" not found; buttons: ${labels.join(' | ')}`);
  }
  return match as HTMLButtonElement;
}

describe('automatic OAuth after a 401 connect (desktop wiring)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    // Force the desktop mode the same way the production code detects it.
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    app?.unmount();
    root?.remove();
    app = undefined;
    root = undefined;
  });

  it('starts the desktop OAuth flow while the 401-handling connect is still connecting', async () => {
    // Saved config so startAutomaticOAuth has a config id to authorize.
    localStorage.setItem('mcp-connection-configs', JSON.stringify([
      { id: 'cfg-1', name: 'Protected', url: 'http://127.0.0.1:9/mcp', headers: [], timestamp: 1 },
    ]));

    connectMock.mockImplementation(async () => {
      throw new Error('authorization required');
    });
    authorizeDesktopMock.mockResolvedValue({
      authorization_started: true,
      transaction_id: 'txn-1',
      redirect_uri: 'http://127.0.0.1:6274/oauth/callback',
    });
    // Status eventually reports the flow ended without authorization so the
    // flow loop terminates within the test window.
    desktopOAuthStatusMock.mockResolvedValue({ state: 'failed' });

    await mountApp();

    document.querySelector<HTMLButtonElement>('.card-open')!.click();
    await nextTick();

    await vi.waitFor(() => {
      expect(authorizeDesktopMock).toHaveBeenCalledTimes(1);
      const call = authorizeDesktopMock.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
      expect(call?.resource).toBe('http://127.0.0.1:9/mcp');
      expect(typeof call?.config_id).toBe('string');
    });
  });

  it('starts the desktop OAuth flow even when no connection configuration is saved yet', async () => {
    // No saved config: the user pasted a new protected URL and hit connect.
    // A silent return would leave the panel with "OAuth authorization
    // required" and no authorization page ever opening.
    localStorage.clear();
    connectMock.mockImplementation(async () => {
      throw new Error('authorization required');
    });
    authorizeDesktopMock.mockResolvedValue({
      authorization_started: true,
      transaction_id: 'txn-2',
      redirect_uri: 'http://127.0.0.1:6274/oauth/callback',
    });
    desktopOAuthStatusMock.mockResolvedValue({ state: 'failed' });

    await mountApp();

    findButton('添加第一台服务器').click();
    await nextTick();
    const setInput = async (selector: string, value: string) => {
      const input = document.querySelector<HTMLInputElement>(selector)!;
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await nextTick();
    };
    await setInput('#form-name', 'Protected');
    await setInput('#form-url', 'http://127.0.0.1:9/mcp');
    document.querySelector('form')!.dispatchEvent(new Event('submit'));
    await nextTick();
    document.querySelector<HTMLButtonElement>('.card-open')!.click();
    await nextTick();

    await vi.waitFor(() => {
      expect(authorizeDesktopMock).toHaveBeenCalledTimes(1);
      const call = authorizeDesktopMock.mock.calls[0]?.[0] as Record<string, unknown> | undefined;
      expect(call?.resource).toBe('http://127.0.0.1:9/mcp');
      expect(typeof call?.config_id).toBe('string');
    });
  });

  it('reconnects automatically after the callback without waiting for the first connect to settle', async () => {
    // The 401 handler fires inside the connect await. If startAutomaticOAuth
    // awaits the whole OAuth flow (poll + reconnect), the onAuthorized
    // reconnect runs while the outer connect still holds isConnecting and is
    // silently dropped — the user must press connect again. The handler must
    // start the flow and return, leaving the reconnect to the flow itself.
    localStorage.setItem('mcp-connection-configs', JSON.stringify([
      { id: 'cfg-1', name: 'Protected', url: 'http://127.0.0.1:9/mcp', headers: [], timestamp: 1 },
    ]));

    // First connect: 401. Reconnect (from onAuthorized): succeeds and the
    // OAuth-config connect is called with the config id.
    connectMock.mockImplementation(async (...args: unknown[]) => {
      const [url, , options] = args as [string, unknown, { oauth_config_id?: string } | undefined];
      if (options?.oauth_config_id) {
        return {
          connected: true, session_id: 's1', url,
          protocol_version: '2025-11-25',
          capabilities: { tools: { listChanged: true }, resources: {}, prompts: {} },
          server_info: { name: 'srv', version: '1' }, client_info: { name: 'c', version: '1' },
          headers: [], transport: 'streamable-http',
        };
      }
      throw new Error('authorization required');
    });

    let authorizationCompleted = false;
    const authorizeDesktopDeferred = Promise.withResolvers<unknown>();
    authorizeDesktopMock.mockImplementation(async () => {
      await authorizeDesktopDeferred.promise;
      return { authorization_started: true, transaction_id: 'txn-3', redirect_uri: 'http://127.0.0.1:6274/oauth/callback' };
    });
    desktopOAuthStatusMock.mockImplementation(async () => {
      // Authorized only after the browser callback completes.
      return authorizationCompleted ? { state: 'authorized' } : { state: 'waiting-for-callback' };
    });

    await mountApp();

    document.querySelector<HTMLButtonElement>('.card-open')!.click();

    // While the outer connect is still awaiting the handler, the OAuth flow
    // starts and the callback completes.
    await vi.waitFor(() => expect(authorizeDesktopMock).toHaveBeenCalledTimes(1));
    authorizationCompleted = true;
    authorizeDesktopDeferred.resolve(undefined);

    // The flow's own reconnect must go through even though the outer connect
    // has not settled yet.
    await vi.waitFor(() => {
      const oauthCall = connectMock.mock.calls.find((call) => {
        const options = call[2] as { oauth_config_id?: string } | undefined;
        return options?.oauth_config_id === 'cfg-1';
      });
      expect(oauthCall).toBeDefined();
    });
  });

  it('uses the persisted OAuth binding after restart without starting a new login', async () => {
    localStorage.setItem('mcp-connection-configs', JSON.stringify([
      { id: 'cfg-1', name: 'Protected', url: 'http://127.0.0.1:9/mcp', headers: [], timestamp: 1 },
    ]));
    localStorage.setItem('mcp-inspector-oauth-binding', JSON.stringify({
      configId: 'cfg-1', resource: 'http://127.0.0.1:9/mcp',
    }));
    connectMock.mockImplementation(async (url: string, headers: unknown[]) => ({
      connected: true, session_id: 's-restored', url, headers,
      protocol_version: '2026-07-28', capabilities: { tools: {}, resources: {}, prompts: {} },
      server_info: { name: 'srv', version: '1' }, client_info: { name: 'c', version: '1' },
      transport: 'streamable-http',
    }));

    await mountApp();
    document.querySelector<HTMLButtonElement>('.card-open')!.click();

    await vi.waitFor(() => {
      const call = connectMock.mock.calls.find((candidate) => {
        const options = candidate[2] as { oauth_config_id?: string } | undefined;
        return options?.oauth_config_id === 'cfg-1';
      });
      expect(call).toBeDefined();
    });
    expect(authorizeDesktopMock).not.toHaveBeenCalled();
  });
});
