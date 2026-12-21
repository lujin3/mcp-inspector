<template>
  <div class="tool-list">
    <!-- Empty State -->
    <div v-if="tools.length === 0" class="empty-state">
      <div class="empty-icon">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
          <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
        </svg>
      </div>
      <h3>暂无可用工具</h3>
      <p>连接 MCP 服务器后，工具列表将显示在这里</p>
    </div>

    <!-- Tool Cards -->
    <article 
      v-for="tool in tools" 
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
            <h3>{{ tool.title || tool.name }}</h3>
            <p v-if="tool.description && expandedTool !== tool.name" class="tool-desc-preview">{{ tool.description }}</p>
          </div>
        </div>
        <div class="tool-actions">
          <span class="fields-count" v-if="fields(tool).length">
            {{ fields(tool).length }} 参数
          </span>
          <button class="expand-btn" :class="{ 'rotated': expandedTool === tool.name }">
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
                <div class="field-info">
                  <span class="field-name">{{ field }}</span>
                  <span v-if="isRequired(tool, field)" class="required-badge">必填</span>
                </div>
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

        <!-- Local Tool Result -->
        <div 
          v-for="result in results.filter(r => r.toolName === tool.name)" 
          :key="result.id"
          class="local-result animate-fadeIn"
          :class="result.status"
        >
          <div class="result-header">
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
          </div>
          <p v-if="result.isError" class="result-msg result-error-state">工具错误：{{ result.message }}</p>
          <p v-else-if="result.message" class="result-msg">{{ result.message }}</p>
          <pre v-if="result.rpcError" class="result-rpc-error">JSON-RPC 错误\n{{ formatValue(result.rpcError) }}</pre>
          <div v-if="result.content?.length" class="result-content">
            <h4>原始内容</h4>
            <div v-for="(block, index) in result.content" :key="`${result.id}-content-${index}`" class="result-content-block">
              <div v-if="block.type === 'text' && typeof block.text === 'string'" class="result-content-text" v-html="renderMarkdown(block.text)"></div>
              <pre v-else-if="block.type === 'image' || block.type === 'audio'" class="result-content-image">{{ block.mimeType || block.type }} · {{ block.data ? '数据已保留（base64）' : '无内嵌数据' }}</pre>
              <pre v-else class="result-content-unknown">未知内容块（只读诊断）\n{{ formatValue(block) }}</pre>
              <pre v-if="block.annotations" class="result-content-annotations">注释\n{{ formatValue(block.annotations) }}</pre>
            </div>
          </div>
          <pre v-if="result.structuredContent !== undefined" class="result-structured">结构化输出{{ result.schemaValid === undefined ? '' : result.schemaValid ? ' · schema 通过' : ' · schema 不匹配' }}\n{{ formatValue(result.structuredContent) }}</pre>
          <p v-if="result.schemaError" class="result-msg result-schema-error">{{ result.schemaError }}</p>
          <pre v-if="result.outputSchema" class="result-output-schema">输出 schema\n{{ formatValue(result.outputSchema) }}</pre>
          <pre v-if="result.payload" class="result-payload-box">{{ result.payload }}</pre>
          <pre v-if="toolForResult(result)?.annotations" class="result-annotations">注释\n{{ formatValue(toolForResult(result)?.annotations) }}</pre>
        </div>
      </div>
    </article>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref } from 'vue';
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

function toolForResult(result: ToolResultEntry): Tool | undefined {
  return props.tools.find((tool) => tool.name === result.toolName);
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
    console.log('coerceValue: 接收到数字类型', raw);
    return raw;
  }
  
  // 转换为字符串
  const rawStr = String(raw);
  const trimmed = rawStr.trim();
  console.log('coerceValue: raw=', raw, 'trimmed=', trimmed, 'schema.type=', schema?.type);
  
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
      } else if (inputType === 'number' && converted === 0) {
        // 特殊处理:0 是有效的数字值
        payload[field] = 0;
      }
    }
  });
  
  return Object.keys(payload).length === 0 ? undefined : payload;
}

