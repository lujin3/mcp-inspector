<template>
  <section class="connection-view" :class="{ embedded }" :aria-labelledby="embedded ? undefined : 'connection-title'" :aria-label="embedded ? '连接状态' : undefined">
    <button v-if="!embedded && !headersOnly" type="button" class="back" @click="$emit('back')"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5"/></svg><span>返回服务器</span></button>
    <div class="connection-card">
      <p v-if="!headersOnly" class="connection-eyebrow">连接 MCP Server</p>
      <h2 v-if="!embedded && !headersOnly" id="connection-title" class="connection-title">{{ config.name }}</h2>
      <p v-if="!embedded && !headersOnly" class="target-url">{{ config.url }}</p>
      <p v-if="!headersOnly" class="transport">Streamable HTTP · 只显示当前本机会话状态</p>
      <div v-if="!headersOnly" class="progress" role="status" aria-live="polite">
        <p v-if="error && status !== 'error'" role="alert">{{ error }}</p>
        <p v-if="status === 'connecting' || busy">正在连接 {{ config.name }}…</p>
        <p v-else-if="status === 'error'">连接失败：{{ error || '请检查服务器地址、请求头或授权' }}</p>
        <p v-else-if="!error">等待补充连接信息</p>
      </div>
      <div v-if="oauthStages?.length && oauthState !== 'idle'" class="progress-rail" aria-label="授权阶段">
        <span
          v-for="(step, index) in oauthStages"
          :key="step"
          class="stage progress-step"
          :class="oauthClass(index)"
        >{{ step }}</span>
        <p v-if="oauthError" role="alert">{{ oauthError }}</p>
      </div>
      <form v-if="needsHeaders || headerEntries.length" class="header-form" @submit.prevent="submit">
        <h3>{{ headersOnly ? config.name + '：' : '' }}本次请求头</h3>
        <p>这些值来自服务器配置；在此修改只用于本次连接，需要长期保存请编辑服务器配置。</p>
        <div v-for="(entry, index) in headerEntries" :key="entry.name" class="header-entry">
          <label :for="`connection-header-${index}`">{{ entry.name }}</label>
          <input :id="`connection-header-${index}`" v-model="entry.value" autocomplete="off" />
        </div>
        <p v-if="headerError" role="alert">{{ headerError }}</p>
        <button type="submit" class="primary" :disabled="status === 'connecting' || busy">连接</button>
      </form>
      <button v-if="headersOnly" type="button" @click="$emit('cancel')">取消</button>
      <div v-else class="actions">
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
  headersOnly?: boolean;
  embedded?: boolean;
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
.connection-view { max-width: 560px; margin: 0 auto; padding: 30px 20px; }
.back { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--border-subtle); border-radius: 10px; background: var(--bg-card); color: var(--text-secondary); cursor: pointer; margin-bottom: 16px; padding: 7px 12px 7px 8px; font-size: 14px; transition: color .15s, border-color .15s, background .15s; }
.back svg { width: 16px; height: 16px; }
.back:hover { color: var(--primary-color); border-color: var(--primary-color); background: var(--primary-soft); }
.connection-card { padding: 24px; background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: 14px; }
.connection-eyebrow { margin: 0 0 7px; color: var(--primary-color); font-size: 13px; font-weight: 400; letter-spacing: .11em; }
.connection-title { margin: 0 0 7px; overflow-wrap: anywhere; font-size: 28px; letter-spacing: -.02em; font-weight: 700; }
.target-url { overflow-wrap: anywhere; color: var(--text-secondary); font-family: var(--font-mono); font-size: 12.5px; }
.transport { margin-top: 6px; color: var(--text-muted); font-size: 13px; }
.progress { margin: 18px 0; padding: 12px 14px; border-radius: 9px; background: var(--panel-bg-subtle); color: var(--text-secondary); font-size: 13px; }
.progress p { margin: 0; }
.progress-rail { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 7px; margin: 0 0 18px; }
.progress-rail p { grid-column: 1 / -1; margin: 0; }
.progress-step { min-width: 0; padding-top: 7px; border-top: 2px solid var(--border-light); border-radius: 0; color: var(--text-dim); font-size: 13px; line-height: 1.5; padding: 7px 2px 0; }
.progress-step.active { border-top-color: var(--warning); color: var(--warning); font-weight: 400; }
.progress-step.complete { border-top-color: var(--success); color: var(--success); }
.progress-step.failed { border-top-color: var(--error); color: var(--error); }
.header-form { display: flex; flex-direction: column; gap: 10px; margin: 16px 0; padding: 16px; border: 1px solid var(--border-subtle); border-radius: 10px; background: var(--input-bg); }
.header-form h3 { margin: 0; font-size: 18px; }
.header-form p { margin: 0; color: var(--text-muted); font-size: 13px; }
.header-entry { display: flex; flex-direction: column; gap: 4px; }
.header-entry label { color: var(--text-secondary); font-size: 12.5px; font-weight: 400; font-family: var(--font-mono); }
.header-entry input { padding: 9px 11px; border: 1px solid var(--border-subtle); border-radius: 8px; color: var(--text-primary); background: var(--bg-card); }
button { padding: 8px 14px; border-radius: 8px; border: 1px solid var(--border-subtle); background: var(--bg-card); color: var(--text-primary); cursor: pointer; font-size: 14px; }
button:disabled { opacity: .48; cursor: not-allowed; }
.primary { border-color: var(--primary-color); color: var(--on-primary); background: var(--primary-color); font-weight: 600; }
.actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
[role="alert"], .oauth-error { color: var(--error); }
@media (max-width: 560px) {
  .connection-view { padding: 20px 14px; }
  .progress-rail { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
.connection-view.embedded { max-width: none; padding: 0; }
.embedded .connection-card { border: 0; padding: 0; }

:where(section,article,li,.card,.panel){transition:border-color var(--transition-fast),box-shadow var(--transition-fast)}

</style>
