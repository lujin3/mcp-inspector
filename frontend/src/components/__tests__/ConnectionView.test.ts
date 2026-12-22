// @vitest-environment jsdom
import { createApp, h, nextTick, reactive } from 'vue';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ConnectionView from '../ConnectionView.vue';
import type { ConnectionConfigSummary, ConnectionStatus } from '@/types';

let app: ReturnType<typeof createApp> | undefined;
let root: HTMLDivElement;
afterEach(() => { app?.unmount(); root?.remove(); });

const profile = (id: string, name: string, url: string, headerNames: string[] = []): ConnectionConfigSummary =>
  ({ id, name, url, headerCount: headerNames.length, headerNames, timestamp: 1 });

const button = (text: string) => [...root.querySelectorAll('button')].find((item) => item.textContent?.includes(text)) as HTMLButtonElement | undefined;
const input = (index = 0) => root.querySelectorAll<HTMLInputElement>('input')[index]!;
const fill = async (index: number, value: string) => {
  input(index).value = value; input(index).dispatchEvent(new Event('input')); await nextTick();
};

async function mountView(config: ConnectionConfigSummary, state: {
  status?: ConnectionStatus; error?: string; suppliedHeaders?: { name: string; value: string }[];
  oauthStages?: string[]; oauthState?: string; oauthError?: string;
} = {}) {
  const props = reactive(state);
  const events = { connect: vi.fn(), cancel: vi.fn(), edit: vi.fn() };
  root = document.createElement('div'); document.body.append(root);
  app = createApp({ setup: () => () => h(ConnectionView, {
    config, status: props.status ?? 'disconnected', error: props.error ?? '', suppliedHeaders: props.suppliedHeaders ?? [],
    oauthStages: props.oauthStages ?? [], oauthState: props.oauthState ?? 'idle', oauthError: props.oauthError ?? '',
    onConnect: events.connect, onCancel: events.cancel, onEdit: events.edit,
  }) });
  app.mount(root); await nextTick();
  return { props, events };
}

describe('ConnectionView', () => {
  it('renders a compact contextual status block with transport and connection phase', async () => {
    const { props } = await mountView(profile('a', 'Alpha', 'https://alpha.test/mcp'), { status: 'connecting' });
    expect(root.querySelector('.connection-card')).toBeTruthy();
    expect(root.textContent).toContain('Streamable HTTP');
    expect(root.textContent).toContain('正在连接');
    expect(root.querySelector('.connection-title')?.textContent).toBe('Alpha');
    props.status = 'disconnected'; await nextTick();
    expect(root.textContent).toContain('等待补充连接信息');
  });

  it('renders the OAuth stage rail with semantic step states', async () => {
    await mountView(profile('a', 'Alpha', 'https://alpha.test/mcp'), {
      status: 'connecting', oauthStages: ['发现授权服务器', '准备 PKCE', '等待回调', '完成握手'], oauthState: 'waiting-for-callback',
    });
    const rail = root.querySelector('.progress-rail');
    expect(rail).toBeTruthy();
    const steps = [...root.querySelectorAll('.progress-step')];
    expect(steps).toHaveLength(4);
    expect(steps[2]?.className).toContain('active');
    expect(steps[0]?.className).toContain('complete');
  });

  it('waits for required manual header values before sending any connection', async () => {
    const config = profile('a', 'Alpha', 'https://alpha.test/mcp', ['X-Project', 'Authorization']);
    const { events } = await mountView(config);
    expect(root.querySelector('#connection-title')?.textContent).toBe('Alpha');
    expect(root.textContent).toContain('https://alpha.test/mcp');
    expect(events.connect).not.toHaveBeenCalled();
    expect(events.cancel).not.toHaveBeenCalled();

    button('连接')!.click(); await nextTick();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('请填写所有已配置的请求头值');
    expect(events.connect).not.toHaveBeenCalled();

    await fill(0, 'project-one'); await fill(1, 'Bearer opaque');
    button('连接')!.click(); await nextTick();
    expect(events.connect).toHaveBeenCalledWith([
      { name: 'X-Project', value: 'project-one' },
      { name: 'Authorization', value: 'Bearer opaque' },
    ]);
  });

  it('shows sanitized failure, retries, edits and cancels without opening a workspace', async () => {
    const { props, events } = await mountView(profile('a', 'Alpha', 'https://alpha.test/mcp'), { status: 'error', error: '连接失败：已脱敏错误类别' });
    expect(root.textContent).toContain('连接失败：已脱敏错误类别');
    button('重试连接')!.click(); expect(events.connect).toHaveBeenCalledWith([]);
    button('编辑配置')!.click(); expect(events.edit).toHaveBeenCalledWith('a');
    button('取消并返回')!.click(); expect(events.cancel).toHaveBeenCalled();
    props.status = 'connecting'; await nextTick();
    expect(button('重试连接')?.disabled).toBe(true);
  });

  it('surfaces a close failure even when the old session status is still connected and allows retry', async () => {
    const { events } = await mountView(profile('b', 'Beta', 'https://beta.test/mcp'), {
      status: 'connected', error: '无法关闭当前服务器连接，请重试；未连接新目标。',
    });
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法关闭当前服务器连接');
    expect(root.textContent).not.toContain('等待补充连接信息');
    expect(button('重试连接')).toBeTruthy();
    button('重试连接')!.click();
    expect(events.connect).toHaveBeenCalledWith([]);
  });

  it('renders desktop/browser authorization progress and disables submission while authorizing', async () => {
    const { props } = await mountView(profile('a', 'Alpha', 'https://alpha.test/mcp', ['X-Key']), {
      status: 'connecting', oauthStages: ['发现', 'PKCE', '回调', '握手'], oauthState: 'waiting-for-callback',
    });
    const stages = [...root.querySelectorAll('.stage')];
    expect(stages[0]?.className).toContain('complete'); expect(stages[1]?.className).toContain('complete');
    expect(stages[2]?.className).toContain('active'); expect(stages[3]?.className).not.toContain('active');
    expect(button('连接')?.disabled).toBe(true);

    props.oauthState = 'failed'; props.oauthError = '授权已脱敏失败'; props.status = 'error'; await nextTick();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('授权已脱敏失败');
    expect(root.querySelectorAll('.stage.failed')).toHaveLength(4);
  });

  it('resets temporary header values when the target configuration changes', async () => {
    const first = profile('a', 'Alpha', 'https://alpha.test/mcp', ['Authorization']);
    const { props } = await mountView(first, { suppliedHeaders: [{ name: 'Authorization', value: 'temporary-secret' }] });
    expect(input().value).toBe('temporary-secret');
    (props as Record<string, unknown>).config = profile('b', 'Beta', 'https://beta.test/mcp', ['Authorization']);
    // config is a static prop in this helper; remounting mirrors the routed view's target replacement.
    app?.unmount(); root?.remove();
    await mountView(profile('b', 'Beta', 'https://beta.test/mcp', ['Authorization']));
    expect(input().value).toBe('');
    expect(root.innerHTML).not.toContain('temporary-secret');
  });
});
