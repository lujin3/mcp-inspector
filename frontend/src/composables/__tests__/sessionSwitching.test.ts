import { describe, expect, it, vi } from 'vitest';
import { createConnectionSession } from '../useConnectionSession';

function storage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

function connectResult(url: string) {
  return { connected: true, url, headers: [], protocol_version: '2026-07-28', capabilities: {}, server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' } };
}

function createApi(connect: (url: string) => Promise<ReturnType<typeof connectResult>>) {
  return {
    connect: vi.fn((url: string) => connect(url)),
    listTools: vi.fn(async (_url: string, _headers?: unknown[]): Promise<Array<{ name: string }>> => [{ name: 'catalog-tool' }]),
    listResources: vi.fn(async () => []),
    listPrompts: vi.fn(async () => []),
    callTool: vi.fn(async () => ({})),
    disconnect: vi.fn(async () => {}),
  };
}

describe('single active connection switching', () => {
  it('clears old catalog before switching and loads only the selected config', async () => {
    const api = createApi(async (url) => connectResult(url));
    const session = createConnectionSession({ api, storage: storage(), now: () => 10 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    await session.switchConfig(first.id);
    expect(session.tools.value).toHaveLength(1);

    await session.switchConfig(second.id);

    expect(session.selectedConfigId.value).toBe(second.id);
    expect(session.connectionStatus.value).toBe('connected');
    expect(session.lastConnectSummary.value).toBe('https://b.example/mcp');
    expect(session.tools.value).toEqual([{ name: 'catalog-tool' }]);
    expect(api.connect).toHaveBeenNthCalledWith(2, 'https://b.example/mcp', []);
  });

  it('leaves the target disconnected and clears old data when switching fails', async () => {
    const api = createApi(async (url) => {
      if (url.includes('b.example')) throw new Error('private response data');
      return connectResult(url);
    });
    const session = createConnectionSession({ api, storage: storage(), now: () => 11 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    await session.switchConfig(first.id);
    await session.switchConfig(second.id);

    expect(session.selectedConfigId.value).toBe(second.id);
    expect(session.connectionStatus.value).toBe('error');
    expect(session.tools.value).toEqual([]);
    expect(session.lastConnectSummary.value).toBe('');
    expect(session.logs.value.join('\n')).not.toContain('private response data');
  });

  it('ignores late connect and catalog results from an earlier selection', async () => {
    let resolveA!: (value: ReturnType<typeof connectResult>) => void;
    const api = createApi((url) => {
      if (url.includes('a.example')) return new Promise((resolve) => { resolveA = resolve; });
      return Promise.resolve(connectResult(url));
    });
    const session = createConnectionSession({ api, storage: storage(), now: () => 12 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);

    const firstSwitch = session.switchConfig(first.id);
    await vi.waitFor(() => expect(api.connect).toHaveBeenCalledTimes(1));
    await session.switchConfig(second.id);
    resolveA(connectResult('https://a.example/mcp'));
    await firstSwitch;

    expect(session.selectedConfigId.value).toBe(second.id);
    expect(session.lastConnectSummary.value).toBe('https://b.example/mcp');
  });

  it('discards a late tool result after disconnect', async () => {
    let finishCall!: (value: unknown) => void;
    const api = {
      connect: vi.fn(async (url: string) => connectResult(url)),
      listTools: vi.fn(async () => [{ name: 'dangerous-write' }]),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(() => new Promise((resolve) => { finishCall = resolve; })),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: storage(), now: () => 13 });
    const config = session.saveConfig('A', 'https://a.example/mcp', []);
    await session.switchConfig(config.id);

    const call = session.handleCallTool({ name: 'dangerous-write', args: {} });
    await vi.waitFor(() => expect(api.callTool).toHaveBeenCalledTimes(1));
    await session.disconnect();
    finishCall({ secret: 'old-session-result' });
    await call;

    expect(session.toolResults.value).toEqual([]);
    expect(session.logs.value).toEqual([]);
    expect(session.callingTools.value.size).toBe(0);
  });
  it('closes the old session before issuing the new connect request', async () => {
    let finishClose!: () => void;
    const api = createApi(async (url) => connectResult(url));
    const session = createConnectionSession({ api, storage: storage(), now: () => 14 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    await session.switchConfig(first.id);
    api.disconnect.mockImplementationOnce(() => new Promise<void>((resolve) => { finishClose = resolve; }));

    const switching = session.switchConfig(second.id);
    await vi.waitFor(() => expect(api.disconnect).toHaveBeenCalledTimes(2));
    expect(api.connect).toHaveBeenCalledTimes(1);
    expect(session.selectedConfigId.value).toBe(first.id);
    finishClose();
    await switching;

    expect(api.connect).toHaveBeenCalledTimes(2);
    expect(api.connect).toHaveBeenNthCalledWith(2, 'https://b.example/mcp', []);
    expect(api.disconnect.mock.invocationCallOrder[1]).toBeLessThan(api.connect.mock.invocationCallOrder[1]);
    expect(session.activeBinding.value?.id).toBe(second.id);
  });

  it('does not start B when closing A fails and leaves A intact until a retry succeeds', async () => {
    const api = createApi(async (url) => connectResult(url));
    const session = createConnectionSession({ api, storage: storage(), now: () => 15 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    await session.switchConfig(first.id);
    api.disconnect.mockRejectedValueOnce(new Error('close failed'));

    await expect(session.switchConfig(second.id)).rejects.toThrow('close failed');

    expect(api.connect).toHaveBeenCalledTimes(1);
    expect(session.selectedConfigId.value).toBe(first.id);
    expect(session.activeBinding.value?.id).toBe(first.id);
    expect(session.connectionStatus.value).toBe('connected');
    expect(session.tools.value).toEqual([{ name: 'catalog-tool' }]);

    await session.switchConfig(second.id);
    expect(api.connect).toHaveBeenCalledTimes(2);
    expect(session.activeBinding.value?.id).toBe(second.id);
    expect(session.tools.value).toEqual([{ name: 'catalog-tool' }]);
  });

  it('does not roll back to A when B fails after A was closed', async () => {
    const api = createApi(async (url) => {
      if (url.includes('b.example')) throw new Error('connection failed');
      return connectResult(url);
    });
    const session = createConnectionSession({ api, storage: storage(), now: () => 16 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    await session.switchConfig(first.id);
    await session.switchConfig(second.id);

    expect(api.connect).toHaveBeenCalledTimes(2);
    expect(session.activeBinding.value).toBeNull();
    expect(session.connectionStatus.value).toBe('error');
    expect(session.tools.value).toEqual([]);
    expect(session.selectedConfigId.value).toBe(second.id);
  });

  it('cancels an in-flight B attempt when selecting C and ignores B late failure', async () => {
    let rejectB!: (error: Error) => void;
    const api = createApi((url) => {
      if (url.includes('b.example')) return new Promise((_resolve, reject) => { rejectB = reject; });
      return Promise.resolve(connectResult(url));
    });
    const session = createConnectionSession({ api, storage: storage(), now: () => 17 });
    const first = session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    const third = session.saveConfig('C', 'https://c.example/mcp', []);
    await session.switchConfig(first.id);

    const switchingB = session.switchConfig(second.id);
    await vi.waitFor(() => expect(api.connect).toHaveBeenCalledTimes(2));
    await session.switchConfig(third.id);
    rejectB(new Error('late B failure'));
    await switchingB;

    expect(session.selectedConfigId.value).toBe(third.id);
    expect(session.activeBinding.value?.id).toBe(third.id);
    expect(session.connectionStatus.value).toBe('connected');
    expect(session.lastConnectSummary.value).toBe('https://c.example/mcp');
    expect(session.tools.value).toEqual([{ name: 'catalog-tool' }]);
  });

  it('ignores late B connection and catalog results after C has connected', async () => {
    let finishBConnect!: (value: ReturnType<typeof connectResult>) => void;
    let finishBCatalog!: (value: Array<{ name: string }>) => void;
    const api = createApi((url) => {
      if (url.includes('b.example')) return new Promise((resolve) => { finishBConnect = resolve; });
      return Promise.resolve(connectResult(url));
    });
    api.listTools.mockImplementation((url: string) => {
      if (url.includes('b.example')) return new Promise((resolve) => { finishBCatalog = resolve; });
      return Promise.resolve([{ name: 'tool-c' }]);
    });
    const session = createConnectionSession({ api, storage: storage(), now: () => 18 });
    session.saveConfig('A', 'https://a.example/mcp', []);
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    const third = session.saveConfig('C', 'https://c.example/mcp', []);
    await session.switchConfig(third.id);

    const switchingB = session.switchConfig(second.id);
    await vi.waitFor(() => expect(api.connect).toHaveBeenCalledTimes(2));
    await session.switchConfig(third.id);
    finishBConnect(connectResult('https://b.example/mcp'));
    await switchingB;
    if (finishBCatalog) finishBCatalog([{ name: 'late-b-tool' }]);
    await Promise.resolve();

    expect(session.activeBinding.value?.url).toBe('https://c.example/mcp');
    expect(session.tools.value).toEqual([{ name: 'tool-c' }]);
    expect(session.connectionStatus.value).toBe('connected');
  });

  it('discards a late catalog response from the previous session after C connects', async () => {
    let finishBCatalog!: (value: Array<{ name: string }>) => void;
    const api = createApi(async (url) => connectResult(url));
    api.listTools.mockImplementation((url: string) => {
      if (url.includes('b.example')) return new Promise((resolve) => { finishBCatalog = resolve; });
      return Promise.resolve([{ name: 'tool-c' }]);
    });
    const session = createConnectionSession({ api, storage: storage(), now: () => 19 });
    const second = session.saveConfig('B', 'https://b.example/mcp', []);
    const third = session.saveConfig('C', 'https://c.example/mcp', []);
    const switchingB = session.switchConfig(second.id);
    await vi.waitFor(() => expect(api.listTools).toHaveBeenCalledTimes(1));

    await session.switchConfig(third.id);
    finishBCatalog([{ name: 'late-b-tool' }]);
    await switchingB;

    expect(session.selectedConfigId.value).toBe(third.id);
    expect(session.activeBinding.value?.url).toBe('https://c.example/mcp');
    expect(session.tools.value).toEqual([{ name: 'tool-c' }]);
    expect(session.connectionStatus.value).toBe('connected');
  });

});
