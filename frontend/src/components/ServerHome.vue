<template>
  <section class="server-home" aria-labelledby="server-home-title">
    <header class="home-heading">
      <div>
        <h2 id="server-home-title">服务器</h2>
        <p class="home-lede">连接服务器，检查工具、资源和提示词。</p>
      </div>
      <div class="heading-actions">
        <button type="button" class="btn primary" @click="openCreate">＋ 添加服务器</button>
      </div>
    </header>
    <slot />
    <div class="home-tools">
      <label class="search-wrap" for="server-search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
        <input id="server-search" v-model="query" aria-label="按名称或地址搜索服务器" type="search" placeholder="按名称或地址搜索" />
      </label>
      <span class="home-count">{{ query.trim() ? `匹配 ${filtered.length} / ${configs.length} 台` : `共 ${configs.length} 台服务器` }}</span>
    </div>
    <p v-if="actionError" role="alert" class="home-error">{{ actionError }}</p>
    <div v-if="configs.length === 0" class="home-empty">
      <div class="empty-mark" aria-hidden="true"><svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"><rect x="3" y="3" width="18" height="7" rx="2"/><rect x="3" y="14" width="18" height="7" rx="2"/><path d="M6 6.5h3m-3 11h3"/></svg></div>
      <h3>还没有服务器</h3><p>添加一个 Streamable HTTP MCP Server 开始调试。</p>
      <button type="button" class="btn primary" @click="openCreate">添加第一台服务器</button>
    </div>
    <div v-else-if="filtered.length === 0" class="home-empty">
      <h3>没有匹配的服务器</h3><button type="button" class="btn" @click="query = ''">清空搜索</button>
    </div>
    <div v-else class="server-grid">
      <article v-for="config in filtered" :key="config.id" class="server-card" :class="{ active: statusOf(config.id) === 'connected' }">
        <div class="card-main">
          <div class="card-head">
            <div class="server-name">
              <ServerAvatar :name="config.name" />
              <h3>{{ config.name }}</h3>
            </div>
            <button v-if="statusOf(config.id) === 'error'" type="button" class="status-label error" aria-label="查看错误详情" aria-haspopup="dialog" @click.stop="details?.show(config.name, errors[config.id] || '')">
              <span class="status-dot error" aria-hidden="true"></span>{{ connectionIssue(errors[config.id]).reason }} <span aria-hidden="true">ⓘ</span>
            </button>
            <span v-else class="status-label" :class="statusOf(config.id)"><span class="status-dot" :class="statusOf(config.id)" aria-hidden="true"></span>{{ statusLabel(config.id) }}</span>
          </div>
          <code class="card-url" :title="config.url">{{ config.url }}</code>
          <div class="card-meta">
            <span>Streamable HTTP</span>
            <span>{{ headerCount(config) }} 个请求头</span>
          </div>
          <div class="card-status-row">
            <span class="edit-wrap" :tabindex="protectedConfig(config.id) ? 0 : undefined"
              :aria-label="protectedConfig(config.id) ? '编辑不可用' : undefined"
              :aria-describedby="protectedConfig(config.id) ? 'edit-tip-' + config.id : undefined">
              <button type="button" class="edit-button btn small" :disabled="protectedConfig(config.id)" :aria-label="`编辑 ${config.name}`" @click="openEdit(config)">编辑</button>
              <span v-if="protectedConfig(config.id)" :id="'edit-tip-' + config.id" class="edit-tip" role="tooltip">{{ statusOf(config.id) === 'connecting' ? '连接进行中，暂不能编辑或删除' : '已连接的配置请先断开再编辑或删除' }}</span>
            </span>
            <div class="card-actions">
              <button
                type="button"
                class="btn small card-open"

                :disabled="connectingBusy || (statusOf(config.id) === 'connecting' && oauthOwner !== config.id)"
                :aria-label="`${statusOf(config.id) === 'connected' ? '进入' : '连接'} ${config.name}`"
                @click="$emit('open', config.id)"
              >{{ statusOf(config.id) === 'connected' ? '打开工作区' : statusOf(config.id) === 'connecting' ? '连接中…' : statusOf(config.id) === 'error' ? '重试连接' : '连接' }}</button>
            </div>
          </div>
        </div>
      </article>
    </div>
    <p v-if="activeId && !query" class="active-note">返回首页会保留已连接服务器的会话和调试数据。</p>

    <ConnectionErrorDialog ref="details" />
    <div v-if="form && !confirmDelete" class="modal-backdrop editor-backdrop" @click.self="closeForm">
      <form class="modal server-editor" @keydown.esc.prevent="closeForm" role="dialog" aria-modal="true" :aria-label="form.id ? '编辑服务器' : '添加服务器'" @submit.prevent="submitForm">
        <header class="editor-heading">
          <h3>{{ form.id ? '编辑服务器' : '添加服务器' }}</h3>
          <button type="button" class="editor-close" aria-label="关闭弹窗" @click="closeForm">×</button>
        </header>
        <div class="editor-body">
          <div class="editor-field">
            <label for="form-name">名称</label>
            <input id="form-name" v-model="form.name" autocomplete="off" />
          </div>
          <div class="editor-field">
            <label for="form-url">服务器地址</label>
            <input id="form-url" v-model="form.url" type="url" placeholder="http://localhost:8000/mcp" autocomplete="off" />
          </div>
          <div class="editor-field">
            <span class="field-label">请求头（可选）</span>
            <div v-for="(entry, index) in form.headers" :key="index" class="form-header-row">
              <input v-model="entry.name" class="form-header-name" :aria-label="`请求头名称 ${index + 1}`" placeholder="名称" autocomplete="off" spellcheck="false" />
              <div class="header-value" :class="{ 'has-toggle': sensitive(entry) }">
                <input v-model="entry.value" class="form-header-value" :type="sensitive(entry) && !revealed.has(entry) ? 'password' : 'text'" :aria-label="`请求头值 ${index + 1}`" placeholder="值" autocomplete="off" spellcheck="false" />
                <button v-if="sensitive(entry)" type="button" class="toggle-value" :aria-label="`${revealed.has(entry) ? '隐藏' : '显示'}请求头值 ${index + 1}`" @click="toggleValue(entry)">{{ revealed.has(entry) ? '隐藏' : '显示' }}</button>
              </div>
              <button type="button" class="remove-header" aria-label="移除请求头" @click="removeFormHeader(index)">
                <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/></svg>
              </button>
            </div>
            <button type="button" class="add-header" @click="addFormHeader">添加请求头</button>
          </div>
          <p v-if="formError" role="alert" class="home-error">{{ formError }}</p>
        </div>
        <div class="modal-actions"><button v-if="form.id" type="button" class="btn danger delete-action" @click="requestDelete">删除服务器</button><button type="button" class="btn" @click="closeForm">取消</button><button type="submit" class="btn primary">保存</button></div>
      </form>
    </div>
    <div v-if="confirmDelete" class="modal-backdrop" @click.self="confirmDelete = null">
      <section class="modal" role="dialog" aria-modal="true" aria-label="确认删除">
        <h3>删除 {{ confirmDelete.name }}？</h3><p class="detail-url">{{ confirmDelete.url }}</p>
        <p v-if="actionError" role="alert" class="home-error">{{ actionError }}</p><p>此操作会清理该配置的本地授权，不影响其他服务器。</p>
        <div class="modal-actions"><button type="button" class="btn" @click="confirmDelete = null">取消</button><button type="button" class="btn danger" @click="removeConfirmed">{{ actionError ? '重试删除' : '确认删除' }}</button></div>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import ServerAvatar from './ServerAvatar.vue';
