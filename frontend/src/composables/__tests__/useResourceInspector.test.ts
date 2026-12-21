import { ref } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { createResourceInspector } from '../useResourceInspector';
import type { Resource, ResourceEvent } from '@/types';

function resource(uri: string): Resource { return { uri, name: uri }; }

function createFixture() {
  let observer: ((event: ResourceEvent) => void) | undefined;
  const pages = [
    { resources: [resource('file:///one')], nextCursor: 'page-2' },
    { resources: [resource('file:///two'), resource('file:///one')], nextCursor: null },
  ];
  const api = {
    listResourcesPage: vi.fn(async (_url: string, _headers: unknown[] = [], cursor: string | null = null) => cursor ? pages[1] : pages[0]),
    listResourceTemplatesPage: vi.fn(async () => ({ resource_templates: [], nextCursor: null })),
    readResource: vi.fn(async (_url: string, _headers: unknown[] = [], uri: string) => ({
      contents: [{ uri, text: 'text value' }, { uri, blob: 'AQI=', mime_type: 'application/octet-stream' }],
    })),
    subscribeResource: vi.fn(async () => {}),
    unsubscribeResource: vi.fn(async () => {}),
    watchResourceEvents: vi.fn(async (_url: string, _headers: unknown[], _id: string, next: (event: ResourceEvent) => void) => {
      observer = next;
    return () => { if (observer === next) observer = undefined; };
    }),
  };
  const resources = ref<Resource[]>([]);
  const inspector = createResourceInspector(api, resources);
  return { api, resources, inspector, emit: (event: ResourceEvent) => observer?.(event) };
}

describe('createResourceInspector', () => {
  it('merges paginated resources and rejects a repeated cursor', async () => {
    const fixture = createFixture();
    await fixture.inspector.bind('https://server.example/mcp', [], { listChanged: true, subscribe: true }, 'session-a');
    expect(fixture.resources.value.map(({ uri }) => uri)).toEqual(['file:///one']);

    fixture.api.listResourcesPage.mockResolvedValueOnce({ resources: [resource('file:///two'), resource('file:///one')], nextCursor: 'page-2' });
    await fixture.inspector.loadResources(true);
    expect(fixture.resources.value.map(({ uri }) => uri)).toEqual(['file:///one', 'file:///two']);

    expect(fixture.inspector.state.resources.nextCursor).toBe(null);
    await fixture.inspector.loadResources(true);
    expect(fixture.inspector.state.resources.error).toContain('重复');
    expect(fixture.resources.value.map(({ uri }) => uri)).toEqual(['file:///one', 'file:///two']);
  });

  it('marks list changes and refreshes into a deduplicated catalog', async () => {
    const fixture = createFixture();
    await fixture.inspector.bind('https://server.example/mcp', [], { listChanged: true }, 'session-a');
    fixture.api.listResourcesPage.mockResolvedValueOnce({ resources: [resource('file:///updated')], nextCursor: null });
    fixture.emit({ kind: 'listChanged' });
    expect(fixture.inspector.state.stale).toBe(true);
    await fixture.inspector.refresh();
    expect(fixture.resources.value.map(({ uri }) => uri)).toEqual(['file:///updated']);
    expect(fixture.inspector.state.stale).toBe(false);
  });

  it('ignores events from a reset session and manages subscription and content types', async () => {
    const fixture = createFixture();
    await fixture.inspector.bind('https://server.example/mcp', [], { subscribe: true }, 'session-a');
    const uri = 'file:///one';
    await fixture.inspector.toggleSubscription(uri);
    const previousObserver = fixture.api.watchResourceEvents.mock.calls[0][3];
    fixture.emit({ kind: 'updated', uri });
    expect(fixture.inspector.state.updates.get(uri)).toBe(1);
    await fixture.inspector.read(uri);
    expect(fixture.inspector.state.result?.contents).toEqual([
      { uri, text: 'text value' }, { uri, blob: 'AQI=', mime_type: 'application/octet-stream' },
    ]);
    expect(fixture.inspector.state.updates.has(uri)).toBe(false);
    await fixture.inspector.toggleSubscription(uri);
    expect(fixture.api.unsubscribeResource).toHaveBeenCalledWith('https://server.example/mcp', [], uri);
    fixture.emit({ kind: 'updated', uri });
    expect(fixture.inspector.state.updates.has(uri)).toBe(false);

    fixture.inspector.reset();
    await fixture.inspector.bind('https://server.example/mcp', [], { subscribe: true, listChanged: true }, 'session-b');
    await fixture.inspector.toggleSubscription(uri);
    previousObserver({ kind: 'updated', uri });
    expect(fixture.inspector.state.updates.size).toBe(0);
    expect(fixture.inspector.state.result).toBeNull();
  });
});