function handleCall(tool: Tool) {
  console.log('=== handleCall 开始 ===');
  console.log('工具名称:', tool.name);
  
  if (!validationErrors[tool.name]) validationErrors[tool.name] = {};
  else Object.keys(validationErrors[tool.name]).forEach(key => delete validationErrors[tool.name][key]);
  jsonErrors[tool.name] = null;

  const fieldList = fields(tool);
  console.log('参数列表:', fieldList);
  let hasError = false;

  if (fieldList.length > 0) {
    const stringValues = schemaEntry(tool);
    const boolValues = booleanEntry(tool);
    
    console.log('当前参数值:', stringValues);
    console.log('布尔参数值:', boolValues);
    
    fieldList.forEach(field => {
      const inputType = getInputType(tool, field);
      const fieldTypeStr = fieldType(tool, field);
      const isReq = isRequired(tool, field);
      const value = inputType === 'boolean' ? boolValues[field] : stringValues[field];
      
      console.log(`参数 "${field}":`, {
        inputType,
        fieldType: fieldTypeStr,
        required: isReq,
        value,
        valueType: typeof value
      });
      
      if (isRequired(tool, field)) {
        
        // 对于 number 类型,使用更精确的验证
        if (inputType === 'number') {
          // 检查是否为空或无效
          if (value === undefined || value === null || value === '') {
            console.log(`  ❌ 验证失败: 参数为空`);
            validationErrors[tool.name][field] = '此参数为必填项';
            hasError = true;
          } else if (typeof value === 'string') {
            // 检查字符串是否能转换为有效数字
            const numValue = Number(value.trim());
            if (!Number.isFinite(numValue)) {
              console.log(`  ❌ 验证失败: 无法转换为数字, value="${value}", numValue=${numValue}`);
              validationErrors[tool.name][field] = '请输入有效的数字';
              hasError = true;
            } else {
              console.log(`  ✅ 验证通过: 数字值 ${numValue}`);
            }
          }
        } else if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) {
          console.log(`  ❌ 验证失败: 参数为空`);
          validationErrors[tool.name][field] = '此参数为必填项';
          hasError = true;
        } else {
          console.log(`  ✅ 验证通过`);
        }
      }
    });
  } else {
    // No explicit fields defined, allow empty execution
    jsonErrors[tool.name] = null;
  }

  console.log('验证结果 - hasError:', hasError);
  console.log('验证错误:', validationErrors[tool.name]);

  if (hasError) {
    console.log('❌ 由于验证错误,阻止执行');
    return;
  }

  const args = buildPayload(tool);
  console.log('构建的参数:', args);
  
  if (jsonErrors[tool.name]) {
    console.log('❌ JSON 错误:', jsonErrors[tool.name]);
    return;
  }
  
  console.log('✅ 发送工具调用');
  emits('call', { name: tool.name, args });
}
</script>

<style scoped>
.tool-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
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
  background: rgba(139, 92, 246, 0.1);
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  margin-bottom: 16px;
  color: var(--primary-color);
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

.tool-card {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  overflow: hidden;
  transition: all var(--transition-normal);
}

.tool-card:hover {
  border-color: var(--border-light);
  box-shadow: var(--shadow-sm);
}

.tool-card.expanded {
  border-color: rgba(139, 92, 246, 0.3);
  box-shadow: var(--shadow-glow);
}

.tool-header {
  padding: 16px;
  display: flex;
  justify-content: space-between;
  align-items: center;
  cursor: pointer;
  transition: background var(--transition-fast);
}

.tool-header:hover {
  background: rgba(255, 255, 255, 0.02);
}

.tool-info {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  flex: 1;
  min-width: 0;
}

.tool-icon {
  width: 36px;
  height: 36px;
  background: var(--primary-gradient);
  border-radius: var(--radius-sm);
  display: flex;
  align-items: center;
  justify-content: center;
  color: white;
  flex-shrink: 0;
}

.tool-meta {
  flex: 1;
  min-width: 0;
}

.tool-meta h3 {
  font-size: 0.95rem;
  font-weight: 600;
  margin: 0 0 4px;
  color: var(--text-primary);
}

.tool-desc-preview {
  font-size: 0.82rem;
  color: var(--text-muted);
  margin: 0;
  line-height: 1.4;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 400px;
}

.markdown-description {
  margin-top: 12px;
  font-size: 0.88rem;
  line-height: 1.6;
  color: var(--text-secondary);
  border-bottom: 1px dashed var(--border-subtle);
  padding-bottom: 16px;
  max-height: 300px;
  overflow-y: auto;
  overflow-x: hidden;
  word-break: break-word; /* Prevent long words form overflowing */
  overflow-wrap: break-word;
  /* Custom scrollbar for description area */
  scrollbar-width: thin;
  scrollbar-color: var(--scrollbar-thumb-bg) var(--scrollbar-track-bg);
}

.markdown-description :deep(p) { margin: 8px 0; }
.markdown-description :deep(code) { 
  background: rgba(0, 0, 0, 0.06);
  color: var(--primary-color);
  padding: 2px 5px;
  border-radius: 4px;
  font-family: var(--font-mono);
  font-size: 0.85em;
  font-weight: 500;
}
.markdown-description :deep(pre) {
  background: #f1f5f9; /* Slate 100 - consistent light gray */
  border: 1px solid var(--border-subtle);
  padding: 12px;
  border-radius: 8px;
  overflow-x: auto; /* Allow scrolling if absolutely necessary */
  overflow-y: hidden;
  margin: 12px 0;
  white-space: pre-wrap; /* Force text wrapping */
  word-wrap: break-word; /* legacy support */
  width: 100%; /* Constrain width */
}
.markdown-description :deep(ul), .markdown-description :deep(ol) {
  padding-left: 20px;
  margin: 8px 0;
}
.markdown-description :deep(li) { margin: 4px 0; }
.markdown-description :deep(strong) { 
  color: var(--text-primary); 
  font-weight: 600;
}