import ConnectionErrorDialog from './ConnectionErrorDialog.vue';
import { connectionIssue } from '@/utils/connectionIssue';
import type { ConnectionConfigSummary, ConnectionStatus, HeaderPair } from '@/types';

interface ConfigDraft { id?: string; name: string; url: string; headers: HeaderPair[] }

const props = withDefaults(defineProps<{
  configs: ConnectionConfigSummary[];
  activeId?: string | null;
  statuses?: Record<string, ConnectionStatus>;
  errors?: Record<string, string>;
  actionError?: string;
  oauthOwner?: string | null;
  connectingBusy?: boolean;
  editId?: string | null;
}>(), { activeId: null, statuses: () => ({}), errors: () => ({}), actionError: '' });
const emit = defineEmits<{
  open: [id: string];
  save: [draft: ConfigDraft];
  delete: [id: string];
  disconnect: [id: string];
  editConsumed: [];
}>();

const query = ref('');
const form = ref<{ id?: string; name: string; url: string; headers: HeaderPair[] } | null>(null);
const formError = ref('');
const actionError = computed(() => props.actionError);

const revealed = ref(new Set<HeaderPair>());
function sensitive(header: HeaderPair) {
  return /^(authorization|proxy-authorization|cookie|set-cookie)$/i.test(header.name.trim())
    || /token|key|secret/i.test(header.name) || /token|key|secret/i.test(header.value);
}
function toggleValue(header: HeaderPair) {
  if (revealed.value.has(header)) revealed.value.delete(header);
  else revealed.value.add(header);
}
watch(form, () => revealed.value.clear(), { flush: 'sync' });

