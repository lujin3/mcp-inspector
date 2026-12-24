// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { createApp, nextTick } from 'vue';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const agentInvoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke: agentInvoke }));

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
const openLogDirectoryMock = vi.fn(async () => {});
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
    readApplicationLogs: vi.fn(async()=>({rows:[{offset:0,time:'2026-12-22T10:18:01.000Z',level:'WARN',message:'earlier warning'},{offset:10,time:'2026-12-22T10:18:02.594Z',level:'WARN',message:'backend::connection: sample warning'}],day:1,path:'/logs/example.log',newer:{day:1,offset:20},older:null,reset:false,missing:false})),
    openLogDirectory: () => openLogDirectoryMock(),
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
  agentInvoke.mockReset().mockImplementation(async cmd => {
    if (cmd === 'list_model_profiles') return [];
    throw new Error('Unexpected Agent IPC: ' + cmd);
  });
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

describe('global protocol workbench theme', () => {
  it('defines the shared workbench tokens and monospace font contract', () => {
    const styles = readFileSync(new URL('./src/assets/styles.css', `file://${process.cwd()}/`), 'utf8');
    expect(styles).toContain('--font-mono:');
    expect(styles).toContain('--bg-primary: #f8fafc');
    expect(styles).toContain('--button-blue: #2563EB');
    expect(styles).toContain('--status-dot: #10b981');
    expect(styles).toContain('--text-primary: #0f172a');
    expect(styles).toContain('--info: #475569');
    expect(styles).toContain(":root[data-theme='dark']");
  });
});

describe('shared product header', () => {
  it('renders the MCP Inspector identity and workbench context without author or version decoration', async () => {
    await mountApp();
    const header = root.querySelector('header');
    expect(header).toBeTruthy();
    expect(header!.textContent).toContain('MCP Inspector');
    expect(root.textContent).not.toContain('by lujin');
    expect(root.textContent).not.toContain('v0.0.9');
  });
});

it('opens the desktop Agent conversation without opening or disconnecting a manual server', async () => {
  await mountApp();
  const entry = root.querySelector<HTMLButtonElement>('[data-testid="agent-navigation"]');
  expect(entry).not.toBeNull();
  entry!.click();
  await nextTick();
  expect(entry!.getAttribute('aria-current')).toBe('page');
  expect(root.querySelector('#agent-pane')).not.toBeNull();
  root.querySelector<HTMLButtonElement>('[data-module=inspector]')!.click();
  await nextTick();
  expect(entry!.hasAttribute('aria-current')).toBe(false);
  expect(connectMock).not.toHaveBeenCalled();
  expect(disconnectMock).not.toHaveBeenCalled();
});

