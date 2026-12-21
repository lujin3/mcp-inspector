// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ServerRequestPanel from '../ServerRequestPanel.vue';
import type { ServerRequestEntry } from '@/types';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement | undefined;

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = undefined;
  root = undefined;
});

async function mountPanel(requests: ServerRequestEntry[]) {
  root = document.createElement('div');
  document.body.append(root);
  const onRespond = vi.fn();
  app = createApp(ServerRequestPanel, { pendingRequests: requests, onRespond });
  app.mount(root);
  await nextTick();
  return { onRespond };
}

describe('ServerRequestPanel', () => {
  it('validates required form fields and emits the accepted content', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 1, kind: 'formElicitation', values: {},
      payload: { message: 'Provide a name', requestedSchema: {
        type: 'object', required: ['name'], properties: { name: { type: 'string', title: 'Name' } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    const accept = [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!;
    accept.click();
    await nextTick();
    expect(root!.textContent).toContain('必填');
    expect(onRespond).not.toHaveBeenCalled();

    const input = root!.querySelector<HTMLInputElement>('input[name="name"]')!;
    input.value = 'Ada';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    accept.click();
    await nextTick();
    expect(onRespond).toHaveBeenCalledWith(1, { action: 'accept', content: { name: 'Ada' } });
  });

  it('emits number and integer form values as numbers', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 3, kind: 'formElicitation', values: {},
      payload: { message: 'Provide dimensions', requestedSchema: {
        type: 'object', required: ['count', 'ratio'], properties: {
          count: { type: 'integer' }, ratio: { type: 'number' },
        },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    const count = root!.querySelector<HTMLInputElement>('input[name="count"]')!;
    const ratio = root!.querySelector<HTMLInputElement>('input[name="ratio"]')!;
    count.value = '3';
    count.dispatchEvent(new Event('input', { bubbles: true }));
    ratio.value = '2.5';
    ratio.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();

    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();
    expect(onRespond).toHaveBeenCalledWith(3, {
      action: 'accept', content: { count: 3, ratio: 2.5 },
    });
  });

  it('rejects fractional values for integer fields', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 6, kind: 'formElicitation', values: {},
      payload: { message: 'Provide a count', requestedSchema: {
        type: 'object', properties: { count: { type: 'integer' } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    const count = root!.querySelector<HTMLInputElement>('input[name="count"]')!;
    count.value = '2.5';
    count.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();

    expect(root!.textContent).toContain('count 类型应为整数');
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('requires a value for required numeric fields', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 7, kind: 'formElicitation', values: {},
      payload: { message: 'Provide a limit', requestedSchema: {
        type: 'object', required: ['limit'], properties: { limit: { type: 'number' } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();

    expect(root!.textContent).toContain('limit 为必填项');
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('blocks a required field that is missing from the schema properties', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 8, kind: 'formElicitation', values: {},
      payload: { message: 'Provide a value', requestedSchema: {
        type: 'object', required: ['missing'], properties: {},
      } },
    };
    const { onRespond } = await mountPanel([request]);
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();

    expect(root!.textContent).toContain('required 字段 missing 没有对应属性定义');
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('preserves the raw schema diagnostic and blocks unsupported primitive fields', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 9, kind: 'formElicitation', values: {},
      payload: { message: 'Provide a value', requestedSchema: {
        type: 'object', properties: { value: { type: 'object', description: 'unsupported' } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    expect(root!.textContent).toContain('object');
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();

    expect(root!.textContent).toContain('value 类型 object 不属于支持的 primitive 类型');
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('rejects values injected outside the declared form schema', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 10, kind: 'formElicitation', values: { injected: 'secret' },
      payload: { message: 'Provide a name', requestedSchema: {
        type: 'object', properties: { name: { type: 'string' } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();

    expect(root!.textContent).toContain('injected 不是 schema 声明的字段');
    expect(onRespond).not.toHaveBeenCalled();
  });

  it('preserves numeric enum values when accepting a form', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 4, kind: 'formElicitation', values: {},
      payload: { message: 'Choose a retry count', requestedSchema: {
        type: 'object', required: ['retries'], properties: { retries: { type: 'integer', enum: [1, 3, 5] } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    const select = root!.querySelector<HTMLSelectElement>('select[name="retries"]')!;
    select.value = '3';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await nextTick();
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();
    expect(onRespond).toHaveBeenCalledWith(4, { action: 'accept', content: { retries: 3 } });
  });

  it('omits empty optional numeric fields from accepted content', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 5, kind: 'formElicitation', values: {},
      payload: { message: 'Provide an optional limit', requestedSchema: {
        type: 'object', properties: { limit: { type: 'number' } },
      } },
    };
    const { onRespond } = await mountPanel([request]);
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('接受'))!.click();
    await nextTick();
    expect(onRespond).toHaveBeenCalledWith(5, { action: 'accept', content: {} });
  });

  it('shows URL elicitation as inert text and offers explicit decisions', async () => {
    const request: ServerRequestEntry = {
      sessionId: 'session-1', requestId: 2, kind: 'urlElicitation', values: {},
      payload: { message: 'Continue at the supplied URL', url: 'javascript:alert(1)' },
    };
    const { onRespond } = await mountPanel([request]);
    expect(root!.textContent).toContain('javascript:alert(1)');
    expect(root!.querySelector('a')).toBeNull();
    expect(onRespond).not.toHaveBeenCalled();
    [...root!.querySelectorAll('button')].find((button) => button.textContent?.includes('拒绝'))!.click();
    await nextTick();
    expect(onRespond).toHaveBeenCalledWith(2, { action: 'decline' });
  });
});
