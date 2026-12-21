// @vitest-environment jsdom
import { createApp, nextTick, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ResourcePanel from '../ResourcePanel.vue';
import { createResourceInspector } from '@/composables/useResourceInspector';
import type { Resource } from '@/types';

const url = 'https://server.example/mcp';
let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement;

afterEach(() => {
  app?.unmount();
  root?.remove();
});

async function mountPanel(template: string) {
  const resources = ref<Resource[]>([]);
  const readResource = vi.fn(async (_url: string, _headers: unknown[] = [], uri: string) => ({ contents: [
    { uri, mime_type: 'text/html', text: '<img src=x onerror=alert(1)>' },
    { uri, mime_type: 'application/octet-stream', blob: 'AQI=' },
  ] }));
  const inspector = createResourceInspector({
    listResourcesPage: async () => ({ resources: [], nextCursor: null }),
    listResourceTemplatesPage: async () => ({ resource_templates: [{ name: 'Fixture', uri_template: template }], nextCursor: null }),
    readResource,
  }, resources);
  await inspector.bind(url, [], {}, 'fixture');
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(ResourcePanel, { inspector, resources: resources.value });
  app.mount(root);
  return { inspector, readResource };
}

async function submit(value: string) {
  const input = root.querySelector('input')!;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await nextTick();
  const submitButton = [...root.querySelectorAll('button')].find((button) => button.textContent?.includes('展开并读取'))!;
  submitButton.click();
  await nextTick();
}

describe('ResourcePanel', () => {
  it('reads the expanded custom URI and displays text and binary as plain text', async () => {
    const { readResource } = await mountPanel('fixture://documents/{path}');
    await submit('notes');
    expect(readResource).toHaveBeenCalledWith(url, [], 'fixture://documents/notes');
    await vi.waitFor(() => expect(root.querySelectorAll('pre')).toHaveLength(2));
    expect(root.textContent).toContain('text/html · 文本');
    expect(root.textContent).toContain('application/octet-stream · 二进制（base64）');
    expect([...root.querySelectorAll('pre')].map((item) => item.textContent)).toEqual(['<img src=x onerror=alert(1)>', 'AQI=']);
    expect(root.querySelector('img')).toBeNull();
  });

  it('displays the template and a fixed diagnostic when expansion yields a relative URI', async () => {
    const template = 'documents/{path}';
    const { readResource } = await mountPanel(template);
    await submit('draft');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain(`无法展开资源模板 URI "${template}"`);
    expect(root.querySelector('.resource-card code')?.textContent).toBe(template);
    expect(readResource).not.toHaveBeenCalled();
  });

  it('clears template input when a new session offers the same template', async () => {
    const { inspector } = await mountPanel('file:///documents/{path}');
    await submit('old draft');
    inspector.reset();
    await inspector.bind(url, [], {}, 'new session');
    expect(root.querySelector('input')?.value).toBe('');
  });
});