it('keeps a pending Agent turn bound to Alpha while the manual workspace switches to Beta', async () => {
  let finish!: () => void;
  agentInvoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'list_model_profiles') return [{id:'p',name:'local fixture',model:'demo',provider:'open_ai',endpoint:'https://model.test'}];
    if (cmd === 'probe_agent_mcp') return;
    if (cmd === 'start_agent_chat') return {id:'chat-alpha', skipped:[]};
    if (cmd === 'close_agent_chat') return;
    if (cmd !== 'send_agent_chat') throw new Error('unexpected IPC');
    return new Promise<string>(resolve => {
      finish = () => {
        args.onEvent.onmessage({generation:1,update:{type:'calls',value:[{
          callId:'agent-only-call',binding:'alias',tool:'lookup',serverConfigId:'a',
          sessionGeneration:1,arguments:{},status:'succeeded',result:'agent-only-result',
        }]}});
        resolve('agent-only-answer');
      };
    });
  });
  await mountApp(saved.map(c => ({...c,headerCount:0,headerNames:[]})));
  await connectAlpha();
  const toggle = root.querySelector<HTMLButtonElement>('[data-testid="agent-navigation"]')!;
  toggle.click(); await nextTick();
  const pane = root.querySelector<HTMLElement>('#agent-pane')!;
  await vi.waitFor(() => expect(pane.textContent).toContain('local fixture'));
  pane.querySelector<HTMLInputElement>('input[type=checkbox][value=a]')!.click();
  await setInput('#agent-pane textarea', 'agent-only-question');
  pane.querySelector('textarea')!.form!.dispatchEvent(new Event('submit',{cancelable:true}));
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
  expect(agentInvoke).toHaveBeenCalledWith('start_agent_chat', {profileId:'p',servers:[
    {configId:'a',url:saved[0].url,headers:[],oauth:false}
  ]});
  root.querySelector<HTMLButtonElement>('[data-module=inspector]')!.click(); await nextTick();
  button('← 返回服务器')!.click(); await nextTick();
  clickCard('Beta');
  await vi.waitFor(() => expect(workspaceVisible('Beta')).toBe(true));
  finish();
  await vi.waitFor(() => expect(pane.textContent).toContain('agent-only-answer'));
  expect(pane.style.display).toBe('none');
  expect(workspace()!.textContent).not.toMatch(/agent-only/);
  expect(pane.querySelector('article .call .call-server')!.textContent).toBe('Alpha');
  expect(pane.querySelector('article .call summary code')!.textContent).toBe('lookup');
  expect(pane.querySelector('article')!.textContent).toContain('agent-only-result');
  expect(pane.querySelector('article')!.textContent).not.toContain('echo-beta');
  toggle.click(); await nextTick();
  expect(pane.style.display).not.toBe('none');
  expect(connectMock.mock.calls.map(([url]) => url)).toEqual(saved.map(s => s.url));
  expect(agentInvoke.mock.calls.filter(([cmd]) => cmd === 'start_agent_chat')).toHaveLength(1);
  expect(agentInvoke).not.toHaveBeenCalledWith('close_agent_chat', expect.anything());
});

