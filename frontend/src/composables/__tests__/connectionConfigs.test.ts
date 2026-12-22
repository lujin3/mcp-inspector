import { describe, expect, it, vi } from 'vitest';
import { createConnectionSession } from '../useConnectionSession';

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  };
}

function api() {
  return {
    connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({ connected: true, url, headers, protocol_version: '2026-07-28', capabilities: {}, server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' } })),
    listTools: vi.fn(async () => []),
    listResources: vi.fn(async () => []),
    listPrompts: vi.fn(async () => []),
    callTool: vi.fn(async () => ({})),
    disconnect: vi.fn(async () => {}),
    clearAuthorization: vi.fn(async (config_id: string) => ({
      config_id,
      local_cleared: true,
      remote_revoked: false,
      remote_revoke_status: 'unsupported' as const,
    })),
  };
}

describe('named connection configs', () => {
  it.each(['mcp-connection-configs', 'mcp-connection-history'])('migrates only HTTP profiles from %s', (key) => {
    const storage = memoryStorage();
    storage.setItem(key, JSON.stringify([
      { id: 'events', transport: 'sse', url: 'https://old.test/events' },
      { id: 'process', transport: 'stdio', url: 'http://old.test', executable: 'server' },
      { id: 'local', url: 'stdio://local' },
      { id: 'corp', url: 'https://old.test/mcp', enterprise_config_id: 'corp', idp_credential_ref: 'private' },
      { id: 'keep', url: 'https://valid.test/mcp', transport: 'streamable-http', args: ['private'] },
      { id: 'plain', url: 'http://localhost:8000/mcp' },
    ]));
    const session = createConnectionSession({ storage });
    session.loadHistory();
    expect(session.connectionConfigs.value.map(({ id }) => id)).toEqual(['keep', 'plain']);
    expect(session.selectedConfigId.value).toBe('keep');
    expect(storage.getItem('mcp-connection-configs')).not.toMatch(/transport|executable|private|old\.test|stdio/);
    expect(storage.getItem('mcp-connection-history')).toBeNull();
  });

  it('preserves the saved array order and appends new profiles across reloads', () => {
    const storage = memoryStorage();
    storage.setItem('mcp-connection-configs', JSON.stringify([
      { id: 'z', name: 'Zulu', url: 'https://z.test', timestamp: 1 },
      { id: 'a', name: 'Alpha', url: 'https://a.test', timestamp: 9 },
    ]));
    const session = createConnectionSession({ storage });
    session.loadHistory();
    const added = session.saveConfig('Beta', 'https://b.test', []);
    expect(session.connectionConfigs.value.map(({ id }) => id)).toEqual(['z', 'a', added.id]);
    const reopened = createConnectionSession({ storage });
    reopened.loadHistory();
    expect(reopened.connectionConfigs.value.map(({ id }) => id)).toEqual(['z', 'a', added.id]);
  });

  it('sanitizes credentials from URLs before saving new and edited configs', () => {
    const session = createConnectionSession({ storage: memoryStorage(), now: () => 1 });
    const config = session.saveConfig(
      'Unsafe',
      'https://user:password@example.test/mcp?access_token=query-secret&view=full#token=fragment-secret',
      [],
    );
    expect(config.url).toBe('https://example.test/mcp?view=full');

    session.editConfig(
      config.id,
      'Unsafe edited',
      'https://example.test/mcp?secret=another-secret&mode=read#state=hidden',
      [],
    );
    expect(session.connectionConfigs.value[0]?.url).toBe('https://example.test/mcp?mode=read');
    expect(JSON.stringify(session.connectionConfigs.value)).not.toMatch(/password|query-secret|fragment-secret|another-secret|hidden/);
  });

  it('keeps the connected request binding when maintaining another profile at the same address', async () => {
    const service = api();
    const session = createConnectionSession({ api: service, storage: memoryStorage() });
    const a = session.saveConfig('A', 'https://a.test/mcp', []);
    session.selectConfig(a.id);
    const headers = [{ name: 'X-Project', value: 'alpha' }];
    session.headerInputs.value = headers;
    await session.connectToServer(a.id);
    const b = session.saveConfig('B', a.url, []);
    expect(session.selectedConfigId.value).toBe(a.id);
    session.beginEditConfig(b.id);
    session.cancelConfigEdit();
    session.editConfig(b.id, 'B2', 'https://b.test/mcp', []);
    await session.deleteConfig(b.id);
    expect(session.activeBinding.value).toMatchObject({ id: a.id, url: a.url, oauthConfigId: a.id, headers });
    expect(session.headerInputs.value).toEqual(headers);
    await session.handleCallTool({ name: 'ping', args: {} });
    expect(service.callTool).toHaveBeenCalledWith(a.url, headers, 'ping', {});
    expect(service.disconnect).not.toHaveBeenCalled();
  });

  it('persists custom header names and values and refuses an eleventh profile without dropping order', () => {
    const storage = memoryStorage();
    const session = createConnectionSession({ storage, now: () => 10 });
    const first = session.saveConfig('First', 'https://first.test/mcp', [{ name: 'Authorization', value: 'top-secret' }]);
    for (let i = 1; i < 10; i++) session.saveConfig(`S${i}`, `https://s${i}.test/mcp`, []);
    const order = session.connectionConfigs.value.map((item) => item.id);
    expect(() => session.saveConfig('Overflow', 'https://full.test/mcp', [])).toThrow('配置数量已达上限');
    expect(session.connectionConfigs.value).toHaveLength(10);
    expect(session.connectionConfigs.value.map((item) => item.id)).toEqual(order);
    expect(session.connectionConfigs.value.find((item) => item.id === first.id)?.headerNames).toEqual(['Authorization']);
    expect(session.connectionConfigs.value.find((item) => item.id === first.id)?.headers).toEqual([{ name: 'Authorization', value: 'top-secret' }]);
    expect(storage.getItem('mcp-connection-configs')).toContain('top-secret');
    const restarted = createConnectionSession({ storage });
    restarted.loadHistory();
    expect(restarted.connectionConfigs.value.map((item) => item.id)).toEqual(session.connectionConfigs.value.map((item) => item.id));
    expect(restarted.connectionConfigs.value.find((item) => item.id === first.id)?.headerNames).toEqual(['Authorization']);
    expect(restarted.connectionConfigs.value.find((item) => item.id === first.id)?.headers).toEqual([{ name: 'Authorization', value: 'top-secret' }]);
  });

  it('protects the active and connecting profile and deletes by identity', async () => {
    let finish!: () => void;
    const service = api();
    service.clearAuthorization.mockImplementation(() => new Promise((resolve) => { finish = () => resolve({ config_id: 'x', local_cleared: true, remote_revoked: false, remote_revoke_status: 'unsupported' }); }));
    const session = createConnectionSession({ api: service, storage: memoryStorage() });
    const a = session.saveConfig('A', 'https://a.test/mcp', []);
    const b = session.saveConfig('B', 'https://b.test/mcp', []);
    const c = session.saveConfig('C', 'https://b.test/mcp', []);
    await session.connectToServer(a.id);
    await expect(session.deleteConfig(a.id)).rejects.toThrow('当前服务器');
    expect(() => session.editConfig(a.id, 'Changed', 'https://evil.test/mcp', [])).toThrow('当前服务器');
    expect(session.connectionConfigs.value.find((x) => x.id === a.id)?.url).toBe(a.url);
    await session.disconnect();
    const deleting = session.deleteConfig(b.id);
    finish();
    await deleting;
    expect(session.connectionConfigs.value.map((x) => x.id)).toEqual([a.id, c.id]);
  });

  it('keeps two configurations independent through edit and delete', async () => {
    const storage = memoryStorage();
    const session = createConnectionSession({ api: api(), storage, now: () => 10 });

    const first = session.saveConfig('Development', 'http://dev.example/mcp', [
      { name: 'Authorization', value: 'dev-token' },
    ]);
    const second = session.saveConfig('Staging', 'http://stage.example/mcp', [
      { name: 'X-Key', value: 'stage-secret' },
    ]);

    session.editConfig(first.id, 'Local', 'http://localhost:9000/mcp', [
      { name: 'Authorization', value: 'new-local-token' },
    ]);
    await session.deleteConfig(first.id);

    expect(session.connectionConfigs.value).toHaveLength(1);
    expect(session.connectionConfigs.value[0]).toMatchObject({
      id: second.id,
      name: 'Staging',
      url: 'http://stage.example/mcp',
      headerNames: ['X-Key'],
      headers: [{ name: 'X-Key', value: 'stage-secret' }],
      headerCount: 1,
    });
    expect(JSON.stringify(session.connectionConfigs.value)).toContain('stage-secret');
    expect(JSON.stringify(session.connectionConfigs.value)).not.toContain('dev-token');
  });

  it('clears desktop authorization before deleting a configuration', async () => {
    const apiMock = api();
    const session = createConnectionSession({ api: apiMock, storage: memoryStorage(), runningInTauri: true });
    const config = session.saveConfig('Production', 'https://prod.example/mcp', []);

    await session.deleteConfig(config.id);

    expect(apiMock.clearAuthorization).toHaveBeenCalledWith(config.id);
    expect(session.connectionConfigs.value).toHaveLength(0);
  });

  it('keeps a configuration when authorization cleanup fails', async () => {
    const apiMock = api();
    apiMock.clearAuthorization.mockRejectedValueOnce(new Error('cleanup failed'));
    const session = createConnectionSession({ api: apiMock, storage: memoryStorage(), runningInTauri: true });
    const config = session.saveConfig('Production', 'https://prod.example/mcp', []);

    await session.deleteConfig(config.id);

    expect(session.connectionConfigs.value).toHaveLength(1);
    expect(session.connectionConfigs.value[0]?.id).toBe(config.id);
  });

  it('clears browser authorization before deleting a configuration', async () => {
    const apiMock = api();
    const session = createConnectionSession({ api: apiMock, storage: memoryStorage(), runningInTauri: false });
    const configA = session.saveConfig('Browser A', 'https://same.example/mcp', []);
    session.saveConfig('Browser B', 'https://other.example/mcp', []);

    await session.deleteConfig(configA.id);

    expect(apiMock.clearAuthorization).toHaveBeenCalledWith(configA.id);
    expect(session.connectionConfigs.value).toHaveLength(1);
  });

  it('selects a saved config into the draft without connecting', () => {
    const apiMock = api();
    const session = createConnectionSession({ api: apiMock, storage: memoryStorage(), now: () => 20 });
    const config = session.saveConfig('Production', 'https://prod.example/mcp', [
      { name: 'Authorization', value: 'prod-secret' },
    ]);

    session.selectConfig(config.id);

    expect(session.selectedConfigId.value).toBe(config.id);
    expect(session.serverUrl.value).toBe('https://prod.example/mcp');
    expect(session.headerInputs.value).toEqual([{ name: 'Authorization', value: 'prod-secret' }]);
    expect(apiMock.connect).not.toHaveBeenCalled();
  });

  it('restores saved configs and selected config after restart without reconnecting', () => {
    const storage = memoryStorage();
    const apiMock = api();
    const firstRun = createConnectionSession({ api: apiMock, storage, now: () => 30 });
    const config = firstRun.saveConfig('QA', 'https://qa.example/mcp', [
      { name: 'X-Token', value: 'qa-secret' },
    ]);
    firstRun.selectConfig(config.id);

    const secondRunApi = api();
    const restarted = createConnectionSession({ api: secondRunApi, storage, now: () => 40 });
    restarted.loadHistory();

    expect(restarted.connectionConfigs.value).toHaveLength(1);
    expect(restarted.connectionConfigs.value[0].name).toBe('QA');
    expect(restarted.selectedConfigId.value).toBe(config.id);
    expect(restarted.connectionStatus.value).toBe('disconnected');
    expect(restarted.headerInputs.value).toEqual([{ name: 'X-Token', value: 'qa-secret' }]);
    expect(secondRunApi.connect).not.toHaveBeenCalled();
    expect(storage.getItem('mcp-connection-configs')).toContain('qa-secret');
  });
});
