<template>
  <div class="tool-console">
    <section class="tool-list" aria-label="工具与参数">
    <h3 class="pane-title">工具与参数</h3>
    <!-- Empty State -->
    <div v-if="tools.length === 0" class="empty-state">
      <div class="empty-mark" aria-hidden="true">⌕</div>
      <h3>暂无可用工具</h3>
      <p>连接 MCP 服务器后，工具列表将显示在这里</p>
    </div>

    <!-- Tool Cards -->
    <article
      v-for="(tool, index) in tools"
      :style="{ order: index * 2 + 2 }"
      :key="tool.name"
      class="tool-card"
      :class="{ 'expanded': expandedTool === tool.name }"
    >
      <!-- Tool Header -->
      <div class="tool-header" @click="toggleTool(tool.name)">
        <div class="tool-info">
          <div class="tool-icon">
            <img
              v-if="toolIcon(tool)"
              class="tool-icon-image"
              :src="toolIcon(tool)"
              :alt="`${tool.title || tool.name} 图标`"
              referrerpolicy="no-referrer"
            />
            <svg v-else width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
            </svg>
          </div>
          <div class="tool-meta">
            <h3 :title="tool.title || tool.name"><template v-for="(part, i) in (tool.title || tool.name).split('_')" :key="i"><template v-if="i">_<wbr></template>{{ part }}</template></h3>
            <p v-if="tool.description && expandedTool !== tool.name" class="tool-desc-preview">{{ tool.description }}</p>
          </div>
        </div>
        <div class="tool-actions">
          <span class="fields-count" v-if="fields(tool).length">
            {{ fields(tool).length }} 参数
          </span>
          <button type="button" :aria-expanded="expandedTool === tool.name" :aria-label="tool.title || tool.name" class="expand-btn" :class="{ 'rotated': expandedTool === tool.name }">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <polyline points="6 9 12 15 18 9"/>
            </svg>
          </button>
        </div>
      </div>

      <!-- Tool Body (Expandable) -->
      <div class="tool-body" v-show="expandedTool === tool.name">
        <!-- Markdown Description -->
        <div v-if="tool.description" class="markdown-description" v-html="renderMarkdown(tool.description)"></div>

        <!-- Tool Parameters (Only show if fields exist) -->
        <div v-if="fields(tool).length > 0" class="schema-fields">
          <label class="input-label">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2"/>
              <line x1="3" y1="9" x2="21" y2="9"/>
              <line x1="9" y1="21" x2="9" y2="9"/>
            </svg>
            参数配置
          </label>
          <div class="fields-grid">
            <div class="schema-field" v-for="field in fields(tool)" :key="field">
              <div class="field-header">
                <span class="field-name">{{ field }}<span v-if="isRequired(tool, field)" class="required-mark" aria-label="必填" title="必填">*</span></span>
                <span v-if="fieldType(tool, field)" class="field-type" :title="`调试: inputType=${getInputType(tool, field)}, schemaType=${fieldType(tool, field)}`">{{ fieldType(tool, field) }}</span>
              </div>
              <p v-if="fieldDescription(tool, field)" class="field-desc">{{ fieldDescription(tool, field) }}</p>

              <!-- String Input -->
              <input
                v-if="getInputType(tool, field) === 'text'"
                type="text"
                v-model="schemaEntry(tool)[field]"
                :placeholder="getPlaceholder(tool, field)"
                class="field-input"
                :class="{ 'has-error': validationErrors[tool.name]?.[field] }"
                @input="clearFieldError(tool.name, field)"
              />

              <!-- Number Input -->
              <input
                v-else-if="getInputType(tool, field) === 'number'"
                type="number"
                v-model="schemaEntry(tool)[field]"
                :placeholder="getPlaceholder(tool, field)"
                :min="getFieldMin(tool, field)"
                :max="getFieldMax(tool, field)"
                :step="getFieldStep(tool, field)"
                class="field-input"
                :class="{ 'has-error': validationErrors[tool.name]?.[field] }"
                @input="clearFieldError(tool.name, field)"
              />

              <!-- Boolean Toggle -->
              <div v-else-if="getInputType(tool, field) === 'boolean'" class="toggle-wrapper">
                <label class="toggle">
                  <input
                    type="checkbox"
                    v-model="booleanEntry(tool)[field]"
                    @change="clearFieldError(tool.name, field)"
                  />
                  <span class="toggle-slider"></span>
                </label>
                <span class="toggle-label">{{ booleanEntry(tool)[field] ? '是' : '否' }}</span>
              </div>

              <!-- Enum Select -->
              <select
                v-else-if="getInputType(tool, field) === 'select'"
                v-model="schemaEntry(tool)[field]"
                class="field-select"
                :class="{ 'has-error': validationErrors[tool.name]?.[field] }"
                @change="clearFieldError(tool.name, field)"
              >
                <option value="" disabled>请选择...</option>
                <option
                  v-for="option in getEnumOptions(tool, field)"
                  :key="option"
                  :value="option"
                >
                  {{ option }}
                </option>
              </select>

              <!-- Array/Object Textarea -->
              <textarea
                v-else-if="getInputType(tool, field) === 'json'"
                v-model="schemaEntry(tool)[field]"
                :placeholder="getPlaceholder(tool, field)"
                rows="3"
                class="json-textarea small"
                :class="{ 'has-error': validationErrors[tool.name]?.[field] }"
                @input="clearFieldError(tool.name, field)"
              ></textarea>

              <!-- Validation Error -->
              <p class="field-error" v-if="validationErrors[tool.name]?.[field]">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
                </svg>
                {{ validationErrors[tool.name][field] }}
              </p>
            </div>
          </div>
        </div>

        <!-- Run Button -->
        <button
          class="run-button"
          type="button"
          @click.stop="handleCall(tool)"
          :disabled="callingTools.has(tool.name)"
        >
          <div v-if="callingTools.has(tool.name)" class="btn-loader"></div>
          <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <polygon points="5 3 19 12 5 21 5 3"/>
          </svg>
          {{ callingTools.has(tool.name) ? '执行中...' : '执行工具' }}
        </button>

        <!-- Validation Error Summary -->
        <div v-if="validationErrors[tool.name] && Object.keys(validationErrors[tool.name]).length > 0" class="validation-summary">
          <div class="summary-header">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
              <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
            <span>请修复以下问题后再执行:</span>
          </div>
          <ul class="error-list">
            <li v-for="(error, field) in validationErrors[tool.name]" :key="field">
              <strong>{{ field }}</strong>: {{ error }}
            </li>
          </ul>
        </div>


      </div>
    </article>
    </section>
    <section class="output-pane" tabindex="0" :class="{ empty: !selectedResults.length, running: expandedTool && callingTools.has(expandedTool) }" aria-label="执行结果" :style="{ order: expandedTool ? tools.findIndex(t => t.name === expandedTool) * 2 + 3 : tools.length * 2 + 3 }">
      <header class="response-heading">
        <h3 class="pane-title">执行结果 <code v-if="expandedTool">{{ expandedTool }}</code></h3>
      </header>
      <p role="status" class="output-status" v-if="expandedTool && callingTools.has(expandedTool)">执行中…{{ selectedResults.length ? ' 以下为上次结果' : '' }}</p>
      <p v-else-if="!selectedResults.length" class="output-status"><span class="output-icon" aria-hidden="true">{ }</span>{{ expandedTool ? '尚未执行' : '选择一个工具，执行后在这里查看结果。' }}</p>
        <!-- Local Tool Result -->
        <details
          v-for="(result, index) in selectedResults"
          :open="index === 0"
          :key="result.id"
          class="local-result"
          :class="result.status"
        >
          <summary class="result-header">
            <div class="result-status-title">
              <div class="result-status-pill" :class="result.status">
                <svg v-if="result.status === 'success'" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                  <polyline points="20 6 9 17 4 12"/>
                </svg>
                <svg v-else width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3">
                  <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
                </svg>
                {{ result.status === 'success' ? '成功' : '失败' }}
              </div>
            </div>
            <time class="result-time">{{ result.timestamp }}</time>
          </summary>
          <pre v-if="result.payload !== undefined" class="result-payload-box">{{ result.payload }}</pre>
          <pre v-else-if="result.rpcError" class="result-rpc-error">{{ formatValue(result.rpcError) }}</pre>
          <p v-else-if="result.status === 'error'" class="result-msg">{{ result.message }}</p>
        </details>
    </section>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue';
