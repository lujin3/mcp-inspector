<template>
  <section class="server-home" aria-labelledby="server-home-title">
    <header class="home-heading">
      <div>
        <h2 id="server-home-title">MCP Servers</h2>
        <p>选择服务器进行连接和调试，或维护已保存的配置。</p>
      </div>
      <button type="button" class="primary" @click="openCreate">＋ 添加 Server</button>
    </header>
    <div class="home-tools">
      <label for="server-search">搜索服务器</label>
      <input id="server-search" v-model="query" type="search" placeholder="名称或地址" />
      <span>{{ filtered.length }} / {{ configs.length }}</span>
    </div>
    <p v-if="actionError" role="alert" class="home-error">{{ actionError }}</p>
    <div v-if="configs.length === 0" class="home-empty">
      <h3>还没有服务器</h3><p>添加一个 Streamable HTTP MCP Server 开始调试。</p>
      <button type="button" class="primary" @click="openCreate">添加第一台服务器</button>
    </div>
    <div v-else-if="filtered.length === 0" class="home-empty">
      <h3>没有匹配的服务器</h3><button type="button" @click="query = ''">清空搜索</button>
    </div>
    <div v-else class="server-grid">
      <article v-for="config in filtered" :key="config.id" class="server-card" :class="{ active: activeId === config.id }">
        <div class="card-top">
          <h3>{{ config.name }}</h3>
          <button type="button" class="menu-button" :aria-label="`操作 ${config.name}`" @click.stop="toggleMenu(config.id)">⋯</button>
        </div>
        <button type="button" class="card-open" :aria-label="`${statusOf(config.id) === 'connected' ? '进入' : '连接'} ${config.name}`" @click="$emit('open', config.id)">
          <span class="card-url" :title="config.url">{{ config.url }}</span>
          <span class="card-meta">Streamable HTTP · {{ headerCount(config) }} 个请求头</span>
          <span class="card-status" :class="statusOf(config.id)">{{ statusLabel(config.id) }}</span>
        </button>
        <p v-if="errors[config.id]" role="alert" class="card-error">{{ errors[config.id] }}</p>
        <div v-if="menuId === config.id" class="card-menu" role="group" :aria-label="`${config.name} 的操作`">
          <button type="button" @click="showDetails = config; menuId = null">查看详情</button>
          <button type="button" :disabled="protectedConfig(config.id)" @click="openEdit(config); menuId = null">编辑</button>
          <button type="button" :disabled="!!query || filteredIndex(config.id) <= 0" @click="move(config, -1)">上移</button>
          <button type="button" :disabled="!!query || filteredIndex(config.id) >= configs.length - 1" @click="move(config, 1)">下移</button>
          <button type="button" :disabled="protectedConfig(config.id)" @click="confirmDelete = config; menuId = null">删除</button>
          <button v-if="activeId === config.id" type="button" @click="$emit('disconnect', config.id); menuId = null">断开连接</button>
        </div>
        <p v-if="protectedConfig(config.id)" class="protected-note">请先取消连接或断开再编辑或删除</p>
      </article>
    </div>
    <p v-if="query" class="filter-note">筛选期间不可排序，请清空搜索后调整顺序。</p>
    <p v-if="activeId && !query" class="active-note">返回首页会保留已连接服务器的会话和调试数据。</p>

    <div v-if="form" class="modal-backdrop" @click.self="closeForm">
      <form class="modal" role="dialog" aria-modal="true" :aria-label="form.id ? '编辑服务器' : '添加服务器'" @submit.prevent="submitForm">
        <h3>{{ form.id ? '编辑服务器' : '添加服务器' }}</h3>
        <label for="form-name">名称</label>
        <input id="form-name" v-model="form.name" autocomplete="off" />
        <label for="form-url">服务器地址</label>
        <input id="form-url" v-model="form.url" type="url" placeholder="http://localhost:8000/mcp" autocomplete="off" />
        <div class="header-editor">
          <span class="field-label">请求头（可选）</span>
          <div v-for="(entry, index) in form.headers" :key="index" class="form-header-row">
            <input v-model="entry.name" class="form-header-name" :aria-label="`请求头名称 ${index + 1}`" placeholder="Header 名称" autocomplete="off" />
            <input v-model="entry.value" class="form-header-value" :aria-label="`请求头值 ${index + 1}`" placeholder="内容（Authorization 可自动加 Bearer）" autocomplete="off" />
            <button type="button" class="remove-header" :aria-label="`移除请求头 ${index + 1}`" @click="removeFormHeader(index)">移除</button>
          </div>
          <button type="button" class="add-header" @click="addFormHeader">＋ 添加请求头</button>
          <p class="hint">请求头名称和值可自定义，并与原有连接面板一致随配置保存；Authorization 填原始令牌时发送前自动加 Bearer。</p>
        </div>
        <p v-if="formError" role="alert" class="home-error">{{ formError }}</p>
        <div class="modal-actions"><button type="button" @click="closeForm">取消</button><button type="submit" class="primary">保存</button></div>
      </form>
    </div>
    <div v-if="showDetails" class="modal-backdrop" @click.self="showDetails = null">
      <section class="modal" role="dialog" aria-modal="true" aria-label="服务器详情">
        <h3>{{ showDetails.name }}</h3><p class="detail-url">{{ showDetails.url }}</p>
        <p>传输：Streamable HTTP</p><p>状态：{{ statusLabel(showDetails.id) }}</p>
        <p>请求头：{{ detailsHeaders(showDetails) }}</p>
        <div class="modal-actions"><button type="button" @click="showDetails = null">关闭</button></div>
      </section>
    </div>
    <div v-if="confirmDelete" class="modal-backdrop" @click.self="confirmDelete = null">
      <section class="modal" role="dialog" aria-modal="true" aria-label="确认删除">
        <h3>删除 {{ confirmDelete.name }}？</h3><p class="detail-url">{{ confirmDelete.url }}</p>
        <p>此操作会清理该配置的本地授权，不影响其他服务器。</p>
        <div class="modal-actions"><button type="button" @click="confirmDelete = null">取消</button><button type="button" class="danger" @click="removeConfirmed">{{ actionError ? '重试删除' : '确认删除' }}</button></div>
      </section>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import type { ConnectionConfigSummary, ConnectionStatus, HeaderPair } from '@/types';

