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
    listTools: vi.fn(async () => [{ name: 'catalog-tool' }]),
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
});
