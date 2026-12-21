<template>
  <section class="server-request-panel" aria-labelledby="server-request-title">
    <header class="panel-heading">
      <div>
        <h2 id="server-request-title">服务器交互</h2>
        <p class="subtle">表单和 URL 请求需要明确选择操作，服务器提供的 URL 不会自动打开。</p>
      </div>
      <span class="request-count">{{ pendingRequests.length }} 待处理</span>
    </header>

    <div v-if="pendingRequests.length" class="request-list">
      <article v-for="request in pendingRequests" :key="keyOf(request)" class="request-card">
        <header>
          <div>
            <h3>{{ titleOf(request.kind) }}</h3>
            <small>请求 ID：{{ request.requestId }}</small>
          </div>
        </header>
        <p v-if="typeof request.payload.message === 'string'" class="message">{{ request.payload.message }}</p>

        <template v-if="request.kind === 'urlElicitation'">
          <p class="url-value"><strong>服务器提供的 URL（不会自动打开）：</strong><br /><code>{{ stringValue(request.payload.url) }}</code></p>
          <div class="actions">
            <button type="button" class="primary" @click="respond(request, { action: 'accept' })">接受</button>
            <button type="button" class="secondary" @click="respond(request, { action: 'decline' })">拒绝</button>
            <button type="button" class="secondary" @click="respond(request, { action: 'cancel' })">取消</button>
          </div>
        </template>

        <template v-else>
          <div v-if="schemaFields(request).length" class="form-fields">
            <label v-for="field in schemaFields(request)" :key="field.name" class="field-label">
              {{ field.title || field.name }}
              <span v-if="isRequired(request, field.name)" class="required">必填</span>
              <small v-if="field.description">{{ field.description }}</small>
              <select v-if="Array.isArray(field.enum)" :name="field.name" v-model="formValue(request, field.name).value">
                <option value="">请选择</option>
                <option v-for="option in field.enum" :key="String(option)" :value="option">{{ option }}</option>
              </select>
              <input v-else-if="field.type === 'boolean'" :name="field.name" type="checkbox" v-model="formValue(request, field.name).value" />
              <input v-else :name="field.name" :type="field.type === 'number' || field.type === 'integer' ? 'number' : 'text'" v-model="formValue(request, field.name).value" />
            </label>
          </div>
          <pre v-if="schemaDiagnostic(request)" class="payload">{{ format(request.payload.requestedSchema ?? {}) }}</pre>
          <pre v-else-if="!schemaFields(request).length" class="payload">{{ format(request.payload.requestedSchema ?? {}) }}</pre>
          <p v-if="errors[keyOf(request)]" class="error" role="alert">{{ errors[keyOf(request)] }}</p>
          <div class="actions">
            <button type="button" class="primary" @click="acceptForm(request)">接受</button>
            <button type="button" class="secondary" @click="respond(request, { action: 'decline' })">拒绝</button>
            <button type="button" class="secondary" @click="respond(request, { action: 'cancel' })">取消</button>
          </div>
        </template>
      </article>
    </div>
    <p v-else class="empty">目前没有待处理的服务器请求。</p>
  </section>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import type { ServerRequestDecision, ServerRequestEntry } from '@/types';

const props = defineProps<{ pendingRequests: ServerRequestEntry[] }>();
const emit = defineEmits<{
  respond: [requestId: number | string, decision: ServerRequestDecision];
}>();
const errors = reactive<Record<string, string>>({});
watch(() => props.pendingRequests, (requests) => {
  const active = new Set(requests.map(keyOf));
  Object.keys(errors).forEach((key) => { if (!active.has(key)) delete errors[key]; });
}, { immediate: true });

