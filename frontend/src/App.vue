<template>
  <div class="app-layout">
    <HeaderBar />
    <main class="main-content">
      <ServerHome
        v-if="view === 'home'"
        :configs="connectionConfigs"
        :active-id="activeBinding?.id ?? null"
        :statuses="cardStatuses"
        :errors="cardErrors"
        :action-error="homeError"
        :edit-id="homeEditId"
        @edit-consumed="homeEditId = null"
        @open="openServer"
        @save="saveFromHome"
        @move="moveConfig"
        @delete="deleteFromHome"
        @disconnect="disconnectFromHome"
      />
      <ConnectionView
        v-if="view === 'connection' && pendingConfig"
        :config="pendingConfig"
        :status="connectionStatus"
        :error="connectionError || lastConnectionError || ''"
        :supplied-headers="connectionHeaders"
        :oauth-stages="oauthStages"
        :oauth-state="oauthDisplayState"
        :oauth-error="oauthDisplayError"
        @connect="connectWithHeaders"
        @cancel="cancelConnection"
        @back="backFromConnection"
        @edit="editPending"
      />
      <InspectorWorkspace
        v-if="activeBinding && activeConfig"
        v-show="view === 'inspector'"
        :inert="view !== 'inspector'"
        :aria-hidden="view !== 'inspector'"
        :server-name="activeConfig.name"
        :active-url="activeBinding.url"
        :active-headers="activeBinding.headers"
        :protocol-version="negotiatedProtocolVersion"
        :server-info="serverInfo"
        :tools="tools"
        :resources="resources"
        :resource-inspector="resourceInspector"
        :prompts="prompts"
        :prompt-api="mcpApi"
        :prompts-next-cursor="promptsNextCursor"
        :tool-results="toolResults"
        :calling-tools="callingTools"
        :logs="logs"
        :active-tab="activeTab"
        :connecting="isConnecting"
        @back="view = 'home'"
        @reconnect="reconnectCurrent"
        @disconnect="disconnectCurrent"
        @tab="activeTab = $event"
        @call="handleCallTool"
        @load-more="loadMorePrompts"
        @clear-logs="clearLogs"
      />
      <section v-if="view === 'connection' && !pendingConfig" class="recovery">
        <p role="alert">{{ connectionError || '找不到要连接的服务器配置。' }}</p>
        <button type="button" @click="view = 'home'">返回首页</button>
      </section>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue';
import HeaderBar from './components/HeaderBar.vue';
import ServerHome from './components/ServerHome.vue';
import ConnectionView from './components/ConnectionView.vue';
import InspectorWorkspace from './components/InspectorWorkspace.vue';
import { isRunningInTauri, mcpApi } from '@/services/mcpApi';
import { createConnectionSession } from '@/composables/useConnectionSession';
import { createDesktopOAuthFlow } from '@/composables/useDesktopOAuth';
import { createBrowserOAuthFlow } from '@/composables/useBrowserOAuth';
import type { ConnectionConfigSummary, ConnectionStatus, HeaderPair } from '@/types';

interface HomeDraft { id?: string; name: string; url: string; headers: HeaderPair[] }

const runningInTauri = isRunningInTauri();
const view = ref<'home' | 'connection' | 'inspector'>('home');
const pendingId = ref<string | null>(null);
const connectionHeaders = ref<HeaderPair[]>([]);
const connectionError = ref('');
const homeError = ref('');
const homeEditId = ref<string | null>(null);
const failedErrors = reactive<Record<string, string>>({});
let attempt = 0;
let inFlightId: string | null = null;

const {
  serverUrl, headerInputs, connectionStatus, activeBinding, isConnecting, lastConnectionError,
  negotiatedProtocolVersion, serverCapabilities, serverInfo, clientInfo, sessionId,
  dispose, tools, resources, resourceInspector,
  prompts, promptsNextCursor, loadMorePrompts, logs, visibleHistory, clearLogs, toolResults,
  callingTools, activeTab, connectionConfigs, selectedConfigId, configNameInput, editDraft,
  loadHistory, saveConfig, editConfig, moveConfig, selectConfig, deleteConfig, connectToServer,
  switchConfig, disconnect, handleCallTool, addHeaderRow, removeHeaderRow,
} = createConnectionSession({ runningInTauri });

