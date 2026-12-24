// @vitest-environment jsdom
import { createApp, nextTick, type App } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ModelProfiles from '../ModelProfiles.vue';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
const endpoint = 'https://example.invalid/v1';
const profile = { id: '1', name: 'Gateway', model: 'manual', endpoint, provider: 'open_ai' };
let app: App, root: HTMLElement;
const discover = 'discover_profile_models', test = 'test_profile_model';
async function click(label: string) {
  const button = [...root.querySelectorAll('button')].find(b => b.textContent === label);
  expect(button, label).toBeDefined();
  button!.click(); await nextTick();
}
async function fill(name: string, value: string) {
  const el = root.querySelector<HTMLInputElement | HTMLSelectElement>(`[name="${name}"]`)!;
  el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input'));
  await nextTick();
}
async function settle() { await vi.runAllTimersAsync(); await nextTick(); }
beforeEach(async () => {
  vi.useFakeTimers();
  invoke.mockReset().mockImplementation(async cmd => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === discover) return ['found'];
    if (cmd === test) return { provider: 'responses', elapsedMs: 17 };
    if (cmd === 'save_model_profile') return { memoryOnly: false };
  });
  root = document.createElement('div'); document.body.append(root); app = createApp(ModelProfiles); app.mount(root); await settle();
});
afterEach(() => { app.unmount(); root.remove(); vi.useRealTimers(); });

it('discovers with the stored key, tests only on demand and saves the verified protocol', async () => {
  await click('编辑'); await settle();
  const args = { id: '1', endpoint, apiKey: null, protocol: null };
  expect(invoke).toHaveBeenCalledWith(discover, args);
  root.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!.click(); await nextTick();
  const found = [...root.querySelectorAll<HTMLElement>('[role="option"]')].find(node=>node.textContent?.includes('found'));
  expect(found).toBeDefined(); found!.click(); await nextTick();
  expect(root.querySelector<HTMLInputElement>('[name="model"]')!.value).toBe('found');
  expect(invoke.mock.calls.some(([cmd]) => cmd === test)).toBe(false);
  await fill('model', 'found'); await click('测试模型'); await settle();
  expect(invoke).toHaveBeenCalledWith(test, { ...args, model: 'found' });
  expect(root.textContent).toContain('17');
  await click('保存'); await settle();
  expect(invoke).toHaveBeenCalledWith('save_model_profile', {
    id: '1', apiKey: null, profile: { name: 'Gateway', endpoint, model: 'found', provider: 'responses' }
  });
});

it('ignores obsolete discovery and test results and requires a new key on endpoint change', async () => {
  let listDone!: (v: string[]) => void, testDone!: (v: unknown) => void;
  await click('编辑'); await settle();
  invoke.mockImplementationOnce(() => new Promise(resolve => { listDone = resolve; }));
  await click('刷新列表');
  invoke.mockImplementationOnce(() => new Promise(resolve => { testDone = resolve; }));
  await click('测试模型');
  await fill('endpoint', endpoint + '/other');
  listDone(['obsolete']); testDone({ provider: 'responses', elapsedMs: 987 }); await settle();
  expect(root.textContent).not.toContain('987'); expect(root.querySelector('[aria-haspopup="listbox"]')).toBeNull();
  expect(root.querySelector<HTMLInputElement>('input[type=password]')?.required).toBe(true);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === discover)).toHaveLength(2);
  await fill('apiKey', 'temporary'); await settle();
  expect(invoke).toHaveBeenCalledWith(discover, { id: '1', endpoint: endpoint + '/other', apiKey: 'temporary', protocol: null });
  await click('取消'); expect(root.textContent).toContain('放弃未保存的修改'); await click('放弃修改'); await click('添加模型');
  expect(root.querySelector<HTMLInputElement>('input[type=password]')?.value).toBe('');
});

it('explains credential failures without exposing provider diagnostics', async () => {
  await click('编辑'); await settle();
  invoke.mockRejectedValueOnce('模型端点返回 HTTP 401');
  await click('测试模型'); await settle();
  expect(root.textContent).toContain('认证失败');
});

it.each([
  [endpoint, '', 'open_ai'], [endpoint+'/responses/', '', 'responses'],
  [endpoint+'/messages', '', 'anthropic'], [endpoint, 'responses', 'responses'],
])('allows manual save without successful discovery: %s %s', async (url, override, provider) => {
  await click('添加模型'); await fill('name', 'Manual'); await fill('endpoint', url);
  invoke.mockRejectedValueOnce(new Error('sensitive raw body'));
  await fill('apiKey', 'temporary'); await settle();
  expect(root.textContent).not.toContain('sensitive raw body');
  await fill('model', 'custom'); await fill('protocol', override);
  await click('保存'); await settle();
  expect(invoke).toHaveBeenCalledWith('save_model_profile', {
    id: null, apiKey: 'temporary', profile: { name: 'Manual', endpoint: url, model: 'custom', provider }
  });
});