interface ConfigDraft { id?: string; name: string; url: string; headers: HeaderPair[] }

const props = withDefaults(defineProps<{
  configs: ConnectionConfigSummary[];
  activeId?: string | null;
  statuses?: Record<string, ConnectionStatus>;
  errors?: Record<string, string>;
  actionError?: string;
  editId?: string | null;
}>(), { activeId: null, statuses: () => ({}), errors: () => ({}), actionError: '' });
const emit = defineEmits<{
  open: [id: string];
  save: [draft: ConfigDraft];
  move: [id: string, targetIndex: number];
  delete: [id: string];
  disconnect: [id: string];
  editConsumed: [];
}>();

const query = ref('');
const menuId = ref<string | null>(null);
const form = ref<{ id?: string; name: string; url: string; headers: HeaderPair[] } | null>(null);
const formError = ref('');
const actionError = computed(() => props.actionError);
const showDetails = ref<ConnectionConfigSummary | null>(null);
const confirmDelete = ref<ConnectionConfigSummary | null>(null);
const activeId = computed(() => props.activeId ?? null);
const filtered = computed(() => {
  const needle = query.value.trim().toLowerCase();
  return needle ? props.configs.filter((item) => `${item.name} ${item.url}`.toLowerCase().includes(needle)) : props.configs;
});
const errors = computed(() => props.errors ?? {});
const statusOf = (id: string): ConnectionStatus => props.statuses?.[id] ?? 'disconnected';
const statusLabel = (id: string) => ({ disconnected: '未连接', connecting: '连接中', connected: '已连接', error: '连接失败' })[statusOf(id)];
const configuredHeaders = (config: ConnectionConfigSummary): HeaderPair[] => config.headers?.length
  ? config.headers.map((item) => ({ ...item }))
  : (config.headerNames ?? []).map((name) => ({ name, value: '' }));
const headerCount = (config: ConnectionConfigSummary) => configuredHeaders(config).length;
const detailsHeaders = (config: ConnectionConfigSummary) => {
  const headers = configuredHeaders(config);
  return headers.length ? headers.map((item) => `${item.name}: ${item.value || '（未填写值）'}`).join('、') : '无';
};
const protectedConfig = (id: string) => props.statuses?.[id] === 'connecting' || props.statuses?.[id] === 'connected';
const filteredIndex = (id: string) => filtered.value.findIndex((item) => item.id === id);