const confirmDelete = ref<ConnectionConfigSummary | null>(null);
const activeId = computed(() => props.activeId ?? null);
const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return needle ? props.configs.filter((item) => `${item.name} ${item.url}`.toLowerCase().includes(needle)) : props.configs;
});
const errors = computed(() => props.errors ?? {});
const details = ref<InstanceType<typeof ConnectionErrorDialog> | null>(null);
const statusOf = (id: string): ConnectionStatus => props.statuses?.[id] ?? 'disconnected';
const statusLabel = (id: string) => ({ disconnected: '未连接', connecting: '连接中', connected: '已连接', error: '连接失败' })[statusOf(id)];
const configuredHeaders = (config: ConnectionConfigSummary): HeaderPair[] => config.headers?.length
  ? config.headers.map((item) => ({ ...item }))
  : (config.headerNames ?? []).map((name) => ({ name, value: '' }));
const headerCount = (config: ConnectionConfigSummary) => configuredHeaders(config).length;
const protectedConfig = (id: string) => props.statuses?.[id] === 'connecting' || props.statuses?.[id] === 'connected';

watch(() => props.editId, (id) => {
  if (!id) return;
  const config = props.configs.find((item) => item.id === id);
  if (config) openEdit(config);
  emit('editConsumed');
}, { immediate: true });

function openCreate() { formError.value = ''; form.value = { name: '', url: '', headers: [{ name: 'Authorization', value: '' }] }; }
function openEdit(config: ConnectionConfigSummary) {
  formError.value = '';
  const headers = configuredHeaders(config);
  form.value = { id: config.id, name: config.name, url: config.url, headers: headers.length ? headers : [{ name: 'Authorization', value: '' }] };
}
function addFormHeader() { form.value?.headers.push({ name: '', value: '' }); }
function removeFormHeader(index: number) {
  if (!form.value) return;
  form.value.headers.splice(index, 1);
  if (form.value.headers.length === 0) form.value.headers.push({ name: 'Authorization', value: '' });
}
function closeForm() { form.value = null; formError.value = ''; }
function submitForm() {
  if (!form.value) return;
  const name = form.value.name.trim();
  const url = form.value.url.trim();
  try {
    const parsed = new URL(url);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('protocol');
  } catch {
    formError.value = '请输入有效的 HTTP 或 HTTPS 服务器地址';
    return;
  }
  if (!form.value.id && props.configs.length >= 10) {
    formError.value = '配置数量已达上限（最多 10 个），请先删除不需要的配置';
    return;
  }
  if (form.value.headers.some((header) => !header.name.trim() && header.value.trim())) {
    formError.value = '请填写请求头名称；不需要的请求头行可以移除或留空';
    return;
  }
  const headers = form.value.headers
    .map((header) => ({ name: header.name.trim(), value: header.value.trim() }))
    .filter((header) => header.name)
    // Keep the default Authorization row as a convenience: saving it without
    // a value must not turn an unconfigured server into a manual-token target.
    .filter((header) => !(header.name.toLowerCase() === 'authorization' && !header.value));
  emit('save', { ...(form.value.id ? { id: form.value.id } : {}), name, url, headers });
  closeForm();
}
function requestDelete() {
  confirmDelete.value = props.configs.find(item => item.id === form.value?.id) ?? null;
}
watch(() => props.configs.map(item => item.id), ids => {
  if (confirmDelete.value && !ids.includes(confirmDelete.value.id)) {
    confirmDelete.value = null;
    closeForm();
  }
});
function removeConfirmed() {
  if (!confirmDelete.value) return;
  emit('delete', confirmDelete.value.id);

}
</script>

