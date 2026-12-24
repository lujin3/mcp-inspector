<template>
  <div class="resource-panel">
    <p v-if="inspector.stale" role="status" class="state-banner">资源列表已变化，需要刷新。</p>
    <p v-if="inspector.watchEnded" role="status" class="state-banner">资源列表变更监听已结束。</p>
    <p v-if="inspector.subscriptionError" role="alert" class="error">{{ inspector.subscriptionError }}</p>

    <div v-if="inspector.available" class="resource-section">
      <header class="section-header">
        <div><h3>资源</h3><span>{{ inspector.resources.entries.length }} 项</span></div>
        <button :disabled="inspector.resources.busy" @click="refresh">刷新</button>
      </header>
      <p v-if="inspector.resources.error" role="alert" class="error">{{ inspector.resources.error }}</p>
      <div v-if="inspector.resources.entries.length === 0 && !inspector.resources.busy" class="empty-state">暂无资源</div>
      <article v-for="resource in inspector.resources.entries" :key="resource.uri" class="resource-card">
        <div class="resource-heading"><h4>{{ resource.title || resource.name }}</h4><span v-if="resource.mime_type" class="mime-badge">{{ resource.mime_type }}</span></div>
        <code>{{ resource.uri }}</code>
        <p v-if="resource.description">{{ resource.description }}</p>
        <div class="actions">
          <button :disabled="inspector.reading" @click="read(resource.uri)">读取</button>
          <button v-if="inspector.canSubscribe" :disabled="inspector.pending.has(resource.uri)" @click="toggle(resource.uri)">
            {{ inspector.subscriptions.has(resource.uri) ? '退订' : '订阅更新' }}
          </button>
          <button v-if="inspector.updates.has(resource.uri)" @click="read(resource.uri)">已更新 · 重读</button>
        </div>
      </article>
      <button v-if="inspector.resources.nextCursor !== null" :disabled="inspector.resources.busy" @click="loadMore">{{ inspector.resources.busy ? '加载中…' : '加载下一页' }}</button>
    </div>

    <div v-if="inspector.available" class="resource-section">
      <header class="section-header"><div><h3>资源模板</h3><span>{{ inspector.templates.entries.length }} 项</span></div></header>
      <p v-if="inspector.templates.error" role="alert" class="error">{{ inspector.templates.error }}</p>
      <p v-if="inspector.templates.entries.length === 0 && !inspector.templates.busy" class="empty-state">暂无资源模板</p>
      <article v-for="template in inspector.templates.entries" :key="template.uri_template" class="resource-card">
        <div class="resource-heading"><h4>{{ template.title || template.name }}</h4><span v-if="template.mime_type" class="mime-badge">{{ template.mime_type }}</span></div>
        <code>{{ template.uri_template }}</code>
        <p v-if="template.description">{{ template.description }}</p>
        <div v-for="name in variables(template.uri_template)" :key="name" class="variable-input">
          <label :for="`${template.uri_template}-${name}`">{{ name }}</label>
          <input :id="`${template.uri_template}-${name}`" v-model="templateValues[template.uri_template][name]" :aria-label="name" />
        </div>
        <p v-if="templateErrors[template.uri_template]" role="alert" class="error">{{ templateErrors[template.uri_template] }}</p>
        <div class="actions"><button :disabled="inspector.reading || !canExpand(template.uri_template)" @click="readTemplate(template)">展开并读取</button></div>
      </article>
      <button v-if="inspector.templates.nextCursor !== null" :disabled="inspector.templates.busy" @click="loadMoreTemplates">加载下一页</button>
    </div>

    <section v-if="inspector.reading || inspector.readError || inspector.result" class="resource-result" aria-live="polite">
      <h3>读取结果</h3><code v-if="inspector.readUri">{{ inspector.readUri }}</code>
      <p v-if="inspector.reading">读取中…</p><p v-if="inspector.readError" role="alert" class="error">{{ inspector.readError }}</p>
      <article v-for="(content, index) in inspector.result?.contents ?? []" :key="`${content.uri}-${index}`" class="content-item">
        <code>{{ content.uri }}</code><span>{{ content.mime_type || '未知 MIME' }} · {{ content.text !== undefined ? '文本' : content.blob !== undefined ? '二进制（base64）' : '未知内容' }}</span>
        <pre v-if="content.text !== undefined">{{ content.text }}</pre>
        <pre v-else-if="content.blob !== undefined">{{ content.blob }}</pre>
        <p v-else>服务器返回了不支持显示的内容格式。</p>
      </article>
    </section>
  </div>
</template>

