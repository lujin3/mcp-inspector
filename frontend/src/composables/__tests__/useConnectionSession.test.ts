import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConnectionSession } from '../useConnectionSession';

function createMemoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    dump: () => Object.fromEntries(data.entries()),
  };
}

describe('createConnectionSession', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });

  it('saves sensitive header values only in memory, never in persistent config', () => {
    const storage = createMemoryStorage();
    const session = createConnectionSession({
      api: { connect: vi.fn(), listTools: vi.fn(), listResources: vi.fn(), listPrompts: vi.fn(), callTool: vi.fn(), disconnect: vi.fn(async () => {}) },
      storage,
      now: () => 1700000000000,
    });
    session.saveConfig('Local', 'http://localhost:9000/mcp', [
      { name: 'Authorization', value: 'Bearer secret-token' },
      { name: 'X-Trace', value: 'trace-secret' },
    ]);

    const saved = storage.dump()['mcp-connection-configs'];
    expect(saved).toContain('http://localhost:9000/mcp');
    expect(saved).toContain('Authorization');
    expect(saved).not.toContain('secret-token');
    expect(saved).not.toContain('trace-secret');
  });

  it('reconnects with manually entered headers without persisting their values', async () => {
    const storage = createMemoryStorage();
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: true, url, headers, protocol_version: '2026-07-28', capabilities: { tools: {} },
        server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' },
      })),
      listTools: vi.fn(async () => []),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage, now: () => 3 });
    session.serverUrl.value = 'https://manual.example/mcp';
    session.headerInputs.value = [{ name: 'Authorization', value: 'Bearer manual-secret' }];

    await session.connectToServer();

    expect(api.connect).toHaveBeenCalledWith('https://manual.example/mcp', [
      { name: 'Authorization', value: 'Bearer manual-secret' },
    ]);
    expect(session.connectionStatus.value).toBe('connected');
    expect(JSON.stringify(storage.dump())).not.toContain('manual-secret');
    expect(session.logs.value.join(' ')).not.toContain('manual-secret');
  });

  it('connects with an authorized configuration identifier without forwarding a token', async () => {
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: true, url, headers, protocol_version: '2026-07-28', capabilities: { tools: {} },
        server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' },
      })),
      listTools: vi.fn(async () => []),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), runningInTauri: true });
    session.serverUrl.value = 'https://oauth.example/mcp';

    await session.connectToServer('config-oauth-1');

    expect(api.connect).toHaveBeenCalledWith('https://oauth.example/mcp', [], {
      oauth_config_id: 'config-oauth-1',
    });
    expect(JSON.stringify(api.connect.mock.calls)).not.toContain('Bearer');
    expect(session.connectionStatus.value).toBe('connected');
    expect(api.listTools).toHaveBeenCalledWith('https://oauth.example/mcp', []);
  });


  it('does not expose catalogs or connected state when OAuth MCP handshake fails', async () => {
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: false, url, headers, protocol_version: '', capabilities: {}, server_info: null, client_info: {},
      })),
      listTools: vi.fn(async () => [{ name: 'must-not-load' }]),
      listResources: vi.fn(async () => [{ uri: 'res://must-not-load', name: 'Must not load' }]),
      listPrompts: vi.fn(async () => [{ name: 'must-not-load' }]),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), runningInTauri: true });
    session.serverUrl.value = 'https://oauth.example/mcp';

    await session.connectToServer('config-oauth-1');

    expect(api.connect).toHaveBeenCalledWith('https://oauth.example/mcp', [], {
      oauth_config_id: 'config-oauth-1',
    });
    expect(session.connectionStatus.value).toBe('error');
    expect(session.tools.value).toEqual([]);
    expect(session.resources.value).toEqual([]);
    expect(session.prompts.value).toEqual([]);
    expect(api.listTools).not.toHaveBeenCalled();
    expect(api.listResources).not.toHaveBeenCalled();
    expect(api.listPrompts).not.toHaveBeenCalled();
  });

  it('keeps sanitized OAuth and connection error categories in the failure log', async () => {
    const sanitizedFailures = [
      'authorization required',
      'authorization challenge is missing: discover ended with HTTP 401: Unauthorized, key missing',
      'connection failed',
      'OAuth authorization required',
      'protocol negotiation failed: Auth required, when send discover request',
    ];
    for (const message of sanitizedFailures) {
      const api = {
        connect: vi.fn(async () => { throw new Error(message); }),
        listTools: vi.fn(async () => []),
        listResources: vi.fn(async () => []),
        listPrompts: vi.fn(async () => []),
        callTool: vi.fn(async () => ({})),
        disconnect: vi.fn(async () => {}),
      };
      const session = createConnectionSession({ api, storage: createMemoryStorage(), runningInTauri: true });
      session.serverUrl.value = 'https://oauth.example/mcp';

      await session.connectToServer();

      const entry = session.logs.value.find((line) => line.includes('连接失败'));
      expect(entry, `a failure log entry must exist for "${message}"`).toBeTruthy();
      expect(entry).toContain(message);
    }
  });

  it('shows raw desktop connection errors verbatim in the failure log', async () => {
    // Product decision (2026-12-18): desktop connection failures surface the
    // raw server error text so gateway messages are diagnosable.
    const api = {
      connect: vi.fn(async () => {
        throw new Error('connection: discover ended with HTTP 401: Unauthorized, key missing');
      }),
      listTools: vi.fn(async () => []),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), runningInTauri: true });
    session.serverUrl.value = 'https://oauth.example/mcp';

    await session.connectToServer();

    const entry = session.logs.value.find((line) => line.includes('连接失败'));
    expect(entry, 'a failure log entry must exist').toBeTruthy();
    expect(entry).toContain('Unauthorized, key missing');
  });

  it('masks unrecognized or raw error details instead of echoing them', async () => {
    const api = {
      connect: vi.fn(async () => { throw new Error('reqwest error: Bearer eyJhbGci-secret-token https://as.example/authorize'); }),
      listTools: vi.fn(async () => []),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), runningInTauri: false });
    session.serverUrl.value = 'https://oauth.example/mcp';

    await session.connectToServer();

    const entry = session.logs.value.find((line) => line.includes('连接失败'));
    expect(entry, 'a failure log entry must exist').toBeTruthy();
    expect(entry).not.toContain('eyJhbGci-secret-token');
    expect(entry).not.toContain('as.example/authorize');
    expect(entry).not.toContain('Bearer');
  });

  it('reconnects a selected configuration using its own OAuth authorization ID', async () => {
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: true, url, headers, protocol_version: '2026-07-28', capabilities: { tools: {} }, server_info: null,
        client_info: { name: 'mcp-inspector', version: '0.0.9' },
      })),
      listTools: vi.fn(async () => []), listResources: vi.fn(async () => []), listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})), disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), runningInTauri: true });
    session.connectionConfigs.value.push({ id: 'oauth-config', name: 'OAuth', url: 'https://oauth.example/mcp', headerCount: 0, headerNames: [], timestamp: 1 });

    await session.switchConfig('oauth-config', 'oauth-config');

    expect(api.connect).toHaveBeenCalledWith('https://oauth.example/mcp', [], {
      oauth_config_id: 'oauth-config',
    });
  });

  it('connects even when persistent storage is unavailable', async () => {
    const deniedStorage = {
      getItem: () => { throw new Error('storage denied'); },
      setItem: () => { throw new Error('storage denied'); },
      removeItem: () => { throw new Error('storage denied'); },
    };
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({ connected: true, url, headers, protocol_version: '2026-07-28', capabilities: {}, server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' } })),
      listTools: vi.fn(async () => []),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: deniedStorage, now: () => 1 });
    session.loadHistory();
    session.serverUrl.value = 'http://localhost:9000/mcp';

    await session.connectToServer();

    expect(session.connectionStatus.value).toBe('connected');
  });

  it('removes credentials from legacy URLs while preserving safe connection details', () => {
    const storage = createMemoryStorage();
    storage.setItem('mcp-connection-history', JSON.stringify([{
      url: 'https://user:pass@legacy.example/mcp?tenant=acme&access_token=url-secret&keep=yes#section',
      headers: [{ name: 'Authorization', value: 'legacy-secret' }],
      timestamp: 2,
    }]));
    const session = createConnectionSession({
      api: { connect: vi.fn(), listTools: vi.fn(), listResources: vi.fn(), listPrompts: vi.fn(), callTool: vi.fn(), disconnect: vi.fn(async () => {}) },
      storage,
      now: () => 2,
    });

    session.loadHistory();

    const saved = storage.getItem('mcp-connection-configs') ?? '';
    expect(session.serverUrl.value).toBe('https://legacy.example/mcp?tenant=acme&keep=yes');
    expect(saved).not.toContain('user');
    expect(saved).not.toContain('pass');
    expect(saved).not.toContain('url-secret');
    expect(saved).not.toContain('legacy-secret');
    expect(session.headerInputs.value).toEqual([{ name: 'Authorization', value: '' }]);
  });

  it('migrates legacy history by dropping saved header values', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      'mcp-connection-history',
      JSON.stringify([
        { url: 'http://localhost:9000/mcp', headers: [{ name: 'Authorization', value: 'legacy-secret' }], timestamp: 1 },
      ]),
    );

    const session = createConnectionSession({
      api: { connect: vi.fn(), listTools: vi.fn(), listResources: vi.fn(), listPrompts: vi.fn(), callTool: vi.fn(), disconnect: vi.fn(async () => {}) },
      storage,
      now: () => 1,
    });
    session.loadHistory();

    expect(session.headerInputs.value).toEqual([{ name: 'Authorization', value: '' }]);
    expect(storage.dump()['mcp-connection-configs']).not.toContain('legacy-secret');
    expect(storage.getItem('mcp-connection-history')).toBeNull();
  });

  it('restores only non-sensitive history metadata into the draft form', () => {
    const storage = createMemoryStorage();
    storage.setItem(
      'mcp-connection-configs',
      JSON.stringify([
        { id: 'cfg-1', name: 'Local', url: 'http://localhost:9000/mcp', headerNames: ['Authorization'], headerCount: 1, timestamp: 1 },
      ]),
    );

    const api = {
      connect: vi.fn(),
      listTools: vi.fn(),
      listResources: vi.fn(),
      listPrompts: vi.fn(),
      callTool: vi.fn(), disconnect: vi.fn(async () => {}),
    };

    const session = createConnectionSession({ api, storage, now: () => 1 });
    session.loadHistory();

    expect(session.serverUrl.value).toBe('http://localhost:9000/mcp');
    expect(session.headerInputs.value).toEqual([{ name: 'Authorization', value: '' }]);
  });

  it('keeps the panels disabled and does not load catalogs when handshake fails', async () => {
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: false, url, headers, protocol_version: '', capabilities: {}, server_info: null, client_info: {},
      })),
      listTools: vi.fn(async () => [{ name: 'must-not-load' }]),
      listResources: vi.fn(async () => [{ uri: 'res://must-not-load', name: 'Must not load' }]),
      listPrompts: vi.fn(async () => [{ name: 'must-not-load' }]),
      callTool: vi.fn(async () => ({})),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), now: () => 1 });
    session.tools.value = [{ name: 'stale-tool' }];
    session.resources.value = [{ uri: 'res://stale', name: 'Stale' }];
    session.prompts.value = [{ name: 'stale-prompt' }];

    await session.connectToServer();

    expect(session.connectionStatus.value).toBe('error');
    expect(session.tools.value).toEqual([]);
    expect(session.resources.value).toEqual([]);
    expect(session.prompts.value).toEqual([]);
    expect(api.listTools).not.toHaveBeenCalled();
    expect(api.listResources).not.toHaveBeenCalled();
    expect(api.listPrompts).not.toHaveBeenCalled();
  });

  it('marks structured tool output invalid when a required schema property is missing', async () => {
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({ connected: true, url, headers, protocol_version: '2026-07-28', capabilities: { tools: {} }, server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' } })),
      listTools: vi.fn(async () => [{ name: 'inspect', output_schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } } }]),
      listResources: vi.fn(async () => []),
      listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({ content: [], structuredContent: {} })),
      disconnect: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage(), now: () => 1 });
    await session.connectToServer();
    await session.handleCallTool({ name: 'inspect', args: {} });

    expect(session.toolResults.value[0]).toMatchObject({ schemaValid: false });
    expect(session.toolResults.value[0].schemaError).toContain('$.ok');
  });

  it('queues current-session server requests and sends explicit decisions', async () => {
    let observe!: (request: import('@/types').ServerRequestEnvelope) => void;
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: true, url, headers, protocol_version: '2026-07-28', capabilities: {}, server_info: null,
        client_info: { name: 'mcp-inspector', version: '0.0.9' }, session_id: 'session-current',
      })),
      listTools: vi.fn(async () => []), listResources: vi.fn(async () => []), listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})), disconnect: vi.fn(async () => {}),
      onServerRequest: vi.fn((observer: typeof observe) => { observe = observer; return () => {}; }),
      respondServerRequest: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage() });
    await session.connectToServer();
    observe({ sessionId: 'session-current', requestId: 7, kind: 'formElicitation', payload: { message: 'Name' } });
    observe({ sessionId: 'stale-session', requestId: 8, kind: 'urlElicitation', payload: { message: 'Ignore' } });

    expect(session.pendingServerRequests.value).toHaveLength(1);
    expect(session.pendingServerRequests.value[0].requestId).toBe(7);
    await session.cancelServerRequest(7);
    expect(api.respondServerRequest).toHaveBeenCalledWith('session-current', 7, { action: 'cancel' });
    expect(session.pendingServerRequests.value).toEqual([]);
  });

  it('removes the matching pending request when the server cancels it', async () => {
    let observe!: (request: import('@/types').ServerRequestEnvelope) => void;
    let observeCancelled!: (request: { sessionId: string; requestId: number | string }) => void;
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: true, url, headers, protocol_version: '2026-07-28', capabilities: {}, server_info: null,
        client_info: { name: 'mcp-inspector', version: '0.0.9' }, session_id: 'session-current',
      })),
      listTools: vi.fn(async () => []), listResources: vi.fn(async () => []), listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})), disconnect: vi.fn(async () => {}),
      onServerRequest: vi.fn((callback: typeof observe) => { observe = callback; return () => {}; }),
      onServerRequestCancelled: vi.fn((callback: typeof observeCancelled) => { observeCancelled = callback; return () => {}; }),
      respondServerRequest: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage() });
    await session.connectToServer();
    observe({ sessionId: 'session-current', requestId: 10, kind: 'formElicitation', payload: { message: 'Cancel' } });
    expect(session.pendingServerRequests.value).toHaveLength(1);

    observeCancelled({ sessionId: 'session-current', requestId: 10 });

    expect(session.pendingServerRequests.value).toEqual([]);
    expect(api.respondServerRequest).not.toHaveBeenCalled();
  });

  it('clears pending elicitation requests on disconnect', async () => {
    let observe!: (request: import('@/types').ServerRequestEnvelope) => void;
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({
        connected: true, url, headers, protocol_version: '2026-07-28', capabilities: {}, server_info: null,
        client_info: { name: 'mcp-inspector', version: '0.0.9' }, session_id: 'session-current',
      })),
      listTools: vi.fn(async () => []), listResources: vi.fn(async () => []), listPrompts: vi.fn(async () => []),
      callTool: vi.fn(async () => ({})), disconnect: vi.fn(async () => {}),
      onServerRequest: vi.fn((callback: typeof observe) => { observe = callback; return () => {}; }),
      setRoots: vi.fn(async () => {}), respondServerRequest: vi.fn(async () => {}),
    };
    const session = createConnectionSession({ api, storage: createMemoryStorage() });
    await session.connectToServer();
    observe({ sessionId: 'session-current', requestId: 9, kind: 'formElicitation', payload: {} });
    await session.disconnect();
    expect(session.pendingServerRequests.value).toEqual([]);
  });

  it('clears active session data on disconnect without mutating API global state', async () => {
    const storage = createMemoryStorage();
    const api = {
      connect: vi.fn(async (url: string, headers: { name: string; value: string }[]) => ({ connected: true, url, headers, protocol_version: '2026-07-28', capabilities: {}, server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' } })),
      listTools: vi.fn(async () => [{ name: 'tool-a' }]),
      listResources: vi.fn(async () => [{ uri: 'res://a', name: 'A' }]),
      listPrompts: vi.fn(async () => [{ name: 'prompt-a' }]),
      callTool: vi.fn(async () => ({ content: [] })),
      disconnect: vi.fn(async () => {}),
    };

    const session = createConnectionSession({ api, storage, now: () => 1 });
    session.serverUrl.value = 'http://localhost:9000/mcp';
    await session.connectToServer();
    expect(session.tools.value).toHaveLength(1);

    await session.disconnect();

    expect(session.connectionStatus.value).toBe('disconnected');
    expect(session.tools.value).toEqual([]);
    expect(session.resources.value).toEqual([]);
    expect(session.prompts.value).toEqual([]);
    expect(session.toolResults.value).toEqual([]);
    expect(session.lastConnectSummary.value).toBe('');
  });
});

describe('default Authorization header row and Bearer normalization', () => {
  function buildSession(connect = vi.fn()) {
    const storage = createMemoryStorage();
    const session = createConnectionSession({
      api: {
        connect,
        listTools: vi.fn(async () => []),
        listResources: vi.fn(async () => []),
        listPrompts: vi.fn(async () => []),
        callTool: vi.fn(async () => ({})),
        disconnect: vi.fn(async () => {}),
      },
      storage,
      now: () => 1,
    });
    return session;
  }

  it('defaults the first header row to Authorization', () => {
    const session = buildSession();
    expect(session.headerInputs.value).toEqual([{ name: 'Authorization', value: '' }]);
  });

  it('sends a bare token as a Bearer authorization header', async () => {
    const connect = vi.fn(async () => ({
      connected: true, url: 'http://x/mcp', headers: [], protocol_version: '2026-07-28',
      capabilities: {}, server_info: null, client_info: { name: 'c', version: '1' },
    }));
    const session = buildSession(connect);
    session.serverUrl.value = 'http://x/mcp';
    session.headerInputs.value = [{ name: 'Authorization', value: 'raw-token-123' }];

    await session.connectToServer();

    expect(connect).toHaveBeenCalledWith(
      'http://x/mcp',
      [{ name: 'Authorization', value: 'Bearer raw-token-123' }],
    );
  });

  it('does not double-prefix an existing Bearer value', async () => {
    const connect = vi.fn(async () => ({
      connected: true, url: 'http://x/mcp', headers: [], protocol_version: '2026-07-28',
      capabilities: {}, server_info: null, client_info: { name: 'c', version: '1' },
    }));
    const session = buildSession(connect);
    session.serverUrl.value = 'http://x/mcp';
    session.headerInputs.value = [{ name: 'authorization', value: 'bearer TOKEN-1' }];

    await session.connectToServer();

    expect(connect).toHaveBeenCalledWith(
      'http://x/mcp',
      [{ name: 'authorization', value: 'bearer TOKEN-1' }],
    );
  });

  it('leaves other headers untouched', async () => {
    const connect = vi.fn(async () => ({
      connected: true, url: 'http://x/mcp', headers: [], protocol_version: '2026-07-28',
      capabilities: {}, server_info: null, client_info: { name: 'c', version: '1' },
    }));
    const session = buildSession(connect);
    session.serverUrl.value = 'http://x/mcp';
    session.headerInputs.value = [
      { name: 'Authorization', value: 'raw-token' },
      { name: 'X-Trace', value: 'abc' },
    ];

    await session.connectToServer();

    expect(connect).toHaveBeenCalledWith(
      'http://x/mcp',
      [
        { name: 'Authorization', value: 'Bearer raw-token' },
        { name: 'X-Trace', value: 'abc' },
      ],
    );
  });
});
