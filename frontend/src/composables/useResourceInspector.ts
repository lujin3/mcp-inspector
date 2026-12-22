import { reactive, type Ref } from 'vue';
import type { McpApiService } from '@/api/mcpApi';
import type { HeaderPair, Resource, ResourceContent, ResourceEvent, ResourceTemplate } from '@/types';

export type ResourceApi = Pick<McpApiService, 'listResourcesPage' | 'listResourceTemplatesPage' | 'readResource'
  | 'subscribeResource' | 'unsubscribeResource' | 'watchResourceEvents'>;

interface Catalog<T> {
  entries: T[];
  nextCursor: string | null;
  busy: boolean;
  error: string;
  seen: Set<string>;
}

function catalog<T>(): Catalog<T> {
  return { entries: [], nextCursor: null, busy: false, error: '', seen: new Set() };
}

interface ResourceSession {
  url: string;
  headers: HeaderPair[];
  id?: string | null;
  capabilities: { subscribe?: boolean; listChanged?: boolean };
}

export function createResourceInspector(api: Partial<ResourceApi>, resources: Ref<Resource[]>) {
  const state = reactive({
    connected: false, available: false, canSubscribe: false, sessionId: null as string | null,
    resources: catalog<Resource>(), templates: catalog<ResourceTemplate>(),
    stale: false, watchEnded: false,
    subscriptions: new Set<string>(), pending: new Set<string>(), updates: new Map<string, number>(),
    result: null as { uri: string; contents: ResourceContent[] } | null,
    readUri: '', reading: false, readError: '', subscriptionError: '',
  });
  let active: ResourceSession | undefined;
  let dispose: (() => void) | undefined;
  let listVersion = 0;

  function reset() {
    active = undefined;
    dispose?.();
    dispose = undefined;
    listVersion = 0;
    resources.value = [];
    Object.assign(state, {
      connected: false, available: false, canSubscribe: false, sessionId: null,
      resources: catalog<Resource>(), templates: catalog<ResourceTemplate>(),
      stale: false, watchEnded: false, result: null, readUri: '', reading: false, readError: '', subscriptionError: '',
    });
    state.subscriptions.clear();
    state.pending.clear();
    state.updates.clear();
  }

  function receive(session: ResourceSession, event: ResourceEvent) {
    if (active !== session) return;
    switch (event.kind) {
      case 'listChanged':
        if (session.capabilities.listChanged === true) {
          listVersion++;
          state.stale = true;
        }
        break;
      case 'listWatchEnded': state.watchEnded = true; break;
      case 'updated':
        if (state.subscriptions.has(event.uri) || state.pending.has(event.uri)) {
          state.updates.set(event.uri, (state.updates.get(event.uri) ?? 0) + 1);
        }
        break;
      case 'ended':
        state.subscriptions.delete(event.uri);
        state.pending.delete(event.uri);
        state.subscriptionError = '资源订阅已结束，可以重新订阅。';
        break;
    }
  }

  async function bind(url: string, headers: HeaderPair[], capabilities: unknown, id?: string | null) {
    state.connected = true;
    if (!capabilities || typeof capabilities !== 'object' || Array.isArray(capabilities)) return;
    const session: ResourceSession = { url, headers, id, capabilities };
    active = session;
    state.sessionId = id ?? null;
    state.available = true;
    state.canSubscribe = session.capabilities.subscribe === true;
    if (id && api.watchResourceEvents && (state.canSubscribe || session.capabilities.listChanged === true)) {
      try {
        const unlisten = await api.watchResourceEvents(url, headers, id, (event) => receive(session, event));
        if (active === session) dispose = unlisten;
        else unlisten();
      } catch {
        if (active === session) state.watchEnded = true;
      }
    }
    if (active === session) await refresh();
  }

  async function load<T>(
    target: Catalog<T>, append: boolean,
    request: (session: ResourceSession, cursor: string | null) => Promise<{ entries: T[]; nextCursor: string | null }>,
    key: (entry: T) => string,
  ) {
    const session = active;
    if (!session || target.busy || (append && target.nextCursor === null)) return false;
    target.busy = true;
    target.error = '';
    const cursor = append ? target.nextCursor : null;
    try {
      const page = await request(session, cursor);
      if (active !== session) return false;
      const seen = append ? target.seen : new Set<string>();
      const merged = new Map((append ? target.entries : []).map((entry) => [key(entry), entry]));
      for (const entry of page.entries) merged.set(key(entry), entry);
      target.entries = [...merged.values()];
      target.nextCursor = page.nextCursor;
      if (page.nextCursor !== null && (typeof page.nextCursor !== 'string' || !page.nextCursor || seen.has(page.nextCursor))) {
        target.nextCursor = null;
        target.error = '服务器返回了无效或重复的分页游标。可刷新列表后重试。';
        target.seen = seen;
        return false;
      }
      if (page.nextCursor !== null) seen.add(page.nextCursor);
      target.seen = seen;
      return true;
    } catch {
      if (active === session) target.error = append
        ? '服务器未能返回下一页。可重试或刷新列表。' : '无法加载列表，请检查服务器并重试。';
      return false;
    } finally {
      if (active === session) target.busy = false;
    }
  }

  async function loadResources(append = false) {
    if (!api.listResourcesPage) return false;
    const session = active;
    const ok = await load(state.resources, append, async ({ url, headers }, cursor) => {
      const page = await api.listResourcesPage!(url, headers, cursor);
      return { entries: page.resources, nextCursor: page.nextCursor };
    }, ({ uri }) => uri);
    if (session && active === session) resources.value = state.resources.entries;
    return ok;
  }

  function loadTemplates(append = false) {
    if (!api.listResourceTemplatesPage) return Promise.resolve(false);
    return load(state.templates, append, async ({ url, headers }, cursor) => {
      const page = await api.listResourceTemplatesPage!(url, headers, cursor);
      return { entries: page.resource_templates, nextCursor: page.nextCursor };
    }, ({ uri_template }) => uri_template);
  }

  async function refresh() {
    const session = active;
    const version = listVersion;
    const loaded = await Promise.all([loadResources(), loadTemplates()]);
    if (session && active === session && loaded.every(Boolean) && listVersion === version) state.stale = false;
  }

  async function read(uri: string) {
    const session = active;
    if (!session || !api.readResource || state.reading) return;
    const update = state.updates.get(uri);
    state.readUri = uri;
    state.reading = true;
    state.readError = '';
    state.result = null;
    try {
      const result = await api.readResource(session.url, session.headers, uri);
      if (active !== session) return;
      state.result = { uri, contents: result.contents };
      if (state.updates.get(uri) === update) state.updates.delete(uri);
    } catch {
      if (active === session) state.readError = '无法读取此 URI。请检查变量、权限或服务器状态。';
    } finally {
      if (active === session) state.reading = false;
    }
  }

  async function toggleSubscription(uri: string) {
    const session = active;
    if (!session || !state.canSubscribe || state.pending.has(uri)) return;
    const subscribed = state.subscriptions.has(uri);
    const operation = subscribed ? api.unsubscribeResource : api.subscribeResource;
    if (!operation) return;
    state.subscriptionError = '';
    state.pending.add(uri);
    try {
      await operation.call(api, session.url, session.headers, uri);
      if (active !== session) return;
      if (subscribed) {
        state.subscriptions.delete(uri);
        state.updates.delete(uri);
      } else if (state.pending.has(uri)) state.subscriptions.add(uri);
    } catch {
      if (active === session) {
        if (!subscribed) state.updates.delete(uri);
        state.subscriptionError = subscribed ? '退订失败，请重试。' : '服务器未确认订阅，请重试。';
      }
    } finally {
      if (active === session) state.pending.delete(uri);
    }
  }

  return { state, reset, bind, refresh, loadResources, loadTemplates, read, toggleSubscription };
}

export type ResourceInspector = ReturnType<typeof createResourceInspector>;
