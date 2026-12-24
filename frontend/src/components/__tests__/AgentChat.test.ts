// @vitest-environment jsdom
import { createApp, nextTick } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import AgentChat from '../AgentChat.vue';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ Channel: class {}, invoke }));
const profile = { id: 'p1', name: '测试模型', provider: 'open_ai', model: 'demo', endpoint: 'https://model.example/v1' };
const configs = [{ id: 'alpha', name: '资料库', url: 'https://alpha.example/mcp', headerNames: [], headerCount: 0, timestamp: 1 }];
let app: ReturnType<typeof createApp>;
const root = document.createElement('div');
async function mount() {
  document.body.append(root);
  app = createApp(AgentChat, { configs });
  app.mount(root);
  await vi.waitFor(() => expect(root.textContent).toContain(profile.name));
}
afterEach(() => { app?.unmount(); root.remove(); localStorage.clear(); invoke.mockReset(); vi.unstubAllGlobals(); });

it('通过 IPC 加载模型，发送前显示端点和工具数据范围', async () => {
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  invoke.mockImplementation(async (cmd) => {
    if (cmd === 'list_model_profiles') return [profile];
    throw new Error('unexpected IPC: ' + cmd);
  });
  await mount();
  expect(root.textContent).toContain(new URL(profile.endpoint).host);
  expect(root.textContent).toContain('工具可被自动调用');
  expect(root.textContent).toContain(configs[0].name);
  expect(root.querySelector('button[type="submit"]')?.hasAttribute('disabled')).toBe(true);
});

it('将同轮成功和失败调用按 ID 显示，并发送所选模型和服务器', async () => {
  const second = { ...profile, id:'p2', name:'另一个模型' };
  invoke.mockImplementation(async (command, args) => {
    if (command === 'list_model_profiles') return [profile, second];
    if (command === 'probe_agent_mcp') return;
    if (command === 'start_agent_chat') return {id:'independent-id', skipped:[]};
    if (command === 'close_agent_chat') return;
    if (command !== 'send_agent_chat') throw new Error('unexpected IPC');
    const base = { binding:'alias', tool:'lookup', serverConfigId:'alpha', sessionGeneration:1 };
    args.onEvent.onmessage({generation:1,update:{type:'calls',value:[
      {...base,callId:'ok-1',arguments:{q:'first'},status:'succeeded',result:{content:'found'}},
      {...base,callId:'err-2',arguments:{q:'second'},status:'failed',result:{kind:'protocol_error',code:-32602}}
    ]}});
    return '两个调用均已返回';
  });
  await mount();
  root.querySelector<HTMLButtonElement>('[aria-haspopup=listbox]')!.click();
  await nextTick();
  const menu=root.querySelector('[role=listbox]')!;
  for(const key of ['ArrowDown','Enter']) menu.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
  await nextTick();
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  const question = root.querySelector('textarea')!;
  question.value = '查两项'; question.dispatchEvent(new Event('input'));
  await nextTick();
  question.form!.dispatchEvent(new Event('submit', {cancelable:true}));
  await vi.waitFor(() => expect(root.textContent).toContain('两个调用均已返回'));
  expect(invoke).toHaveBeenCalledWith('start_agent_chat',{profileId:'p2',servers:[
    {configId:'alpha',url:configs[0].url,headers:[],oauth:false}
  ]});
  expect(invoke).toHaveBeenCalledWith('send_agent_chat',expect.objectContaining({chatId:'independent-id',prompt:'查两项'}));
  const calls = [...root.querySelectorAll('article .call')].map(node => node.textContent);
  expect(calls).toHaveLength(2);
  for (const part of ['资料库','lookup','ok-1','成功','first','found']) expect(calls[0]).toContain(part);
  for (const part of ['资料库','lookup','err-2','失败','second','protocol_error','-32602']) expect(calls[1]).toContain(part);
  expect(calls[1]).not.toContain('found');
});

