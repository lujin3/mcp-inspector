// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { afterEach, describe, expect, it } from 'vitest';
import ToolList from '../ToolList.vue';
import type { Tool, ToolResultEntry } from '@/types';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = undefined;
  root = undefined;
});

describe('ToolList result fidelity', () => {
  it('shows the complete formatted payload exactly once without interpreting its contents', async () => {
    const tool: Tool = {
      name: 'inspect',
      title: 'Inspect',
      description: 'Inspect a value',
      input_schema: { type: 'object', properties: {} },
      output_schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
      annotations: { readOnlyHint: true, idempotentHint: true },
      icons: [{ src: 'https://cdn.example/icon.png', mimeType: 'image/png' }],
    };
    const raw = {
      isError: true,
      content: [
        { type: 'text', text: '**safe** <script>alert(1)</script>' },
        { type: 'image', data: 'base64-image', mimeType: 'image/png', annotations: { audience: ['user'] } },
        { type: 'future-block', value: 'kept-for-diagnostics' },
      ],
      structuredContent: { ok: true },
      extraField: false,
    };
    const result: ToolResultEntry = {
      id: 'result-1',
      toolName: 'inspect',
      status: 'error',
      message: '工具返回错误',
      timestamp: '12:00:00',
      payload: JSON.stringify(raw, null, 2),
    };

    root = document.createElement('div');
    document.body.append(root);
    app = createApp(ToolList, { tools: [tool], callingTools: new Set(), results: [result] });
    app.mount(root);
    await nextTick();
    root.querySelector<HTMLElement>('.tool-header')?.click();
    await nextTick();

    expect(root.querySelector('.tool-icon-image')?.getAttribute('src')).toBe('https://cdn.example/icon.png');
    const entry = root.querySelector('.local-result')!;
    expect(root.querySelector('.response-heading time')).toBeNull();
    expect(entry.querySelector('summary time')?.textContent).toBe('12:00:00');
    const body = Array.from(entry.children).filter(child => child.tagName !== 'SUMMARY');
    expect(body).toHaveLength(1);
    expect(body[0].textContent).toBe(JSON.stringify(raw, null, 2));
    expect(body[0].children).toHaveLength(0);
  });
});
