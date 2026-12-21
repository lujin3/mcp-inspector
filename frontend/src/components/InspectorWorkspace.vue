<template>
  <section class="inspector-workspace" :aria-label="`${serverName} 调试工作台`">
    <header class="workspace-header">
      <div class="workspace-title">
        <button type="button" class="back" @click="$emit('back')">← 返回首页</button>
        <h2>{{ serverName }}</h2>
        <span class="connected">● 已连接</span>
        <span v-if="protocolVersion" class="protocol">MCP {{ protocolVersion }} · {{ serverInfo?.name || '服务器信息未提供' }}</span>
      </div>
      <div class="workspace-actions">
        <button type="button" :disabled="connecting" @click="$emit('reconnect')">重连</button>
        <button type="button" class="danger" @click="$emit('disconnect')">断开连接</button>
      </div>
    </header>
    <p class="workspace-hint">返回首页会保留当前会话和调试状态；“断开连接”才会结束会话。</p>
    <div class="tabs" role="tablist">
      <button v-for="tab in tabs" :key="tab.value" type="button" role="tab" :aria-selected="activeTab === tab.value" :class="{ active: activeTab === tab.value }" @click="$emit('tab', tab.value)">
        {{ tab.label }}<span v-if="tabCount(tab.value)">{{ tabCount(tab.value) }}</span>
      </button>
    </div>
    <div class="tab-body">
      <ToolList v-if="activeTab === 'tools'" :tools="tools" :callingTools="callingTools" :results="toolResults" @call="$emit('call', $event)" />
      <ResourcePanel v-else-if="activeTab === 'resources'" :resources="resources" :inspector="resourceInspector" />
      <PromptPanel v-else-if="activeTab === 'prompts'" :prompts="prompts" :api="promptApi" :url="activeUrl" :headers="activeHeaders" :next-cursor="promptsNextCursor" @load-more="$emit('loadMore')" />
    </div>
    <section class="log-panel" aria-label="活动日志">
      <div class="log-heading"><h3>活动日志</h3><button type="button" @click="$emit('clearLogs')">清空日志</button></div>
      <p v-if="logs.length === 0">暂无活动记录</p>
      <pre v-for="(entry, index) in logs" :key="index" class="log-entry">{{ entry }}</pre>
    </section>
  </section>
</template>

<script setup lang="ts">
import ToolList from './ToolList.vue';
import ResourcePanel from './ResourcePanel.vue';
import PromptPanel from './PromptPanel.vue';
import type { HeaderPair, InspectorTab, Prompt, Resource, Tool, ToolCallPayload, ToolResultEntry } from '@/types';
import type { McpApiService } from '@/api/mcpApi';

const props = defineProps<{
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
  logs: string[];
  activeTab: InspectorTab;
  connecting?: boolean;
}>();
defineEmits<{
  back: [];
  reconnect: [];
  disconnect: [];
  tab: [tab: InspectorTab];
  call: [payload: ToolCallPayload];
  loadMore: [];
  clearLogs: [];
}>();
const tabs: { value: InspectorTab; label: string }[] = [
  { value: 'tools', label: 'Tools' }, { value: 'resources', label: 'Resources' }, { value: 'prompts', label: 'Prompts' },
];
function tabCount(tab: InspectorTab) {
  return tab === 'tools' ? props.tools.length : tab === 'resources' ? props.resources.length : props.prompts.length;
}
</script>

<style scoped>
.inspector-workspace { padding: 24px 28px; max-width: 1600px; margin: 0 auto; color: var(--text-primary, #1f2937); }
.workspace-header { display: flex; align-items: center; justify-content: space-between; gap: 16px; flex-wrap: wrap; }
.workspace-title { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.workspace-title h2 { margin: 0; overflow-wrap: anywhere; } .connected { color: #15803d; } .protocol { color: var(--text-secondary, #64748b); font-size: 13px; }
.workspace-actions { display: flex; gap: 8px; }
button { padding: 7px 12px; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 8px; background: var(--bg-card, #fff); color: inherit; cursor: pointer; }
.back { border: 0; } .danger { color: #b91c1c; }
.workspace-hint { color: var(--text-secondary, #64748b); font-size: 13px; }
.tabs { display: flex; gap: 8px; margin: 18px 0; } .tabs button.active { border-color: #6d4aff; color: #6d4aff; } .tabs span { margin-left: 6px; font-size: 12px; }
.tab-body { min-height: 260px; padding: 16px; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 12px; background: var(--bg-card, #fff); }
.log-panel { margin-top: 18px; padding: 16px; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 12px; background: var(--bg-card, #fff); }
.log-heading { display: flex; justify-content: space-between; align-items: center; } .log-heading h3 { margin: 0; font-size: 16px; }
.log-panel pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 10px 0 0; }
@media (max-width: 600px) { .inspector-workspace { padding: 16px; } .tabs { flex-wrap: wrap; } }
</style>
