<template>
  <section class="connection-view" aria-labelledby="connection-title">
    <button type="button" class="back" @click="$emit('back')">← 返回首页</button>
    <div class="connection-card">
      <p class="eyebrow">连接 MCP Server</p>
      <h2 id="connection-title">{{ config.name }}</h2>
      <p class="target-url">{{ config.url }}</p>
      <p class="transport">Streamable HTTP · 只显示当前本机会话状态</p>
      <div class="progress" role="status" aria-live="polite">
        <p v-if="error && status !== 'error'" role="alert">{{ error }}</p>
        <p v-if="status === 'connecting' || busy">正在连接 {{ config.name }}…</p>
        <p v-else-if="status === 'error'">连接失败：{{ error || '请检查服务器地址、请求头或授权' }}</p>
        <p v-else-if="!error">等待补充连接信息</p>
      </div>
      <div v-if="oauthStages?.length" class="oauth-progress" aria-label="授权阶段">
        <span v-for="(step, index) in oauthStages" :key="step" :class="oauthClass(index)">{{ step }}</span>
        <p v-if="oauthError" role="alert">{{ oauthError }}</p>
      </div>
      <form v-if="needsHeaders || headerEntries.length" class="header-form" @submit.prevent="submit">
        <h3>本次请求头</h3>
        <p>这些值来自服务器配置；在此修改只用于本次连接，需要长期保存请编辑服务器配置。</p>
        <div v-for="(entry, index) in headerEntries" :key="entry.name" class="header-entry">
          <label :for="`connection-header-${index}`">{{ entry.name }}</label>
          <input :id="`connection-header-${index}`" v-model="entry.value" autocomplete="off" />
        </div>
        <p v-if="headerError" role="alert">{{ headerError }}</p>
        <button type="submit" class="primary" :disabled="status === 'connecting' || busy">连接</button>
      </form>
      <div class="actions">
        <button v-if="error && !needsHeaders" type="button" class="primary" :disabled="status === 'connecting' || busy" @click="connectAgain">重试连接</button>
        <button type="button" :disabled="status === 'connecting' || busy" @click="$emit('edit', config.id)">编辑配置</button>
        <button type="button" @click="$emit('cancel')">取消并返回</button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import type { ConnectionConfigSummary, ConnectionStatus, HeaderPair } from '@/types';

const props = withDefaults(defineProps<{
  config: ConnectionConfigSummary;
  status?: ConnectionStatus;
  error?: string;
  suppliedHeaders?: HeaderPair[];
  oauthStages?: string[];
  oauthState?: string;
  oauthError?: string;
}>(), { status: 'disconnected', error: '', suppliedHeaders: () => [], oauthStages: () => [], oauthState: 'idle', oauthError: '' });
const emit = defineEmits<{ connect: [headers: HeaderPair[]]; cancel: []; back: []; edit: [id: string] }>();
const headerEntries = reactive(props.config.headerNames.map((name) => ({ name, value: props.suppliedHeaders.find((item) => item.name === name)?.value ?? '' })));
const headerError = ref('');
const busy = computed(() => ['starting', 'waiting-for-callback'].includes(props.oauthState));
const needsHeaders = computed(() => headerEntries.length > 0 && headerEntries.some((entry) => !entry.value.trim()));
watch(() => props.config.id, () => {
  headerEntries.splice(0, headerEntries.length, ...props.config.headerNames.map((name) => ({ name, value: '' })));
  headerError.value = '';
});
function submit() {
  headerError.value = '';
  if (headerEntries.some((entry) => !entry.value.trim())) {
    headerError.value = '请填写所有已配置的请求头值，未配置的请求头请先编辑配置。';
    return;
  }
  emit('connect', headerEntries.map((entry) => ({ name: entry.name, value: entry.value })));
}
function connectAgain() { emit('connect', headerEntries.map((entry) => ({ name: entry.name, value: entry.value }))); }
function oauthClass(index: number) {
  if (props.oauthState === 'failed') return 'stage failed';
  if (props.oauthState === 'authorized') return 'stage complete';
  if (props.oauthState === 'waiting-for-callback') return index < 2 ? 'stage complete' : index === 2 ? 'stage active' : 'stage';
  return index === 0 && (props.oauthState === 'starting' || props.status === 'connecting') ? 'stage active' : 'stage';
}
</script>

<style scoped>
.connection-view { max-width: 820px; margin: 0 auto; padding: 28px 20px; }
.back { border: 0; background: transparent; color: var(--text-secondary, #64748b); cursor: pointer; margin-bottom: 18px; }
.connection-card { padding: 28px; background: var(--bg-card, #fff); border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 16px; }
.eyebrow { margin: 0 0 8px; color: #6d4aff; font-size: 13px; }
h2 { margin: 0 0 8px; overflow-wrap: anywhere; }
.target-url { overflow-wrap: anywhere; color: var(--text-secondary, #64748b); }
.transport { color: var(--text-secondary, #64748b); font-size: 13px; }
.progress { margin: 22px 0; padding: 14px; border-radius: 10px; background: rgba(109, 74, 255, .07); }
.oauth-progress { display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 18px; }
.stage { padding: 5px 10px; border-radius: 20px; border: 1px solid #cbd5e1; font-size: 12px; }
.stage.active { border-color: #6d4aff; color: #6d4aff; } .stage.complete { border-color: #15803d; color: #15803d; } .stage.failed { border-color: #b91c1c; color: #b91c1c; }
.header-form { display: flex; flex-direction: column; gap: 10px; margin: 16px 0; }
.header-form p { margin: 0; color: var(--text-secondary, #64748b); font-size: 13px; }
.header-entry { display: flex; flex-direction: column; gap: 4px; }
input { padding: 9px 10px; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 8px; color: inherit; background: transparent; }
button { padding: 8px 14px; border-radius: 8px; border: 1px solid var(--border-subtle, #cbd5e1); background: var(--bg-card, #fff); color: inherit; cursor: pointer; }
button:disabled { opacity: .45; cursor: not-allowed; } .primary { background: #6d4aff; color: #fff; border-color: #6d4aff; }
.actions { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 18px; }
[role="alert"], .oauth-error { color: #b91c1c; }
</style>