<script setup lang="ts">
import { reactive, watch } from 'vue';
import { expandResourceTemplate, resourceTemplateVariables } from '@/utils/resourceTemplate';
import type { Resource, ResourceTemplate } from '@/types';
import type { ResourceInspector } from '@/composables/useResourceInspector';

const props = defineProps<{ resources: Resource[]; inspector: ResourceInspector }>();
const inspector = props.inspector.state;
const templateValues = reactive<Record<string, Record<string, string>>>({});
const templateErrors = reactive<Record<string, string>>({});
watch(() => inspector.templates.entries, (templates) => {
  for (const template of templates) templateValues[template.uri_template] ??= {};
}, { immediate: true });
watch(() => inspector.sessionId, () => {
  for (const key of Object.keys(templateValues)) delete templateValues[key];
  for (const key of Object.keys(templateErrors)) delete templateErrors[key];
});

function variables(uri: string): string[] {
  return resourceTemplateVariables(uri);
}
function canExpand(uri: string) {
  return variables(uri).every((name) => templateValues[uri]?.[name]?.trim());
}
function expand(uri: string) {
  const values = Object.fromEntries(Object.entries(templateValues[uri] ?? {}).map(([key, value]) => [key, value.trim()]));
  return expandResourceTemplate(uri, values);
}
function read(uri: string) { return props.inspector.read(uri); }
function readTemplate({ uri_template: uri }: ResourceTemplate) {
  delete templateErrors[uri];
  try {
    return read(expand(uri));
  } catch (error) {
    templateErrors[uri] = error instanceof Error ? error.message : `无法展开资源模板 URI "${uri}"。`;
  }
}
function refresh() { return props.inspector.refresh(); }
function loadMore() { return props.inspector.loadResources(true); }
function loadMoreTemplates() { return props.inspector.loadTemplates(true); }
function toggle(uri: string) { return props.inspector.toggleSubscription(uri); }
</script>

<style scoped>
.resource-panel {
  display: flex;
  flex-direction: column;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 48px 24px;
  text-align: center;
  color: var(--text-muted);
}

.resource-list { display: grid; gap: 12px; }
.resource-section { display: grid; gap: 12px; margin-bottom: 24px; }
.section-header, .resource-heading, .actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.section-header h3 { margin: 0; font-size: 18px; }
.section-header span { color: var(--text-dim); font-size: 13px; font-family: var(--font-sans); }
.resource-card p { color: var(--text-muted); overflow-wrap: anywhere; }
.resource-card code, .resource-result code { display: block; overflow-wrap: anywhere; color: var(--text-secondary); font-family: var(--font-mono); font-size: 12.5px; }
.actions { justify-content: flex-start; margin-top: 12px; }
.actions button, .section-header button, .resource-panel > button, .resource-section > button { border: 1px solid var(--border-subtle); border-radius: 8px; padding: 7px 12px; background: var(--bg-card); color: var(--text-primary); cursor: pointer; font-size: 14px; font-weight: 600; }
.actions button:hover:not(:disabled), .section-header button:hover:not(:disabled), .resource-section > button:hover:not(:disabled) { border-color: var(--border-light); background: var(--bg-card-hover); }
button:disabled { opacity: .48; cursor: not-allowed; }
.variable-input { display: grid; gap: 4px; margin-top: 10px; }
.variable-input label { color: var(--text-secondary); font-size: 12.5px; font-weight: 400; font-family: var(--font-mono); }
.variable-input input { min-width: 0; padding: 8px 11px; border: 1px solid var(--border-subtle); border-radius: 8px; background: var(--input-bg); color: var(--text-primary); }
.state-banner { color: var(--primary-color); font-size: 13px; }
.error { color: var(--error); }
.resource-result { margin-top: 24px; padding: 16px 18px; border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); background: var(--bg-card); }
.resource-result h3 { margin: 0 0 8px; font-size: 18px; }
.content-item { display: grid; gap: 8px; margin-top: 12px; }
.content-item span { color: var(--text-dim); font-size: 13px; }
.content-item pre { overflow: auto; max-height: 360px; white-space: pre-wrap; overflow-wrap: anywhere; padding: 12px; background: var(--input-bg); border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); font-size: 14px; }

.resource-card {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 16px;
  transition: border-color var(--transition-fast);
}

.resource-card:hover {
  border-color: var(--border-light);
}

.resource-heading h4 { margin: 0; font-size: 18px; }

.mime-badge {
  font-size: 13px;
  padding: 3px 8px;
  background: var(--badge-bg);
  color: var(--text-muted);
  border-radius: var(--radius-full);
  font-family: var(--font-sans);
}

:where(section,article,li,.card,.panel){transition:border-color var(--transition-fast),box-shadow var(--transition-fast)}

</style>
