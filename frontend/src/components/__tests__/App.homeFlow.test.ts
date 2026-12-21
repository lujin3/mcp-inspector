// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const connectMock = vi.fn();
const disconnectMock = vi.fn();
const listToolsMock = vi.fn();
const listResourcesPageMock = vi.fn();
const listPromptsMock = vi.fn();
const callToolMock = vi.fn();
const watchResourceEventsMock = vi.fn();
const subscribeResourceMock = vi.fn();
const unsubscribeResourceMock = vi.fn();
const clearAuthorizationMock = vi.fn();
let sessionExpiredHandler: (() => void) | undefined;

vi.mock('@/api/mcpApi', async () => {
  const { reactive } = await import('vue');
  const mcpApi = reactive({
    connect: (...args: unknown[]) => connectMock(...args),
    disconnect: () => disconnectMock(),
    listTools: (...args: unknown[]) => listToolsMock(...args),
    listResourcesPage: (...args: unknown[]) => listResourcesPageMock(...args),
    listResourceTemplatesPage: vi.fn(async () => ({ resource_templates: [], nextCursor: null })),
    readResource: vi.fn(async () => ({ contents: [] })),
    listPrompts: (...args: unknown[]) => listPromptsMock(...args),
    callTool: (...args: unknown[]) => callToolMock(...args),
    watchResourceEvents: (...args: unknown[]) => watchResourceEventsMock(...args),
    subscribeResource: (...args: unknown[]) => subscribeResourceMock(...args),
    unsubscribeResource: (...args: unknown[]) => unsubscribeResourceMock(...args),
    clearAuthorization: (...args: unknown[]) => clearAuthorizationMock(...args),
    setAuthorizationRequiredHandler: vi.fn(),
    setSessionExpiredHandler: (handler?: () => void) => { sessionExpiredHandler = handler; },
    cancelBrowserOAuth: vi.fn(),
    getPrompt: vi.fn(),
    completePromptArgument: vi.fn(),
  });
  return { mcpApi, isRunningInTauri: () => true };
});

import App from '../../App.vue';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement;
const saved = [
  { id: 'a', name: 'Alpha', url: 'https://alpha.test/mcp', headerCount: 0, headerNames: [], timestamp: 1 },
  { id: 'b', name: 'Beta', url: 'https://beta.test/mcp', headerCount: 1, headerNames: ['Authorization'], timestamp: 2 },
];

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  sessionExpiredHandler = undefined;
  connectMock.mockImplementation(async (url: string, headers: unknown[]) => ({
    connected: true, url, headers, session_id: url.includes('alpha') ? 'sess-a' : 'sess-b',
    protocol_version: '2026-07-28', capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} },
    server_info: { name: `Server ${url}` }, client_info: { name: 'mcp-inspector', version: '0.0.9' },
  }));
  disconnectMock.mockResolvedValue(undefined);
  listToolsMock.mockImplementation(async (url: string) => [{ name: url.includes('alpha') ? 'echo-alpha' : 'echo-beta', description: 'Echo', inputSchema: { type: 'object', properties: {} } }]);
  listResourcesPageMock.mockImplementation(async (url: string) => ({ resources: [{ uri: `res://${url.includes('alpha') ? 'alpha' : 'beta'}`, name: 'Resource' }], nextCursor: null }));
  listPromptsMock.mockResolvedValue([]);
  callToolMock.mockImplementation(async (url: string, _headers: unknown[], name: string) => ({ content: [{ type: 'text', text: `${name}@${url}` }] }));
  watchResourceEventsMock.mockImplementation(async () => () => {});
  subscribeResourceMock.mockResolvedValue(undefined);
  unsubscribeResourceMock.mockResolvedValue(undefined);
  clearAuthorizationMock.mockResolvedValue('local');
});

afterEach(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  app?.unmount(); root?.remove(); app = undefined; root = undefined!;
});

