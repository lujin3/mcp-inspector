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

.empty-icon {
  width: 80px;
  height: 80px;
  background: var(--info-bg);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 16px;
  color: var(--accent-color);
}

.empty-state h3 {
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 8px;
}

.empty-state p {
  font-size: 0.9rem;
  color: var(--text-muted);
}

.resource-list { display: grid; gap: 12px; }
.resource-section { display: grid; gap: 12px; margin-bottom: 24px; }
.section-header, .resource-heading, .actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.section-header h3 { margin: 0; }
.section-header span { color: var(--text-muted); font-size: .85rem; }
.resource-card p { color: var(--text-muted); overflow-wrap: anywhere; }
.resource-card code, .resource-result code { display: block; overflow-wrap: anywhere; color: var(--text-secondary); }
.actions { justify-content: flex-start; margin-top: 12px; }
.actions button, .section-header button, .resource-panel > button, .resource-section > button { border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 7px 10px; background: var(--input-bg); color: var(--text-primary); cursor: pointer; }
button:disabled { opacity: .55; cursor: not-allowed; }
.variable-input { display: grid; gap: 4px; margin-top: 10px; }
.variable-input input { min-width: 0; padding: 8px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--input-bg); color: var(--text-primary); }
.state-banner { color: var(--accent-color); }
.error { color: var(--error-color, #dc2626); }
.resource-result { margin-top: 24px; padding: 16px; border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); }
.content-item { display: grid; gap: 8px; margin-top: 12px; }
.content-item pre { overflow: auto; max-height: 360px; white-space: pre-wrap; overflow-wrap: anywhere; padding: 12px; background: var(--input-bg); border-radius: var(--radius-sm); }


.resource-card {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 16px;
  transition: all var(--transition-normal);
}

.resource-card:hover {
  border-color: rgba(6, 182, 212, 0.3);
  box-shadow: 0 0 24px rgba(6, 182, 212, 0.1);
}

.resource-header {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  margin-bottom: 12px;
}

.resource-icon {
  width: 36px;
  height: 36px;
  background: linear-gradient(135deg, #0891b2, #06b6d4);
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: white;
  flex-shrink: 0;
}

.resource-info {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.resource-info h3 {
  font-size: 0.95rem;
  font-weight: 600;
  margin: 0;
  color: var(--text-primary);
}

.mime-badge {
  font-size: 0.7rem;
  padding: 3px 8px;
  background: var(--info-bg);
  color: var(--accent-color);
  border-radius: var(--radius-full);
  font-family: 'JetBrains Mono', monospace;
}

.resource-uri {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--input-bg);
  border-radius: var(--radius-md);
  margin-bottom: 10px;
}

.resource-uri svg {
  color: var(--text-dim);
  flex-shrink: 0;
}

.resource-uri code {
  font-size: 0.8rem;
  color: var(--text-secondary);
  word-break: break-all;
  font-family: 'JetBrains Mono', monospace;
}

.resource-desc {
  font-size: 0.85rem;
  color: var(--text-muted);
  margin: 0;
  line-height: 1.5;
}
</style>