watch(() => props.editId, (id) => {
  if (!id) return;
  const config = props.configs.find((item) => item.id === id);
  if (config) openEdit(config);
  emit('editConsumed');
}, { immediate: true });

function toggleMenu(id: string) { menuId.value = menuId.value === id ? null : id; }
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
function move(config: ConnectionConfigSummary, delta: number) {
  if (query.value) return;
  emit('move', config.id, props.configs.findIndex((item) => item.id === config.id) + delta);
  menuId.value = null;
}
function removeConfirmed() {
  if (!confirmDelete.value) return;
  emit('delete', confirmDelete.value.id);
  if (!actionError.value) confirmDelete.value = null;
}
</script>

<style scoped>
.server-home { padding: 28px 32px; color: var(--text-primary, #1f2937); max-width: 1400px; margin: 0 auto; }
.home-heading { display: flex; align-items: center; justify-content: space-between; gap: 20px; }
.home-heading h2 { margin: 0 0 6px; font-size: 26px; }
.home-heading p { margin: 0; color: var(--text-secondary, #64748b); }
button { cursor: pointer; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 8px; padding: 7px 12px; background: var(--bg-card, #fff); color: inherit; }
button:disabled { cursor: not-allowed; opacity: .45; }
.primary { background: #6d4aff; color: #fff; border-color: #6d4aff; }
.danger { color: #b91c1c; }
.home-tools { display: flex; align-items: center; gap: 10px; margin: 22px 0 16px; }
.home-tools input { min-width: 220px; padding: 8px 10px; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 8px; background: transparent; color: inherit; }
.home-tools span { color: var(--text-secondary, #64748b); }
.server-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 18px; }
.server-card { position: relative; min-width: 0; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 14px; padding: 18px; background: var(--bg-card, #fff); }
.server-card.active { border-color: #6d4aff; box-shadow: 0 0 0 2px rgba(109, 74, 255, .12); }
.card-top { display: flex; justify-content: space-between; gap: 8px; align-items: center; }
.card-top h3 { margin: 0; overflow-wrap: anywhere; }
.menu-button { border: 0; font-size: 20px; line-height: 1; padding: 4px 8px; }
.card-open { display: flex; flex-direction: column; align-items: flex-start; gap: 9px; width: 100%; border: 0; padding: 14px 0 0; text-align: left; background: transparent; }
.card-url { width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-secondary, #64748b); }
.card-meta { font-size: 12px; color: var(--text-secondary, #64748b); }
.card-status { font-size: 13px; }
.card-status.connected { color: #15803d; } .card-status.error { color: #b91c1c; } .card-status.connecting { color: #a16207; }
.card-menu { display: flex; flex-direction: column; gap: 6px; margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-subtle, #e2e8f0); }
.card-menu button { text-align: left; }
.card-error, .home-error { color: #b91c1c; overflow-wrap: anywhere; }
.protected-note, .hint, .filter-note, .active-note { font-size: 12px; color: var(--text-secondary, #64748b); }
.home-empty { text-align: center; padding: 64px 20px; border: 1px dashed var(--border-subtle, #cbd5e1); border-radius: 14px; }
.modal-backdrop { position: fixed; inset: 0; background: rgba(15, 23, 42, .35); display: flex; justify-content: center; align-items: center; z-index: 500; padding: 20px; }
.modal { width: min(500px, 100%); max-height: 90vh; overflow: auto; padding: 22px; border-radius: 14px; background: var(--bg-card, #fff); display: flex; flex-direction: column; gap: 9px; }
.modal h3 { margin: 0 0 6px; } .modal input { padding: 8px 10px; border: 1px solid var(--border-subtle, #cbd5e1); border-radius: 8px; }
.header-editor { display: flex; flex-direction: column; gap: 8px; }
.form-header-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.5fr) auto; gap: 6px; }
.add-header, .remove-header { padding: 6px 10px; font-size: 13px; }
.modal-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; }
.detail-url { overflow-wrap: anywhere; color: var(--text-secondary, #64748b); }
@media (max-width: 600px) { .server-home { padding: 18px 16px; } .home-heading { align-items: flex-start; flex-direction: column; } .home-tools { flex-wrap: wrap; } .home-tools input { min-width: 0; flex: 1; } .server-grid { grid-template-columns: 1fr; } }
</style>
