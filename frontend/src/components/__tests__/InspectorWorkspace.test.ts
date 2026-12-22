// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import InspectorWorkspace from '../InspectorWorkspace.vue';
import { createResourceInspector } from '@/composables/useResourceInspector';
import type { Resource } from '@/types';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement;
afterEach(() => { app?.unmount(); root?.remove(); });

const button = (text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(text));

async function mountWorkspace(overrides: Record<string, unknown> = {}, resourceApi: Record<string, unknown> = {}) {
  const apiResource = reactive({
    listResourcesPage: vi.fn(async () => ({ resources: [{ uri: 'res://one', name: 'One' }], nextCursor: null })),
    listResourceTemplatesPage: vi.fn(async () => ({ resource_templates: [], nextCursor: null })),
    readResource: vi.fn(async () => ({ contents: [{ uri: 'res://one', mime_type: 'text/plain', text: 'resource body' }] })),
    subscribeResource: vi.fn(async () => {}),
    unsubscribeResource: vi.fn(async () => {}),
    ...resourceApi,
  });
  const resourceList = ref<Resource[]>([]);
  const inspector = createResourceInspector(apiResource, resourceList);
  const headers = [{ name: 'X-Project', value: 'alpha' }];
  const promptApi = {
    getPrompt: vi.fn(async () => ({ messages: [{ role: 'user', content: { type: 'text', text: 'prompt body' } }] })),
    completePromptArgument: vi.fn(async () => ({ values: [] })),
  };
  const state = reactive({
    serverName: 'Alpha', activeUrl: 'https://alpha.test/mcp', activeHeaders: headers,
    protocolVersion: '2026-07-28', serverInfo: { name: 'Alpha Server' },
    tools: [{ name: 'echo', description: 'Echo tool', inputSchema: { type: 'object', properties: {} } }],
    resources: [] as Resource[], resourceInspector: inspector,
    prompts: [{ name: 'greet', description: 'Greeting prompt' }],
    promptApi, promptsNextCursor: 'next-page', toolResults: [], callingTools: new Set<string>(),
    listErrors: { tools: null, resources: null, prompts: null },
    activeTab: 'tools' as 'tools' | 'resources' | 'prompts',
    connecting: false,
    ...overrides,
  });
  await inspector.bind(state.activeUrl, headers, { subscribe: true }, 'sess-a');
  const events: Record<string, ReturnType<typeof vi.fn>> = {
    back: vi.fn(), reconnect: vi.fn(), disconnect: vi.fn(), tab: vi.fn((tab) => { state.activeTab = tab; }),
    call: vi.fn(), loadMore: vi.fn(), openLogs: vi.fn(),
  };
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ setup: () => () => h(InspectorWorkspace, {
    ...state,
    onBack: events.back, onReconnect: events.reconnect, onDisconnect: events.disconnect, onTab: events.tab,
    onCall: events.call, onLoadMore: events.loadMore, onOpenLogs: events.openLogs,
  }) });
  app.mount(root); await nextTick();
  return { state, inspector, apiResource, promptApi, events };
}

describe('InspectorWorkspace', () => {
  it('renders the workspace header hierarchy with server URL and connected badge', async () => {
    await mountWorkspace();
    expect(root.querySelector('.workspace-header h2')?.textContent).toBe('Alpha');
    expect(root.textContent).toContain('https://alpha.test/mcp');
    expect(root.querySelector('.connected-badge')?.textContent).toBe('已连接');
    expect(root.querySelector('.connected-badge')).toBeTruthy();
    const tabs = [...root.querySelectorAll('[role="tab"]')];
    expect(tabs).toHaveLength(3);
    expect(tabs[0]?.textContent).toContain('1');
  });

  it('renders an empty directory as a connected workspace with active-server header actions', async () => {
    const { state, events, inspector } = await mountWorkspace({
      serverName: 'Empty', tools: [], prompts: [], promptsNextCursor: null,
    });
    inspector.state.available = false;
    await nextTick();
    expect(root.querySelector('.workspace-header h2')?.textContent).toBe('Empty');
    expect([...root.querySelectorAll('.workspace-meta dt')].map(el => el.textContent)).toEqual(['地址', '服务端', '协议']);
    expect([...root.querySelectorAll('.workspace-meta dd')].map(el => el.textContent)).toEqual(['https://alpha.test/mcp', 'Alpha Server', 'MCP 2026-07-28']);
    expect(root.textContent).toContain('暂无可用工具');

    button('重连')!.click(); expect(events.reconnect).toHaveBeenCalledOnce();
    button('断开连接')!.click(); expect(events.disconnect).toHaveBeenCalledOnce();
    button('← 返回服务器')!.click(); expect(events.back).toHaveBeenCalledOnce();
  });

  it('keeps tools and tabs bound to the active session', async () => {
    const { events, state } = await mountWorkspace({
      toolResults: [{ id: '1', toolName: 'echo', status: 'success', message: '调用成功', payload: JSON.stringify({ content: [{ type: 'text', text: 'previous result' }] }, null, 2), timestamp: 'now' }],
    });
    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click(); await nextTick();
    expect(events.call).toHaveBeenCalledWith({ name: 'echo', args: undefined });
    expect(root.textContent).toContain('previous result');

    button('Tools')!.click(); button('Resources')!.click(); await nextTick();
    expect(state.activeTab).toBe('resources');
    expect(events.tab).toHaveBeenCalledWith('resources');
  });

  it('surfaces a list load error in the empty tab but not next to a loaded list', async () => {
    await mountWorkspace({
      tools: [],
      listErrors: { tools: 'boom', resources: null, prompts: null },
    });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('工具列表加载失败：boom');

    await mountWorkspace({
      listErrors: { tools: 'boom', resources: null, prompts: null },
    });
    expect(root.querySelector('[role="alert"]')).toBeNull();
  });

  it('shows the open-logs action only when the backend provides it', async () => {
    await mountWorkspace();
    expect([...root.querySelectorAll('button')].some((item) => item.textContent?.includes('打开日志'))).toBe(false);

    const withLogs = await mountWorkspace({ canOpenLogs: true });
    button('打开日志')!.click();
    expect(withLogs.events.openLogs).toHaveBeenCalledOnce();
  });

  it('passes active url and headers to resource, prompt and pagination panels', async () => {
    const { events, apiResource, promptApi, state } = await mountWorkspace();
    button('Resources')!.click(); await nextTick();
    expect(root.textContent).toContain('res://one');
    button('读取')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('resource body'));
    expect(apiResource.readResource).toHaveBeenCalledWith('https://alpha.test/mcp', [{ name: 'X-Project', value: 'alpha' }], 'res://one');
    button('订阅更新')!.click();
    await vi.waitFor(() => expect(apiResource.subscribeResource).toHaveBeenCalledWith('https://alpha.test/mcp', [{ name: 'X-Project', value: 'alpha' }], 'res://one'));

    button('Prompts')!.click(); await nextTick();
    expect(root.textContent).toContain('Greeting prompt');
    button('获取提示词')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('prompt body'));
    expect(promptApi.getPrompt).toHaveBeenCalledWith('https://alpha.test/mcp', [{ name: 'X-Project', value: 'alpha' }], 'greet', {});
    button('加载下一页')!.click();
    expect(events.loadMore).toHaveBeenCalledOnce();
    state.activeTab = 'tools';
  });
});
