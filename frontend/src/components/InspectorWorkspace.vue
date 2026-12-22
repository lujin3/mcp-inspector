<template>
  <section :class="pending ? 'pending-workspace' : 'inspector-workspace'" :aria-label="`${serverName} 调试工作台`">
    <header class="workspace-header">
      <button type="button" class="back" :title="pending ? '返回服务器列表' : '返回列表，保持连接'" @click="$emit('back')" aria-label="返回服务器列表">←<span class="sr-only"> 返回服务器列表</span></button>
      <div class="title-row">
        <span class="server-avatar" aria-hidden="true">{{ Array.from(serverName.trim())[0] || '?' }}</span>
        <h2>{{ serverName }}</h2>
        <span v-if="!pending" class="connected-badge">已连接</span>
      </div>
      <dl class="workspace-meta">
        <div class="address-field"><dt>地址</dt><dd><code :title="activeUrl">{{ activeUrl }}</code></dd><button type="button" class="copy-address" aria-label="复制服务器地址" :title="copyMessage || '复制服务器地址'" @click="copyAddress">⧉</button></div>
        <div v-if="serverInfo?.name"><dt>服务端</dt><dd>{{ serverInfo.name }}</dd></div>
        <div v-if="protocolVersion"><dt>协议</dt><dd><code>MCP {{ protocolVersion }}</code></dd></div>
      </dl>
      <span class="sr-only" role="status">{{ copyMessage }}</span>
      <div class="workspace-actions">
        <slot v-if="pending" name="pending-actions" />
        <template v-else>
        <button type="button" :disabled="connecting" @click="$emit('reconnect')">重连</button>
        <button v-if="canOpenLogs" type="button" @click="$emit('openLogs')">打开日志</button>
        <button type="button" class="danger" @click="$emit('disconnect')">断开连接</button>
        </template>
      </div>
    </header>
    <div v-if="!pending" class="tabs" role="tablist">
      <button v-for="tab in tabs" :key="tab.value" type="button" role="tab" :disabled="pending" :aria-selected="activeTab === tab.value" :class="{ active: activeTab === tab.value }" @click="$emit('tab', tab.value)">
        {{ tab.label }}<span v-if="tabCount(tab.value)" class="tab-count">{{ tabCount(tab.value) }}</span>
      </button>
    </div>
    <div class="tab-body">
      <slot v-if="pending" />
      <template v-if="!pending">
        <p v-if="activeTab === 'tools' && !tools.length && listErrors.tools" class="list-error" role="alert">工具列表加载失败：{{ listErrors.tools }}</p>
        <p v-if="activeTab === 'resources' && !resources.length && listErrors.resources" class="list-error" role="alert">资源列表加载失败：{{ listErrors.resources }}</p>
        <p v-if="activeTab === 'prompts' && !prompts.length && listErrors.prompts" class="list-error" role="alert">提示词列表加载失败：{{ listErrors.prompts }}</p>
      </template>
      <ToolList v-if="!pending" v-show="activeTab === 'tools'" :tools="tools" :callingTools="callingTools" :results="toolResults" @call="$emit('call', $event)" />
      <ResourcePanel v-if="!pending && activeTab === 'resources'" :resources="resources" :inspector="resourceInspector" />
      <PromptPanel v-else-if="!pending && activeTab === 'prompts'" :prompts="prompts" :api="promptApi" :url="activeUrl" :headers="activeHeaders" :next-cursor="promptsNextCursor" @load-more="$emit('loadMore')" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import ToolList from './ToolList.vue';
import ResourcePanel from './ResourcePanel.vue';
import PromptPanel from './PromptPanel.vue';
import type { HeaderPair, InspectorTab, ListErrors, Prompt, Resource, Tool, ToolCallPayload, ToolResultEntry } from '@/types';
import type { McpApiService } from '@/api/mcpApi';

const props = defineProps<{
  pending?: boolean;
  serverName: string;
  activeUrl: string;
  activeHeaders: HeaderPair[];
  protocolVersion: string | null;
  serverInfo: Record<string, unknown> | null;
  tools: Tool[];
  resources: Resource[];
  resourceInspector: ReturnType<typeof import('@/composables/useResourceInspector').createResourceInspector>;
  prompts: Prompt[];
  promptApi: Pick<McpApiService, 'getPrompt' | 'completePromptArgument'>;
  promptsNextCursor: string | null;
  toolResults: ToolResultEntry[];
  callingTools: Set<string>;
  listErrors: ListErrors;
  canOpenLogs?: boolean;
  activeTab: InspectorTab;
  connecting?: boolean;
}>();
const copyMessage = ref('');
async function copyAddress() {
  try {
    await navigator.clipboard.writeText(props.activeUrl);
    copyMessage.value = '地址已复制';
  } catch {
    // Plain HTTP desktops may not expose the Clipboard API.
    const previousFocus = document.activeElement;
    const field = document.createElement('textarea');
    field.value = props.activeUrl;
    field.readOnly = true;
    field.style.cssText = 'position:fixed;top:0;left:-9999px';
    document.body.appendChild(field);
    try {
      field.select();
      copyMessage.value = document.execCommand('copy') ? '地址已复制' : '复制失败，请选择地址手动复制';
    } catch {
      copyMessage.value = '复制失败，请选择地址手动复制';
    } finally {
      field.remove();
      if (previousFocus instanceof HTMLElement) previousFocus.focus({ preventScroll: true });
    }
  }
}
defineEmits<{
  back: [];
  reconnect: [];
  disconnect: [];
  tab: [tab: InspectorTab];
  call: [payload: ToolCallPayload];
  loadMore: [];
  openLogs: [];
}>();
const tabs: { value: InspectorTab; label: string }[] = [
  { value: 'tools', label: 'Tools' }, { value: 'resources', label: 'Resources' }, { value: 'prompts', label: 'Prompts' },
];
function tabCount(tab: InspectorTab) {
  return tab === 'tools' ? props.tools.length : tab === 'resources' ? props.resources.length : props.prompts.length;
}
</script>

