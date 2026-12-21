<template>
  <div class="prompt-panel">
    <div v-if="prompts.length === 0" class="empty-state">
      <div class="empty-icon"><span>✦</span></div>
      <h3>暂无 Prompts</h3>
      <p>连接 MCP 服务器后，Prompts 列表将显示在这里</p>
    </div>

    <div v-else class="prompt-list">
      <article v-for="prompt in prompts" :key="prompt.name" class="prompt-card">
        <div class="prompt-header">
          <div class="prompt-icon">✦</div>
          <div>
            <h3>{{ prompt.title || prompt.name }}</h3>
            <code v-if="prompt.title">{{ prompt.name }}</code>
          </div>
        </div>
        <p v-if="prompt.description" class="prompt-desc">{{ prompt.description }}</p>

        <div v-if="prompt.arguments?.length" class="prompt-args">
          <div v-for="argument in prompt.arguments" :key="argument.name" class="argument-field">
            <label :for="`${prompt.name}-${argument.name}`">
              {{ argument.title || argument.name }}
              <span v-if="argument.required" class="required">必填</span>
            </label>
            <p v-if="argument.description" class="argument-description">{{ argument.description }}</p>
            <div class="argument-controls">
              <input
                :id="`${prompt.name}-${argument.name}`"
                v-model="values[prompt.name][argument.name]"
                :aria-label="argument.name"
                @input="clearError(prompt.name)"
              />
              <button class="complete-argument" type="button" @click="complete(prompt, argument.name)">补全</button>
            </div>
            <div v-if="completionKey === `${prompt.name}:${argument.name}` && completions.length" class="completion-list">
              <button v-for="value in completions" :key="value" class="completion-option" type="button" @click="selectCompletion(prompt.name, argument.name, value)">{{ value }}</button>
            </div>
          </div>
        </div>
        <p v-if="errors[prompt.name]" role="alert" class="error">{{ errors[prompt.name] }}</p>
        <div class="prompt-actions">
          <button class="submit-prompt" type="button" :disabled="busyPrompt === prompt.name" @click="submit(prompt)">{{ busyPrompt === prompt.name ? '获取中…' : '获取提示词' }}</button>
        </div>

        <section v-if="results[prompt.name]" class="prompt-result" aria-live="polite">
          <h4>消息预览</h4>
          <p v-if="results[prompt.name]?.description" class="prompt-desc">{{ results[prompt.name]?.description }}</p>
          <article v-for="(message, index) in results[prompt.name]?.messages ?? []" :key="`${prompt.name}-message-${index}`" class="prompt-message">
            <strong>{{ message.role }}</strong>
            <pre>{{ displayContent(message.content) }}</pre>
          </article>
        </section>
      </article>
      <button v-if="nextCursor" class="load-more-prompts" type="button" :disabled="loadingMore" @click="$emit('load-more')">{{ loadingMore ? '加载中…' : '加载下一页' }}</button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { reactive, ref, watch } from 'vue';
import type { McpApiService } from '@/api/mcpApi';
import type { HeaderPair, Prompt, PromptResult } from '@/types';

const props = defineProps<{
  prompts: Prompt[];
  api: Pick<McpApiService, 'getPrompt' | 'completePromptArgument'>;
  url: string;
  headers: HeaderPair[];
  nextCursor?: string | null;
  loadingMore?: boolean;
}>();
defineEmits<{ 'load-more': [] }>();

const values = reactive<Record<string, Record<string, string>>>({});
const errors = reactive<Record<string, string>>({});
const results = reactive<Record<string, PromptResult | undefined>>({});
const busyPrompt = ref<string | null>(null);
const completions = ref<string[]>([]);
const completionKey = ref<string | null>(null);

watch(() => props.prompts, (next) => {
  for (const prompt of next) values[prompt.name] ??= {};
}, { immediate: true });

function clearError(name: string) {
  delete errors[name];
}

function requiredMissing(prompt: Prompt): string | undefined {
  const missing = (prompt.arguments ?? []).filter((argument) => argument.required && !values[prompt.name]?.[argument.name]?.trim());
  return missing.length ? `请填写必填参数：${missing.map((argument) => argument.title || argument.name).join('、')}` : undefined;
}