async function mountApp(configs = saved) {
  localStorage.setItem('mcp-connection-configs', JSON.stringify(configs));
  root = document.createElement('div'); document.body.append(root);
  app = createApp(App); app.mount(root); await nextTick(); await nextTick();
}
const card = (name: string) => [...root.querySelectorAll<HTMLElement>('.server-card')].find((item) => item.querySelector('h3')?.textContent === name)!;
const clickCard = (name: string) => card(name).querySelector<HTMLButtonElement>('.card-open')!.click();
const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(text));
const workspace = () => root.querySelector<HTMLElement>('.inspector-workspace');
const workspaceVisible = (name?: string) => {
  const item = workspace();
  return !!item && item.style.display !== 'none' && (!name || item.getAttribute('aria-label')?.startsWith(name));
};
const setInput = async (selector: string, value: string) => {
  const input = root.querySelector<HTMLInputElement>(selector)!;
  input.value = value; input.dispatchEvent(new Event('input')); await nextTick();
};
async function connectAlpha() {
  clickCard('Alpha'); await nextTick();
  await vi.waitFor(() => expect(workspaceVisible('Alpha')).toBe(true));
}

describe('card homepage connection flow', () => {
  it('starts on the homepage without probing or connecting, and loads only after a real handshake', async () => {
    connectMock.mockResolvedValueOnce({ connected: true, url: 'https://alpha.test/mcp', protocol_version: null, capabilities: null, client_info: null });
    await mountApp();
    expect(card('Alpha')).toBeTruthy(); expect(card('Beta')).toBeTruthy();
    expect(root.textContent).toContain('未连接');
    expect(connectMock).not.toHaveBeenCalled(); expect(listToolsMock).not.toHaveBeenCalled();

    clickCard('Alpha'); await nextTick();
    await vi.waitFor(() => expect(root.textContent).toContain('连接失败'));
    expect(workspace()).toBeNull();
    expect(root.querySelector('.connection-view')).toBeTruthy();

    button('返回首页')!.click(); await nextTick();
    expect(card('Alpha').textContent).toContain('连接失败');
    expect(card('Alpha').querySelector('.card-open')?.getAttribute('aria-label')).toContain('连接 Alpha');
  });

  it('starts exactly one immediate attempt for duplicate card clicks and enters only on target handshake success', async () => {
    let finish!: (value: unknown) => void;
    connectMock.mockImplementationOnce((url: string, headers: unknown[]) => new Promise((resolve) => {
      finish = () => resolve({
        connected: true, url, headers, session_id: 'sess-a', protocol_version: '2026-07-28',
        capabilities: { tools: {}, resources: { subscribe: true }, prompts: {} },
        server_info: { name: 'Server Alpha' }, client_info: { name: 'mcp-inspector', version: '0.0.9' },
      });
    }));
    await mountApp();
    const open = card('Alpha').querySelector<HTMLButtonElement>('.card-open')!;
    open.click(); open.click(); await nextTick(); open.click();
    await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    expect(workspaceVisible()).toBe(false);
    finish(undefined);
    await vi.waitFor(() => expect(workspaceVisible('Alpha')).toBe(true));
    expect(listToolsMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('collects temporary headers without disturbing the current session, discards them on cancel, and never saves values', async () => {
    await mountApp(); await connectAlpha();
    expect(connectMock).toHaveBeenCalledTimes(1); expect(disconnectMock).toHaveBeenCalledTimes(1);

    button('← 返回首页')!.click(); await nextTick();
    expect(card('Alpha').textContent).toContain('已连接');
    expect(workspaceVisible()).toBe(false);

    clickCard('Beta'); await nextTick();
    expect(root.querySelector('.connection-view')).toBeTruthy();
    expect(connectMock).toHaveBeenCalledTimes(1); expect(disconnectMock).toHaveBeenCalledTimes(1);
    await setInput('#connection-header-0', 'Bearer temporary-secret');
    button('取消并返回')!.click(); await nextTick();
    expect(card('Alpha').textContent).toContain('已连接');
    expect(JSON.stringify(localStorage.getItem('mcp-connection-configs'))).not.toContain('temporary-secret');

    clickCard('Beta'); await nextTick();
    expect(root.querySelector<HTMLInputElement>('#connection-header-0')!.value).toBe('');
    expect(connectMock).toHaveBeenCalledTimes(1); expect(disconnectMock).toHaveBeenCalledTimes(1);

    await setInput('#connection-header-0', 'Bearer fresh-secret');
    const submit = root.querySelector<HTMLButtonElement>('.header-form button[type="submit"]')!;
    submit.click(); await nextTick();
    await vi.waitFor(() => expect(workspaceVisible('Beta')).toBe(true));
    expect(disconnectMock).toHaveBeenCalledTimes(2);
    expect(connectMock).toHaveBeenLastCalledWith('https://beta.test/mcp', [{ name: 'Authorization', value: 'Bearer fresh-secret' }]);
    expect(JSON.stringify(localStorage.getItem('mcp-connection-configs'))).not.toContain('fresh-secret');
  });

  it('shows sanitized failure without a workspace, retries, and returns to edit the failed target', async () => {
    await mountApp();
    connectMock.mockRejectedValueOnce(new Error('connection: Unauthorized, key missing'));
    clickCard('Alpha'); await nextTick();
    await vi.waitFor(() => expect(root.querySelector('.connection-view .progress')?.textContent).toContain('connection: Unauthorized, key missing'));
    expect(workspace()).toBeNull();

    connectMock.mockRejectedValueOnce(new Error('network down'));
    button('重试连接')!.click(); await nextTick();
    await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(root.querySelector('.connection-view .progress')?.textContent).toContain('请求失败，请检查连接状态和服务器配置'));
    expect(workspace()).toBeNull();

    button('编辑配置')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="编辑服务器"]')).toBeTruthy();
    expect(root.querySelector<HTMLInputElement>('#form-name')!.value).toBe('Alpha');
    expect(workspace()).toBeNull();
    expect(card('Alpha').textContent).toContain('连接失败');

    button('取消')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="编辑服务器"]')).toBeNull();
    expect(card('Alpha').textContent).toContain('连接失败');
  });
  it('keeps one live workspace with its tab, result, logs and subscription while editing another profile', async () => {
    await mountApp(); await connectAlpha();
    expect(root.querySelector<HTMLElement>('.inspector-workspace[aria-label^="Alpha"]')?.style.display ?? '').not.toBe('none');

    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click();
    await vi.waitFor(() => expect(callToolMock).toHaveBeenCalledWith('https://alpha.test/mcp', [], 'echo-alpha', undefined));
    await vi.waitFor(() => expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp'));

    button('Resources')!.click(); await nextTick();
    await vi.waitFor(() => expect(root.textContent).toContain('res://alpha'));
    button('订阅更新')!.click();
    await vi.waitFor(() => expect(subscribeResourceMock).toHaveBeenCalledOnce());

    const baseline = { connect: connectMock.mock.calls.length, disconnect: disconnectMock.mock.calls.length, tools: listToolsMock.mock.calls.length, watch: watchResourceEventsMock.mock.calls.length, subscribe: subscribeResourceMock.mock.calls.length };
    button('← 返回首页')!.click(); await nextTick();
    expect(workspaceVisible()).toBe(false);
    expect(card('Alpha').textContent).toContain('已连接');

    card('Beta').querySelector<HTMLButtonElement>('.menu-button')!.click(); await nextTick();
    button('编辑')!.click(); await nextTick();
    await setInput('#form-name', 'Beta Edited');
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(card('Beta Edited')).toBeTruthy();
    expect(card('Alpha').textContent).toContain('已连接');

    card('Alpha').querySelector<HTMLButtonElement>('.card-open')!.click(); await nextTick();
    expect(workspaceVisible('Alpha')).toBe(true);
    expect(button('Resources')?.getAttribute('aria-selected')).toBe('true');
    expect(root.textContent).toContain('退订');
    expect(root.querySelector('.log-panel')?.textContent).toContain('连接成功');

    button('Tools')!.click(); await nextTick();
    expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp');
    expect(connectMock).toHaveBeenCalledTimes(baseline.connect);
    expect(disconnectMock).toHaveBeenCalledTimes(baseline.disconnect);
    expect(listToolsMock).toHaveBeenCalledTimes(baseline.tools);
    expect(watchResourceEventsMock).toHaveBeenCalledTimes(baseline.watch);
    expect(subscribeResourceMock).toHaveBeenCalledTimes(baseline.subscribe);
  });

  it('disconnects explicitly from the workspace and from the homepage while retaining saved profiles', async () => {
    await mountApp(); await connectAlpha();
    button('断开连接')!.click();
    await vi.waitFor(() => expect(root.querySelector('.server-home')).toBeTruthy());
    expect(card('Alpha').textContent).toContain('未连接');
    expect(card('Alpha').querySelector('.card-open')?.getAttribute('aria-label')).toBe('连接 Alpha');
    expect(workspace()).toBeNull();
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);

    clickCard('Alpha'); await nextTick();
    await vi.waitFor(() => expect(workspaceVisible('Alpha')).toBe(true));
    button('← 返回首页')!.click(); await nextTick();
    card('Alpha').querySelector<HTMLButtonElement>('.menu-button')!.click(); await nextTick();
    button('断开连接')!.click();
    await vi.waitFor(() => expect(card('Alpha').textContent).toContain('未连接'));
    expect(workspace()).toBeNull();
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);
    expect(localStorage.getItem('mcp-connection-configs')).toContain('"name":"Alpha"');
  });

  it('clears the old panels, results and logs when switching A to B', async () => {
    await mountApp(); await connectAlpha();
    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp'));

    button('← 返回首页')!.click(); await nextTick();
    clickCard('Beta'); await nextTick();
    await setInput('#connection-header-0', 'Bearer beta-token');
    root.querySelector<HTMLButtonElement>('.header-form button[type="submit"]')!.click();
    await vi.waitFor(() => expect(workspaceVisible('Beta')).toBe(true));
    expect(root.querySelector('.inspector-workspace')?.getAttribute('aria-label')).toContain('Beta');
    expect(root.textContent).not.toContain('echo-alpha@https://alpha.test/mcp');
    expect(root.querySelector('.log-panel')?.textContent).not.toContain('alpha.test');
    expect(disconnectMock).toHaveBeenCalledTimes(2);
    expect(connectMock).toHaveBeenLastCalledWith('https://beta.test/mcp', [{ name: 'Authorization', value: 'Bearer beta-token' }]);

    button('← 返回首页')!.click(); await nextTick();
    expect(card('Alpha').textContent).toContain('未连接'); expect(card('Beta').textContent).toContain('已连接');
  });

  it('replaces the workspace on reconnect without retaining old results', async () => {
    await mountApp(); await connectAlpha();
    const oldWorkspace = workspace();
    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp'));

    button('重连')!.click();
    await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(workspaceVisible('Alpha')).toBe(true));
    expect(workspace()).not.toBe(oldWorkspace);
    expect(root.textContent).not.toContain('echo-alpha@https://alpha.test/mcp');
    expect(root.querySelector('.log-panel')?.textContent).not.toContain('Tool "echo-alpha"');
    expect(listToolsMock).toHaveBeenCalledTimes(2);
  });

  it('returns home and clears the active session when the service reports session expiry', async () => {
    await mountApp(); await connectAlpha();
    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp'));
    sessionExpiredHandler?.();
    await vi.waitFor(() => expect(root.querySelector('.server-home')).toBeTruthy());
    expect(card('Alpha').textContent).toContain('未连接');
    expect(card('Alpha').querySelector('.card-open')?.getAttribute('aria-label')).toBe('连接 Alpha');
    expect(workspace()).toBeNull();
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);
    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(disconnectMock).toHaveBeenCalledTimes(2);
  });

  it('creates a profile with custom header names and values and connects with those saved headers', async () => {
    await mountApp([]);
    button('添加第一台服务器')!.click(); await nextTick();
    await setInput('#form-name', 'Custom');
    await setInput('#form-url', 'https://custom.test/mcp');
    const names = root.querySelectorAll<HTMLInputElement>('.form-header-name');
    const values = root.querySelectorAll<HTMLInputElement>('.form-header-value');
    names[0]!.value = 'X-Project'; names[0]!.dispatchEvent(new Event('input'));
    values[0]!.value = 'alpha'; values[0]!.dispatchEvent(new Event('input'));
    await nextTick();
    button('添加请求头')!.click(); await nextTick();
    const allNames = root.querySelectorAll<HTMLInputElement>('.form-header-name');
    const allValues = root.querySelectorAll<HTMLInputElement>('.form-header-value');
    allNames[1]!.value = 'Authorization'; allNames[1]!.dispatchEvent(new Event('input'));
    allValues[1]!.value = 'raw-token'; allValues[1]!.dispatchEvent(new Event('input'));
    await nextTick();
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(card('Custom')).toBeTruthy();
    const stored = JSON.parse(localStorage.getItem('mcp-connection-configs') ?? '[]') as Array<{ headers?: Array<{ name: string; value: string }> }>;
    expect(stored[0]?.headers).toEqual([{ name: 'X-Project', value: 'alpha' }, { name: 'Authorization', value: 'raw-token' }]);

    clickCard('Custom'); await nextTick();
    await vi.waitFor(() => expect(workspaceVisible('Custom')).toBe(true));
    expect(connectMock).toHaveBeenCalledWith('https://custom.test/mcp', [
      { name: 'X-Project', value: 'alpha' },
      { name: 'Authorization', value: 'Bearer raw-token' },
    ]);
  });

});
