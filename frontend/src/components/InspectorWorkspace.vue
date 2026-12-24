<template>
  <section :class="pending ? 'pending-workspace' : 'inspector-workspace'" :aria-label="`${serverName} 调试工作台`">
    <header class="workspace-header">
      <button type="button" class="back" :title="pending ? '返回服务器列表' : '返回列表，保持连接'" @click="$emit('back')" aria-label="返回服务器列表"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5"/></svg><span class="sr-only"> 返回服务器列表</span></button>
      <div class="title-row">
        <ServerAvatar :name="serverName" />
        <h2>{{ serverName }}</h2>
        <span v-if="!pending" class="connected-badge">已连接</span>
      </div>
      <dl class="workspace-meta">
        <div class="address-field" :title="activeUrl">
          <dt>地址</dt>
          <dd><code class="address-text" :title="activeUrl"><span class="address-start">{{ addressStart }}</span><span class="address-end">{{ addressEnd }}</span></code></dd>
          <button type="button" class="copy-address" :class="{ copied: copyMessage === copiedText }" aria-label="复制服务器地址" :title="copyMessage || '复制服务器地址'" @click="copyAddress">{{ copyMessage === copiedText ? '✓' : '⧉' }}</button>
          <span role="status" :class="!copyMessage || copyMessage === copiedText ? 'sr-only' : 'copy-failed'">{{ copyMessage }}</span>
        </div>
        <div v-if="serverInfo?.name" class="server-field"><dt>服务端</dt><dd :title="String(serverInfo.name)">{{ serverInfo.name }}</dd></div>
        <div v-if="protocolVersion" class="protocol-field"><dt>协议</dt><dd><code>MCP {{ protocolVersion }}</code></dd></div>
      </dl>
      <div class="workspace-actions">
        <button type="button" class="log-trigger" aria-haspopup="dialog" :aria-expanded="logsOpen" @click="logsOpen=true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true"><path d="M3.5 1.5h6l3 3v10h-9z M9.5 1.5v3h3 M5.5 7h5 M5.5 10h5"/></svg>日志
        </button>
        <span class="action-divider" aria-hidden="true"></span>
        <slot v-if="pending" name="pending-actions" />
        <template v-else>
        <button type="button" :disabled="connecting" @click="$emit('reconnect')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 7v5h-5M20 12a8 8 0 1 0-2.3 5.7"/></svg>重连</button>
        <button type="button" class="danger" @click="$emit('disconnect')"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v10M7 5.5a8 8 0 1 0 10 0"/></svg>断开连接</button>
        </template>
      </div>
    </header>
    <LogDrawer v-if="logsOpen" :key="serverId" :server-id="serverId" :desktop="!!canOpenLogs" @close="logsOpen=false" />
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
import { computed, onUnmounted, ref } from 'vue';
import ServerAvatar from './ServerAvatar.vue';
import LogDrawer from './LogDrawer.vue';
import ToolList from './ToolList.vue';
import ResourcePanel from './ResourcePanel.vue';
import PromptPanel from './PromptPanel.vue';
import type { HeaderPair, InspectorTab, ListErrors, Prompt, Resource, Tool, ToolCallPayload, ToolResultEntry } from '@/types';
import type { McpApiService } from '@/api/mcpApi';