async function submit(prompt: Prompt) {
  const missing = requiredMissing(prompt);
  if (missing) {
    errors[prompt.name] = missing;
    return;
  }
  busyPrompt.value = prompt.name;
  errors[prompt.name] = '';
  try {
    results[prompt.name] = await props.api.getPrompt(props.url, props.headers, prompt.name, { ...(values[prompt.name] ?? {}) });
  } catch {
    errors[prompt.name] = '无法获取提示词，请检查参数或服务器状态。';
  } finally {
    if (busyPrompt.value === prompt.name) busyPrompt.value = null;
  }
}

async function complete(prompt: Prompt, argumentName: string) {
  completionKey.value = `${prompt.name}:${argumentName}`;
  completions.value = [];
  try {
    const result = await props.api.completePromptArgument(props.url, props.headers, prompt.name, argumentName, values[prompt.name]?.[argumentName] ?? '', { arguments: { ...values[prompt.name] } });
    completions.value = result.values;
  } catch {
    errors[prompt.name] = '服务器不提供此参数的补全。';
  }
}

function selectCompletion(promptName: string, argumentName: string, value: string) {
  values[promptName][argumentName] = value;
  completions.value = [];
  completionKey.value = null;
  clearError(promptName);
}

function displayContent(content: unknown): string {
  if (content && typeof content === 'object' && 'text' in content && typeof (content as { text?: unknown }).text === 'string') return (content as { text: string }).text;
  try { return JSON.stringify(content, null, 2); } catch { return String(content); }
}
</script>

<style scoped>
.prompt-panel { display: flex; flex-direction: column; }
.empty-state { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 48px 24px; text-align: center; color: var(--text-muted); }
.empty-icon { width: 80px; height: 80px; background: var(--success-bg); border-radius: 50%; display: flex; align-items: center; justify-content: center; margin-bottom: 16px; color: var(--success); font-size: 2rem; }
.empty-state h3 { font-size: 1.1rem; font-weight: 600; color: var(--text-secondary); margin-bottom: 8px; }
.empty-state p, .prompt-desc, .argument-description { color: var(--text-muted); line-height: 1.5; }
.prompt-list { display: grid; gap: 12px; }
.prompt-card { background: var(--bg-card); border: 1px solid var(--border-subtle); border-radius: var(--radius-lg); padding: 16px; }
.prompt-header, .argument-controls, .prompt-actions { display: flex; align-items: center; gap: 10px; }
.prompt-header { margin-bottom: 10px; }
.prompt-icon { width: 36px; height: 36px; background: linear-gradient(135deg, #059669, #10b981); border-radius: var(--radius-sm); display: flex; align-items: center; justify-content: center; color: white; }
.prompt-header h3 { margin: 0; color: var(--text-primary); }
.prompt-header code { color: var(--text-muted); font-size: .75rem; }
.prompt-args { display: grid; gap: 12px; margin-top: 14px; }
.argument-field { display: grid; gap: 5px; }
.argument-field label { color: var(--text-secondary); font-size: .85rem; }
.argument-field input { flex: 1; min-width: 0; padding: 8px; border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); background: var(--input-bg); color: var(--text-primary); }
.required { color: var(--error-color, #dc2626); font-size: .75rem; margin-left: 5px; }
.argument-description { font-size: .78rem; margin: 0; }
.argument-controls button, .prompt-actions button, .completion-option, .load-more-prompts { border: 1px solid var(--border-subtle); border-radius: var(--radius-sm); padding: 7px 10px; background: var(--input-bg); color: var(--text-primary); cursor: pointer; }
.completion-list { display: flex; flex-wrap: wrap; gap: 6px; }
.completion-option { color: var(--accent-color); }
.prompt-actions { margin-top: 14px; }
.error { color: var(--error-color, #dc2626); }
.prompt-result { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--border-subtle); }
.prompt-result h4 { margin: 0 0 10px; }
.prompt-message { display: grid; gap: 5px; margin-top: 10px; }
.prompt-message strong { color: var(--accent-color); text-transform: capitalize; }
.prompt-message pre { white-space: pre-wrap; overflow-wrap: anywhere; margin: 0; padding: 10px; background: var(--input-bg); border-radius: var(--radius-sm); color: var(--text-secondary); }
button:disabled { opacity: .55; cursor: not-allowed; }
</style>
