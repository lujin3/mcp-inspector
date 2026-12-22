import type { FetchLike } from './mcpApi';

export interface SseEvent {
  id?: string;
  event?: string;
  data: string;
}

export interface SseParser {
  feed(chunk: string): SseEvent[];
}

/**
 * Incremental parser for text/event-stream bodies. Incomplete events at the end of
 * input are not dispatched, matching the SSE specification.
 */
export function createSseParser(): SseParser {
  let buffer = '';
  let skipLeadingLf = false;
  let pendingId: string | undefined;
  let eventName: string | undefined;
  let dataLines: string[] = [];
  const events: SseEvent[] = [];

  function dispatch() {
    if (dataLines.length > 0) {
      events.push({ id: pendingId, event: eventName, data: dataLines.join('\n') });
    }
    pendingId = undefined;
    eventName = undefined;
    dataLines = [];
  }

  function processLine(line: string) {
    if (line === '') {
      dispatch();
      return;
    }
    if (line.startsWith(':')) return;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
    else if (field === 'id' && !value.includes('\0')) pendingId = value;
  }

  return {
    feed(chunk: string): SseEvent[] {
      let text = chunk;
      if (skipLeadingLf && text.startsWith('\n')) text = text.slice(1);
      skipLeadingLf = false;
      buffer += text;

      let index = buffer.search(/[\r\n]/);
      while (index !== -1) {
        const line = buffer.slice(0, index);
        if (buffer[index] === '\r') {
          if (index + 1 < buffer.length) {
            buffer = buffer.slice(buffer[index + 1] === '\n' ? index + 2 : index + 1);
          } else {
            buffer = '';
            skipLeadingLf = true;
          }
        } else {
          buffer = buffer.slice(index + 1);
        }
        processLine(line);
        index = buffer.search(/[\r\n]/);
      }

      const out = events.splice(0, events.length);
      return out;
    },
  };
}

export function parseSseEvents(text: string): SseEvent[] {
  return createSseParser().feed(text);
}

/** Finds the JSON-RPC response for `id` in a finished event stream, ignoring other messages. */
export function pickJsonRpcResponse(events: SseEvent[], id: number): Record<string, unknown> | undefined {
  for (const event of events) {
    if (event.event !== undefined && event.event !== 'message') continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const message = parsed as Record<string, unknown>;
    if (message.id === id && ('result' in message || 'error' in message)) return message;
  }
  return undefined;
}

export type EventListenerOutcome = 'stopped' | 'session-expired' | 'unsupported' | 'failed';

export interface EventListenerOptions {
  url: string;
  headers: Record<string, string>;
  fetch: FetchLike;
  signal: AbortSignal;
  onMessage: (message: unknown) => void;
  onSessionExpired: () => void;
  maxRetries?: number;
  retryDelayMs?: number;
  maxSeenEventIds?: number;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

const defaultWait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    }, { once: true });
  });

/**
 * Opens the Streamable HTTP GET event stream for server-initiated messages.
 * It resumes with `Last-Event-ID`, drops event IDs it has already delivered,
 * and stops without retrying when the server reports the session as gone.
 */
export async function runEventListener(options: EventListenerOptions): Promise<EventListenerOutcome> {
  const maxRetries = options.maxRetries ?? 5;
  const retryDelayMs = options.retryDelayMs ?? 1000;
  const maxSeen = options.maxSeenEventIds ?? 1000;
  const wait = options.wait ?? defaultWait;
  const seen = new Set<string>();
  let lastEventId: string | undefined;
  let failures = 0;

  while (!options.signal.aborted) {
    const headers: Record<string, string> = { ...options.headers, Accept: 'text/event-stream' };
    if (lastEventId !== undefined) headers['Last-Event-ID'] = lastEventId;

    let response: Response;
    try {
      response = await options.fetch(options.url, { method: 'GET', headers, signal: options.signal });
    } catch {
      if (options.signal.aborted) return 'stopped';
      failures += 1;
      if (failures > maxRetries) return 'failed';
      await wait(retryDelayMs * failures, options.signal);
      continue;
    }

    if (response.status === 404) {
      options.onSessionExpired();
      return 'session-expired';
    }
    if (response.status === 405) return 'unsupported';

    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    if (!response.ok || !contentType.startsWith('text/event-stream') || !response.body) {
      failures += 1;
      if (failures > maxRetries) return 'failed';
      await wait(retryDelayMs * failures, options.signal);
      continue;
    }

    const parser = createSseParser();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const events = parser.feed(decoder.decode(value, { stream: true }));
        for (const event of events) {
          failures = 0;
          if (event.id !== undefined) {
            if (seen.has(event.id)) continue;
            seen.add(event.id);
            if (seen.size > maxSeen) {
              const oldest = seen.values().next().value;
              if (oldest !== undefined) seen.delete(oldest);
            }
            lastEventId = event.id;
          }
          if (event.event !== undefined && event.event !== 'message') continue;
          let message: unknown;
          try {
            message = JSON.parse(event.data);
          } catch {
            continue;
          }
          options.onMessage(message);
        }
      }
    } catch {
      // A broken stream is handled by the reconnect path below.
    }

    if (options.signal.aborted) return 'stopped';
    failures += 1;
    if (failures > maxRetries) return 'failed';
    await wait(retryDelayMs * failures, options.signal);
  }
  return 'stopped';
}