<style scoped>
.server-home { padding: 34px 32px 60px; max-width: 1240px; margin: 0 auto; color: var(--text-primary); }
.home-heading { display: flex; align-items: flex-end; justify-content: space-between; gap: 20px; margin-bottom: 22px; }
.home-heading h2 { margin: 0 0 7px; font-size: 28px; font-weight: 700; letter-spacing: -.04em; line-height: 1.3; }
.home-lede { margin: 0; max-width: 520px; color: var(--text-secondary); font-size: 14px; }
.home-tools { display: flex; align-items: center; justify-content: space-between; gap: 14px; margin-bottom: 16px; }
.search-wrap { position: relative; flex: 1; max-width: 460px; }
.search-wrap svg { position: absolute; top: 50%; left: 13px; width: 16px; height: 16px; color: var(--text-dim); transform: translateY(-50%); }
.search-wrap input { width: 100%; min-height: 40px; padding: 9px 13px 9px 38px; border: 1px solid var(--border-subtle); border-radius: 9px; background: var(--bg-card); color: var(--text-primary); }
.home-count { color: var(--text-dim); font-size: 13px; font-family: var(--font-sans); white-space: nowrap; }

.btn { cursor: pointer; border: 1px solid var(--border-subtle); border-radius: 9px; padding: 8px 14px; background: var(--bg-card); color: var(--text-primary); font-weight: 600; font-size: 14px; }
.btn:hover { border-color: var(--border-light); background: var(--bg-card-hover); }
.server-home .btn:disabled { cursor:not-allowed; opacity:1; background:var(--workspace-chip); color:#94a3b8; border-color:var(--border-subtle); }
.btn.primary { border-color: transparent; color: var(--on-primary); background: var(--primary-color); }
.btn.primary:hover:not(:disabled) { background: var(--primary-hover); color: var(--on-primary); }
.btn.small { padding: 6px 11px; font-size: 14px; }
.btn.danger { color: var(--error); border-color: color-mix(in srgb, var(--error) 40%, var(--border-subtle)); }
.btn.danger:hover { background: var(--error-bg); }

.server-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(360px, 100%), 1fr)); gap: 16px; }
.server-card { display: flex; position: relative; min-width: 0; padding: 20px; border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--bg-card); }
.server-card.active { box-shadow: inset 3px 0 var(--status-dot); }
.server-card:hover { background: var(--bg-card-hover); }
.heading-actions { display:flex; flex-wrap:wrap; gap:8px; }
.edit-wrap { position:relative; z-index:1; }
.edit-wrap[tabindex] { cursor:not-allowed; }
.server-home .edit-button:disabled { pointer-events:none; background:transparent; border-color:#E2E8F0; color:#94A3B8; }
.edit-tip { display:none; position:absolute; bottom:calc(100% + 6px); left:0; width:max-content; max-width:220px; padding:5px 9px; border-radius:6px; color:var(--bg-card); background:var(--text-primary); font-size:13px; }
.edit-wrap:hover .edit-tip, .edit-wrap:focus .edit-tip { display:block; }
.card-open { border-color:transparent; background:var(--button-blue-bg); color:var(--button-blue); }
.card-open:hover:not(:disabled) { background:var(--button-blue-bg); color:var(--button-blue-hover); }
.card-open::after { content:""; position:absolute; inset:0; border-radius:14px; }
.server-card:has(.card-open:focus-visible) { outline:2px solid var(--primary-color); outline-offset:2px; }
.delete-action { margin-right:auto; }
.card-main { display: flex; flex: 1; min-width: 0; flex-direction: column; }
.card-head { display: flex; justify-content: space-between; gap: 10px; align-items: center; }
.server-name { display: flex; align-items: center; gap: 9px; min-width: 0; }
.server-name h3 { margin: 0; overflow-wrap: anywhere; font-size: 18px; }
.status-dot { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 999px; background: var(--text-dim); }
.status-dot.connected { background: var(--status-dot); box-shadow: 0 0 0 3px color-mix(in srgb, var(--status-dot) 25%, transparent); }
.status-dot.connecting { background: var(--warning); box-shadow: 0 0 0 4px var(--warning-bg); animation: pulse 1.6s ease-in-out infinite; }
.status-dot.error { background: var(--error); box-shadow: 0 0 0 4px var(--error-bg); }
.card-meta { display:flex; flex-wrap:wrap; margin:0 0 16px; gap:4px 12px; color:var(--text-muted); font-size:13px; }
.card-url { position:relative; z-index:1; align-self:flex-start; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; color:var(--text-secondary); margin:14px 0 5px; font-size:12.5px; line-height:1.5; overflow-wrap:anywhere; font-family: var(--font-mono); }
.card-status-row { display:flex; align-items:center; justify-content:space-between; gap:8px; margin-top:auto; padding-top:12px; border-top:1px solid var(--border-subtle); }
.status-label { flex:none; white-space:nowrap; padding:3px 9px; border:0; border-radius:var(--radius-full); background:var(--panel-bg-subtle); display:inline-flex; align-items:center; gap:9px; color:var(--text-secondary); font-size:13px; font-weight:400; }
.status-label.connected { background:var(--success-bg); color: var(--success); }
.status-label.connecting { color: var(--warning); }
.status-label.error { position:relative; z-index:1; cursor:pointer; background:var(--error-bg); color:var(--error); }
.card-actions { display: flex; gap: 7px; justify-content: flex-end; }
.active-note { font-size: 13px; color: var(--text-dim); }
.active-note { margin-top: 16px; }
.home-error { margin: 0 0 14px; color: var(--error); overflow-wrap: anywhere; }
.home-empty { text-align: center; padding: 72px 24px; border: 1px solid var(--border-subtle); border-radius: 14px; background: var(--bg-card); }
.empty-mark { width: 46px; height: 46px; display: grid; place-items: center; margin: 0 auto 14px; border: 1px solid color-mix(in srgb, var(--primary-color) 40%, transparent); border-radius: 12px; color: var(--primary-color); background: var(--badge-bg); font-family: var(--font-sans); font-size: 14px; }
.home-empty h3 { margin-bottom: 6px; }
.server-home :is(button, input):focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
.home-empty p { margin: 0 auto 18px; max-width: 380px; color: var(--text-secondary); font-size: 13px; }

.modal-backdrop { position: fixed; inset: 0; background: rgba(15, 31, 35, .42); display: flex; justify-content: center; align-items: center; z-index: 500; padding: 20px; }
.modal { width: min(500px, 100%); max-height: 90vh; overflow: auto; padding: 22px; border-radius: 14px; background: var(--bg-card); border: 1px solid var(--border-subtle); display: flex; flex-direction: column; gap: 9px; }
.modal h3 { margin: 0 0 6px; }
/* The shared create/edit form scrolls independently of its title and actions. */
.editor-backdrop { padding: 16px; background: rgb(15 23 42 / .4); }
.server-editor { box-sizing: border-box; width: min(560px, 100%); max-height: calc(100dvh - 32px); padding: 24px; gap: 0; overflow: hidden; border: 0; border-radius: 16px; background: white; }
.editor-heading { display: flex; align-items: center; justify-content: space-between; flex: none; gap: 12px; }
.editor-heading h3 { margin: 0; font-size: 18px; font-weight: 600; }
.server-editor button { cursor: pointer; }
.editor-close, .remove-header, .toggle-value, .add-header { background: transparent; border: 0; border-radius: 8px; }
.editor-close { width: 32px; height: 32px; font-size: 22px; color: #64748b; }
.editor-close:hover { background: #f1f5f9; }
.editor-body { display: flex; flex-direction: column; gap: 16px; overflow-y: auto; min-height: 0; margin: 0 -8px; padding: 16px 8px; }
.editor-field { display: grid; gap: 6px; }
.editor-field label, .editor-field .field-label { color: #334155; font-size: 13px; font-weight: 600; }
.editor-field input { box-sizing: border-box; width: 100%; min-width: 0; height: 40px; padding: 0 10px; border: 1px solid #e2e8f0; border-radius: 8px; background: white; color: #0f172a; font-size: 14px; }
.editor-field input:focus { outline: none; border-color: #3b82f6; box-shadow: 0 0 0 3px rgb(59 130 246 / .15); }
.server-editor :is(#form-url, .form-header-name, .form-header-value) { font: 400 14px/1.5 var(--font-mono, monospace); }
.form-header-row { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 3fr) 40px; gap: 6px; }
.header-value { position: relative; --toggle-width: 24px; --toggle-inset: 12px; font-size: 12px; }
.header-value.has-toggle input { padding-right: calc(var(--toggle-inset) + var(--toggle-width) + 8px); }
.toggle-value { position: absolute; inset: 2px var(--toggle-inset) 2px auto; width: var(--toggle-width); padding: 0; white-space: nowrap; color: #2563eb; font-size: 12px; }
.remove-header { display: grid; place-items: center; color: #64748b; }
.remove-header:hover { color: #b91c1c; background: #fef2f2; }
.add-header { justify-self: start; margin-left: -8px; padding: 6px 8px; color: #2563eb; font-size: 14px; }
.add-header:hover { background: #eff6ff; }
.server-editor .modal-actions { flex: none; align-items: center; flex-wrap: wrap; border-top: 1px solid #e2e8f0; margin: 0; padding-top: 16px; }
.server-editor .modal-actions .btn { height: 38px; padding: 0 12px; border: 1px solid #e2e8f0; border-radius: 8px; background: white; font-size: 14px; font-weight: 600; }
.server-editor .modal-actions .delete-action { margin-right: auto; margin-left: -6px; padding: 0 6px; border: 0; color: #b91c1c; }
.server-editor .modal-actions .delete-action:hover { background: #fef2f2; }
.server-editor .modal-actions .primary { color: white; background: #2563eb; border-color: transparent; }
.server-editor .modal-actions .primary:hover { background: #1d4ed8; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.detail-url { overflow-wrap: anywhere; color: var(--text-secondary); font-family: var(--font-mono); font-size: 12.5px; }

@keyframes pulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }
@media (prefers-reduced-motion: reduce) { .status-dot.connecting { animation: none; } }
@media (max-width: 640px) {
  .server-home { padding: 22px 16px 44px; }
  .home-heading { flex-direction: column; align-items: flex-start; gap: 14px; }
  .home-tools { flex-direction: column; align-items: stretch; gap: 8px; }
  .search-wrap { max-width: none; }
  .home-count { align-self: flex-end; }
  .card-head { flex-wrap: wrap; }
  .card-actions { justify-content: stretch; }
  .card-actions .btn { flex: 1; }
}

:where(section,article,li,.card,.panel){transition:border-color var(--transition-fast),box-shadow var(--transition-fast)}

</style>