import type { Tool, ToolCallPayload, ToolResultEntry } from '@/types';
import { renderSafeMarkdown } from '@/utils/markdown';

const props = defineProps<{
  tools: Tool[],
  callingTools: Set<string>,
  results: ToolResultEntry[]
}>();

const emits = defineEmits<{
  (event: 'call', payload: ToolCallPayload): void;
}>();

const jsonArgs = reactive<Record<string, string>>({});
const schemaArgs = reactive<Record<string, Record<string, string>>>({});
const booleanArgs = reactive<Record<string, Record<string, boolean>>>({});
const jsonErrors = reactive<Record<string, string | null>>({});
const validationErrors = reactive<Record<string, Record<string, string>>>({});
const expandedTool = ref<string | null>(null);

const selectedResults = computed(() => props.results.filter(item => item.toolName === expandedTool.value));

function renderMarkdown(text: string): string {
  try {
    return renderSafeMarkdown(text);
  } catch {
    return '';
  }
}

function toolIcon(tool: Tool): string | undefined {
  const icon = tool.icons?.find((candidate) => candidate.mimeType?.startsWith('image/')) ?? tool.icons?.[0];
  if (!icon || typeof icon.src !== 'string') return undefined;
  if (/^data:image\/(png|jpeg|jpg|webp);base64,/i.test(icon.src)) return icon.src;
  try {
    const parsed = new URL(icon.src, globalThis.location?.href);
    return ['http:', 'https:'].includes(parsed.protocol) ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function formatValue(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toggleTool(toolName: string) {
  expandedTool.value = expandedTool.value === toolName ? null : toolName;
  if (validationErrors[toolName]) {
    delete validationErrors[toolName];
  }
}

function clearFieldError(toolName: string, field: string) {
  if (validationErrors[toolName] && validationErrors[toolName][field]) {
    delete validationErrors[toolName][field];
  }
}

function fields(tool: Tool): string[] {
  const schema = tool.input_schema as Record<string, any> | undefined;
  if (!schema) return [];
  const properties = schema.properties as Record<string, any> | undefined;
  if (!properties) return [];
  return Object.keys(properties);
}

function propertySchema(tool: Tool, field: string): Record<string, any> | undefined {
  const schema = tool.input_schema as Record<string, any> | undefined;
  const properties = schema?.properties as Record<string, any> | undefined;
  return properties?.[field];
}

function normalizeType(type: unknown): string | undefined {
  if (!type) return undefined;
  if (Array.isArray(type)) {
    return type.find((item) => item !== 'null') ?? (type[0] as string | undefined);
  }
  return typeof type === 'string' ? type : undefined;
}

function fieldType(tool: Tool, field: string): string | undefined {
  const schema = propertySchema(tool, field);
  return normalizeType(schema?.type) ?? schema?.format ?? undefined;
}

function fieldDescription(tool: Tool, field: string): string | undefined {
  const schema = propertySchema(tool, field);
  return schema?.description;
}

function isRequired(tool: Tool, field: string): boolean {
  const schema = tool.input_schema as Record<string, any> | undefined;
  const required = schema?.required as string[] | undefined;
  return required?.includes(field) ?? false;
}

function getInputType(tool: Tool, field: string): 'text' | 'number' | 'boolean' | 'select' | 'json' {
  const schema = propertySchema(tool, field);
  if (!schema) return 'text';
  if (schema.enum && Array.isArray(schema.enum)) return 'select';
  const type = normalizeType(schema.type);
  switch (type) {
    case 'number':
    case 'integer': return 'number';
    case 'boolean': return 'boolean';
    case 'array':
    case 'object': return 'json';
    default: return 'text';
  }
}

function getEnumOptions(tool: Tool, field: string): string[] {
  const schema = propertySchema(tool, field);
  return schema?.enum ?? [];
}

function getPlaceholder(tool: Tool, field: string): string {
  const schema = propertySchema(tool, field);
  const type = normalizeType(schema?.type);
  // Examples are display hints only; never initialize the submitted value from them.
  if ((!type || type === 'string') && typeof schema?.description === 'string') {
    const temporal = /(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|yyyy[-/]mm[-/]dd)(?:[T ](?:\d{1,2}:\d{2}|hh:mm)(?::(?:\d{2}|ss))?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)?|\b(?:\d{1,2}:\d{2}(?::\d{2})?|hh:mm(?::ss)?)\b/i;
    const example = schema.description.match(/(?:例如|示例|比如|例[:：]|for example|e\.g\.|example)\s*[:：]?\s*[`"'“]?([^\n；;]+)/i);
    const hint = example?.[1].match(temporal) ?? schema.description.match(temporal);
    if (hint) return hint[0];
  }
  if (schema?.default !== undefined) return `默认: ${JSON.stringify(schema.default)}`;
  switch (type) {
    case 'number':
    case 'integer': return '输入数字';
    case 'array': return '["item1", "item2"]';
    case 'object': return '{"key": "value"}';
    default: return `输入 ${field}`;
  }
}

function getFieldMin(tool: Tool, field: string): number | undefined {
  const schema = propertySchema(tool, field);
  return schema?.minimum;
}

function getFieldMax(tool: Tool, field: string): number | undefined {
  const schema = propertySchema(tool, field);
  return schema?.maximum;
}

function getFieldStep(tool: Tool, field: string): number | undefined {
  const schema = propertySchema(tool, field);
  const type = normalizeType(schema?.type);
  return type === 'integer' ? 1 : undefined;
}

function schemaEntry(tool: Tool): Record<string, string> {
  if (!schemaArgs[tool.name]) schemaArgs[tool.name] = {};
  return schemaArgs[tool.name];
}

function booleanEntry(tool: Tool): Record<string, boolean> {
  if (!booleanArgs[tool.name]) booleanArgs[tool.name] = {};
  return booleanArgs[tool.name];
}

function coerceValue(raw: any, schema?: Record<string, any>): unknown {
  // 确保 raw 是字符串类型,避免 .trim() 错误
  if (raw === null || raw === undefined) return undefined;

  // 如果已经是数字类型,直接返回(来自 v-model 的数字)
  if (typeof raw === 'number') {
    return raw;
  }

  // 转换为字符串
  const rawStr = String(raw);
  const trimmed = rawStr.trim();

  if (!trimmed) return undefined;
  const type = normalizeType(schema?.type);
  if (!type) return trimmed;
  switch (type) {
    case 'number':
    case 'integer':
      const numberValue = Number(trimmed);
      return Number.isFinite(numberValue) ? numberValue : trimmed;
    case 'boolean':
      if (['true', '1'].includes(trimmed.toLowerCase())) return true;
      if (['false', '0'].includes(trimmed.toLowerCase())) return false;
      return trimmed;
    case 'array':
    case 'object':
      try { return JSON.parse(trimmed); } catch { return trimmed; }
    default: return trimmed;
  }
}

function buildPayload(tool: Tool): Record<string, unknown> | undefined {
  const fieldList = fields(tool);
  if (fieldList.length === 0) {
    const raw = (jsonArgs[tool.name] ?? '').trim();
    if (!raw) {
      jsonErrors[tool.name] = null;
      return undefined;
    }
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        jsonErrors[tool.name] = null;
        return parsed as Record<string, unknown>;
      }
      jsonErrors[tool.name] = '请输入一个 JSON 对象';
      return undefined;
    } catch (err) {
      jsonErrors[tool.name] = err instanceof Error ? err.message : '无法解析 JSON';
      return undefined;
    }
  }

  const stringValues = schemaEntry(tool);
  const boolValues = booleanEntry(tool);
  const payload: Record<string, unknown> = {};

  fieldList.forEach((field) => {
    const inputType = getInputType(tool, field);
    const schema = propertySchema(tool, field);
    if (inputType === 'boolean') {
      if (boolValues[field] !== undefined) payload[field] = boolValues[field];
    } else {
      const entry = stringValues[field] ?? '';
      const converted = coerceValue(entry, schema);
      // 对于数字类型,0 是有效值,不应该被过滤
      if (converted !== undefined && converted !== '') {
        payload[field] = converted;
      }
    }
  });

  return Object.keys(payload).length === 0 ? undefined : payload;
}

function handleCall(tool: Tool) {
  if (!validationErrors[tool.name]) validationErrors[tool.name] = {};
  else Object.keys(validationErrors[tool.name]).forEach(key => delete validationErrors[tool.name][key]);
  jsonErrors[tool.name] = null;

  const fieldList = fields(tool);
  let hasError = false;

  if (fieldList.length > 0) {
    const stringValues = schemaEntry(tool);
    const boolValues = booleanEntry(tool);

    fieldList.forEach(field => {
      const inputType = getInputType(tool, field);
      const value = inputType === 'boolean' ? boolValues[field] : stringValues[field];

      if (isRequired(tool, field)) {
        // 对于 number 类型,使用更精确的验证
        if (inputType === 'number') {
          // 检查是否为空或无效
          if (value === undefined || value === null || value === '') {
            validationErrors[tool.name][field] = '此参数为必填项';
            hasError = true;
          } else if (typeof value === 'string') {
            // 检查字符串是否能转换为有效数字
            const numValue = Number(value.trim());
            if (!Number.isFinite(numValue)) {
              validationErrors[tool.name][field] = '请输入有效的数字';
              hasError = true;
            }
          }
        } else if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
          validationErrors[tool.name][field] = '此参数为必填项';
          hasError = true;
        }
      }
    });
  } else {
    // No explicit fields defined, allow empty execution
    jsonErrors[tool.name] = null;
  }

  if (hasError) {
    return;
  }

  const args = buildPayload(tool);

  if (jsonErrors[tool.name]) {
    return;
  }

  emits('call', { name: tool.name, args });
}
</script>

<style scoped>
.tool-list {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.empty-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 56px 24px;
  text-align: center;
  color: var(--text-muted);
}

.empty-mark {
  width: 46px;
  height: 46px;
  display: grid;
  place-items: center;
  border: 1px solid color-mix(in srgb, var(--primary-color) 40%, transparent);
  border-radius: 12px;
  color: var(--primary-color);
  background: var(--badge-bg);
  font-family: var(--font-sans);
  font-size: 14px;
  margin-bottom: 14px;
}

.empty-state h3 {
  font-size: 18px;
  font-weight: 600;
  color: var(--text-secondary);
  margin-bottom: 7px;
}

.empty-state p {
  font-size: 13px;
  color: var(--text-muted);
}

.tool-card {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  overflow: hidden;
  transition: border-color var(--transition-fast);
}



.tool-card.expanded {
  border-color: color-mix(in srgb, var(--primary-color) 40%, var(--border-subtle));
}

.tool-card:hover { border-color:var(--tool-hover-border); box-shadow:var(--shadow-sm); }

.tool-header {
  padding: 14px 16px;
  display: flex;
  gap: 10px;
  align-items: flex-start;
  cursor: pointer;
  transition: background var(--transition-fast);
}

.tool-header:hover {
  background: var(--bg-card-hover);
}

.tool-info {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.tool-icon {
  width: 34px;
  height: 34px;
  background: var(--badge-bg);
  border: 1px solid color-mix(in srgb, var(--primary-color) 35%, transparent);
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--primary-color);
  flex-shrink: 0;
}

.tool-icon-image {
  width: 100%;
  height: 100%;
  object-fit: contain;
  border-radius: calc(var(--radius-sm) - 1px);
}

.tool-meta {
  flex: 1;
  min-width: 0;
}

.tool-meta h3 {
  font: 600 14px/1.4 var(--font-mono);
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow: hidden;
  margin: 0 0 4px;
  color: var(--text-primary);
}

.tool-card.expanded .tool-meta h3 {
  display: block;
  -webkit-line-clamp: unset;
  overflow: visible;
}

.tool-desc-preview {
  font-size: 13px;
  color: var(--text-muted);
  margin: 0;
  line-height: 1.6;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.markdown-description {
  margin-top: 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-secondary);
  border-bottom: 1px dashed var(--border-subtle);
  padding-bottom: 16px;
  max-height: 300px;
  overflow-y: auto;
  overflow-x: hidden;
  word-break: break-word;
  overflow-wrap: break-word;
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb-bg) var(--scrollbar-track-bg);
}

.markdown-description :deep(p) { margin: 8px 0; }
.markdown-description :deep(code) {
  background: var(--badge-bg);
  color: var(--primary-color);
  padding: 2px 5px;
  border-radius: 4px;
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 400;
}
.markdown-description :deep(pre) {
  background: var(--input-bg);
  border: 1px solid var(--border-subtle);
  padding: 12px;
  border-radius: 8px;
  overflow-x: auto;
  overflow-y: hidden;
  margin: 12px 0;
  white-space: pre-wrap;
  word-wrap: break-word;
  width: 100%;
}
.markdown-description :deep(ul), .markdown-description :deep(ol) {
  padding-left: 20px;
  margin: 8px 0;
}
.markdown-description :deep(li) { margin: 4px 0; }
.markdown-description :deep(strong) {
  color: var(--text-primary);
  font-weight: 700;
}

.tool-actions {
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  gap: 10px;
}

.fields-count {
  flex-shrink: 0;
  white-space: nowrap;
  font-size: 13px;
  padding: 3px 10px;
  background: var(--badge-bg);
  color: var(--primary-color);
  border-radius: var(--radius-full);
  font-weight: 400;
}

.expand-btn {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  background: transparent;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--transition-fast);
}

.expand-btn:hover {
  background: var(--bg-card-hover);
  color: var(--text-primary);
}

.expand-btn.rotated {
  transform: rotate(180deg);
}

.tool-body {
  padding: 0 16px 16px;
  border-top: 1px solid var(--border-subtle);
}

.input-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 400;
  color: var(--text-muted);
  margin: 16px 0 10px;
}

.textarea-wrapper {
  position: relative;
}

.json-textarea {
  width: 100%;
  padding: 12px;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: 12.5px;
  resize: vertical;
  min-height: 100px;
  transition: border-color var(--transition-fast);
}

.json-textarea.small {
  min-height: 70px;
  font-size: 12.5px;
}

.json-textarea:focus {
  outline: none;
  border-color: var(--border-focus);
}

.json-textarea.has-error {
  border-color: var(--error);
  background: var(--error-bg);
}

.field-error {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  font-size: 13px;
  color: var(--error);
  font-weight: 400;
}

.fields-grid {
  display: grid;
  gap: 16px;
}

.schema-field {
  min-width: 0;
  display: flex;
  flex-direction: column;
}

.field-header {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.field-name {
  font: 600 13px/1.5 var(--font-mono);
  color: var(--text-primary);
  overflow-wrap: anywhere;
}

.required-mark {
  color: var(--error);
  margin-left: 2px;
}

.field-type {
  font-size: 13px;
  padding: 2px 8px;
  background: var(--badge-bg);
  color: var(--text-muted);
  border-radius: var(--radius-full);
  font-family: var(--font-sans);
}

.schema-field > :not(:first-child, .field-desc) { margin-top: 6px; }

.field-desc {
  font-size: 12.5px;
  color: var(--text-secondary);
  margin: 4px 0 0;
  line-height: 1.5;
}

.field-input {
  width: 100%;
  padding: 10px 12px;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 14px;
  transition: border-color var(--transition-fast);
}

.field-input:focus {
  outline: none;
  border-color: var(--border-focus);
}

.field-input.has-error {
  border-color: var(--error);
  background: var(--error-bg);
}

.field-select {
  width: 100%;
  padding: 10px 12px;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 14px;
  cursor: pointer;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23829398' stroke-width='2'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
  background-repeat: no-repeat;
  background-position: right 12px center;
  padding-right: 36px;
}

.field-select.has-error {
  border-color: var(--error);
}

.toggle-wrapper {
  display: flex;
  align-items: center;
  gap: 12px;
}

.toggle {
  position: relative;
  display: inline-block;
  width: 48px;
  height: 26px;
}

.toggle input {
  opacity: 0;
  width: 0;
  height: 0;
}

.toggle-slider {
  position: absolute;
  cursor: pointer;
  top: 0; left: 0; right: 0; bottom: 0;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: 26px;
  transition: all var(--transition-fast);
}

.toggle-slider:before {
  position: absolute;
  content: "";
  height: 20px; width: 20px;
  left: 2px; bottom: 2px;
  background: var(--text-muted);
  border-radius: 50%;
  transition: all var(--transition-fast);
}

.toggle input:checked + .toggle-slider {
  background: var(--badge-bg);
  border-color: var(--primary-color);
}

.toggle input:checked + .toggle-slider:before {
  transform: translateX(22px);
  background: var(--primary-color);
}

.run-button {
  width: 100%;
  margin-top: 16px;
  padding: 12px 20px;
  background: var(--primary-color);
  border: 1px solid var(--primary-color);
  border-radius: var(--radius-md);
  color: var(--on-primary);
  font-size: 14px;
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: background var(--transition-fast);
}

.run-button:hover:not(:disabled) {
  background: var(--primary-hover);
  border-color: var(--primary-hover);
}

.run-button:disabled {
  opacity: .8;
  cursor: not-allowed;
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle);
  color: var(--text-dim);
}

.btn-loader {
  width: 14px;
  height: 14px;
  border: 2px solid rgba(255, 255, 255, 0.2);
  border-top-color: currentColor;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

/* Local Result Styles */
.local-result {
  margin-top: 20px;
  padding: 16px;
  background: var(--panel-bg-subtle);
  border-radius: var(--radius-md);
  border: 1px solid var(--border-subtle);
  border-left: 3px solid transparent;
}

.local-result.success {
  border-left-color: var(--success);
}

.local-result.error {
  border-left-color: var(--error);
}

.result-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 10px;
}

.result-status-pill {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 400;
  letter-spacing: 0.05em;
}

.result-status-pill.success { color: var(--success); }
.result-status-pill.error { color: var(--error); }

.result-time {
  font-size: 13px;
  color: var(--text-dim);
  font-family: var(--font-sans);
}

.result-msg {
  font-size: 14px;
  margin: 0 0 10px;
  color: var(--text-secondary);
  line-height: 1.5;
  word-break: break-all;
  max-width: 100%;
}

.result-payload-box {
  margin: 0;
  padding: 12px;
  background: var(--input-bg);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  font-size: 12.5px;
  color: var(--text-secondary);
  overflow: auto;
  max-height: 300px;
  max-width: 100%;
  font-family: var(--font-mono);
  white-space: pre-wrap;
  word-break: break-all;
}

@keyframes slideUp {
  from { opacity: 0; transform: translateY(-10px); }
  to { opacity: 1; transform: translateY(0); }
}

/* Validation Error Summary */
.validation-summary {
  margin-top: 12px;
  padding: 12px;
  background: var(--error-bg);
  border: 1px solid color-mix(in srgb, var(--error) 35%, transparent);
  border-radius: var(--radius-md);
}

.summary-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 18px;
  font-weight: 600;
  color: var(--error);
  margin-bottom: 8px;
}

.error-list {
  margin: 0;
  padding-left: 20px;
  list-style: none;
}

.error-list li {
  font-size: 13px;
  color: var(--text-secondary);
  margin: 4px 0;
  position: relative;
}

.error-list li::before {
  content: "•";
  position: absolute;
  left: -12px;
  color: var(--error);
  font-weight: 400;
}

.error-list strong {
  color: var(--text-primary);
  font-weight: 700;
}

.tool-console { display:grid; grid-template-columns:minmax(360px, 420px) minmax(0, 1fr); gap:16px; align-items:start; }
.pane-title { font-size:16px; font-weight:600; display:flex; align-items:baseline; flex-wrap:wrap; gap:8px; }
.pane-title code, .output-status { font-size:13px; color:var(--text-secondary); overflow-wrap:anywhere; }
.output-pane {
  background:var(--bg-card); color:var(--text-primary); padding:0 18px 18px;
  border:1px solid var(--border-subtle);
  border-radius:16px; min-width:0;
}
.output-pane.running { border-top-color:var(--primary-color); }
.response-heading { display:flex; align-items:baseline; justify-content:space-between; flex-wrap:wrap; gap:6px 12px; padding:14px 0; border-bottom:1px solid var(--border-subtle); }
.response-heading h3 { min-width:0; }
.response-heading time { font:400 13px/1.5 var(--font-sans); color:var(--text-muted); }
.output-status { margin-top:18px; }
.local-result { background:var(--bg-card); overflow-wrap:anywhere; }
.local-result:not([open]) summary { margin-bottom:0; }
.result-content-text :deep(a) { color:var(--primary-color); }
.result-content-text :deep(img) { max-width:100%; }
.local-result pre { white-space:pre-wrap; overflow-wrap:anywhere; }
.local-result summary { cursor:pointer; }
.output-pane.empty { align-self:stretch; display:flex; flex-direction:column; }
.output-pane.empty .output-status { flex:1; display:grid; align-content:center; justify-items:center; gap:8px; padding:12px; text-align:center; margin:0; }
.output-icon { font:400 14px/1.5 var(--font-sans); color:var(--primary-color); }
.local-result pre { background:var(--workspace-chip); padding:12px; border-radius:6px; font-family:var(--font-mono); }
@media (min-width:900px) {
  .output-pane:not(.empty) { position:sticky; top:16px; max-height:calc(100vh - 32px); overflow:auto; scrollbar-gutter:stable; }
  .output-pane .result-payload-box { max-height:none; overflow:visible; }
}
@media (width < 900px) {
  .tool-console { display:flex; flex-direction:column; align-items:stretch; gap:10px; }
  .tool-list { display:contents; }
  .output-pane { min-height:0; }
}
.result-rpc-error, .error-list strong { font: 400 12.5px/1.5 var(--font-mono); }

:where(section,article,li,.card,.panel){transition:border-color var(--transition-fast),box-shadow var(--transition-fast)}

</style>
