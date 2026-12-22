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
  const events = { open: vi.fn(), save: vi.fn(), delete: vi.fn(), disconnect: vi.fn() };
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ setup: () => () => h(ServerHome, { configs, statuses, errors, actionError: actionError.value, onOpen: events.open, onSave: events.save, onDelete: events.delete, onDisconnect: events.disconnect }) });
  app.mount(root); await nextTick();
  return { configs, statuses, errors, events };
}
const button = (text: string) => [...root.querySelectorAll('button')].find((item) => item.textContent?.includes(text)) as HTMLButtonElement | undefined;
const type = async (selector: string, value: string) => {
  const input = root.querySelector(selector) as HTMLInputElement;
  input.value = value; input.dispatchEvent(new Event('input')); await nextTick();
};

describe('ServerHome', () => {
  it('renders the workbench homepage hierarchy with per-card status and a single main action', async () => {
    const configs = reactive([
      profile('a', 'Alpha', 'https://alpha.test/mcp'),
      profile('b', 'Beta', 'https://beta.test/mcp', [{ name: 'Authorization', value: '' }]),
    ]);
    const statuses = reactive<Record<string, ConnectionStatus>>({ a: 'connected', b: 'disconnected' });
    await mountHome(configs, statuses);
    expect(root.querySelector('#server-home-title')?.textContent).toBe('服务器');
    expect(root.textContent).toContain('添加服务器');
    const grid = root.querySelector('.server-grid');
    expect(grid).toBeTruthy();
    expect(root.querySelectorAll('.server-card .card-main')).toHaveLength(2);

    const alpha = root.querySelectorAll('.server-card')[0];
    expect(alpha.textContent).toContain('https://alpha.test/mcp');
    expect(alpha.textContent).toContain('Streamable HTTP');
    expect(alpha.textContent).toContain('已连接');
    expect(alpha.textContent).toContain('打开工作区');
    expect(alpha.querySelector('.status-dot.connected')).toBeTruthy();

    const beta = root.querySelectorAll('.server-card')[1];
    expect(beta.textContent).toContain('未连接');
    expect(beta.textContent).toContain('连接');
    expect(beta.querySelector('.status-dot')).toBeTruthy();
  });

  it('renders card-level connection context for connecting and error states', async () => {
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp')]);
    const statuses = reactive<Record<string, ConnectionStatus>>({ a: 'connecting' });
    const errors = reactive<Record<string, string>>({ a: '握手超时' });
    const { events } = await mountHome(configs, statuses, errors);
    const card = root.querySelector('.server-card')!;
    expect(card.textContent).toContain('连接中');
    expect(card.querySelector('.status-dot.connecting')).toBeTruthy();
    expect(card.textContent).not.toContain('握手超时');

    statuses.a = 'error';
    await nextTick();
    expect(card.textContent).toContain('连接超时');
    expect(card.querySelector('.status-dot.error')).toBeTruthy();
    expect(card.textContent).not.toContain('握手超时');
    expect(events.open).not.toHaveBeenCalled();
  });

  it.each([['HTTP 401 Unauthorized', '认证失败'], ['HTTP 403 Forbidden', '无访问权限'], ['request timed out', '连接超时'], ['offline', '连接失败']])('summarizes %s without exposing the raw message', async (raw, label) => {
    await mountHome(reactive([profile('a', 'Alpha', 'https://a.test/mcp')]), reactive<Record<string, ConnectionStatus>>({ a: 'error' }), reactive({ a: raw }));
    expect(root.querySelector('[aria-label="查看错误详情"]')?.textContent).toContain(label);
    expect(root.querySelector('.server-card')?.textContent).not.toContain(raw);
  });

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
    button('添加服务器')!.click(); await nextTick();
    await type('#form-url', 'https://new.test/mcp'); root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(root.textContent).toContain('配置数量已达上限'); expect(events.open).not.toHaveBeenCalled();
    button('取消')!.click(); await nextTick();
  });

  it('toggles the sensitive value and its button label together', async () => {
    await mountHome(reactive([profile('a', 'Alpha', 'https://a.test/mcp', [{ name: 'Authorization', value: 'example' }])]));
    root.querySelector<HTMLButtonElement>('.edit-button')!.click(); await nextTick();
    const toggle = root.querySelector<HTMLButtonElement>('.toggle-value')!;
    const input = root.querySelector<HTMLInputElement>('.form-header-value')!;
    for (const [label, type] of [['显示', 'password'], ['隐藏', 'text'], ['显示', 'password']]) {
      expect(toggle.textContent).toBe(label);
      expect(input.type).toBe(type);
      expect(input.value).toBe('example');
      toggle.click(); await nextTick();
    }
  });

  it('edits custom header names and values, keeps delete confirmation and exposes cleanup retry', async () => {
    const error = ref('');
    const initialHeaders = [{ name: 'X-Project', value: 'alpha' }];
    const { events } = await mountHome(reactive([profile('a', 'A', 'https://a.test/mcp', initialHeaders)]), reactive({}), reactive({ a: '授权清理失败' }), error);
    root.querySelector<HTMLButtonElement>('.edit-button')!.click(); await nextTick();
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

    root.querySelector<HTMLButtonElement>('.edit-button')!.click(); await nextTick();
    expect(root.querySelector<HTMLInputElement>('.form-header-value')!.value).toBe('alpha');
    button('删除服务器')!.click(); await nextTick();
    button('确认删除')!.click(); expect(events.delete).toHaveBeenCalledWith('a');
    error.value = '授权清理失败'; await nextTick();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('授权清理失败');
  });
  it('shows stored statuses and explicit errors without probing profiles', async () => {
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp'), profile('b', 'Beta', 'https://beta.test/mcp'), profile('c', 'Gamma', 'https://gamma.test/mcp')]);
    const statuses = reactive<Record<string, ConnectionStatus>>({ a: 'connected', b: 'connecting', c: 'error' });
    const errors = reactive<Record<string, string>>({ c: '连接被拒绝，凭据已脱敏' });
    await mountHome(configs, statuses, errors);
    expect(root.textContent).toContain('已连接'); expect(root.textContent).toContain('连接中'); expect(root.textContent).toContain('连接失败');
    expect(root.textContent).not.toContain('凭据已脱敏');
    const dialog = root.querySelector('dialog')!;
    dialog.showModal = vi.fn();
    root.querySelector<HTMLButtonElement>('[aria-label="查看错误详情"]')!.click();
    await nextTick(); await nextTick();
    expect(dialog.showModal).toHaveBeenCalledOnce();
    expect(dialog.querySelector('pre')?.textContent).toBe(errors.c);
    expect(root.querySelectorAll('.server-card')).toHaveLength(3);
  });

  it('rejects invalid input, discards cancelled edits, and supports keyboard-style menu activation without opening', async () => {
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp')]);
    const { events } = await mountHome(configs);
    button('添加服务器')!.click(); await nextTick();
    await type('#form-name', 'Broken'); await type('#form-url', 'ftp://invalid.test');
    root.querySelector('form')!.dispatchEvent(new Event('submit')); await nextTick();
    expect(root.textContent).toContain('有效的 HTTP 或 HTTPS'); expect(events.save).not.toHaveBeenCalled();
    button('取消')!.click(); await nextTick();
    expect(root.querySelector('form')).toBeNull(); expect(events.open).not.toHaveBeenCalled();

    const menu = root.querySelector<HTMLButtonElement>('.edit-button')!;
    menu.focus();
    menu.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 })); await nextTick();
    await type('#form-name', 'Changed');
    button('取消')!.click(); await nextTick();
    expect(events.save).not.toHaveBeenCalled(); expect(events.open).not.toHaveBeenCalled();
  });

  it('keeps failed delete confirmation retryable and never opens the card from menu controls', async () => {
    const actionError = ref('');
    const configs = reactive([profile('a', 'Alpha', 'https://alpha.test/mcp'), profile('b', 'Beta', 'https://beta.test/mcp')]);
    const { events } = await mountHome(configs, reactive({}), reactive({}), actionError);
    root.querySelectorAll<HTMLButtonElement>('.edit-button')[1]!.click(); await nextTick();
    button('删除')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="确认删除"]')).toBeTruthy();
    button('取消')!.click(); await nextTick();
    expect(root.querySelector('[aria-label="确认删除"]')).toBeNull(); expect(events.open).not.toHaveBeenCalled();

    expect(root.querySelector('[aria-label="编辑服务器"]')).toBeTruthy();
    button('删除')!.click(); await nextTick();
    [...root.querySelector('[aria-label="确认删除"]')!.querySelectorAll('button')].find((item) => item.textContent?.includes('确认删除'))!.click();
    expect(events.delete).toHaveBeenCalledWith('b'); expect(events.open).not.toHaveBeenCalled();
    actionError.value = '授权清理失败，配置已保留；请重试删除。'; await nextTick();
    expect(root.textContent).toContain('授权清理失败');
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
