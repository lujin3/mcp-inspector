// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PromptPanel from '../PromptPanel.vue';
import type { HeaderPair, Prompt } from '@/types';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement | undefined;

const prompt: Prompt = {
  name: 'greet',
  description: 'Greeting prompt',
  arguments: [{ name: 'name', description: 'Who to greet', required: true }],
};

const api = {
  listPromptsPage: vi.fn(async (_url: string, _headers: HeaderPair[], _cursor?: string | null) => ({ prompts: [{ name: 'farewell' }], nextCursor: null })),
  getPrompt: vi.fn(async (_url: string, _headers: HeaderPair[], _name: string, args: Record<string, unknown>) => ({
    messages: [
      { role: 'user', content: { type: 'text', text: `Hi ${String(args.name)}` } },
      { role: 'assistant', content: { type: 'text', text: `Hello ${String(args.name)}` } },
    ],
  })),
  completePromptArgument: vi.fn(async () => ({ values: ['Ada', 'Grace'], total: 2, hasMore: false })),
};

afterEach(() => {
  app?.unmount();
  root?.remove();
  app = undefined;
  root = undefined;
  vi.clearAllMocks();
});

async function mountPanel() {
  root = document.createElement('div');
  document.body.append(root);
  app = createApp(PromptPanel, {
    prompts: [prompt], api, url: 'https://prompt.example/mcp', headers: [], nextCursor: 'page-2',
    onLoadMore: () => { void api.listPromptsPage('https://prompt.example/mcp', [], 'page-2'); },
  });
  app.mount(root);
  await nextTick();
}

describe('PromptPanel', () => {
  it('blocks missing required arguments and preserves prompt message order after submit', async () => {
    await mountPanel();
    root!.querySelector('button.submit-prompt')?.dispatchEvent(new MouseEvent('click'));
    await nextTick();

    expect(root!.textContent).toContain('请填写必填参数');
    expect(api.getPrompt).not.toHaveBeenCalled();

    const input = root!.querySelector('input') as HTMLInputElement;
    input.value = 'Ada';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    root!.querySelector('button.submit-prompt')?.dispatchEvent(new MouseEvent('click'));
    await nextTick();

    expect(api.getPrompt).toHaveBeenCalledWith('https://prompt.example/mcp', [], 'greet', { name: 'Ada' });
    await vi.waitFor(() => expect(root!.querySelectorAll('.prompt-message')).toHaveLength(2));
    expect([...root!.querySelectorAll('.prompt-message')].map((node) => node.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'userHi Ada', 'assistantHello Ada',
    ]);
  });

  it('loads completion choices and appends the next prompt page', async () => {
    await mountPanel();
    const input = root!.querySelector('input') as HTMLInputElement;
    input.value = 'A';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await nextTick();
    root!.querySelector('button.complete-argument')?.dispatchEvent(new MouseEvent('click'));
    await nextTick();

    expect(api.completePromptArgument).toHaveBeenCalledWith('https://prompt.example/mcp', [], 'greet', 'name', 'A', { arguments: { name: 'A' } });
    await vi.waitFor(() => expect(root!.querySelectorAll('button.completion-option')).toHaveLength(2));
    expect(root!.textContent).toContain('Ada');

    root!.querySelector('button.completion-option')?.dispatchEvent(new MouseEvent('click'));
    await nextTick();
    expect(input.value).toBe('Ada');

    root!.querySelector('button.load-more-prompts')?.dispatchEvent(new MouseEvent('click'));
    await nextTick();
    expect(api.listPromptsPage).toHaveBeenCalledWith('https://prompt.example/mcp', [], 'page-2');
  });
});