async function ask(text: string) {
  const input = root.querySelector('textarea')!;
  input.value = text;
  input.dispatchEvent(new Event('input'));
  await nextTick();
  input.form!.dispatchEvent(new Event('submit', {cancelable:true}));
}
it('停止指定运行，保留结果未知的记录，并在同一对话追问', async () => {
  let stopped!: () => void;
  invoke.mockImplementation(async (cmd, args) => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') return;
    if (cmd === 'start_agent_chat') return {id:'c', skipped:[]};
    if (cmd === 'stop_agent_chat') { stopped(); return true; }
    if (cmd !== 'send_agent_chat') return;
    const event = (type: string, value: unknown) => args.onEvent.onmessage({generation:7,update:{type,value}});
    event('started',1);
    if (args.prompt === '追问') return '直接回答';
    await new Promise<void>(resolve => { stopped = resolve; });
    event('calls',[{callId:'r7',tool:'lookup',serverConfigId:'alpha',arguments:{},status:'outcome_unknown'}]);
    throw 'stopped';
  });
  await mount();
  expect(root.textContent).toContain(new URL(profile.endpoint).host);
  expect(root.textContent).not.toMatch(/审批|批准|自动执行模式/);
  await ask('开始');
  const button = () => [...root.querySelectorAll('button')].find(b => b.textContent?.trim() === '停止');
  await vi.waitFor(() => expect(button()?.disabled).toBe(false));
  button()!.click();
  await vi.waitFor(() => expect(root.textContent).toContain('结果未知'));
  expect(invoke).toHaveBeenCalledWith('stop_agent_chat',{chatId:'c',generation:7});
  expect(root.textContent).toContain('已停止');
  await ask('追问');
  await vi.waitFor(() => expect(root.textContent).toContain('直接回答'));
  expect(invoke.mock.calls.filter(([c]) => c === 'start_agent_chat')).toHaveLength(1);
});
it.each([['model_connection_failed','模型连接'],['turn_limit','轮次上限']])('显示 %s 状态', async (code, expected) => {
  invoke.mockImplementation(async cmd => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') return;
    if (cmd === 'start_agent_chat') return {id:'c', skipped:[]};
    if (cmd === 'send_agent_chat') throw code;
  });
  await mount(); await ask('开始'); await vi.waitFor(() => expect(root.querySelector('[role=alert]')?.textContent).toContain(expected));
});

it('连接的服务器没有工具时显示空目录，而不禁用问答', async () => {
  invoke.mockImplementation(async (cmd,args) => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') return;
    if (cmd === 'start_agent_chat') return {id:'empty', skipped:[]};
    if (cmd === 'send_agent_chat') {
      args.onEvent.onmessage({generation:1,update:{type:'started',value:0}});
      return '不需要工具';
    }
  });
  await mount();
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  await ask('你好');
  await vi.waitFor(() => expect(root.textContent).toContain('不需要工具'));
  expect(root.textContent).toContain('工具目录为空');
});

it('新会话独立保留草稿；重启只读历史', async () => {
  invoke.mockImplementation(async cmd => cmd === 'list_model_profiles' ? [profile] : cmd === 'start_agent_chat' ? {id:'chat1', skipped:[]} : '历史回复');
  await mount(); await ask('检查历史'); await vi.waitFor(() => expect(root.textContent).toContain('历史回复'));
  root.querySelector<HTMLButtonElement>('[data-new-chat]')!.click(); await nextTick();
  expect(root.querySelector('textarea')!.value).toBe('');
  app.unmount(); invoke.mockClear(); await mount();
  root.querySelectorAll<HTMLButtonElement>('[data-thread]')[1].click(); await nextTick();
  expect(root.textContent).toContain('历史回复');
  expect(invoke.mock.calls.every(([cmd]) => cmd === 'list_model_profiles')).toBe(true);
});