function keyOf(request: ServerRequestEntry): string { return `${request.sessionId}:${String(request.requestId)}`; }
function titleOf(kind: ServerRequestEntry['kind']): string {
  return kind === 'urlElicitation' ? 'URL 授权请求' : '表单请求';
}
function stringValue(value: unknown): string { return typeof value === 'string' ? value : ''; }
function format(value: unknown): string { try { return JSON.stringify(value, null, 2); } catch { return String(value); } }
function schema(request: ServerRequestEntry): Record<string, unknown> {
  const value = request.payload.requestedSchema;
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function schemaFields(request: ServerRequestEntry): Array<Record<string, unknown> & { name: string }> {
  const properties = schema(request).properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];
  return Object.entries(properties).map(([name, value]) => ({
    name, ...(value && typeof value === 'object' ? value as Record<string, unknown> : {}),
  }));
}
function schemaDiagnostic(request: ServerRequestEntry): string | undefined {
  const value = schema(request);
  if (value.type !== undefined && value.type !== 'object') return '表单 schema 顶层类型必须为 object';
  const properties = value.properties;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) {
    return Object.keys(value).length ? '表单 schema 缺少有效 properties 定义' : undefined;
  }
  const required = Array.isArray(value.required) ? value.required : [];
  for (const name of required) {
    if (typeof name !== 'string' || !(name in properties)) return `required 字段 ${String(name)} 没有对应属性定义`;
  }
  for (const [name, field] of Object.entries(properties)) {
    if (!field || typeof field !== 'object' || Array.isArray(field)) return `${name} 的 schema 定义无效`;
    const type = (field as Record<string, unknown>).type;
    if (!['string', 'number', 'integer', 'boolean'].includes(String(type))) return `${name} 类型 ${String(type)} 不属于支持的 primitive 类型`;
  }
  return undefined;
}
function isRequired(request: ServerRequestEntry, name: string): boolean {
  const required = (request.payload.requestedSchema as { required?: unknown } | undefined)?.required;
  return Array.isArray(required) && required.includes(name);
}
function formValue(request: ServerRequestEntry, name: string) {
  request.values[name] ??= typeof schemaFields(request).find((field) => field.name === name)?.type === 'boolean' ? false : '';
  return {
    get value(): unknown { return request.values[name]; },
    set value(value: unknown) {
      const type = schemaFields(request).find((field) => field.name === name)?.type;
      request.values[name] = (type === 'number' || type === 'integer') && value !== '' && value !== null
        ? Number(value)
        : value;
    },
  };
}
function respond(request: ServerRequestEntry, decision: ServerRequestDecision) { emit('respond', request.requestId, decision); }
function validateForm(request: ServerRequestEntry): string | undefined {
  const diagnostic = schemaDiagnostic(request);
  if (diagnostic) return diagnostic;
  const fields = schemaFields(request);
  const fieldNames = new Set(fields.map((field) => field.name));
  for (const name of Object.keys(request.values)) {
    if (!fieldNames.has(name)) return `${name} 不是 schema 声明的字段`;
  }
  for (const field of fields) {
    const value = request.values[field.name];
    if (isRequired(request, field.name) && (value === undefined || value === '' || value === null)) return `${String(field.title || field.name)} 为必填项`;
    if (value === undefined || value === '') continue;
    const type = field.type;
    if (type === 'string' && typeof value !== 'string') return `${field.name} 类型应为文本`;
    if ((type === 'number' || type === 'integer') && (typeof value !== 'number' || (type === 'integer' && !Number.isInteger(value)))) return `${field.name} 类型应为${type === 'integer' ? '整数' : '数字'}`;
    if (type === 'boolean' && typeof value !== 'boolean') return `${field.name} 类型应为布尔值`;
    if (Array.isArray(field.enum) && !field.enum.includes(value)) return `${field.name} 必须选择允许的值`;
  }
  return undefined;
}
function acceptForm(request: ServerRequestEntry) {
  const error = validateForm(request);
  if (error) { errors[keyOf(request)] = error; return; }
  const content = Object.fromEntries(schemaFields(request)
    .filter((field) => request.values[field.name] !== undefined &&
      !((field.type === 'number' || field.type === 'integer') && request.values[field.name] === ''))
    .map((field) => [field.name, request.values[field.name]]));
  respond(request, { action: 'accept', content });
}
</script>

<style scoped>
.server-request-panel { display: grid; gap: 16px; padding: 20px; border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); background: var(--bg-card); color: var(--text-primary); }
.panel-heading, .panel-heading > div, .request-card header, .actions { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
h2, h3, h4, p { margin: 0; }
.subtle, .empty, small, .field-label small { color: var(--text-muted); }
.request-count { padding: 4px 8px; border-radius: 999px; background: var(--input-bg); font-size: .8rem; }
.request-card { display: grid; gap: 10px; padding: 16px; border: 1px solid var(--border-subtle); border-radius: var(--radius-md); }
.request-card textarea, .request-card input:not([type="checkbox"]), .request-card select { width: 100%; box-sizing: border-box; padding: 9px 10px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--input-bg); color: var(--text-primary); }
.request-card textarea, .actions { display: flex; flex-wrap: wrap; gap: 8px; }
.request-list { display: grid; gap: 12px; }
.message { line-height: 1.5; }
.payload { max-height: 240px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; padding: 12px; border-radius: var(--radius-sm); background: var(--input-bg); }
.url-value code { overflow-wrap: anywhere; }
.form-fields { display: grid; gap: 12px; }
.field-label { display: grid; gap: 5px; }
.required, .error { color: var(--error-color, #dc2626); }
button { border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 8px 12px; cursor: pointer; color: var(--text-primary); background: var(--input-bg); }
button.primary { color: white; background: var(--accent-color); }
button:disabled { opacity: .55; cursor: not-allowed; }
.empty { text-align: center; padding: 16px; }
</style>