const props = defineProps<{
  serverId?: string;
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
// The start shrinks first, preserving both the origin and a recognizable suffix.
const addressStart = computed(() => props.activeUrl.slice(0, -6));
const addressEnd = computed(() => props.activeUrl.slice(-6));
const logsOpen = ref(false);
const copiedText = '已复制';
const copyMessage = ref('');
let feedbackTimer: ReturnType<typeof setTimeout> | undefined;
let copyVersion = 0;
onUnmounted(() => { copyVersion++; clearTimeout(feedbackTimer); });

async function copyAddress() {
  const version = ++copyVersion;
  clearTimeout(feedbackTimer);
  const report = (ok: boolean) => {
    if (version !== copyVersion) return;
    copyMessage.value = ok ? copiedText : '复制失败，请手动复制地址';
    feedbackTimer = setTimeout(() => { copyMessage.value = ''; }, ok ? 2000 : 5000);
  };
  try {
    await navigator.clipboard.writeText(props.activeUrl);
    report(true);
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
      report(document.execCommand('copy'));
    } catch {
      report(false);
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
  gap: 10px;
  padding: 16px 20px;
  background: linear-gradient(135deg, var(--primary-soft), var(--bg-card) 45%);
  border-radius: 16px;
  box-shadow: var(--shadow-sm);
  border: 1px solid var(--border-subtle);
}
.back { grid-area: back; justify-self: start; display: grid; place-items: center; width: 36px; height: 36px; border: 1px solid var(--border-subtle); border-radius: 10px; background: var(--bg-card); color: var(--text-secondary); padding: 0; cursor: pointer; transition: color .15s, border-color .15s, background .15s; }
.back svg { width: 18px; height: 18px; }
.back:hover:not(:disabled) { color: var(--primary-color); border-color: var(--primary-color); background: var(--primary-soft); }
.title-row { grid-area: title; min-width: 0; display: flex; align-items: center; gap: 8px 12px; flex-wrap: wrap; }
.title-row h2 { margin: 0; overflow-wrap: anywhere; font-size: 20px; line-height: 1.3; font-weight: 600; }
.connected-badge { display:inline-flex; align-items:center; gap:9px; padding:4px 11px; border-radius:var(--radius-full); background:var(--success-bg); color:var(--success); font-size:13px; font-weight:400; }
.connected-badge::before { content:""; width:8px; height:8px; border-radius:50%; background:var(--status-dot); box-shadow:0 0 0 3px color-mix(in srgb,var(--status-dot) 20%,transparent); }
.workspace-meta { grid-area: meta; min-width: 0; margin: 0; display: flex; flex-wrap: nowrap; align-items:center; gap: 8px; color: var(--text-secondary); font-size: 13px; }
.workspace-meta > div { display: flex; gap: 10px; min-width: 0; max-width: 100%; }
.workspace-meta > div { align-items:center; padding:3px 8px; background:var(--workspace-chip); border-radius:6px; }
.workspace-meta .address-field { max-width:min(560px, 100%); gap:4px; }
.protocol-field code { font-family: var(--font-mono); }
.address-text { display:flex; white-space:nowrap; min-width:0; }
.address-start, .server-field dd { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.address-end, .copy-address, .protocol-field { flex:none; white-space:nowrap; }
.copy-address { width:24px; padding:2px 0; background:transparent; border:0; }
.copy-address.copied { color:var(--success); }
.copy-failed { color:var(--error); font-size:13px; }
@media (width < 900px) { .workspace-meta { flex-wrap:wrap; } }
.workspace-meta dt, .sr-only { position:absolute; width:1px; height:1px; overflow:hidden; clip-path:inset(50%); white-space:nowrap; }
.workspace-meta dd { min-width: 0; margin: 0; overflow-wrap: anywhere; color: var(--text-primary); }
.workspace-actions { grid-area: actions; display: flex; gap: 8px; flex-wrap: wrap; }
button, .workspace-actions :slotted(button) { padding: 7px 13px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--bg-card); color: var(--text-primary); cursor: pointer; font-size: 14px; font-weight: 600; }
button:hover:not(:disabled) { border-color: var(--border-light); background: var(--bg-card-hover); }
.danger { color: var(--error); background:var(--bg-card); border-color:var(--danger-border); }
.danger:hover:not(:disabled) { background: var(--error-bg); }
.tabs { display:flex; width:fit-content; max-width:100%; gap:3px; margin-top:14px; padding:4px; border-radius:10px; background:var(--workspace-tabs); }
.tabs button { border:0; border-radius:7px; padding:6px 12px; background:transparent; color:var(--text-secondary); }
.tabs button.active { background:var(--bg-card); color:var(--primary-color); box-shadow:var(--shadow-sm); }
.tab-count { font-weight: 400; display: inline-block; min-width: 19px; margin-left: 6px; padding: 2px 5px; border-radius: 5px; color: var(--text-dim); background: var(--badge-bg); font-family: var(--font-sans); font-size: 13px; }
.tabs button.active .tab-count { font-weight: 400; color: var(--primary-color); }
.tab-body { min-height: 260px; padding-top: 12px; }

@media (max-width: 640px) {
  .inspector-workspace, .pending-workspace { padding: 18px 16px 40px; }
  .workspace-header { grid-template: "back title" auto "meta meta" auto "actions actions" auto / auto minmax(0, 1fr); gap: 10px 8px; }
  .tabs { overflow-x: auto; }
  .tabs button { flex: 0 0 auto; }

}
.workspace-actions button, .workspace-actions :slotted(button) { height:36px; display:inline-flex; align-items:center; justify-content:center; gap:6px; border-radius:8px; font-size:14px; font-weight:600; }
.workspace-actions svg { width:16px; height:16px; flex:none; fill:none; stroke:currentColor; stroke-width:1.7; stroke-linecap:round; stroke-linejoin:round; }
.workspace-actions button:focus-visible, .workspace-actions :slotted(button:focus-visible) { outline:2px solid var(--primary-color); outline-offset:2px; }
.workspace-actions button:disabled, .workspace-actions :slotted(button:disabled) { opacity:.5; cursor:not-allowed; }
.log-trigger { display:inline-flex; align-items:center; gap:6px; border:0; background:transparent; color:var(--workspace-action-ink); }
.log-trigger:not([aria-expanded=true]):hover:not(:disabled) { background:var(--workspace-chip); border-color:transparent; }
.log-trigger[aria-expanded=true] { background:var(--primary-soft); color:var(--primary-color); }
.action-divider { align-self:center; height:20px; width:1px; background:var(--border-subtle); }

:where(section,article,li,.card,.panel){transition:border-color var(--transition-fast),box-shadow var(--transition-fast)}

</style>