.tool-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.fields-count {
  font-size: 0.75rem;
  padding: 4px 10px;
  background: rgba(139, 92, 246, 0.15);
  color: var(--primary-color);
  border-radius: var(--radius-full);
  font-weight: 500;
}

.expand-btn {
  width: 28px;
  height: 28px;
  background: rgba(255, 255, 255, 0.05);
  border: none;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--transition-fast);
}

.expand-btn:hover {
  background: var(--badge-bg);
  color: var(--text-primary);
}

.expand-btn.rotated {
  transform: rotate(180deg);
}

.tool-body {
  padding: 0 16px 16px;
  border-top: 1px solid var(--border-subtle);
  animation: slideUp var(--transition-normal) ease-out;
}

.input-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.8rem;
  font-weight: 500;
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
  font-family: 'JetBrains Mono', monospace;
  font-size: 0.85rem;
  resize: vertical;
  min-height: 100px;
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}

.json-textarea.small {
  min-height: 70px;
  font-size: 0.8rem;
}

.json-textarea:focus {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: 0 0 0 3px rgba(139, 92, 246, 0.15);
}

.json-textarea.has-error {
  border-color: var(--error);
  background: rgba(239, 68, 68, 0.05);
}

.field-error {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  font-size: 0.75rem;
  color: var(--error);
  font-weight: 500;
}

.fields-grid {
  display: grid;
  gap: 16px;
}

.schema-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.field-info {
  display: flex;
  align-items: center;
  gap: 8px;
}

.field-name {
  font-size: 0.85rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.required-badge {
  font-size: 0.65rem;
  padding: 2px 6px;
  background: rgba(239, 68, 68, 0.15);
  color: var(--error);
  border-radius: var(--radius-full);
  font-weight: 600;
}

.field-type {
  font-size: 0.7rem;
  padding: 2px 8px;
  background: rgba(6, 182, 212, 0.15);
  color: var(--accent-color);
  border-radius: var(--radius-full);
  font-family: 'JetBrains Mono', monospace;
}

.field-desc {
  font-size: 0.78rem;
  color: var(--text-dim);
  margin: 0 0 4px;
  line-height: 1.4;
}

.field-input {
  width: 100%;
  padding: 10px 12px;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.9rem;
  transition: border-color var(--transition-fast), box-shadow var(--transition-fast);
}

.field-input:focus {
  outline: none;
  border-color: var(--border-focus);
}

.field-input.has-error {
  border-color: var(--error);
  background: rgba(239, 68, 68, 0.05);
}

.field-select {
  width: 100%;
  padding: 10px 12px;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.9rem;
  cursor: pointer;
  appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%239ca3af' stroke-width='2'%3E%3Cpolyline points='6 9 12 15 18 9'/%3E%3C/svg%3E");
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
  background: rgba(139, 92, 246, 0.3);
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
  background: var(--primary-gradient);
  border: none;
  border-radius: var(--radius-md);
  color: white;
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: all var(--transition-fast);
  box-shadow: 0 4px 12px rgba(139, 92, 246, 0.25);
}

.run-button:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 6px 16px rgba(139, 92, 246, 0.35);
}

.run-button:disabled {
  opacity: 0.8;
  cursor: not-allowed;
  background: var(--bg-secondary);
  border: 1px solid var(--border-subtle);
  color: var(--text-dim);
  box-shadow: none;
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
  border-left: 3px solid transparent;
  animation: slideUp 0.3s ease-out;
}

.local-result.success {
  border-left-color: var(--success);
  background: linear-gradient(90deg, rgba(16, 185, 129, 0.05) 0%, transparent 100%);
}

.local-result.error {
  border-left-color: var(--error);
  background: linear-gradient(90deg, rgba(239, 68, 68, 0.05) 0%, transparent 100%);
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
  font-size: 0.75rem;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.result-status-pill.success { color: var(--success); }
.result-status-pill.error { color: var(--error); }

.result-time {
  font-size: 0.7rem;
  color: var(--text-dim);
  font-family: var(--font-mono);
}

.result-msg {
  font-size: 0.85rem;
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
  border-radius: var(--radius-sm);
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow: auto;
  overflow-x: auto;
  overflow-y: auto;
  max-height: 300px;
  max-width: 100%;
  font-family: 'JetBrains Mono', monospace;
  border: 1px solid var(--border-subtle);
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
  background: rgba(239, 68, 68, 0.08);
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: var(--radius-md);
  animation: slideUp 0.3s ease-out;
}

.summary-header {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.85rem;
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
  font-size: 0.82rem;
  color: var(--text-secondary);
  margin: 4px 0;
  position: relative;
}

.error-list li::before {
  content: "•";
  position: absolute;
  left: -12px;
  color: var(--error);
  font-weight: bold;
}

.error-list strong {
  color: var(--text-primary);
  font-weight: 600;
}

</style>
