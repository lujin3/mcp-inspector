import { describe, expect, it, vi } from 'vitest';
import { createSseParser, parseSseEvents, pickJsonRpcResponse, runEventListener } from '../streamableHttp';
import type { FetchLike } from '../mcpApi';

function eventStream(frames: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      frames.forEach((frame) => controller.enqueue(encoder.encode(frame)));
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('SSE parser', () => {
  it('parses multi-line data, comments and CRLF line endings split across chunks', () => {
    const parser = createSseParser();
    expect(parser.feed('event: message\r')).toEqual([]);
    expect(parser.feed('\nid: 7\r\ndata: {"jsonrpc":"2.0",\r\ndata: "id":7}\r\n\r\n: heartbeat\n\n')).toEqual([
      { id: '7', event: 'message', data: '{"jsonrpc":"2.0",\n"id":7}' },
    ]);
  });

  it('does not dispatch an event that has not ended', () => {
    expect(parseSseEvents('data: {"a":1}\n')).toEqual([]);
    expect(parseSseEvents('data: {"a":1}\n\n')).toEqual([{ data: '{"a":1}' }]);
  });

  it('picks the response for the request id and skips unrelated or malformed events', () => {
    const events = parseSseEvents([
      'data: not json',
      '',
      'event: ping',
      'data: {"jsonrpc":"2.0","id":2,"result":{}}',
      '',
      'data: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}',
      '',
      'data: {"jsonrpc":"2.0","id":1,"error":{"code":-1}}',
      '',
    ].join('\n'));
    expect(pickJsonRpcResponse(events, 1)).toEqual({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    expect(pickJsonRpcResponse(events, 3)).toBeUndefined();
  });
});

describe('runEventListener', () => {
  function options(fetch: FetchLike, overrides: Partial<Parameters<typeof runEventListener>[0]> = {}) {
    const messages: unknown[] = [];
    const signal = new AbortController();
    const waits: number[] = [];
    const listener = {
      url: 'https://server.example/mcp',
      headers: { Authorization: 'Bearer token' },
      fetch,
      signal: signal.signal,
      onMessage: (message: unknown) => { messages.push(message); },
      onSessionExpired: vi.fn(),
      wait: async (ms: number) => { waits.push(ms); },
      ...overrides,
    };
    return { listener, messages, controller: signal, waits };
  }

  it('resumes with Last-Event-ID after the stream ends and skips events it already delivered', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      if (headers['Last-Event-ID'] === undefined) {
        return eventStream(['id: 1\ndata: {"n":1}\n\n', 'id: 2\ndata: {"n":2}\n\n']);
      }
      if (headers['Last-Event-ID'] === '2') {
        return eventStream(['id: 2\ndata: {"n":2}\n\n', 'id: 3\ndata: {"n":3}\n\n']);
      }
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    });
    const { listener, messages, controller } = options(fetchMock);

    const running = runEventListener(listener);
    await vi.waitFor(() => expect(fetchMock.mock.calls.length).toBe(3));
    controller.abort();
    await expect(running).resolves.toBe('stopped');

    expect(messages).toEqual([{ n: 1 }, { n: 2 }, { n: 3 }]);
    const lastHeaders = fetchMock.mock.calls[2][1]?.headers as Record<string, string>;
    expect(lastHeaders['Last-Event-ID']).toBe('3');
    expect(lastHeaders.Accept).toBe('text/event-stream');
  });

  it('reports an expired session on 404 without reconnecting', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 404 }));
    const { listener } = options(fetchMock);

    await expect(runEventListener(listener)).resolves.toBe('session-expired');

    expect(listener.onSessionExpired).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('stops without retrying when the server does not offer a standalone stream', async () => {
    const fetchMock = vi.fn(async () => new Response('', { status: 405, headers: { Allow: 'POST' } }));
    const { listener, waits } = options(fetchMock);

    await expect(runEventListener(listener)).resolves.toBe('unsupported');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(waits).toEqual([]);
  });

  it('gives up after a bounded number of failures', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const { listener, waits } = options(fetchMock, { maxRetries: 2 });

    await expect(runEventListener(listener)).resolves.toBe('failed');

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1000, 2000]);
  });

  it('stops waiting and returns when aborted', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 500 }));
    const { listener, controller } = options(fetchMock, {
      wait: async () => { controller.abort(); },
    });

    await expect(runEventListener(listener)).resolves.toBe('stopped');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