it('输入法回车不发送；切换会话保留草稿',async()=>{
  invoke.mockImplementation(async cmd=>cmd==='list_model_profiles'?[profile]:undefined);
  await mount();
  const first=root.querySelector('textarea')!;
  first.value='尚未发送';first.dispatchEvent(new Event('input'));
  first.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',isComposing:true,bubbles:true}));
  root.querySelector<HTMLButtonElement>('[data-new-chat]')!.click();await nextTick();
  const second=root.querySelectorAll('textarea')[0];expect(second.value).toBe('');
  root.querySelectorAll<HTMLButtonElement>('[data-thread]')[1].click();await nextTick();
  expect(first.value).toBe('尚未发送');
  expect(invoke.mock.calls.every(([cmd])=>cmd==='list_model_profiles')).toBe(true);
});

it('预检失败保留勾选，可重试，也可直接发送普通消息', async () => {
  invoke.mockImplementation(async cmd => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') throw 'offline';
    if (cmd === 'start_agent_chat') return {id:'chat', skipped:[]};
    if (cmd === 'send_agent_chat') return '普通回复';
  });
  await mount();
  const box = root.querySelector<HTMLInputElement>('input[type=checkbox]')!;
  box.click();
  await vi.waitFor(() => expect(root.textContent).toContain('不可用'));
  expect(box.checked).toBe(true);
  expect([...root.querySelectorAll('button')].some(b=>b.textContent==='重试')).toBe(true);
  await ask('你好');
  await vi.waitFor(() => expect(root.textContent).toContain('普通回复'));
  expect(invoke).toHaveBeenCalledWith('start_agent_chat',{profileId:'p1',servers:[]});
});

it('预检尚未完成时发送，不等待慢服务，也不采用迟到的检查结果', async () => {
  let finish!: () => void;
  invoke.mockImplementation(async cmd => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') return new Promise<void>(r => { finish = r; });
    if (cmd === 'start_agent_chat') return {id:'chat', skipped:[]};
    if (cmd === 'send_agent_chat') return '直接回复';
  });
  await mount();
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  await vi.waitFor(() => expect(root.textContent).toContain('检查中'));
  await ask('你好');
  await vi.waitFor(() => expect(root.textContent).toContain('直接回复'));
  expect(invoke).toHaveBeenCalledWith('start_agent_chat',{profileId:'p1',servers:[]});
  finish();
  await nextTick();
  expect(root.textContent).toContain('本场对话未加载');
});

it('预检成功但挂载失败时显示实际挂载状态', async () => {
  invoke.mockImplementation(async cmd => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') return;
    if (cmd === 'start_agent_chat') return {id:'chat', skipped:['alpha']};
    if (cmd === 'send_agent_chat') return '模型回复';
  });
  await mount();
  root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
  await vi.waitFor(() => expect(root.querySelector('small[role=status]')?.textContent).toBe('可用'));
  await ask('你好');
  await vi.waitFor(() => expect(root.textContent).toContain('模型回复'));
  expect(root.textContent).toContain('本场对话未加载');
});

it('助手文本支持 Markdown，原始标签保持为文本', async()=>{
  invoke.mockImplementation(async cmd=>cmd==='list_model_profiles'?[profile]:cmd==='start_agent_chat'?{id:'markdown',skipped:[]}:'**重点** <i>原始标签</i>');
  await mount(); await ask('格式测试');
  await vi.waitFor(()=>expect(root.querySelector('.markdown strong')?.textContent).toBe('重点'));
  expect(root.querySelector('.markdown i')).toBeNull();
  expect(root.querySelector('.markdown')?.textContent).toContain('<i>原始标签</i>');
});

it('同名历史显示时间，删除前可取消', async()=>{
  invoke.mockImplementation(async cmd=>cmd==='list_model_profiles'?[profile]:undefined);
  await mount(); root.querySelector<HTMLButtonElement>('[data-new-chat]')!.click(); await nextTick();
  expect(root.querySelectorAll('[data-thread] small')).toHaveLength(2);
  root.querySelector<HTMLButtonElement>('[aria-label="更多对话操作"]')!.click(); await nextTick();
  root.querySelectorAll<HTMLButtonElement>('.menu button')[1].click(); await nextTick();
  expect(root.textContent).toContain('确认删除');
  root.querySelector<HTMLButtonElement>('.feedback button')!.click(); await nextTick();
  expect(root.querySelectorAll('[data-thread]')).toHaveLength(2);
});