describe('card homepage connection flow', () => {
  it('starts on the homepage without probing or connecting, and loads only after a real handshake', async () => {
    connectMock.mockResolvedValueOnce({ connected: true, url: 'https://alpha.test/mcp', protocol_version: null, capabilities: null, client_info: null });
    await mountApp();
    expect(card('Alpha')).toBeTruthy(); expect(card('Beta')).toBeTruthy();
    expect(root.textContent).toContain('未连接');
    expect(connectMock).not.toHaveBeenCalled(); expect(listToolsMock).not.toHaveBeenCalled();

    clickCard('Alpha'); await nextTick();
    await vi.waitFor(() => expect(root.textContent).toContain('协议握手失败'));
    expect(workspace()).toBeNull();
    expect(root.querySelector('.pending-workspace')).toBeNull();
    expect(card('Alpha').textContent).toContain('协议握手失败');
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
    expect(root.querySelector('.pending-workspace')).toBeNull();
    expect(open.textContent).toBe('连接中…'); expect(open.disabled).toBe(true);
    expect(root.querySelector('.pending-workspace .run-button')).toBeNull();
    finish(undefined);
    await vi.waitFor(() => expect(workspaceVisible('Alpha')).toBe(true));
    expect(listToolsMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledTimes(1);
  });

  it('collects temporary headers without disturbing the current session, discards them on cancel, and never saves values', async () => {
    await mountApp(); await connectAlpha();
    expect(connectMock).toHaveBeenCalledTimes(1); expect(disconnectMock).toHaveBeenCalledTimes(1);

    button('← 返回服务器')!.click(); await nextTick();
    expect(card('Alpha').textContent).toContain('已连接');
    expect(workspaceVisible()).toBe(false);

    clickCard('Beta'); await nextTick();
    expect(root.querySelector('.connection-view')).toBeTruthy();
    expect(connectMock).toHaveBeenCalledTimes(1); expect(disconnectMock).toHaveBeenCalledTimes(1);
    await setInput('#connection-header-0', 'Bearer temporary-secret');
    button('取消')!.click(); await nextTick();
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
    await vi.waitFor(() => expect(card('Alpha').textContent).toContain('连接失败'));
    expect(workspace()).toBeNull();
    expect(root.querySelector('.pending-workspace')).toBeNull();

    connectMock.mockRejectedValueOnce(new Error('network down'));
    button('重试连接')!.click();
    await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(card('Alpha').querySelector('.status-label.error')).toBeTruthy());
    card('Alpha').querySelector<HTMLButtonElement>('.edit-button')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="编辑服务器"]')).toBeTruthy();
    expect(root.querySelector<HTMLInputElement>('#form-name')!.value).toBe('Alpha');
    expect(workspace()).toBeNull();
    expect(card('Alpha').textContent).toContain('连接失败');

    button('取消')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="编辑服务器"]')).toBeNull();
    expect(card('Alpha').textContent).toContain('连接失败');
  });
  it('keeps one live workspace with its tab, result and subscription while editing another profile', async () => {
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
    button('← 返回服务器')!.click(); await nextTick();
    expect(workspaceVisible()).toBe(false);
    expect(card('Alpha').textContent).toContain('已连接');

    card('Beta').querySelector<HTMLButtonElement>('.edit-button')!.click(); await nextTick();
    await setInput('#form-name', 'Beta Edited');
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(card('Beta Edited')).toBeTruthy();
    expect(card('Alpha').textContent).toContain('已连接');

    card('Alpha').querySelector<HTMLButtonElement>('.card-open')!.click(); await nextTick();
    expect(workspaceVisible('Alpha')).toBe(true);
    expect(button('Resources')?.getAttribute('aria-selected')).toBe('true');
    expect(root.textContent).toContain('退订');
    expect(root.querySelector('.connected-badge')?.textContent).toBe('已连接');

    button('Tools')!.click(); await nextTick();
    expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp');
    expect(connectMock).toHaveBeenCalledTimes(baseline.connect);
    expect(disconnectMock).toHaveBeenCalledTimes(baseline.disconnect);
    expect(listToolsMock).toHaveBeenCalledTimes(baseline.tools);
    expect(watchResourceEventsMock).toHaveBeenCalledTimes(baseline.watch);
    expect(subscribeResourceMock).toHaveBeenCalledTimes(baseline.subscribe);
  });

  it('disconnects explicitly from the workspace after reopening it while retaining saved profiles', async () => {
    await mountApp(); await connectAlpha();
    button('断开连接')!.click();
    await vi.waitFor(() => expect(root.querySelector('.server-home')).toBeTruthy());
    expect(card('Alpha').textContent).toContain('未连接');
    expect(card('Alpha').querySelector('.card-open')?.getAttribute('aria-label')).toBe('连接 Alpha');
    expect(workspace()).toBeNull();
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);

    clickCard('Alpha'); await nextTick();
    await vi.waitFor(() => expect(workspaceVisible('Alpha')).toBe(true));
    button('← 返回服务器')!.click(); await nextTick();
    expect(card('Alpha').querySelector<HTMLButtonElement>('.edit-button')?.disabled).toBe(true);
    clickCard('Alpha'); await nextTick();
    button('断开连接')!.click();
    await vi.waitFor(() => expect(card('Alpha').textContent).toContain('未连接'));
    expect(workspace()).toBeNull();
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);
    expect(localStorage.getItem('mcp-connection-configs')).toContain('"name":"Alpha"');
  });

  it('clears the old panels and results when switching A to B', async () => {
    await mountApp(); await connectAlpha();
    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('echo-alpha@https://alpha.test/mcp'));

    button('← 返回服务器')!.click(); await nextTick();
    clickCard('Beta'); await nextTick();
    await setInput('#connection-header-0', 'Bearer beta-token');
    root.querySelector<HTMLButtonElement>('.header-form button[type="submit"]')!.click();
    await vi.waitFor(() => expect(workspaceVisible('Beta')).toBe(true));
    expect(root.querySelector('.inspector-workspace')?.getAttribute('aria-label')).toContain('Beta');
    expect(root.textContent).not.toContain('echo-alpha@https://alpha.test/mcp');
    expect(disconnectMock).toHaveBeenCalledTimes(2);
    expect(connectMock).toHaveBeenLastCalledWith('https://beta.test/mcp', [{ name: 'Authorization', value: 'Bearer beta-token' }]);

    button('← 返回服务器')!.click(); await nextTick();
    expect(card('Alpha').textContent).toContain('未连接'); expect(card('Beta').textContent).toContain('已连接');
  });

  it('opens the backend log directory from the workspace header', async () => {
    await mountApp(); await connectAlpha();

    button('日志')!.click();
    await vi.waitFor(()=>expect(root.querySelector('dialog')?.textContent).toContain('sample warning'));
    const drawer = root.querySelector<HTMLDialogElement>('dialog[aria-label="应用日志"]')!;
    const summary = drawer.querySelector('summary')!;
    expect(summary.querySelector('time')?.title).toBe('2026-12-22T10:18:02.594Z');
    expect(summary.querySelector('time')?.textContent).toMatch(/^\d{2}:\d{2}:\d{2}\.594$/);
    expect(summary.textContent).not.toContain('backend::connection');
    expect(drawer.querySelector('details pre')?.textContent).toContain('backend::connection: sample warning');
    expect(drawer.querySelector('footer')?.textContent).toContain('已加载 2 行');
    const search = drawer.querySelector<HTMLInputElement>('input[type=search]')!;
    search.value = 'no-match'; search.dispatchEvent(new Event('input')); await nextTick();
    expect(drawer.querySelector('summary')).toBeNull();
    search.value = ''; search.dispatchEvent(new Event('input')); await nextTick();
    const filter = drawer.querySelector<HTMLButtonElement>('button[aria-haspopup="listbox"]')!;
    filter.click(); await nextTick();
    const key = async (value: string) => {
      drawer.querySelector('[role="listbox"]')!.dispatchEvent(new KeyboardEvent('keydown', { key:value, bubbles:true, cancelable:true }));
      await nextTick();
    };
    expect(filter.getAttribute('aria-expanded')).toBe('true');
    await key('ArrowDown'); await key('ArrowDown');
    expect(drawer.querySelector('summary')).not.toBeNull(); // Navigation alone does not filter.
    await key('Enter');
    expect(drawer.querySelector('summary')).toBeNull();
    filter.click(); await nextTick(); await key('ArrowUp'); await key('Escape');
    expect(filter.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(filter);
    expect(drawer.isConnected).toBe(true);
    expect(drawer.querySelector('summary')).toBeNull();
    filter.click(); await nextTick();
    drawer.querySelectorAll<HTMLElement>('[role="option"]')[1].click(); await nextTick();
    expect(drawer.querySelector('summary')).not.toBeNull();
    filter.click(); await nextTick();
    expect(drawer.querySelector('[role="option"][aria-selected="true"]')?.textContent).toContain('警告');
    search.dispatchEvent(new Event('pointerdown', {bubbles:true})); await nextTick();
    expect(filter.getAttribute('aria-expanded')).toBe('false');
    expect(openLogDirectoryMock).not.toHaveBeenCalled();
    button('打开目录')!.click();
    await vi.waitFor(() => expect(openLogDirectoryMock).toHaveBeenCalledOnce());
  });

  it('keeps reconnect failure actions in the header and shows only a diagnosis below', async () => {
    await mountApp(); await connectAlpha();
    connectMock.mockRejectedValueOnce(new Error('connection: HTTP 403 Forbidden'));
    button('重连')!.click();
    await vi.waitFor(() => expect(root.querySelector('.connection-outcome')?.textContent).toContain('无访问权限'));
    const pending = root.querySelector('.pending-workspace')!;
    expect(pending.querySelector('[role="tablist"]')).toBeNull();
    expect(pending.querySelector('.workspace-actions')?.textContent).toContain('重试连接');
    expect(pending.querySelector('.workspace-actions')?.textContent).toContain('编辑配置');
    expect(pending.textContent).not.toContain('认证');
    expect(pending.textContent).not.toContain('HTTP 403');
    const dialog = pending.querySelector('dialog')!;
    dialog.showModal = vi.fn();
    button('查看错误详情')!.click(); await nextTick(); await nextTick();
    expect(dialog.querySelector('pre')?.textContent).toContain('HTTP 403 Forbidden');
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
