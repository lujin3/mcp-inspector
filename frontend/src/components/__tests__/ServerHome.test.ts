// @vitest-environment jsdom
import { createApp, h, nextTick, reactive, ref } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ServerHome from '../ServerHome.vue';
import type { ConnectionConfigSummary, ConnectionStatus, HeaderPair } from '@/types';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement;
afterEach(() => { app?.unmount(); root?.remove(); });

const profile = (id: string, name: string, url: string, headers: HeaderPair[] = []): ConnectionConfigSummary => ({
  id, name, url, headerCount: headers.length, headerNames: headers.map((item) => item.name), headers, timestamp: 1,
});

async function mountHome(configs = reactive<ConnectionConfigSummary[]>([]), statuses = reactive<Record<string, ConnectionStatus>>({}), errors = reactive<Record<string, string>>({}), actionError = ref('')) {
  const events = { open: vi.fn(), save: vi.fn(), move: vi.fn(), delete: vi.fn(), disconnect: vi.fn() };
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ setup: () => () => h(ServerHome, { configs, statuses, errors, actionError: actionError.value, onOpen: events.open, onSave: events.save, onMove: events.move, onDelete: events.delete, onDisconnect: events.disconnect }) });
  app.mount(root); await nextTick();
  return { configs, statuses, errors, events };
}
const button = (text: string) => [...root.querySelectorAll('button')].find((item) => item.textContent?.includes(text)) as HTMLButtonElement | undefined;
const type = async (selector: string, value: string) => {
  const input = root.querySelector(selector) as HTMLInputElement;
  input.value = value; input.dispatchEvent(new Event('input')); await nextTick();
};

