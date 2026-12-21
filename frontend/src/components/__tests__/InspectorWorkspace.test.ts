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
    logs: ['line one', 'line two'], activeTab: 'tools' as 'tools' | 'resources' | 'prompts',
    connecting: false,
    ...overrides,
  });
  await inspector.bind(state.activeUrl, headers, { subscribe: true }, 'sess-a');
  const events: Record<string, ReturnType<typeof vi.fn>> = {
    back: vi.fn(), reconnect: vi.fn(), disconnect: vi.fn(), tab: vi.fn((tab) => { state.activeTab = tab; }),
    call: vi.fn(), loadMore: vi.fn(), clearLogs: vi.fn(),
  };
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ setup: () => () => h(InspectorWorkspace, {
    ...state,
    onBack: events.back, onReconnect: events.reconnect, onDisconnect: events.disconnect, onTab: events.tab,
    onCall: events.call, onLoadMore: events.loadMore, onClearLogs: events.clearLogs,
  }) });
  app.mount(root); await nextTick();
  return { state, inspector, apiResource, promptApi, events };
}

describe('InspectorWorkspace', () => {
  it('renders an empty directory as a connected workspace with active-server header actions', async () => {
    const { state, events, inspector } = await mountWorkspace({
      serverName: 'Empty', tools: [], prompts: [], promptsNextCursor: null, logs: [],
    });
    inspector.state.available = false;
    await nextTick();
    expect(root.querySelector('.workspace-header h2')?.textContent).toBe('Empty');
    expect(root.textContent).toContain('MCP 2026-07-28 · Alpha Server');
    expect(root.textContent).toContain('暂无可用工具');
    expect(root.textContent).toContain('暂无活动记录');

    button('重连')!.click(); expect(events.reconnect).toHaveBeenCalledOnce();
    button('断开连接')!.click(); expect(events.disconnect).toHaveBeenCalledOnce();
    button('← 返回首页')!.click(); expect(events.back).toHaveBeenCalledOnce();
    button('清空日志')!.click(); expect(events.clearLogs).toHaveBeenCalledOnce();
  });

  it('keeps tools, logs and tabs bound to the active session', async () => {
    const { events, state } = await mountWorkspace({
      toolResults: [{ id: '1', toolName: 'echo', status: 'success', message: '调用成功', content: [{ type: 'text', text: 'previous result' }], timestamp: 'now' }],
    });
    root.querySelector<HTMLElement>('.tool-header')!.click(); await nextTick();
    button('执行工具')!.click(); await nextTick();
    expect(events.call).toHaveBeenCalledWith({ name: 'echo', args: undefined });
    expect(root.textContent).toContain('previous result');
    expect(root.textContent).toContain('line one'); expect(root.textContent).toContain('line two');
    expect(root.querySelector('.log-heading h3')?.textContent).toBe('活动日志');
    expect(root.querySelectorAll('.log-panel details')).toHaveLength(0);
    expect(root.querySelectorAll('.log-panel .log-entry')).toHaveLength(2);

    button('Tools')!.click(); button('Resources')!.click(); await nextTick();
    expect(state.activeTab).toBe('resources');
    expect(events.tab).toHaveBeenCalledWith('resources');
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