<style scoped>
.inspector-workspace, .pending-workspace { padding: 12px 32px 40px; margin: 0 auto; color: var(--text-primary); }
.workspace-header {
  display: grid;
  grid-template: "back title actions" auto "meta meta meta" auto / auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px 10px;
  padding: 20px 24px;
  background: linear-gradient(135deg, var(--primary-soft), var(--bg-card) 45%);
  border-radius: 16px;
  box-shadow: var(--shadow-sm);
  border: 1px solid var(--border-subtle);
}
.back { grid-area: back; justify-self: start; border: 0; background: transparent; color: var(--text-secondary); font-size: 13px; padding: 4px 8px; font-size: 19px; }
.back:hover:not(:disabled) { color: var(--primary-color); background: transparent; }
.title-row { grid-area: title; min-width: 0; display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.title-row h2 { margin: 0; overflow-wrap: anywhere; font-size: 20px; line-height: 1.25; font-weight: 600; }
.server-avatar { flex:none; display:grid; place-items:center; width:44px; height:44px; border-radius:13px; background:var(--primary-gradient); color:var(--on-primary); font-size:20px; font-weight:700; }
.connected-badge { display:inline-flex; align-items:center; gap:9px; padding:4px 11px; border-radius:var(--radius-full); background:var(--success-bg); color:var(--success); font-size:12px; font-weight:700; }
.connected-badge::before { content:""; width:8px; height:8px; border-radius:50%; background:var(--status-dot); box-shadow:0 0 0 3px color-mix(in srgb,var(--status-dot) 20%,transparent); }
.workspace-meta { grid-area: meta; min-width: 0; margin: 0; display: flex; flex-wrap: wrap; align-items:center; gap: 3px 10px; color: var(--text-secondary); font-size: 13px; }
.workspace-meta > div { display: flex; gap: 10px; min-width: 0; max-width: 100%; }
.workspace-meta > div { align-items:center; padding:3px 8px; background:var(--workspace-chip); border-radius:6px; }
.copy-address { padding:2px 5px; background:transparent; border:0; }
.workspace-meta dt, .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
.workspace-meta dd { min-width: 0; margin: 0; overflow-wrap: anywhere; color: var(--text-primary); }
.workspace-actions { grid-area: actions; display: flex; gap: 8px; flex-wrap: wrap; }
button, .workspace-actions :slotted(button) { padding: 7px 13px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-card); color: var(--text-primary); cursor: pointer; font-size: 13px; font-weight: 600; }
button:hover:not(:disabled) { border-color: var(--border-light); background: var(--bg-card-hover); }
.danger { color: var(--error); background:var(--error-bg); border-color:var(--danger-border); }
.danger:hover:not(:disabled) { background: var(--error-bg); }
.tabs { display:flex; width:fit-content; max-width:100%; gap:3px; margin-top:14px; padding:4px; border-radius:10px; background:var(--workspace-tabs); }
.tabs button { border:0; border-radius:7px; padding:6px 12px; background:transparent; color:var(--text-secondary); }
.tabs button.active { background:var(--bg-card); color:var(--primary-color); box-shadow:var(--shadow-sm); }
.tab-count { display: inline-block; min-width: 19px; margin-left: 6px; padding: 2px 5px; border-radius: 5px; color: var(--text-dim); background: var(--badge-bg); font-family: var(--font-mono); font-size: 10px; }
.tabs button.active .tab-count { color: var(--primary-color); }
.tab-body { min-height: 260px; padding-top: 12px; }

@media (max-width: 640px) {
  .inspector-workspace, .pending-workspace { padding: 18px 16px 40px; }
  .workspace-header { grid-template: "back title" auto "meta meta" auto "actions actions" auto / auto minmax(0, 1fr); gap: 5px 8px; }
  .tabs { overflow-x: auto; }
  .tabs button { flex: 0 0 auto; }

}
</style>
