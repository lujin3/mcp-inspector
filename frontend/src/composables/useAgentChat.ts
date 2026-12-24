import { ref } from 'vue';
import type { ConnectionConfigSummary } from '../types';
import { closeAgentChat, probeAgentMcp, listModelProfiles, sendAgentChat, startAgentChat, stopAgentChat,
  type AgentServer, type ModelProfile } from '../api/agentApi';

import type { Turn } from './agentHistory';

function serverPayload(config: ConnectionConfigSummary): AgentServer {
  // This marker contains only config/resource metadata. The host resolves the grant.
  let oauth = false;
  try {
    const binding = JSON.parse(globalThis.localStorage?.getItem('mcp-inspector-oauth-binding') ?? 'null');
    oauth = binding?.configId === config.id && binding.resource === config.url;
  } catch { /* No stored binding. */ }
  const headers = oauth ? [] : (config.headers ?? []).map(h => ({name:h.name.trim(), value:h.value.trim()}))
    .filter(h => h.name && h.value)
    .map(h => h.name.toLowerCase() === 'authorization' && !/^[a-z][a-z0-9+.-]*\s/i.test(h.value)
      ? {...h, value:'Bearer ' + h.value} : h);
  return {configId:config.id, url:config.url, headers, oauth};
}

const messages: Record<string,string> = {
  history_endpoint_changed:'历史端点已更改，请新建对话', authentication_failed:'模型认证失败', model_connection_failed:'模型连接失败',
  turn_limit:'已达到对话轮次上限', stopped:'对话已停止',
};

export function useAgentChat() {
  const profiles = ref<ModelProfile[]>([]), profileId = ref(''), serverIds = ref<string[]>([]);
  const turns = ref<Turn[]>([]), busy = ref(false), started = ref(false), error = ref('');
  let chatId: string | null = null;
  const generation = ref<number | null>(null), stopping = ref(false), toolCount = ref<number | null>(null);
  let ticket = 0, loadId = 0;

  type Availability = 'checking' | 'ready' | 'offline' | 'skipped';
  const availability = ref<Record<string, Availability>>({});
  const probes = new Map<string, symbol>();
  async function checkServer(config: ConnectionConfigSummary) {
    const id = config.id;
    probes.delete(id);
    if (!serverIds.value.includes(id)) {
      delete availability.value[id];
      return;
    }
    const token = Symbol();
    probes.set(id, token);
    availability.value[id] = 'checking';
    try {
      await probeAgentMcp(serverPayload(config));
      if (probes.get(id) === token) availability.value[id] = 'ready';
    } catch {
      if (probes.get(id) === token) availability.value[id] = 'offline';
    }
  }

  async function load() {
    const id = ++loadId;
    try {
      const list = await listModelProfiles();
      if (id !== loadId) return;
      profiles.value = list;
      if (!started.value && !busy.value && !list.some(p => p.id === profileId.value))
        profileId.value = list[0]?.id ?? '';
    } catch { if (id === loadId) error.value = '无法加载模型配置'; }
  }

  async function send(prompt: string, configs: ConnectionConfigSummary[], history:[string,string][] = []) {
    if (busy.value || !prompt.trim()) return;
    if (!chatId && !profileId.value) { error.value = '请先选择模型'; return; }
    const current = ++ticket;
    busy.value = true;
    error.value = '';
    turns.value.push({prompt, text:'', calls:[], modelName:profiles.value.find(p=>p.id===profileId.value)?.model});
    const turn = turns.value[turns.value.length - 1];
    try {
      if (!chatId) {
        const servers: AgentServer[] = [];
        const omitted: string[] = [];
        for (const id of new Set(serverIds.value)) {
          const config = configs.find(c => c.id === id);
          if (!config || ['offline','checking'].includes(availability.value[id])) omitted.push(id);
          else servers.push(serverPayload(config));
        }
        const opened = await startAgentChat(profileId.value, servers,history,profiles.value.find(p=>p.id===profileId.value)?.endpoint);
        if (current !== ticket) { await closeAgentChat(opened.id); return; }
        probes.clear();
        for (const id of [...omitted, ...opened.skipped]) availability.value[id] = 'skipped';
        chatId = opened.id;
        started.value = true;
      }
      const reply = await sendAgentChat(chatId, prompt, ({generation: run, update}) => {
        if (current !== ticket) return;
        if (update.type === 'started') { generation.value = run; toolCount.value = update.value; return; }
        if (generation.value !== null && run !== generation.value) return;
        if (update.type === 'text') turn.text += update.value;
        else turn.calls = update.value;
      });
      if (current === ticket) turn.text = reply;
    } catch (cause) {
      if (current === ticket) {
        const code = cause instanceof Error ? cause.message : cause;
        turn.error = error.value = typeof code === 'string' && Object.hasOwn(messages, code)
          ? messages[code] : '无法完成对话请求';
      }
    } finally {
      if (current === ticket) { ++ticket; busy.value = false; generation.value = null; stopping.value = false; }
    }
  }

  async function stop() {
    if (!chatId || generation.value === null || stopping.value) return;
    const current = ticket;
    stopping.value = true;
    try {
      await stopAgentChat(chatId, generation.value);
    } catch {
      if (current === ticket) { error.value = '停止请求未送达，请重试'; stopping.value = false; }
    }
  }

  async function reset() {
    const closing = chatId;
    const current = ++ticket;
    ++loadId;
    probes.clear();
    availability.value = {};
    generation.value = toolCount.value = null;
    stopping.value = false;
    chatId = null;
    busy.value = started.value = false;
    turns.value = [];
    error.value = '';
    if (closing) {
      try { await closeAgentChat(closing); }
      catch { if (current === ticket) error.value = '无法关闭对话'; }
    }
  }
  return { availability, checkServer, stop, generation, stopping, toolCount, profiles, profileId, serverIds, turns, busy, started, error, load, send, reset };
}
