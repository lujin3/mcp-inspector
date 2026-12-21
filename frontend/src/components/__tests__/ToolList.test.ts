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
  it('separates tool error, content blocks, structured output, schema, annotations, and safe icon', async () => {
    const tool: Tool = {
      name: 'inspect',
      title: 'Inspect',
      description: 'Inspect a value',
      input_schema: { type: 'object', properties: {} },
      output_schema: { type: 'object', required: ['ok'], properties: { ok: { type: 'boolean' } } },
      annotations: { readOnlyHint: true, idempotentHint: true },
      icons: [{ src: 'https://cdn.example/icon.png', mimeType: 'image/png' }],
    };
    const result = {
      id: 'result-1',
      toolName: 'inspect',
      status: 'error',
      message: '工具返回错误',
      timestamp: '12:00:00',
      isError: true,
      content: [
        { type: 'text', text: '**safe** <script>alert(1)</script>' },
        { type: 'image', data: 'base64-image', mimeType: 'image/png', annotations: { audience: ['user'] } },
        { type: 'future-block', value: 'kept-for-diagnostics' },
      ],
      structuredContent: { ok: true },
      outputSchema: tool.output_schema,
    } as unknown as ToolResultEntry;

    root = document.createElement('div');
    document.body.append(root);
    app = createApp(ToolList, { tools: [tool], callingTools: new Set(), results: [result] });
    app.mount(root);
    await nextTick();
    root.querySelector<HTMLElement>('.tool-header')?.click();
    await nextTick();

    expect(root.querySelector('.tool-icon-image')?.getAttribute('src')).toBe('https://cdn.example/icon.png');
    expect(root.querySelector('.result-error-state')?.textContent).toContain('工具错误');
    expect(root.querySelector('.result-content-text')?.innerHTML).toContain('<strong>safe</strong>');
    expect(root.querySelector('.result-content-text')?.innerHTML).not.toContain('<script');
    expect(root.querySelector('.result-content-image')?.textContent).toContain('image/png');
    expect(root.querySelector('.result-content-annotations')?.textContent).toContain('audience');
    expect(root.querySelector('.result-content-unknown')?.textContent).toContain('kept-for-diagnostics');
    expect(root.querySelector('.result-structured')?.textContent).toContain('"ok": true');
    expect(root.querySelector('.result-output-schema')?.textContent).toContain('"required"');
    expect(root.querySelector('.result-annotations')?.textContent).toContain('readOnlyHint');
  });
});