describe('ServerHome', () => {
  it('renders all profiles, distinct same-address cards and empty search recovery without connecting', async () => {
    const configs = reactive([profile('a', 'Alpha', 'https://same.test/mcp'), profile('b', 'Beta', 'https://same.test/mcp')]);
    const { events } = await mountHome(configs);
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);
    expect(root.textContent).toContain('Alpha'); expect(root.textContent).toContain('Beta'); expect(root.textContent).toContain('未连接');
    await type('#server-search', 'beta');
    expect(root.querySelectorAll('.server-card')).toHaveLength(1);
    await type('#server-search', 'missing'); expect(root.textContent).toContain('没有匹配的服务器');
    button('清空搜索')!.click(); await nextTick();
    expect(root.querySelectorAll('.server-card')).toHaveLength(2);
    expect(events.open).not.toHaveBeenCalled();
  });

  it('shows first-use guidance and allows opening a card via its separate button', async () => {
    const { events } = await mountHome();
    expect(root.textContent).toContain('还没有服务器');
    app?.unmount(); root?.remove();
    const next = await mountHome(reactive([profile('a', 'A', 'https://a.test/mcp')]));
    root.querySelector<HTMLButtonElement>('.card-open')!.click();
    expect(next.events.open).toHaveBeenCalledWith('a');
  });

  it('validates and emits forms, enforces capacity, and treats menu controls separately', async () => {
    const configs = reactive(Array.from({ length: 10 }, (_, i) => profile(String(i), `S${i}`, `https://s${i}.test/mcp`)));
    const { events } = await mountHome(configs);
    button('添加 Server')!.click(); await nextTick();
    await type('#form-url', 'https://new.test/mcp'); root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(root.textContent).toContain('配置数量已达上限'); expect(events.open).not.toHaveBeenCalled();
    button('取消')!.click(); await nextTick();
    root.querySelectorAll<HTMLButtonElement>('.menu-button')[1]!.click(); await nextTick();
    button('上移')!.click(); expect(events.move).toHaveBeenCalledWith('1', 0); expect(events.open).not.toHaveBeenCalled();
    root.querySelectorAll<HTMLButtonElement>('.menu-button')[0]!.click(); await nextTick();
    button('查看详情')!.click(); await nextTick();
    expect(root.textContent).toContain('传输：Streamable HTTP'); expect(events.open).not.toHaveBeenCalled();
    button('关闭')!.click(); await nextTick();
    await type('#server-search', 'S1'); expect(button('上移')?.disabled ?? true).toBe(true);
  });

  it('edits custom header names and values, keeps delete confirmation and exposes cleanup retry', async () => {
    const error = ref('');
    const initialHeaders = [{ name: 'X-Project', value: 'alpha' }];
    const { events } = await mountHome(reactive([profile('a', 'A', 'https://a.test/mcp', initialHeaders)]), reactive({}), reactive({ a: '授权清理失败' }), error);
    root.querySelector<HTMLButtonElement>('.menu-button')!.click(); await nextTick(); button('编辑')!.click(); await nextTick();
    expect(root.querySelector<HTMLInputElement>('.form-header-name')!.value).toBe('X-Project');
    expect(root.querySelector<HTMLInputElement>('.form-header-value')!.value).toBe('alpha');

    await type('.form-header-name', '');
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(root.textContent).toContain('请填写请求头名称');
    expect(events.save).not.toHaveBeenCalled();
    await type('.form-header-name', 'X-Project');

    button('添加请求头')!.click(); await nextTick();
    const names = root.querySelectorAll<HTMLInputElement>('.form-header-name');
    const values = root.querySelectorAll<HTMLInputElement>('.form-header-value');
    names[1]!.value = 'Authorization'; names[1]!.dispatchEvent(new Event('input'));
    values[1]!.value = 'Bearer custom-token'; values[1]!.dispatchEvent(new Event('input'));
    await nextTick();
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(events.save).toHaveBeenCalledWith({
      id: 'a', name: 'A', url: 'https://a.test/mcp',
      headers: [{ name: 'X-Project', value: 'alpha' }, { name: 'Authorization', value: 'Bearer custom-token' }],
    });

    root.querySelector<HTMLButtonElement>('.menu-button')!.click(); await nextTick(); button('查看详情')!.click(); await nextTick();
    expect(root.textContent).toContain('X-Project: alpha');
    button('关闭')!.click(); await nextTick();
    root.querySelector<HTMLButtonElement>('.menu-button')!.click(); await nextTick(); button('删除')!.click(); await nextTick();
    button('确认删除')!.click(); expect(events.delete).toHaveBeenCalledWith('a');
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('授权清理失败');
  });
  it('shows stored statuses and explicit errors without probing profiles', async () => {
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp'), profile('b', 'Beta', 'https://beta.test/mcp'), profile('c', 'Gamma', 'https://gamma.test/mcp')]);
    const statuses = reactive<Record<string, ConnectionStatus>>({ a: 'connected', b: 'connecting', c: 'error' });
    const errors = reactive<Record<string, string>>({ c: '连接被拒绝，凭据已脱敏' });
    await mountHome(configs, statuses, errors);
    expect(root.textContent).toContain('已连接'); expect(root.textContent).toContain('连接中'); expect(root.textContent).toContain('连接失败');
    expect(root.textContent).toContain('凭据已脱敏');
    expect(root.querySelectorAll('.server-card')).toHaveLength(3);
  });

  it('rejects invalid input, discards cancelled edits, and supports keyboard-style menu activation without opening', async () => {
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp')]);
    const { events } = await mountHome(configs);
    button('添加 Server')!.click(); await nextTick();
    await type('#form-name', 'Broken'); await type('#form-url', 'ftp://invalid.test');
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(root.textContent).toContain('有效的 HTTP 或 HTTPS'); expect(events.save).not.toHaveBeenCalled();
    button('取消')!.click(); await nextTick();
    expect(root.querySelector('form')).toBeNull(); expect(events.open).not.toHaveBeenCalled();

    const menu = root.querySelector<HTMLButtonElement>('.menu-button')!;
    menu.focus();
    menu.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); await nextTick();
    expect(events.open).not.toHaveBeenCalled();
    const edit = button('编辑')!; edit.focus();
    edit.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); await nextTick();
    await type('#form-name', 'Changed');
    button('取消')!.click(); await nextTick();
    expect(events.save).not.toHaveBeenCalled(); expect(events.open).not.toHaveBeenCalled();
  });

  it('keeps failed delete confirmation retryable and never opens the card from menu controls', async () => {
    const actionError = ref('');
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp'), profile('b', 'Beta', 'https://beta.test/mcp')]);
    const { events } = await mountHome(configs, reactive({}), reactive({}), actionError);
    root.querySelectorAll<HTMLButtonElement>('.menu-button')[1]!.click(); await nextTick();
    button('删除')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="确认删除"]')).toBeTruthy();
    button('取消')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="确认删除"]')).toBeNull(); expect(events.open).not.toHaveBeenCalled();

    root.querySelectorAll<HTMLButtonElement>('.menu-button')[1]!.click(); await nextTick();
    button('删除')!.click(); await nextTick();
    [...root.querySelector('[aria-label="确认删除"]')!.querySelectorAll('button')].find((item) => item.textContent?.includes('确认删除'))!.click();
    expect(events.delete).toHaveBeenCalledWith('b'); expect(events.open).not.toHaveBeenCalled();
    actionError.value = '授权清理失败，配置已保留；请重试删除。'; await nextTick();
    expect(root.textContent).toContain('授权清理失败');
    root.querySelectorAll<HTMLButtonElement>('.menu-button')[1]!.click(); await nextTick();
    button('删除')!.click(); await nextTick();
    expect(button('重试删除')).toBeTruthy();
    button('重试删除')!.click();
    expect(events.delete).toHaveBeenCalledTimes(2); expect(events.open).not.toHaveBeenCalled();
  });

  it('starts the server form with a default Authorization header and ignores it when left empty', async () => {
    const { events } = await mountHome();
    button('添加第一台服务器')!.click(); await nextTick();
    expect(root.querySelector<HTMLInputElement>('.form-header-name')!.value).toBe('Authorization');
    expect(root.querySelector<HTMLInputElement>('.form-header-value')!.value).toBe('');
    await type('#form-name', 'Plain');
    await type('#form-url', 'https://plain.test/mcp');
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(events.save).toHaveBeenCalledWith({ name: 'Plain', url: 'https://plain.test/mcp', headers: [] });
  });

});