const activeConfig = computed(() => connectionConfigs.value.find((item) => item.id === activeBinding.value?.id) ?? null);
const pendingConfig = computed(() => connectionConfigs.value.find((item) => item.id === pendingId.value) ?? null);
const cardStatuses = computed<Record<string, ConnectionStatus>>(() => {
  const result: Record<string, ConnectionStatus> = {};
  for (const config of connectionConfigs.value) result[config.id] = 'disconnected';
  if (activeBinding.value && connectionStatus.value !== 'disconnected') result[activeBinding.value.id] = connectionStatus.value;
  for (const [id, message] of Object.entries(failedErrors)) if (message && result[id] !== 'connecting') result[id] = 'error';
  if (pendingId.value && (isConnecting.value || (view.value === 'connection' && pendingConfig.value?.headerNames.length && !failedErrors[pendingId.value] && connectionStatus.value !== 'connected'))) result[pendingId.value] = 'connecting';
  return result;
});
const cardErrors = computed(() => ({ ...failedErrors }));

const OAUTH_BINDING_KEY = 'mcp-inspector-oauth-binding';
function loadOAuthBinding(): { configId: string; resource: string } | null {
  try {
    const raw = localStorage.getItem(OAUTH_BINDING_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { configId?: unknown; resource?: unknown };
    return typeof parsed.configId === 'string' && typeof parsed.resource === 'string'
      ? { configId: parsed.configId, resource: parsed.resource }
      : null;
  } catch {
    return null;
  }
}
const initialOAuthBinding = loadOAuthBinding();
const oauthAuthorizedConfigId = ref<string | null>(initialOAuthBinding?.configId ?? null);
const oauthAuthorizedResource = ref<string | null>(initialOAuthBinding?.resource ?? null);
function rememberOAuthBinding(configId: string | null, resource: string | null) {
  oauthAuthorizedConfigId.value = configId;
  oauthAuthorizedResource.value = resource;
  try {
    if (configId && resource) localStorage.setItem(OAUTH_BINDING_KEY, JSON.stringify({ configId, resource }));
    else localStorage.removeItem(OAUTH_BINDING_KEY);
  } catch { /* Storage may be unavailable in restricted contexts. */ }
}

const oauthStages = computed(() => runningInTauri
  ? ['发现授权服务器', '准备 PKCE 事务', '等待系统浏览器回调', '换票并完成 MCP 握手']
  : ['发现授权服务器', '准备同源 PKCE 事务', '等待顶层页面回调', '换票并完成 MCP 握手']);
const oauthDisplayState = computed(() => runningInTauri ? oauthFlow.state.value : browserOAuthFlow.state.value);
const oauthDisplayError = computed(() => runningInTauri ? oauthFlow.error.value ?? '' : browserOAuthFlow.error.value ?? '');

function oauthConfigFor(config: ConnectionConfigSummary) {
  return oauthAuthorizedConfigId.value === config.id && oauthAuthorizedResource.value === config.url ? config.id : undefined;
}
function headersForConfig(config: ConnectionConfigSummary): HeaderPair[] {
  if (config.headers?.length) return config.headers.map((item) => ({ ...item }));
  return (config.headerNames ?? []).map((name) => ({ name, value: '' }));
}
function setupPending(config: ConnectionConfigSummary) {
  pendingId.value = config.id;
  selectConfig(config.id);
  connectionHeaders.value = headersForConfig(config);
  connectionError.value = '';
  delete failedErrors[config.id];
}

async function connectAfterAuth(configId: string, resource: string) {
  const config = connectionConfigs.value.find((item) => item.id === configId);
  if (!config || config.url !== resource || pendingId.value !== configId) return;
  await connectToServer(configId);
  if (connectionStatus.value === 'connected' && activeBinding.value?.id === configId) {
    view.value = 'inspector';
  } else {
    const error = lastConnectionError.value || 'OAuth 已授权，但 MCP 握手连接失败；可重试连接。';
    connectionError.value = error;
    failedErrors[configId] = error;
    view.value = 'connection';
  }
}

const oauthFlow = createDesktopOAuthFlow(mcpApi, {}, async (payload) => {
  rememberOAuthBinding(payload.config_id, payload.resource);
  if (selectedConfigId.value !== payload.config_id || serverUrl.value.trim() !== payload.resource) return;
  await connectAfterAuth(payload.config_id, payload.resource);
});

const browserOAuthFlow = createBrowserOAuthFlow(mcpApi, {
  getBinding: () => pendingId.value && pendingConfig.value?.url.trim()
    ? { config_id: pendingId.value, resource: pendingConfig.value.url.trim() }
    : null,
  onAuthorized: async (binding) => {
    rememberOAuthBinding(binding.config_id, binding.resource);
    if (selectedConfigId.value !== binding.config_id || serverUrl.value.trim() !== binding.resource) return;
    await connectAfterAuth(binding.config_id, binding.resource);
  },
});
function syncOAuthState() { /* OAuth state is exposed by computed refs. */ }
function openServer(id: string) {
  const config = connectionConfigs.value.find((item) => item.id === id);
  if (!config) return;
  if (activeBinding.value?.id === id && connectionStatus.value === 'connected') {
    view.value = 'inspector';
    return;
  }
  if (inFlightId === id || (isConnecting.value && pendingId.value === id)) return;
  setupPending(config);
  view.value = 'connection';
  const headers = headersForConfig(config);
  if (headers.some((item) => item.name.trim() && !item.value.trim())) return;
  void connectWithHeaders(headers);
}

async function connectWithHeaders(headers: HeaderPair[]) {
  const config = pendingConfig.value;
  if (!config || inFlightId === config.id) return;
  connectionHeaders.value = headers.map((item) => ({ ...item }));
  connectionError.value = '';
  const token = ++attempt;
  inFlightId = config.id;
  try {
    await switchConfig(config.id, oauthConfigFor(config), connectionHeaders.value);
    if (token !== attempt) return;
    if (connectionStatus.value === 'connected' && activeBinding.value?.id === config.id) {
      view.value = 'inspector';
      return;
    }
    const error = lastConnectionError.value || oauthDisplayError.value || '连接未完成，请重试或检查配置。';
    if (oauthDisplayState.value !== 'starting' && oauthDisplayState.value !== 'waiting-for-callback') {
      connectionError.value = error;
      failedErrors[config.id] = error;
    }
  } catch {
    if (token !== attempt) return;
    const error = '无法关闭当前服务器连接，请重试；未连接新目标。';
    connectionError.value = error;
    failedErrors[config.id] = error;
  } finally {
    if (inFlightId === config.id) inFlightId = null;
  }
}

async function cancelConnection() {
  const id = pendingId.value;
  attempt++;
  inFlightId = null;
  if (isConnecting.value || (id && activeBinding.value?.id === id)) {
    try { await disconnect(); } catch { homeError.value = '关闭连接失败，请稍后重试。'; }
  }
  if (['starting', 'waiting-for-callback'].includes(oauthDisplayState.value)) {
    if (runningInTauri) await oauthFlow.cancel(); else browserOAuthFlow.cancel();
  }
  syncedOAuthReset();
  connectionHeaders.value = [];
  connectionError.value = '';
  if (id) delete failedErrors[id];
  pendingId.value = null;
  view.value = 'home';
}
function syncedOAuthReset() { syncOAuthState(); }
function backFromConnection() {
  const id = pendingId.value;
  if (isConnecting.value || ['starting', 'waiting-for-callback'].includes(oauthDisplayState.value)) {
    void cancelConnection();
    return;
  }
  connectionHeaders.value = [];
  connectionError.value = '';
  pendingId.value = null;
  if (id) delete failedErrors[id];
  view.value = 'home';
  // Failed status is retained for non-header errors via the card's failed map below.
  if (id && lastConnectionError.value) failedErrors[id] = lastConnectionError.value;
}
function editPending(id: string) {
  const config = connectionConfigs.value.find((item) => item.id === id);
  if (!config) return;
  if (isConnecting.value) { void cancelConnection(); return; }
  connectionHeaders.value = [];
  connectionError.value = '';
  pendingId.value = null;
  view.value = 'home';
  homeEditId.value = id;
}

function saveFromHome(draft: HomeDraft) {
  homeError.value = '';
  try {
    const headers = draft.headers.map((item) => ({ ...item }));
    if (draft.id) editConfig(draft.id, draft.name, draft.url, headers);
    else saveConfig(draft.name, draft.url, headers);
  } catch (error) {
    homeError.value = error instanceof Error ? error.message : '保存服务器配置失败';
  }
}
async function deleteFromHome(id: string) {
  homeError.value = '';
  try {
    const removed = await deleteConfig(id);
    if (removed === false) homeError.value = '授权清理失败，配置已保留；请重试删除。';
    else if (oauthAuthorizedConfigId.value === id) rememberOAuthBinding(null, null);
  } catch (error) { homeError.value = error instanceof Error ? error.message : '删除服务器失败'; }
}
async function disconnectFromHome(id: string) {
  if (activeBinding.value?.id !== id) return;
  await disconnectCurrent();
}
async function disconnectCurrent() {
  homeError.value = '';
  attempt++;
  pendingId.value = null;
  try { await disconnect(); view.value = 'home'; }
  catch { homeError.value = '断开连接失败，请重试。'; }
}
async function handleSessionExpired() {
  attempt++;
  inFlightId = null;
  pendingId.value = null;
  connectionHeaders.value = [];
  connectionError.value = '';
  homeError.value = '';
  view.value = 'home';
  try { await disconnect(); } catch { homeError.value = '当前会话已失效，请重新连接。'; }
}
async function reconnectCurrent() {
  const binding = activeBinding.value;
  if (!binding?.id || inFlightId) return;
  const config = connectionConfigs.value.find((item) => item.id === binding.id);
  if (!config) return;
  const headers = binding.headers.map((item) => ({ ...item }));
  connectionError.value = '';
  try { await disconnect(); } catch {
    connectionError.value = '无法关闭当前连接，重连未开始。';
    view.value = 'connection';
    pendingId.value = null;
    return;
  }
  setupPending(config);
  view.value = 'connection';
  await connectWithHeaders(headers);
}


async function startAutomaticOAuth(context: { config_id: string | null; resource: string; challenge?: string | null }) {
  const configId = context.config_id ?? pendingId.value ?? selectedConfigId.value ?? ensureConfigForUrl(context.resource);
  if (!configId || !context.resource) return;
  if (runningInTauri) {
    void oauthFlow.start({ config_id: configId, resource: context.resource, client_name: configNameInput.value || 'MCP Inspector' });
    queueMicrotask(syncOAuthState);
    return;
  }
  if (headerInputs.value.some(({ name, value }) => name.trim().toLowerCase() === 'authorization' && value.trim())) return;
  const origin = globalThis.location?.origin;
  if (!origin) { browserOAuthFlow.cancel(); return; }
  await browserOAuthFlow.start({ config_id: configId, resource: context.resource, redirect_uri: `${origin}/oauth/callback`, challenge: context.challenge ?? undefined });
  syncOAuthState();
}
function ensureConfigForUrl(url: string): string | null {
  try {
    const existing = connectionConfigs.value.find((item) => item.url === url);
    if (existing) return existing.id;
    const config = saveConfig(configNameInput.value || new URL(url).host, url, []);
    selectedConfigId.value = config.id;
    pendingId.value = config.id;
    return config.id;
  } catch { return null; }
}

async function restoreBrowserOAuthCallback() {
  if (runningInTauri || globalThis.location?.pathname !== '/oauth/callback') return;
  view.value = 'connection';
  try {
    const raw = globalThis.sessionStorage?.getItem('mcp-browser-oauth-transaction');
    if (!raw) throw new Error('OAuth 回调事务不存在或已过期，请返回首页重新连接。');
    const transaction = JSON.parse(raw) as { config_id?: string; resource?: string; expires_at?: number };
    if (!transaction.config_id || !transaction.resource || (transaction.expires_at ?? 0) < Date.now()) throw new Error('OAuth 回调已过期，请返回首页重新连接。');
    const config = connectionConfigs.value.find((item) => item.id === transaction.config_id && item.url === transaction.resource);
    if (!config) throw new Error('回调对应的服务器配置不存在或地址已修改，请返回首页重新连接。');
    setupPending(config);
    browserOAuthFlow.resume({ config_id: config.id, resource: config.url });
    await browserOAuthFlow.completeCallback(globalThis.location.href, globalThis.location, globalThis.history, globalThis.sessionStorage);
    try { globalThis.sessionStorage?.removeItem('mcp-browser-oauth-transaction'); } catch { /* Storage can be unavailable in restricted tabs. */ }
  } catch (error) {
    try { globalThis.sessionStorage?.removeItem('mcp-browser-oauth-transaction'); } catch { /* Storage can be unavailable in restricted tabs. */ }
    try { globalThis.history?.replaceState(null, '', '/oauth/callback'); } catch { /* Ignore history restrictions. */ }
    syncOAuthState();
    connectionError.value = browserOAuthFlow.error.value || (error instanceof Error ? error.message : 'OAuth 回调未能完成，请重新连接。');
    if (pendingId.value) failedErrors[pendingId.value] = connectionError.value;
  }
}

onMounted(() => {
  loadHistory();
  mcpApi.setAuthorizationRequiredHandler((context) => startAutomaticOAuth(context));
  mcpApi.setSessionExpiredHandler?.(() => { void handleSessionExpired(); });
  void restoreBrowserOAuthCallback();
});
onUnmounted(() => {
  mcpApi.setAuthorizationRequiredHandler(undefined);
  mcpApi.setSessionExpiredHandler?.(undefined);
  dispose();
  void oauthFlow.cancel();
  browserOAuthFlow.cancel();
});
</script>

<style scoped>
.app-layout { min-height: 100vh; background: radial-gradient(ellipse 80% 50% at 20% -10%, rgba(139, 92, 246, .15), transparent), radial-gradient(ellipse 60% 40% at 80% 10%, rgba(6, 182, 212, .12), transparent), var(--bg-primary); display: flex; flex-direction: column; }
.main-content { flex: 1; width: 100%; }
.recovery { max-width: 640px; margin: 40px auto; padding: 24px; text-align: center; }
</style>
