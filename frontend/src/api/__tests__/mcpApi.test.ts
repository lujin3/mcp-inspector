import { describe, expect, it, vi } from 'vitest';
import { McpApiService } from '../mcpApi';
import { createBrowserOAuthFlow } from '@/composables/useBrowserOAuth';

/** The browser opens a GET event stream after connecting; request assertions look at POSTs only. */
function postCalls(fetchMock: { mock: { calls: unknown[][] } }): [string, RequestInit][] {
  return fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST') as [string, RequestInit][];
}

function sseResponse(id: number, result: unknown): Response {
  return new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id, result })}\n\n`, {
    status: 200, headers: { 'Content-Type': 'text/event-stream' },
  });
}

describe('McpApiService', () => {
  it('discovers and starts browser OAuth from a 401 challenge without manual OAuth parameters', async () => {
    const calls: string[] = [];
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url === 'https://resource.example/mcp') {
        return new Response('{}', { status: 401, headers: {
          'WWW-Authenticate': 'Bearer resource_metadata="https://auth.example/tenant/resource", scope="files:read"',
        } });
      }
      if (url === 'https://auth.example/tenant/resource') {
        return Response.json({ resource: 'https://resource.example/mcp', authorization_servers: ['https://auth.example/tenant'] });
      }
      if (url === 'https://auth.example/tenant/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: 'https://auth.example/tenant', authorization_endpoint: 'https://auth.example/tenant/authorize',
          token_endpoint: 'https://auth.example/tenant/token', registration_endpoint: 'https://auth.example/tenant/register',
          response_types_supported: ['code'], code_challenge_methods_supported: ['S256'],
        });
      }
      if (url === 'https://auth.example/tenant/register') {
        expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' });
        return Response.json({ client_id: 'dynamic-client' });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('crypto', {
      getRandomValues: (value: Uint8Array) => { value.fill(3); return value; },
      subtle: { digest: async () => new Uint8Array(32).fill(7).buffer },
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    let started;
    try {
      started = await api.beginBrowserOAuth({
      config_id: 'config-1',
      resource: 'https://resource.example/mcp',
      challenge: 'Bearer resource_metadata="https://auth.example/tenant/resource", scope="files:read"',
      storage,
      } as never);
    } catch (error) {
      throw new Error(`${error instanceof Error ? error.message : String(error)}; calls=${JSON.stringify(calls)}`);
    }

    const authorization = new URL(started!.authorization_url);
    expect(authorization.searchParams.get('client_id')).toBe('dynamic-client');
    expect(authorization.searchParams.get('scope')).toBe('files:read');
    expect(authorization.searchParams.get('redirect_uri')).toBe('https://inspector.example/oauth/callback');
    expect(calls).toEqual([
      'https://auth.example/tenant/resource',
      'https://auth.example/tenant/.well-known/oauth-authorization-server',
      'https://auth.example/tenant/register',
    ]);
    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('starts automatic OAuth only for an unauthenticated 401 Bearer challenge', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { method?: string };
      if (request.method === 'server/discover') {
        return new Response('{}', {
          status: 401,
          headers: {
            'WWW-Authenticate': 'Bearer resource_metadata="https://resource.example/.well-known/oauth-protected-resource", scope="files:read"',
          },
        });
      }
      throw new Error('unexpected request');
    });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-1' }))
      .rejects.toThrow(/OAuth authorization required/);

    expect(onAuthorizationRequired).toHaveBeenCalledWith({
      config_id: 'config-1',
      resource: 'https://resource.example/mcp',
      challenge: 'Bearer resource_metadata="https://resource.example/.well-known/oauth-protected-resource", scope="files:read"',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not auto-start OAuth when the caller supplied an Authorization header', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer resource_metadata="https://resource.example/.well-known/oauth-protected-resource"' },
    }));
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [{ name: 'Authorization', value: 'Bearer manual' }]))
      .rejects.toThrow(/401/);

    expect(onAuthorizationRequired).not.toHaveBeenCalled();
  });

  it('does not auto-start OAuth for a 401 without a Bearer challenge', async () => {
    // Superseded 2026-12-18: a bare 401 now also triggers automatic OAuth via
    // well-known discovery fallback. Kept as the regression anchor for the
    // mutual-exclusion rule: with a manual Authorization header present, no
    // automatic flow starts even on 401.
    const fetchMock = vi.fn(async () => new Response('{}', { status: 401 }));
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [
      { name: 'Authorization', value: 'Bearer manual' },
    ])).rejects.toThrow(/401/);

    expect(onAuthorizationRequired).not.toHaveBeenCalled();
  });

  it('starts automatic OAuth for a browser 401 without any challenge via well-known fallback', async () => {
    // Gateways answering 401 without WWW-Authenticate must still trigger the
    // automatic flow (mirrors the desktop challenge-missing signal): the
    // discovery inside the flow falls back to standard well-known metadata.
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { method?: string };
      if (request.method === 'server/discover') {
        return new Response('Unauthorized, key missing', { status: 401 });
      }
      throw new Error('unexpected request');
    });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-1' }))
      .rejects.toThrow(/OAuth authorization required/);

    expect(onAuthorizationRequired).toHaveBeenCalledWith({
      config_id: 'config-1',
      resource: 'https://resource.example/mcp',
      challenge: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('falls back to root-path resource metadata when the nested variant is absent', async () => {
    // Gateway shape: MCP endpoint on a nested path answering bare 401, with
    // protected-resource metadata published only at the origin root and the
    // declared resource being the bare origin (a path prefix of the endpoint).
    // Origin-bound redirect validation is bypassed by stubbing the browser
    // location; this test exercises only the discovery candidate order.
    const originalLocation = globalThis.location;
    vi.stubGlobal('location', {
      origin: 'https://app.example',
      protocol: 'https:',
      pathname: '/',
      assign: vi.fn(),
    });
    const requestedUrls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const request = init?.body ? JSON.parse(String(init.body)) as { method?: string } : undefined;
      if (request?.method === 'server/discover') {
        return new Response('Unauthorized, key missing', { status: 401 });
      }
      requestedUrls.push(url);
      if (url === 'https://gateway.example/hermes/mcp/.well-known/oauth-protected-resource') {
        return new Response('404 page not found', { status: 404 });
      }
      if (url === 'https://gateway.example/.well-known/oauth-protected-resource') {
        return Response.json({
          resource: 'https://gateway.example',
          authorization_servers: ['https://gateway.example'],
        });
      }
      if (url === 'https://gateway.example/.well-known/oauth-authorization-server') {
        return Response.json({
          issuer: 'https://gateway.example',
          authorization_endpoint: 'https://gateway.example/authorize',
          token_endpoint: 'https://gateway.example/token',
          registration_endpoint: 'https://gateway.example/register',
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        });
      }
      if (url === 'https://gateway.example/register') {
        return Response.json({ client_id: 'dynamic-client-1' });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    try {
      const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
      const memory = new Map<string, string>();
      const started = await api.beginBrowserOAuth({
        config_id: 'config-1',
        resource: 'https://gateway.example/hermes/mcp',
        redirect_uri: 'https://app.example/oauth/callback',
        storage: {
          getItem: (key: string) => memory.get(key) ?? null,
          setItem: (key: string, value: string) => { memory.set(key, value); },
          removeItem: (key: string) => { memory.delete(key); },
        },
      });

      // Candidate order: RFC 8414 path-inserted variant first, then the
      // origin-root fallback for gateways publishing metadata at the root.
      expect(requestedUrls[0]).toBe('https://gateway.example/.well-known/oauth-protected-resource/hermes/mcp');
      expect(requestedUrls[1]).toBe('https://gateway.example/.well-known/oauth-protected-resource');
      const authorizationUrl = new URL(started.authorization_url);
      expect(authorizationUrl.origin).toBe('https://gateway.example');
      expect(authorizationUrl.pathname).toBe('/authorize');
      expect(authorizationUrl.searchParams.get('client_id')).toBe('dynamic-client-1');
      expect(authorizationUrl.searchParams.get('resource')).toBe('https://gateway.example/hermes/mcp');
    } finally {
      vi.unstubAllGlobals();
      globalThis.location = originalLocation;
    }
  });

  it('starts automatic OAuth when the desktop connect_mcp returns the authorization-required signal', async () => {
    const invoke = vi.fn(async () => { throw new Error('authorization required'); });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => true, invoke });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-1' }))
      .rejects.toThrow(/OAuth authorization required/);

    expect(invoke).toHaveBeenCalledWith('connect_mcp', {
      payload: { url: 'https://resource.example/mcp', headers: [], oauth_config_id: 'config-1' },
    });
    expect(onAuthorizationRequired).toHaveBeenCalledWith({
      config_id: 'config-1',
      resource: 'https://resource.example/mcp',
      challenge: null,
    });
  });

  it('starts automatic OAuth when the desktop signal carries raw error detail', async () => {
    // Since the raw-detail product decision, mcp-core prefixes its stage
    // marker with the underlying rmcp error appended, e.g.
    // "authorization required: Send message error …". The signal must be
    // recognized by prefix, not exact equality.
    const invoke = vi.fn(async () => {
      throw new Error('authorization required: Send message error Transport […] error: authorization required: Bearer resource_metadata="https://as.example/x"');
    });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => true, invoke });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-1' }))
      .rejects.toThrow(/OAuth authorization required/);

    expect(onAuthorizationRequired).toHaveBeenCalledWith({
      config_id: 'config-1',
      resource: 'https://resource.example/mcp',
      challenge: null,
    });
  });

  it('starts automatic OAuth for a bare desktop 401 without any challenge', async () => {
    // Gateways answering 401 without WWW-Authenticate surface the
    // challenge-missing marker; automatic OAuth may still find metadata via
    // well-known discovery, so the handler must fire here too.
    const invoke = vi.fn(async () => {
      throw new Error('authorization challenge is missing: unexpected server response: HTTP 401 Unauthorized: Unauthorized, key missing');
    });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => true, invoke });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-1' }))
      .rejects.toThrow(/OAuth authorization required/);

    expect(onAuthorizationRequired).toHaveBeenCalledWith({
      config_id: 'config-1',
      resource: 'https://resource.example/mcp',
      challenge: null,
    });
  });

  it.each([
    ['OAuth authorization is no longer valid', true],
    ['OAuth-authenticated MCP handshake failed: OAuth-authenticated protocol negotiation failed: HTTP 401 Unauthorized', true],
    ['OAuth-authenticated MCP handshake failed: invalid_grant', true],
    ['OAuth-authenticated MCP handshake failed: HTTP 403 Forbidden', false],
    ['OAuth-authenticated MCP handshake failed: network timeout', false],
  ])('classifies a restored grant rejection: %s', async (message, shouldAuthorize) => {
    const invoke = vi.fn(async () => { throw new Error(message); });
    const handler = vi.fn();
    const api = new McpApiService({ isTauri: () => true, invoke });
    api.setAuthorizationRequiredHandler(handler);
    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'cfg' })).rejects.toThrow();
    expect(handler).toHaveBeenCalledTimes(shouldAuthorize ? 1 : 0);
    if (shouldAuthorize) expect(handler).toHaveBeenCalledWith({config_id:'cfg', resource:'https://resource.example/mcp', challenge:null});
  });

  it('does not auto-start desktop OAuth when the caller supplied an Authorization header', async () => {
    const invoke = vi.fn(async () => { throw new Error('authorization required'); });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => true, invoke });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [
      { name: 'Authorization', value: 'Bearer manual-token' },
    ])).rejects.toThrow(/authorization required/);

    expect(onAuthorizationRequired).not.toHaveBeenCalled();
  });

  it('does not auto-start desktop OAuth for a generic connection error', async () => {
    const invoke = vi.fn(async () => { throw new Error('connection failed'); });
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => true, invoke });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp')).rejects.toThrow(/connection failed/);

    expect(onAuthorizationRequired).not.toHaveBeenCalled();
  });

  it('does not establish a session or replay a business request after automatic OAuth starts', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Bearer resource_metadata="https://resource.example/.well-known/oauth-protected-resource"' },
    }));
    const onAuthorizationRequired = vi.fn(async () => undefined);
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    api.setAuthorizationRequiredHandler(onAuthorizationRequired);

    await expect(api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-1' }))
      .rejects.toThrow(/OAuth authorization required/);
    await expect(api.callTool('https://resource.example/mcp', [], 'write')).rejects.toThrow(/not connected/);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('listens for Tauri server requests and unregisters the async event listener', async () => {
    let receive!: (event: { payload: { sessionId: string; request: { requestId: string; kind: string; payload: Record<string, unknown> } } }) => void;
    const unlisten = vi.fn();
    const listen = vi.fn(async (_event: string, handler: typeof receive) => {
      receive = handler;
      return unlisten;
    });
    const observer = vi.fn();
    const api = new McpApiService({ isTauri: () => true, listen: listen as never, invoke: vi.fn() });
    const unregister = api.onServerRequest(observer);
    await vi.waitFor(() => expect(listen).toHaveBeenCalledWith('mcp-server-request', expect.any(Function)));
    receive({ payload: { sessionId: 'session-tauri', request: {
      requestId: 'req-1', kind: 'formElicitation', payload: { message: 'Name' },
    } } });
    expect(observer).toHaveBeenCalledWith({
      sessionId: 'session-tauri', requestId: 'req-1', kind: 'formElicitation', payload: { message: 'Name' },
    });
    unregister();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
  });

  it('listens for Tauri server request cancellations and unregisters independently', async () => {
    const handlers = new Map<string, (event: { payload: { sessionId: string; requestId: string } }) => void>();
    const unlisten = vi.fn();
    const listen = vi.fn(async (event: string, handler: (event: { payload: { sessionId: string; requestId: string } }) => void) => {
      handlers.set(event, handler);
      return unlisten;
    });
    const observer = vi.fn();
    const api = new McpApiService({ isTauri: () => true, listen: listen as never, invoke: vi.fn() });
    const unregister = api.onServerRequestCancelled(observer);

    await vi.waitFor(() => expect(listen).toHaveBeenCalledWith('mcp-server-request-cancelled', expect.any(Function)));
    handlers.get('mcp-server-request-cancelled')?.({ payload: { sessionId: 'session-tauri', requestId: 'req-cancelled' } });

    expect(observer).toHaveBeenCalledWith({ sessionId: 'session-tauri', requestId: 'req-cancelled' });
    expect(listen).toHaveBeenCalledTimes(1);
    unregister();
    await vi.waitFor(() => expect(unlisten).toHaveBeenCalledOnce());
  });

  it('routes a browser SSE server request to the observer and responds on the same session', async () => {
    const url = 'https://elicitation.example/mcp';
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const onServerRequest = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string; result?: unknown };
      if (request.method === 'server/discover') {
        return Response.json({ jsonrpc: '2.0', id: request.id, result: {
          supportedVersions: ['2026-07-28'], capabilities: { elicitation: { form: {}, url: {} } },
        } });
      }
      if (request.result === undefined) throw new Error('missing response payload');
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    await api.connect(url);
    stream.enqueue(new TextEncoder().encode(`event: message\ndata: ${JSON.stringify({
      jsonrpc: '2.0', id: 73, method: 'elicitation/create', params: {
        mode: 'url', message: 'Complete the authorization', url: 'javascript:alert(1)', elicitationId: 'e-1',
      },
    })}\n\n`));
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    expect(onServerRequest).toHaveBeenCalledWith(expect.objectContaining({
      sessionId: expect.any(String), requestId: 73, kind: 'urlElicitation',
      payload: expect.objectContaining({ url: 'javascript:alert(1)' }),
    }));
    const event = onServerRequest.mock.calls[0][0];
    await api.respondServerRequest(event.sessionId, event.requestId, { action: 'decline' });
    const responseBody = JSON.parse(String(postCalls(fetchMock).at(-1)?.[1].body));
    expect(responseBody).toMatchObject({ jsonrpc: '2.0', id: 73, result: { action: 'decline' } });
    await api.disconnect();
  });

  it('drops pending browser server requests when the session is replaced', async () => {
    const url = 'https://replace.example/mcp';
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const onServerRequest = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return new Response(new ReadableStream({ start(controller) { streams.push(controller); } }), {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: {} },
      });
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    await api.connect(url);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0].enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
      jsonrpc: '2.0', id: 12, method: 'elicitation/create', params: { mode: 'form', message: 'Confirm' },
    })}\n\n`));
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const staleRequest = onServerRequest.mock.calls[0][0];

    await api.connect(url);
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    await expect(api.respondServerRequest(staleRequest.sessionId, staleRequest.requestId, { action: 'decline' }))
      .rejects.toThrow('no longer pending');
    expect(postCalls(fetchMock).some(([, init]) => JSON.parse(String(init.body)).id === 12)).toBe(false);
    await api.disconnect();
  });

  it('clears the previous browser session state when switching OAuth configurations', async () => {
    const url = 'https://config-switch.example/mcp';
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const onServerRequest = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return new Response(new ReadableStream({ start(controller) { streams.push(controller); } }), {
          status: 200, headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: {} },
      });
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    const initial = await api.connect(url, [{ name: 'X-Tenant', value: 'old' }]);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0].enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
      jsonrpc: '2.0', id: 34, method: 'elicitation/create', params: { mode: 'form', message: 'Old request' },
    })}\n\n`));
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const staleRequest = onServerRequest.mock.calls[0][0];

    await api.connect(url, [{ name: 'X-Tenant', value: 'new' }], { oauth_config_id: 'new-config' });

    await expect(api.respondServerRequest(staleRequest.sessionId, staleRequest.requestId, { action: 'decline' }))
      .rejects.toThrow('no longer pending');
    await expect(api.respondServerRequest(initial.session_id!, 99, { action: 'decline' })).rejects.toThrow('no longer pending');
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    await api.disconnect();
  });

  it('clears the previous browser session state when replacing headers under the same OAuth configuration', async () => {
    const url = 'https://same-config-headers.example/mcp';
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const onServerRequest = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        return new Response(new ReadableStream({ start(controller) { streams.push(controller); } }), {
          status: 200, headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: {} },
      });
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    const options = { oauth_config_id: 'shared-config' };
    const initial = await api.connect(url, [{ name: 'X-Tenant', value: 'old' }], options);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0].enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
      jsonrpc: '2.0', id: 45, method: 'elicitation/create', params: { mode: 'form', message: 'Old request' },
    })}\n\n`));
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const staleRequest = onServerRequest.mock.calls[0][0];

    await api.connect(url, [{ name: 'X-Tenant', value: 'new' }], options);

    await expect(api.respondServerRequest(staleRequest.sessionId, staleRequest.requestId, { action: 'decline' }))
      .rejects.toThrow('no longer pending');
    await expect(api.respondServerRequest(initial.session_id!, 99, { action: 'decline' })).rejects.toThrow('no longer pending');
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    await api.disconnect();
  });

  it('removes a pending browser request when the server cancels it', async () => {
    const url = 'https://cancelled.example/mcp';
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    const onServerRequest = vi.fn();
    const onServerRequestCancelled = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(new ReadableStream({ start(controller) { stream = controller; } }), {
        status: 200, headers: { 'Content-Type': 'text/event-stream' },
      });
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: {} },
      });
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    const cancelledObserver = api.onServerRequestCancelled(onServerRequestCancelled);
    await api.connect(url);
    await vi.waitFor(() => expect(stream).toBeDefined());
    stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
      jsonrpc: '2.0', id: 44, method: 'elicitation/create', params: { mode: 'form', message: 'Cancel me' },
    })}\n\n`));
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const request = onServerRequest.mock.calls[0][0];
    stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
      jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 44, reason: 'No longer needed' },
    })}\n\n`));

    await vi.waitFor(() => expect(onServerRequestCancelled).toHaveBeenCalledWith({ sessionId: request.sessionId, requestId: 44 }));
    await expect(api.respondServerRequest(request.sessionId, 44, { action: 'accept', content: { name: 'Ada' } }))
      .rejects.toThrow('no longer pending');
    cancelledObserver();
    await api.disconnect();
  });

  it('routes server requests in a mixed JSON response array without losing the RPC response', async () => {
    const url = 'https://post-array.example/mcp';
    const onServerRequest = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } },
      });
      if (request.method === 'tools/list') return Response.json([
        { jsonrpc: '2.0', id: 81, method: 'elicitation/create', params: { mode: 'form', message: 'Confirm array request' } },
        { jsonrpc: '2.0', id: request.id, result: { tools: [] } },
      ]);
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    await api.connect(url);
    await expect(api.listTools(url)).resolves.toEqual([]);
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const serverRequest = onServerRequest.mock.calls[0][0];
    expect(serverRequest.requestId).toBe(81);
    await api.respondServerRequest(serverRequest.sessionId, 81, { action: 'decline' });
    expect(JSON.parse(String(postCalls(fetchMock).at(-1)?.[1].body))).toMatchObject({ jsonrpc: '2.0', id: 81 });
    await api.disconnect();
  });

  it('routes server requests in a mixed SSE response without losing the RPC response', async () => {
    const url = 'https://post-sse.example/mcp';
    const onServerRequest = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } },
      });
      if (request.method === 'tools/list') return new Response([
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 82, method: 'elicitation/create', params: { mode: 'form', message: 'Confirm streamed request' } })}\n\n`,
        `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [] } })}\n\n`,
      ].join(''), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest });
    await api.connect(url);
    await expect(api.listTools(url)).resolves.toEqual([]);
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const serverRequest = onServerRequest.mock.calls[0][0];
    expect(serverRequest).toMatchObject({ requestId: 82, kind: 'formElicitation' });
    await api.respondServerRequest(serverRequest.sessionId, 82, { action: 'decline' });
    expect(JSON.parse(String(postCalls(fetchMock).at(-1)?.[1].body))).toMatchObject({
      jsonrpc: '2.0', id: 82, result: { action: 'decline' },
    });
    await api.disconnect();
  });

  it('does not let a stale concurrent browser connect replace the newest session', async () => {
    const url = 'https://concurrent-connect.example/mcp';
    const discoveries: Array<() => void> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') {
        await new Promise<void>((resolve) => discoveries.push(resolve));
        return Response.json({
          jsonrpc: '2.0', id: request.id,
          result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } },
        });
      }
      return Response.json({ jsonrpc: '2.0', id: request.id, result: { tools: [] } });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const first = api.connect(url, [{ name: 'X-Connect', value: 'first' }]);
    await vi.waitFor(() => expect(discoveries).toHaveLength(1));
    const second = api.connect(url, [{ name: 'X-Connect', value: 'second' }]);
    await vi.waitFor(() => expect(discoveries).toHaveLength(2));
    discoveries[1]();
    await expect(second).resolves.toMatchObject({ connected: true, headers: [{ value: 'second' }] });
    discoveries[0]();
    await expect(first).rejects.toThrow('closed');
    await api.disconnect();
  });

  it('clears pending browser requests when the event stream reports an expired session', async () => {
    const url = 'https://expired.example/mcp';
    const streams: ReadableStreamDefaultController<Uint8Array>[] = [];
    const onServerRequest = vi.fn();
    const onSessionExpired = vi.fn();
    let getCount = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        getCount += 1;
        if (getCount > 1) return new Response(null, { status: 404 });
        return new Response(new ReadableStream({ start(controller) { streams.push(controller); } }), {
          status: 200, headers: { 'Content-Type': 'text/event-stream' },
        });
      }
      const request = JSON.parse(String(init?.body)) as { id: number; method?: string };
      if (request.method === 'server/discover') return Response.json({
        jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: {} },
      });
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerRequest, onSessionExpired });
    await api.connect(url);
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0].enqueue(new TextEncoder().encode(`data: ${JSON.stringify({
      jsonrpc: '2.0', id: 35, method: 'elicitation/create', params: { mode: 'form', message: 'Expire me' },
    })}\n\n`));
    await vi.waitFor(() => expect(onServerRequest).toHaveBeenCalledOnce());
    const staleRequest = onServerRequest.mock.calls[0][0];
    streams[0].close();
    await vi.waitFor(() => expect(onSessionExpired).toHaveBeenCalledOnce(), { timeout: 3000 });

    await expect(api.respondServerRequest(staleRequest.sessionId, staleRequest.requestId, { action: 'decline' }))
      .rejects.toThrow('no longer pending');
    await api.disconnect();
  });

  it('does not advertise roots or sampling capabilities to the server', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { id?: number; method?: string; params?: { capabilities?: Record<string, unknown> } };
      if (request.method === 'server/discover') {
        return Response.json({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } });
      }
      if (request.method === 'initialize') {
        expect(request.params?.capabilities).toEqual({});
        expect(request.params?.capabilities).not.toHaveProperty('roots');
        expect(request.params?.capabilities).not.toHaveProperty('sampling');
        return Response.json({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'test', version: '1' },
        } });
      }
      return new Response(null, { status: 202 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.connect('https://capabilities.example/mcp');
    await api.disconnect();
  });

  it('does not send ordinary desktop OAuth client secrets over IPC', async () => {
    const invoke = vi.fn(async <T>(command: string, _args?: Record<string, unknown>): Promise<T> => {
      if (command === 'authorize_mcp') {
        return {
          transaction_id: 'oauth-tx',
          redirect_uri: 'http://127.0.0.1:6274/oauth/callback',
          authorization_started: true,
        } as T;
      }
      throw new Error(`Unexpected command: ${command}`);
    }) as unknown as ReturnType<typeof vi.fn>;
    const api = new McpApiService({ isTauri: () => true, invoke });

    await api.authorizeDesktop({
      config_id: 'oauth-config',
      resource: 'https://mcp.example/mcp',
      preregistered_client_id: 'client',
      client_secret_ref: 'keychain://mcp-inspector/oauth-config/client-secret',
    });

    expect(JSON.stringify(invoke.mock.calls)).not.toContain('sentinel-client-secret');
    expect(invoke).toHaveBeenCalledWith('authorize_mcp', {
      payload: expect.not.objectContaining({ client_secret: expect.anything() }),
    });
  });

  it('rejects an ordinary desktop OAuth client secret before invoking IPC', async () => {
    const invoke = vi.fn();
    const api = new McpApiService({ isTauri: () => true, invoke });

    await expect(api.authorizeDesktop({
      config_id: 'oauth-config',
      resource: 'https://mcp.example/mcp',
      preregistered_client_id: 'client',
      client_secret: 'sentinel-client-secret',
    } as never)).rejects.toThrow('secure credential reference');

    expect(invoke).not.toHaveBeenCalled();
  });

  it('clears desktop authorization through a sanitized IPC result', async () => {
    const invoke = vi.fn(async <T>(command: string, _args?: Record<string, unknown>): Promise<T> => {
      if (command === 'clear_authorization') {
        return {
          config_id: 'oauth-config',
          local_cleared: true,
          remote_revoked: false,
          remote_revoke_status: 'unsupported',
        } as T;
      }
      throw new Error(`Unexpected command: ${command}`);
    }) as unknown as ReturnType<typeof vi.fn>;
    const api = new McpApiService({ isTauri: () => true, invoke });

    await expect(api.clearAuthorization('oauth-config')).resolves.toMatchObject({
      config_id: 'oauth-config',
      local_cleared: true,
      remote_revoked: false,
    });
    expect(invoke).toHaveBeenCalledWith('clear_authorization', { configId: 'oauth-config' });
    expect(JSON.stringify(invoke.mock.calls)).not.toMatch(/access_token|refresh_token|client_secret|jwt/i);
  });

  it('stores a desktop credential through a sanitized IPC result', async () => {
    const invoke = vi.fn(async <T>(command: string, args?: Record<string, unknown>): Promise<T> => {
      if (command === 'store_credential') {
        expect(args).toEqual({ payload: { config_id: 'oauth-config', slot: 'oauth-client-secret', value: 'sentinel-client-secret' } });
        return {
          reference: 'keychain://mcp-inspector/oauth-config/oauth-client-secret',
          persisted: false,
          diagnostic: 'system credential store unavailable; using memory fallback',
        } as T;
      }
      throw new Error(`Unexpected command: ${command}`);
    }) as unknown as ReturnType<typeof vi.fn>;
    const api = new McpApiService({ isTauri: () => true, invoke });

    const stored = await api.storeDesktopCredential({
      config_id: 'oauth-config',
      slot: 'oauth-client-secret',
      value: 'sentinel-client-secret',
    });
    expect(stored).toMatchObject({
      reference: 'keychain://mcp-inspector/oauth-config/oauth-client-secret',
      persisted: false,
    });
    expect(JSON.stringify(stored)).not.toContain('sentinel-client-secret');
  });

  it('rejects desktop credential storage in browser mode', async () => {
    const api = new McpApiService({ isTauri: () => false });
    await expect(api.storeDesktopCredential({
      config_id: 'oauth-config',
      slot: 'oauth-client-secret',
      value: 'secret',
    })).rejects.toThrow('Desktop credential storage requires the desktop app.');
  });

  it('rejects obsolete credential slots before IPC', async () => {
    const invoke = vi.fn();
    const api = new McpApiService({ isTauri: () => true, invoke });
    for (const slot of ['idp-client-secret', 'resource-client-secret', 'idp-jwt-signer', 'resource-jwt-signer']) {
      await expect(api.storeDesktopCredential({ config_id: 'old', slot: slot as never, value: 'private' })).rejects.toThrow();
    }
    expect(invoke).not.toHaveBeenCalled();
  });

  it('preserves resource pagination and reads a text resource through the negotiated session', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (url !== 'https://resource.example/mcp') return new Response('{}', { status: 404 });
      const body = JSON.parse(String(init?.body)) as { id: number; method: string; params?: Record<string, unknown> };
      if (body.method === 'server/discover') return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: ['2026-07-28'], capabilities: { resources: { subscribe: true } } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (body.method === 'resources/list') {
        const hasCursor = body.params && body.params.cursor === 'page-2';
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { resources: hasCursor ? [{ uri: 'file:///second', name: 'Second' }] : [{ uri: 'file:///doc', name: 'Doc' }], ...(hasCursor ? {} : { nextCursor: 'page-2' }) } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (body.method === 'resources/read') return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { contents: [{ uri: 'file:///doc', mimeType: 'text/plain', text: 'hello' }] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      throw new Error(`Unexpected method: ${body.method}`);
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    await api.connect('https://resource.example/mcp');
    const page = await api.listResourcesPage('https://resource.example/mcp');
    const nextPage = await api.listResourcesPage('https://resource.example/mcp', [], page.nextCursor);
    const read = await api.readResource('https://resource.example/mcp', [], 'file:///doc');

    expect(page.nextCursor).toBe('page-2');
    expect(page.resources).toHaveLength(1);
    expect(JSON.parse(String(calls.find(([, init]) => (init?.body as string | undefined)?.includes('resources/list') && (init?.body as string).includes('page-2'))?.[1]?.body)).params).toMatchObject({ cursor: 'page-2' });
    expect(nextPage.nextCursor).toBeNull();
    expect(read.contents[0]).toMatchObject({ uri: 'file:///doc', mime_type: 'text/plain', text: 'hello' });
  });

  it('loads prompt pages, submits arguments, and preserves ordered role messages', async () => {
    const requests: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { id: number; method: string; params?: Record<string, unknown> };
      requests.push(request);
      const result = request.method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { prompts: {}, completions: {} } }
        : request.method === 'prompts/list'
          ? request.params?.cursor === 'prompt-page-2'
            ? { prompts: [{ name: 'farewell' }] }
            : { prompts: [{ name: 'greet', arguments: [{ name: 'name', required: true }] }], nextCursor: 'prompt-page-2' }
          : request.method === 'prompts/get'
            ? { description: 'A greeting', messages: [
              { role: 'user', content: { type: 'text', text: 'Hi Ada' } },
              { role: 'assistant', content: { type: 'text', text: 'Hello Ada' } },
            ] }
            : request.method === 'completion/complete'
              ? { completion: { values: ['Ada', 'Grace'], total: 2, hasMore: false } }
              : {};
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const url = 'https://prompt.example/mcp';
    await api.connect(url);

    const page = await api.listPromptsPage(url);
    const nextPage = await api.listPromptsPage(url, [], page.nextCursor);
    const prompt = await api.getPrompt(url, [], 'greet', { name: 'Ada' });
    const completion = await api.completePromptArgument(url, [], 'greet', 'name', 'A', { arguments: { language: 'en' } });

    expect(page).toMatchObject({ prompts: [{ arguments: [{ name: 'name', required: true }] }], nextCursor: 'prompt-page-2' });
    expect(nextPage).toEqual({ prompts: [{ name: 'farewell' }], nextCursor: null });
    expect(requests.find(({ method }) => method === 'prompts/list')?.params).not.toHaveProperty('cursor');
    expect(requests.find(({ method }) => method === 'prompts/get')?.params).toMatchObject({ name: 'greet', arguments: { name: 'Ada' } });
    expect(prompt.messages.map(({ role, content }) => [role, content.type, (content as { text?: string }).text])).toEqual([
      ['user', 'text', 'Hi Ada'], ['assistant', 'text', 'Hello Ada'],
    ]);
    expect(completion.values).toEqual(['Ada', 'Grace']);
    expect(requests.find(({ method }) => method === 'completion/complete')?.params).toMatchObject({
      ref: { type: 'ref/prompt', name: 'greet' }, argument: { name: 'name', value: 'A' }, context: { arguments: { language: 'en' } },
    });
    await api.disconnect();
  });

  it('does not request prompt completion when the server lacks completion capability', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as { id: number; method: string };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: request.method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { prompts: {} } } : {} }), { status: 200 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const url = 'https://prompt.example/mcp';
    await api.connect(url);

    await expect(api.completePromptArgument(url, [], 'greet', 'name', 'A')).rejects.toThrow(/does not support prompt completions/);
    expect(postCalls(fetchMock).map(([, init]) => JSON.parse(String(init.body)).method)).not.toContain('completion/complete');
    await api.disconnect();
  });

  it('acknowledges a live resource stream and cancels its actual request ID', async () => {
    const url = 'https://resource.example/mcp';
    const uri = 'file:///doc';
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    let listenId!: number;
    const cancelled = vi.fn();
    const onServerMessage = vi.fn();
    const emit = (method: string, params: Record<string, unknown>, id = listenId) => {
      const data = { jsonrpc: '2.0', method, params: {
        ...params, _meta: { 'io.modelcontextprotocol/subscriptionId': id },
      } };
      stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
    };
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response(null, { status: 405 });
      const body = JSON.parse(String(init?.body));
      if (body.method === 'server/discover') return Response.json({ jsonrpc: '2.0', id: body.id,
        result: { supportedVersions: ['2026-07-28'], capabilities: { resources: { subscribe: true } } },
      });
      if (body.method === 'subscriptions/listen') {
        listenId = body.id;
        expect(body.params.notifications).toEqual({ resourceSubscriptions: [uri] });
        return new Response(new ReadableStream({
          start(controller) { stream = controller; },
          cancel: cancelled,
        }), { headers: { 'Content-Type': 'text/event-stream' } });
      }
      if (body.method === 'notifications/cancelled') {
        expect(body.params).toMatchObject({ requestId: listenId });
        return new Response(null, { status: 202 });
      }
      throw new Error('Unexpected fixture request');
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerMessage });
    await api.connect(url);
    const ready = vi.fn();
    const subscribed = api.subscribeResource(url, [], uri).then(ready);
    await vi.waitFor(() => expect(stream).toBeDefined());
    expect(ready).not.toHaveBeenCalled();
    emit('notifications/subscriptions/acknowledged', { notifications: { resourceSubscriptions: [uri] } });
    await subscribed;
    emit('notifications/resources/updated', { uri }, listenId + 1);
    emit('notifications/resources/updated', { uri: 'file:///other' });
    emit('notifications/resources/updated', { uri });
    await vi.waitFor(() => expect(onServerMessage).toHaveBeenCalledTimes(1));
    expect(onServerMessage).toHaveBeenCalledWith(expect.objectContaining({
      method: 'notifications/resources/updated', params: expect.objectContaining({ uri }),
    }));
    await api.unsubscribeResource(url, [], uri);
    expect(cancelled).toHaveBeenCalledOnce();
    await api.disconnect();
  });

  it('does not send resource operations when the server lacks the resource capability', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { id: number; method: string };
      if (body.method === 'server/discover') return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: ['2026-07-28'], capabilities: {} } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response('{}', { status: 500 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.connect('https://resource.example/mcp');

    await expect(api.listResourcesPage('https://resource.example/mcp')).resolves.toEqual({ resources: [], nextCursor: null });
    await expect(api.readResource('https://resource.example/mcp', [], 'file:///doc')).rejects.toThrow(/does not support resources/);
    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit)?.method === 'POST')).toHaveLength(1);
  });

  it('preserves JSON-RPC tool error details', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      calls++;
      if (calls === 1) return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32001, message: 'tool denied', data: { reason: 'policy' } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.connect('https://error.example/mcp');
    await expect(api.callTool('https://error.example/mcp', [], 'write')).rejects.toMatchObject({ name: 'ToolRpcError', code: -32001, message: 'tool denied', data: { reason: 'policy' } });
  });

  it('surfaces only the required scope from an insufficient-scope challenge', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      if (calls === 1) {
        return new Response(JSON.stringify({
          jsonrpc: '2.0', id: 1, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('{}', {
        status: 403,
        headers: {
          'Content-Type': 'application/json',
          'WWW-Authenticate': 'Bearer error="insufficient_scope", scope="mcp:extra"',
        },
      });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.connect('https://resource.example/mcp');
    await expect(api.callTool('https://resource.example/mcp', [], 'write')).rejects.toMatchObject({
      requiredScope: 'mcp:extra',
    });
    await expect(api.callTool('https://resource.example/mcp', [], 'write')).rejects.toThrow('authorization scope');
  });

  it('begins browser OAuth with PKCE, resource binding, and a short-lived transaction', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (url === 'https://resource.example/.well-known/oauth-protected-resource/mcp') {
        return new Response(JSON.stringify({
          resource: 'https://resource.example/mcp',
          authorization_servers: ['https://as.example'],
          scopes_supported: ['resource:read'],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url === 'https://as.example/.well-known/oauth-authorization-server') {
        return new Response(JSON.stringify({
          issuer: 'https://as.example',
          authorization_endpoint: 'https://as.example/authorize',
          token_endpoint: 'https://as.example/token',
          client_id_metadata_document_supported: false,
          scopes_supported: ['as:must-not-win'],
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected OAuth request: ${url}`);
    });
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    const digest = vi.fn(async () => new Uint8Array(32).fill(7).buffer);
    vi.stubGlobal('crypto', {
      getRandomValues: (value: Uint8Array) => { value.fill(3); return value; },
      subtle: { digest },
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    const started = await api.beginBrowserOAuth({
      config_id: 'browser-config',
      resource: 'https://resource.example/mcp',
      redirect_uri: 'https://inspector.example/oauth/callback',
      preregistered_client_id: 'public-client',
      scopes: ['caller:default'],
      storage,
      now: () => 1000,
    });

    const authorization = new URL(started.authorization_url);
    expect(authorization.origin + authorization.pathname).toBe('https://as.example/authorize');
    expect(authorization.searchParams.get('response_type')).toBe('code');
    expect(authorization.searchParams.get('client_id')).toBe('public-client');
    expect(authorization.searchParams.get('redirect_uri')).toBe('https://inspector.example/oauth/callback');
    expect(authorization.searchParams.get('state')).toBeTruthy();
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authorization.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorization.searchParams.get('resource')).toBe('https://resource.example/mcp');
    expect(authorization.searchParams.get('scope')).toBe('resource:read');
    expect(started.transaction_id).toBeTruthy();
    expect([...values.values()].some((value) => value.includes('access_token'))).toBe(false);
    expect(JSON.stringify([...values.values()])).toContain('code_verifier');
    expect(calls.map(([url]) => url)).toEqual([
      'https://resource.example/.well-known/oauth-protected-resource/mcp',
      'https://as.example/.well-known/oauth-authorization-server',
    ]);
    expect(calls.every(([, init]) => {
      const headers = init?.headers as Record<string, string> | undefined;
      return !headers || !Object.keys(headers).some((name) => ['authorization', 'x-custom-auth', 'mcp-session-id'].includes(name.toLowerCase()));
    })).toBe(true);
    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('creates a browser scope upgrade with a new state and does not reconnect after exchange', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (url === 'https://resource.example/.well-known/oauth-protected-resource/mcp') {
        return new Response(JSON.stringify({
          resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'],
          scopes_supported: ['mcp:tools'],
        }), { status: 200 });
      }
      if (url === 'https://as.example/.well-known/oauth-authorization-server') {
        return new Response(JSON.stringify({
          issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize',
          token_endpoint: 'https://as.example/token', response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: false,
        }), { status: 200 });
      }
      if (url === 'https://as.example/token') {
        return new Response(JSON.stringify({ access_token: 'upgrade-access', token_type: 'Bearer', expires_in: 3600 }), { status: 200 });
      }
      if (url === 'https://resource.example/mcp') {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        const result = body.method === 'server/discover'
          ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } }
          : { tools: [] };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected browser scope upgrade request: ${url}`);
    });
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    let randomSeed = 2;
    vi.stubGlobal('crypto', {
      getRandomValues: (value: Uint8Array) => { value.fill(randomSeed++); return value; },
      subtle: { digest: async () => new Uint8Array(32).fill(7).buffer },
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const initial = await api.beginBrowserOAuth({
      config_id: 'browser-config', resource: 'https://resource.example/mcp',
      redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage,
    });
    const upgrade = await api.beginBrowserOAuthScopeUpgrade(
      'Bearer error="insufficient_scope", scope="mcp:tools mcp:extra"',
    );
    const upgradeUrl = new URL(upgrade.authorization_url);
    expect(upgradeUrl.searchParams.get('scope')).toBe('mcp:tools mcp:extra');
    expect(upgradeUrl.searchParams.get('client_id')).toBe('public-client');
    expect(upgradeUrl.searchParams.get('state')).not.toBe(initial.state);
    expect(upgradeUrl.searchParams.get('code_challenge_method')).toBe('S256');

    await api.completeBrowserOAuthScopeUpgrade(
      `https://inspector.example/oauth/callback?code=upgrade-code&state=${upgrade.state}`,
    ).catch(() => {});
    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'browser-config' });
    await api.listTools('https://resource.example/mcp');
    const upgradedRequest = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((upgradedRequest?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer upgrade-access');
    await api.clearAuthorization('browser-config');
    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'browser-config' });
    const requestAfterClear = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((requestAfterClear?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(calls.filter(([url]) => url === 'https://as.example/token')).toHaveLength(1);
    await expect(api.completeBrowserOAuthScopeUpgrade(
      `https://inspector.example/oauth/callback?code=upgrade-code&state=${upgrade.state}`,
    )).rejects.toThrow(/unavailable|already used/);
    vi.unstubAllGlobals();
  });

  it('exchanges browser callback code once with the bound resource and no client secret or MCP headers', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (url === 'https://resource.example/.well-known/oauth-protected-resource/mcp') {
        return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      }
      if (url === 'https://as.example/.well-known/oauth-authorization-server') {
        return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', client_id_metadata_document_supported: false, response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
      }
      if (url === 'https://as.example/token') {
        return new Response(JSON.stringify({ access_token: 'private-access-token', token_type: 'Bearer', expires_in: 3600 }), { status: 200 });
      }
      if (url === 'https://resource.example/mcp') {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        if (body.method === 'tools/list') {
          return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected OAuth request: ${url}`);
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', {
      getRandomValues: (value: Uint8Array) => { value.fill(3); return value; },
      subtle: { digest: async () => new Uint8Array(32).fill(7).buffer },
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const started = await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage, now: () => Date.now() });

    await expect(api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=auth-code&state=${encodeURIComponent(started.state)}`, 'another-config')).rejects.toThrow();
    expect(calls.some(([url]) => url === 'https://as.example/token')).toBe(false);
    const connected = await api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=auth-code&state=${encodeURIComponent(started.state)}`, 'browser-config');
    expect(connected.connected).toBe(true);
    const tokenCall = calls.find(([url]) => url === 'https://as.example/token');
    expect(tokenCall).toBeTruthy();
    const tokenBody = new URLSearchParams(String(tokenCall?.[1]?.body));
    expect(tokenBody.get('code')).toBe('auth-code');
    expect(tokenBody.get('code_verifier')).toBeTruthy();
    expect(tokenBody.get('resource')).toBe('https://resource.example/mcp');
    expect(tokenBody.has('client_secret')).toBe(false);
    const resourceCall = calls.find(([url]) => url === 'https://resource.example/mcp');
    expect((resourceCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer private-access-token');
    await api.listTools('https://resource.example/mcp');
    const laterResourceCall = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((laterResourceCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer private-access-token');
    await api.callTool('https://resource.example/mcp', [], 'safe-tool');
    const toolCall = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((toolCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer private-access-token');
    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'another-config' });
    const otherConfigCall = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((otherConfigCall?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();
    await api.listTools('https://resource.example/mcp');
    const otherConfigListCall = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((otherConfigListCall?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();
    await api.disconnect();
    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'browser-config' });
    const reconnectedCall = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((reconnectedCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer private-access-token');
    await expect(api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=auth-code&state=${encodeURIComponent(started.state)}`)).rejects.toThrow();
    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('clears only the selected browser config and preserves another config session', async () => {
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      if (url.includes('oauth-authorization-server')) return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: false }), { status: 200 });
      if (url === 'https://as.example/token') return new Response(JSON.stringify({ access_token: 'config-a-token' }), { status: 200 });
      if (url === 'https://resource.example/mcp') {
        const body = JSON.parse(String(init?.body)) as { id: number; method: string };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: body.method === 'tools/list' ? { tools: [] } : { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      throw new Error(`Unexpected request: ${url}`);
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(4); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(8).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const started = await api.beginBrowserOAuth({ config_id: 'config-a', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage });
    await api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=code-a&state=${started.state}`, 'config-a');
    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-b' });

    await api.clearAuthorization('config-a');

    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'config-b' });
    const configBReconnect = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((configBReconnect?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();
    await api.listTools('https://resource.example/mcp');
    const remainingConfigRequest = calls.filter(([url]) => url === 'https://resource.example/mcp').at(-1);
    expect((remainingConfigRequest?.[1]?.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(await api.clearAuthorization('config-a')).toMatchObject({ local_cleared: true, remote_revoke_status: 'unsupported' });
    vi.unstubAllGlobals();
  });

  it('cancels only the browser OAuth transaction for the deleted configuration', async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value); },
      removeItem: (key: string) => { values.delete(key); },
    };
    vi.stubGlobal('crypto', {
      getRandomValues: (value: Uint8Array) => { value.fill(5); return value; },
      subtle: { digest: async () => new Uint8Array(32).fill(6).buffer },
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.beginBrowserOAuth({ config_id: 'config-b', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'client', storage });
    api.clearBrowserOAuth('config-a');

    expect(values.has('mcp-browser-oauth-transaction')).toBe(true);

    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('does not exchange a callback with duplicated state, code, or conflicting error parameters', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      if (url.includes('oauth-authorization-server')) return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
      return new Response(JSON.stringify({ access_token: 'should-not-exchange' }), { status: 200 });
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(3); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(7).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const started = await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage });

    await expect(api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=a&code=b&state=${started.state}`)).rejects.toThrow();
    await expect(api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=a&error=access_denied&state=${started.state}`)).rejects.toThrow();
    expect(calls).not.toContain('https://as.example/token');
    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('rejects an incorrect state without exchanging the authorization code', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      if (url.includes('oauth-authorization-server')) return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
      return new Response(JSON.stringify({ access_token: 'should-not-exchange' }), { status: 200 });
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(3); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(7).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage });

    await expect(api.completeBrowserOAuth('https://inspector.example/oauth/callback?code=wrong-state-code&state=not-the-transaction-state')).rejects.toThrow();
    expect(calls).not.toContain('https://as.example/token');
    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('consumes expired and state-mismatched browser callbacks without exchanging tokens', async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      if (url.includes('oauth-authorization-server')) return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
      return new Response(JSON.stringify({ access_token: 'should-not-exchange' }), { status: 200 });
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(3); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(7).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const started = await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage });
    const stored = JSON.parse(values.get('mcp-browser-oauth-transaction') ?? '{}') as { expires_at: number };
    stored.expires_at = Date.now() - 1;
    values.set('mcp-browser-oauth-transaction', JSON.stringify(stored));

    await expect(api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=expired&state=${started.state}`)).rejects.toThrow();
    expect(calls).not.toContain('https://as.example/token');
    api.cancelBrowserOAuth();
    vi.unstubAllGlobals();
  });

  it('clears an explicitly supplied transaction storage when browser OAuth is cancelled', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(3); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(7).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage });

    api.cancelBrowserOAuth();

    expect(values.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('does not establish an MCP session when cancellation races a token exchange', async () => {
    let releaseToken!: () => void;
    const tokenReady = new Promise<void>((resolve) => { releaseToken = resolve; });
    const calls: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      if (url.includes('oauth-authorization-server')) return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
      if (url === 'https://as.example/token') {
        await tokenReady;
        return new Response(JSON.stringify({ access_token: 'late-token', token_type: 'Bearer' }), { status: 200 });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } }), { status: 200 });
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(3); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(7).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const started = await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage, now: () => Date.now() });
    const completion = api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=late-code&state=${encodeURIComponent(started.state)}`);
    await vi.waitFor(() => expect(calls).toContain('https://as.example/token'));

    await api.cancelBrowserOAuth();
    releaseToken();

    await expect(completion).rejects.toThrow();
    expect(calls).not.toContain('https://resource.example/mcp');
    vi.unstubAllGlobals();
  });

  it('rejects a forged browser OAuth issuer before returning an authorization URL', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('oauth-protected-resource')) {
        return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ issuer: 'https://attacker.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    await expect(api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage })).rejects.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not exchange browser authorization codes after a denied or malformed callback', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('oauth-protected-resource')) return new Response(JSON.stringify({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] }), { status: 200 });
      if (url.includes('oauth-authorization-server')) return new Response(JSON.stringify({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'] }), { status: 200 });
      return new Response('{}', { status: 200 });
    });
    const values = new Map<string, string>();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); }, removeItem: (key: string) => { values.delete(key); } };
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(3); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(7).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const started = await api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client', storage, now: () => Date.now() });

    await expect(api.completeBrowserOAuth(`https://inspector.example/oauth/callback?error=access_denied&state=${encodeURIComponent(started.state)}`)).rejects.toThrow();
    expect(fetchMock.mock.calls.some(([url]) => String(url) === 'https://as.example/token')).toBe(false);
    api.cancelBrowserOAuth();
    expect(values.size).toBe(0);
    vi.unstubAllGlobals();
  });

  it('does not use MCP manual headers for OAuth metadata or token requests', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 404 }));
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    await expect(api.beginBrowserOAuth({ config_id: 'browser-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'public-client' })).rejects.toThrow();
    expect(fetchMock.mock.calls.every(([, init]) => !(init?.headers as Record<string, string> | undefined)?.Authorization)).toBe(true);
  });

  it('does not keep mutable browser connection state between calls and sends explicit per-request context', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response('', { status: 405 });
      const body = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      const result = body.method === 'server/discover'
        ? { resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, ttlMs: 0, cacheScope: 'private' }
        : { tools: [] };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });
    const firstHeaders = [{ name: 'Authorization', value: 'Bearer A' }];
    const secondHeaders = [{ name: 'X-Test', value: 'B' }];

    await api.connect('https://a.example/mcp', firstHeaders);
    await api.connect('https://b.example/mcp', secondHeaders);
    await api.listTools('https://a.example/mcp', firstHeaders);
    await api.listTools('https://b.example/mcp', secondHeaders);

    const posts = postCalls(fetchMock);
    expect(posts).toHaveLength(4);
    const firstCall = posts[2];
    const secondCall = posts[3];
    const streams = fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'GET') as [string, RequestInit][];
    expect(streams.map(([, init]) => [init.headers as Record<string, string>, init.signal instanceof AbortSignal])).toEqual([
      [{ Authorization: 'Bearer A', Accept: 'text/event-stream' }, true],
      [{ 'X-Test': 'B', Accept: 'text/event-stream' }, true],
    ]);
    expect((secondCall[1].headers as Record<string, string>).Accept).toBe('application/json, text/event-stream');

    expect(firstCall[0]).toBe('https://a.example/mcp');
    expect(secondCall[0]).toBe('https://b.example/mcp');
    expect((firstCall[1].headers as Record<string, string>).Authorization).toBe('Bearer A');
    expect((secondCall[1].headers as Record<string, string>)['X-Test']).toBe('B');
    expect((secondCall[1].headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('completes browser discovery before reporting connected and attaches negotiated metadata to requests', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      if (request.method === 'server/discover') {
        return new Response(JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: {
            resultType: 'complete',
            supportedVersions: ['2025-11-25', '2026-07-28'],
            capabilities: { tools: {} },
            ttlMs: 0,
            cacheScope: 'private',
            _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'browser-fixture', version: '1' } },
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [] } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    const connected = await api.connect('https://browser.example/mcp');
    expect(connected.connected).toBe(true);
    expect(connected.protocol_version).toBe('2026-07-28');
    expect(connected.server_info).toEqual({ name: 'browser-fixture', version: '1' });
    await api.listTools(connected.url, connected.headers);

    const [discoverCall, toolsCall] = postCalls(fetchMock);
    expect(JSON.parse(String(discoverCall[1].body)).method).toBe('server/discover');
    expect(JSON.parse(String(toolsCall[1].body)).method).toBe('tools/list');
    expect(JSON.parse(String(toolsCall[1].body)).params._meta).toMatchObject({
      'io.modelcontextprotocol/protocolVersion': '2026-07-28',
      'io.modelcontextprotocol/clientInfo': { name: 'mcp-inspector' },
      'io.modelcontextprotocol/clientCapabilities': {},
    });
  });

  it('falls back to the legacy initialize lifecycle only when discovery is unsupported', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      if (request.method === 'server/discover') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'method not found' } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      if (request.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'legacy-fixture', version: '1' },
        } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      return new Response('', { status: 202 });
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    const result = await api.connect('https://legacy.example/mcp');

    expect(result.connected).toBe(true);
    expect(result.protocol_version).toBe('2025-11-25');
    expect(postCalls(fetchMock).map(([, init]) => JSON.parse(String(init.body)).method)).toEqual([
      'server/discover', 'initialize', 'notifications/initialized',
    ]);
  });

  it('never reports connected when browser discovery is rejected or unavailable', async () => {
    const rejectedFetch = vi.fn(async () => new Response(JSON.stringify({
      jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'server refused discovery' },
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const rejectedApi = new McpApiService({ isTauri: () => false, fetch: rejectedFetch });
    await expect(rejectedApi.connect('https://browser.example/mcp')).rejects.toThrow();

    const corsApi = new McpApiService({
      isTauri: () => false,
      fetch: vi.fn(async () => { throw new TypeError('Failed to fetch'); }),
    });
    await expect(corsApi.connect('https://cors.example/mcp')).rejects.toThrow(/CORS/);
  });

  it('starts, polls, and cancels a desktop OAuth transaction using only its identifier', async () => {
    const invokeMock = vi.fn(async (command: string) => {
      if (command === 'authorize_mcp') {
        return { transaction_id: 'oauth-1', redirect_uri: 'http://127.0.0.1:6274/oauth/callback', authorization_started: true };
      }
      if (command === 'oauth_mcp_status') {
        return { transaction_id: 'oauth-1', state: 'waiting-for-callback', error: null };
      }
      return undefined;
    });
    const api = new McpApiService({ isTauri: () => true, invoke: invokeMock as never });
    const options: import('../mcpApi').DesktopOAuthStartOptions = {
      config_id: 'config-a', resource: 'https://resource.example/mcp',
      preregistered_client_id: 'public-client', scopes: ['read'],
    };

    const started = await api.authorizeDesktop(options);
    const status = await api.desktopOAuthStatus(started.transaction_id);
    await api.cancelDesktopOAuth(started.transaction_id);

    expect(status.state).toBe('waiting-for-callback');
    expect(invokeMock).toHaveBeenNthCalledWith(1, 'authorize_mcp', { payload: options });
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'oauth_mcp_status', { transactionId: 'oauth-1' });
    expect(invokeMock).toHaveBeenNthCalledWith(3, 'cancel_oauth_mcp', { transactionId: 'oauth-1' });
  });

  it('starts and completes desktop OAuth scope upgrade without replaying a tool call', async () => {
    const invokeMock = vi.fn(async (command: string) => {
      if (command === 'begin_oauth_scope_upgrade') {
        return { transaction_id: 'oauth-upgrade-1', redirect_uri: 'http://127.0.0.1:6274/oauth/callback', authorization_started: true, authorization_url: 'https://as.example/authorize?state=upgrade' };
      }
      return undefined;
    });
    const api = new McpApiService({ isTauri: () => true, invoke: invokeMock as never });
    const options: import('../mcpApi').OAuthScopeUpgradeOptions = {
      config_id: 'config-oauth', resource: 'https://resource.example/mcp',
      required_scope: 'mcp:tools mcp:extra',
    };
    const started = await api.beginOAuthScopeUpgrade(options);
    await api.desktopOAuthStatus(started.transaction_id);

    expect(started.authorization_started).toBe(true);
    expect(invokeMock).toHaveBeenNthCalledWith(1, 'begin_oauth_scope_upgrade', { payload: options });
    expect(invokeMock).toHaveBeenNthCalledWith(2, 'oauth_mcp_status', { transactionId: 'oauth-upgrade-1' });
    expect(JSON.stringify(invokeMock.mock.calls)).not.toContain('access-');
  });

  it('connects a desktop OAuth configuration without sending tokens through the frontend', async () => {
    const invokeMock = vi.fn(async () => ({
      connected: true, url: 'https://resource.example/mcp', headers: [], protocol_version: '2026-07-28',
      capabilities: { tools: {} }, server_info: { name: 'oauth-fixture' }, client_info: { name: 'mcp-inspector' },
    }));
    const api = new McpApiService({ isTauri: () => true, invoke: invokeMock as never });

    const result = await api.connect('https://resource.example/mcp', [], {
      oauth_config_id: 'config-oauth',
    });

    expect(result.connected).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith('connect_mcp', {
      payload: { url: 'https://resource.example/mcp', headers: [], oauth_config_id: 'config-oauth' },
    });
    expect(JSON.stringify(invokeMock.mock.calls)).not.toContain('Bearer');
  });

  it('disconnects the desktop session and clears negotiated browser session metadata', async () => {
    const invokeMock = vi.fn(async () => undefined);
    const tauriApi = new McpApiService({ isTauri: () => true, invoke: invokeMock as never });

    await tauriApi.disconnect();

    expect(invokeMock).toHaveBeenCalledWith('disconnect_mcp');
  });

  it.each([true, false])('rejects removed transport options before any I/O (desktop=%s)', async (desktop) => {
    const invoke = vi.fn();
    const fetch = vi.fn();
    const api = new McpApiService({ isTauri: () => desktop, invoke, fetch });
    for (const transport of ['sse', 'stdio']) {
      await expect(api.connect('https://example.test/mcp', [], { transport } as never)).rejects.toThrow(/Streamable HTTP/);
    }
    await expect(api.connect('stdio://local')).rejects.toThrow(/Streamable HTTP/);
    expect(invoke).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses Tauri invoke for connect and call_tool without exposing browser-only state', async () => {
    const invokeMock = vi.fn(async (cmd: string) => {
      if (cmd === 'connect_mcp') return { connected: true, url: 'http://localhost:8000/mcp', headers: [], protocol_version: '2026-07-28', capabilities: {}, server_info: null, client_info: { name: 'mcp-inspector', version: '0.0.9' } };
      if (cmd === 'call_tool') return { ok: true };
      return [];
    });

    const api = new McpApiService({ isTauri: () => true, invoke: invokeMock as never, fetch: vi.fn() });
    const result = await api.connect('http://localhost:8000/mcp', []);
    const toolResult = await api.callTool('http://localhost:8000/mcp', [], 'echo', { text: 'hi' });

    expect(result.connected).toBe(true);
    expect(result.protocol_version).toBe('2026-07-28');
    expect(result.server_info).toBeNull();
    expect(toolResult).toEqual({ ok: true });
    expect(invokeMock).toHaveBeenCalledWith('connect_mcp', { payload: { url: 'http://localhost:8000/mcp', headers: [] } });
    expect(invokeMock).toHaveBeenCalledWith('call_tool', { payload: { name: 'echo', args: { text: 'hi' } } });
  });
  it('reads a JSON-RPC response that the server delivers as an event stream', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response('', { status: 405 });
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      if (request.method === 'server/discover') {
        return sseResponse(request.id, { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } });
      }
      return sseResponse(request.id, { tools: [{ name: 'streamed-tool', inputSchema: { type: 'object' } }] });
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    const connected = await api.connect('https://sse.example/mcp');
    const tools = await api.listTools(connected.url, []);

    expect(connected.connected).toBe(true);
    expect(tools.map((tool) => tool.name)).toEqual(['streamed-tool']);
    api.disconnect();
  });

  it('returns the transport session id assigned during discovery on later requests', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response('', { status: 405 });
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: request.method === 'server/discover'
        ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } : { tools: [] } }), {
        status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'session-from-discovery' },
      });
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    await api.connect('https://session.example/mcp');
    await api.listTools('https://session.example/mcp', []);

    const sessionIds = postCalls(fetchMock).map(([, init]) => (init.headers as Record<string, string>)['Mcp-Session-Id']);
    expect(sessionIds).toEqual([undefined, 'session-from-discovery']);
    api.disconnect();
  });

  it('keeps the session id assigned by a legacy initialize response', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response('', { status: 405 });
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number; method: string };
      if (request.method === 'server/discover') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'method not found' } }), {
          status: 200, headers: { 'Content-Type': 'application/json' },
        });
      }
      if (request.method === 'initialize') {
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: {
          protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'legacy' },
        } }), { status: 200, headers: { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'legacy-session' } });
      }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { tools: [] } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock });

    const connected = await api.connect('https://legacy.example/mcp');
    await api.listTools(connected.url, []);

    const sessionIds = postCalls(fetchMock).map(([, init]) => (init.headers as Record<string, string>)['Mcp-Session-Id']);
    expect(sessionIds).toEqual([undefined, undefined, 'legacy-session', 'legacy-session']);
    api.disconnect();
  });

  it('drops late events from a replaced session so streams never mix', async () => {
    const encoder = new TextEncoder();
    const seen: unknown[] = [];
    const streamControllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const streamSignals: AbortSignal[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') {
        streamSignals.push(init.signal as AbortSignal);
        const stream = new ReadableStream<Uint8Array>({ start: (controller) => { streamControllers.push(controller); } });
        return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onServerMessage: (message) => { seen.push(message); } });
    const deliver = async (controller: ReadableStreamDefaultController<Uint8Array>, method: string) => {
      controller.enqueue(encoder.encode(`data: {"jsonrpc":"2.0","method":"${method}"}\n\n`));
      await new Promise((resolve) => setTimeout(resolve, 0));
    };

    await api.connect('https://mix.example/mcp');
    await api.connect('https://mix.example/mcp');
    await vi.waitFor(() => expect(streamControllers).toHaveLength(2));
    expect(streamSignals[0].aborted).toBe(true);

    await deliver(streamControllers[0], 'notifications/from-replaced-session');
    expect(seen).toEqual([]);
    await deliver(streamControllers[1], 'notifications/from-current-session');
    expect(seen).toEqual([{ jsonrpc: '2.0', method: 'notifications/from-current-session' }]);

    await api.disconnect();
    await deliver(streamControllers[1], 'notifications/after-disconnect');
    expect(seen).toHaveLength(1);
  });

  it('ends the browser session when the server reports the event stream session as gone', async () => {
    const expired = vi.fn();
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'GET') return new Response('', { status: 404 });
      const request = JSON.parse(String(init?.body ?? '{}')) as { id: number };
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } }), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, onSessionExpired: expired });

    await api.connect('https://expired.example/mcp');
    await vi.waitFor(() => expect(expired).toHaveBeenCalledTimes(1));

    await expect(api.listTools('https://expired.example/mcp', [])).rejects.toThrow(/not connected/);
  });

  it('restores a persisted browser OAuth token after service recreation without reauthorization', async () => {
    const tokenStorageMap = new Map<string, string>();
    const tokenStorage = {
      getItem: (key: string) => tokenStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => { tokenStorageMap.set(key, value); },
      removeItem: (key: string) => { tokenStorageMap.delete(key); },
    };
    const transactionMap = new Map<string, string>();
    const transactionStorage = {
      getItem: (key: string) => transactionMap.get(key) ?? null,
      setItem: (key: string, value: string) => { transactionMap.set(key, value); },
      removeItem: (key: string) => { transactionMap.delete(key); },
    };
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (init?.method === 'GET') return new Response('', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      if (url.includes('oauth-protected-resource')) return Response.json({ resource: 'https://resource.example/mcp', authorization_servers: ['https://as.example'], scopes_supported: [] });
      if (url.includes('oauth-authorization-server')) return Response.json({ issuer: 'https://as.example', authorization_endpoint: 'https://as.example/authorize', token_endpoint: 'https://as.example/token', response_types_supported: ['code'], code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: false });
      if (url === 'https://as.example/token') return Response.json({ access_token: 'persisted-access', refresh_token: 'persisted-refresh', token_type: 'Bearer', expires_in: 3600 });
      const body = JSON.parse(String(init?.body ?? '{}')) as { id: number; method?: string };
      return Response.json({ jsonrpc: '2.0', id: body.id, result: body.method === 'server/discover' ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } : { tools: [] } }, { headers: { 'Content-Type': 'application/json' } });
    });
    vi.stubGlobal('crypto', { getRandomValues: (value: Uint8Array) => { value.fill(9); return value; }, subtle: { digest: async () => new Uint8Array(32).fill(9).buffer } });
    vi.stubGlobal('location', { origin: 'https://inspector.example', protocol: 'https:' });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, tokenStorage });
    const started = await api.beginBrowserOAuth({ config_id: 'persisted-config', resource: 'https://resource.example/mcp', redirect_uri: 'https://inspector.example/oauth/callback', preregistered_client_id: 'client', storage: transactionStorage, now: () => Date.now() });
    await api.completeBrowserOAuth(`https://inspector.example/oauth/callback?code=code-1&state=${started.state}`, 'persisted-config');
    expect([...tokenStorageMap.values()].join(' ')).toContain('persisted-access');

    calls.length = 0;
    const restarted = new McpApiService({ isTauri: () => false, fetch: fetchMock, tokenStorage });
    const connected = await restarted.connect('https://resource.example/mcp', [], { oauth_config_id: 'persisted-config' });
    expect(connected.connected).toBe(true);
    const discoverCall = calls.find(([url, init]) => url === 'https://resource.example/mcp' && init?.method !== 'GET');
    expect((discoverCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer persisted-access');
    expect(calls.some(([url]) => url.includes('/authorize'))).toBe(false);
    await restarted.disconnect();
    vi.unstubAllGlobals();
  });

  it('refreshes an expired persisted browser token before connecting', async () => {
    const tokenStorageMap = new Map<string, string>();
    tokenStorageMap.set('mcp-inspector-browser-oauth:refresh-config', JSON.stringify({
      resource: 'https://resource.example/mcp', access_token: 'expired-access', refresh_token: 'refresh-1',
      expires_at: 1, token_endpoint: 'https://as.example/token', client_id: 'client',
    }));
    const tokenStorage = {
      getItem: (key: string) => tokenStorageMap.get(key) ?? null,
      setItem: (key: string, value: string) => { tokenStorageMap.set(key, value); },
      removeItem: (key: string) => { tokenStorageMap.delete(key); },
    };
    const calls: Array<[string, RequestInit | undefined]> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push([url, init]);
      if (init?.method === 'GET') return new Response('', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      if (url === 'https://as.example/token') {
        const form = new URLSearchParams(String(init?.body));
        expect(form.get('grant_type')).toBe('refresh_token');
        expect(form.get('refresh_token')).toBe('refresh-1');
        return Response.json({ access_token: 'fresh-access', refresh_token: 'refresh-2', token_type: 'Bearer', expires_in: 3600 });
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { id: number; method?: string };
      return Response.json({ jsonrpc: '2.0', id: body.id, result: body.method === 'server/discover' ? { supportedVersions: ['2026-07-28'], capabilities: { tools: {} } } : { tools: [] } }, { headers: { 'Content-Type': 'application/json' } });
    });
    const api = new McpApiService({ isTauri: () => false, fetch: fetchMock, tokenStorage });
    await api.connect('https://resource.example/mcp', [], { oauth_config_id: 'refresh-config' });
    const resourceCall = calls.find(([url, init]) => url === 'https://resource.example/mcp' && init?.method !== 'GET');
    expect((resourceCall?.[1]?.headers as Record<string, string>).Authorization).toBe('Bearer fresh-access');
    expect(tokenStorageMap.get('mcp-inspector-browser-oauth:refresh-config')).toContain('refresh-2');
    await api.disconnect();
  });
});
