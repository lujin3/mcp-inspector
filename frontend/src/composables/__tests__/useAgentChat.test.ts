import { beforeEach, expect, it, vi } from 'vitest';
import { saveModelProfile, type StreamEvent } from '../../api/agentApi';
import { useAgentChat } from '../useAgentChat';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke, Channel: class {} }));
const profile = { id: 'p', name: '测试', provider: 'open_ai' as const, model: 'm', endpoint: 'https://example.org' };
const config = { id: 's', name: 's', headerCount: 1, headerNames: ['Authorization'], headers: [{name:'Authorization', value:'abc'}], url:'https://mcp.example', timestamp:0 };
function deferred<T>() {
  let resolve!: (v:T) => void;
  const promise = new Promise<T>(r => { resolve = r; });
  return {resolve,promise};
}
beforeEach(() => { invoke.mockReset(); vi.unstubAllGlobals(); });
it('resolves a matching OAuth binding in the host without forwarding saved manual headers', async () => {
  vi.stubGlobal('localStorage', {getItem: () => JSON.stringify({configId:config.id, resource:config.url})});
  invoke.mockResolvedValueOnce({id:'chat',skipped:[]}).mockResolvedValueOnce('reply');
  const chat = useAgentChat();
  chat.profileId.value = 'p';
  chat.serverIds.value = [config.id];
  await chat.send('hello', [config]);
  expect(invoke.mock.calls[0][1].servers).toEqual([{configId:'s',url:config.url,headers:[],oauth:true}]);
});
it('keeps the model key out of profile metadata', async () => {
  await saveModelProfile(profile, 'key');
  const {id,...settings} = profile;
  expect(invoke).toHaveBeenCalledWith('save_model_profile', {id,profile:settings,apiKey:'key'});
});
it('isolates selected servers, replaces call snapshots, and ignores completed channel messages', async () => {
  const result = deferred<string>();
  let emit!: (event:StreamEvent) => void;
  invoke.mockImplementation((cmd,args) => {
    if (cmd === 'list_model_profiles') return [profile];
    if (cmd === 'probe_agent_mcp') return;
    if (cmd === 'start_agent_chat') return {id:'chat', skipped:[]};
    emit = args.onEvent.onmessage;
    return result.promise;
  });
  const chat = useAgentChat();
  await chat.load();
  chat.serverIds.value = ['s'];
  const pending = chat.send('hello', [config,{...config,id:'other'}]);
  await vi.waitFor(() => expect(emit).toBeDefined());
  expect(invoke).toHaveBeenCalledWith('start_agent_chat',{profileId:'p', servers:[{configId:'s',url:config.url,headers:[{name:'Authorization',value:'Bearer abc'}],oauth:false}]});
  const record = {callId:'1',binding:'b',tool:'t',serverConfigId:'s',sessionGeneration:1,arguments:{},result:null,status:'proposed' as const};
  emit({generation:1,update:{type:'calls',value:[record]}});
  emit({generation:1,update:{type:'calls',value:[{...record,status:'succeeded'}]}});
  emit({generation:1,update:{type:'text',value:'partial'}});
  expect(chat.turns.value[0].text).toBe('partial');
  result.resolve('final');
  await pending;
  emit({generation:1,update:{type:'text',value:'late'}});
  expect(chat.turns.value[0]).toMatchObject({text:'final',calls:[{status:'succeeded'}]});
});
it('closes a late start without sending or disturbing a separate chat', async () => {
  const delayed = deferred<{id:string;skipped:string[]}>();
  invoke.mockImplementationOnce(() => delayed.promise).mockResolvedValueOnce({id:'other-chat',skipped:[]}).mockResolvedValueOnce('reply');
  const first = useAgentChat(), other = useAgentChat();
  first.profileId.value = other.profileId.value = 'p';
  const send = first.send('old', []);
  await first.reset();
  await other.send('new', []);
  delayed.resolve({id:'obsolete',skipped:[]});
  await send;
  expect(invoke).toHaveBeenCalledWith('close_agent_chat',{chatId:'obsolete'});
  expect(first.turns.value).toEqual([]);
  expect(other.turns.value[0].text).toBe('reply');
  expect(invoke.mock.calls.filter(([c]) => c === 'send_agent_chat')).toHaveLength(1);
});
