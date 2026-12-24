<template>
  <div class="app-layout">
    <ModuleNav :section="section" :desktop="runningInTauri" @select="navigate" /><div class="module-body">
    <HeaderBar v-if="section==='inspector'" :context="view" :server-name="(view==='connection' ? pendingConfig : activeConfig)?.name"/>
    <main v-if="agentOpened" v-show="section==='chat'" id="agent-pane" class="main-content"><AgentChat :counts="activeConfig && !listErrors.tools ? { [activeConfig.id]: tools.length } : {}" :configs="connectionConfigs" :revision="revision" @manage="navigate('models')"/></main>
    <ModelProfiles v-if="section==='models'" @changed="revision++"/>
    <main v-if="section==='about'" class="recovery"><h1>关于 MCP Inspector</h1><p>版本 {{version}}</p><p>MCP 服务器调试与工具对话工作台</p><p>MIT License</p></main>
    <main v-show="section==='inspector'" class="main-content">
      <ServerHome
        v-if="view === 'home'"
        :configs="connectionConfigs"
        :active-id="activeBinding?.id ?? null"
        :statuses="cardStatuses"
        :connecting-busy="!oauthOwner && (busy || collectingHeaders)"
        :oauth-owner="oauthOwner"
        :errors="cardErrors"
        :action-error="homeError"
        :edit-id="homeEditId"
        @edit-consumed="homeEditId = null"
        @open="openServer"
        @save="saveFromHome"
        @delete="deleteFromHome"
        @disconnect="disconnectFromHome"
      >
        <ConnectionView v-if="collectingHeaders && pendingConfig" :key="pendingConfig.id"
          headers-only :config="pendingConfig" :supplied-headers="connectionHeaders"
          @connect="connectWithHeaders" @cancel="cancelConnection" />

      </ServerHome>
      <InspectorWorkspace v-if="view === 'connection' && pendingConfig" pending
        :server-id="pendingConfig.id" :can-open-logs="runningInTauri" :server-name="pendingConfig.name" :active-url="pendingConfig.url" :active-headers="[]"
        :protocol-version="null" :server-info="null" :tools="[]" :resources="[]" :prompts="[]"
        :resource-inspector="resourceInspector" :prompt-api="mcpApi" :prompts-next-cursor="null"
        :tool-results="[]" :calling-tools="callingTools" :list-errors="emptyListErrors" :active-tab="activeTab"
        @back="backFromConnection">
        <template #pending-actions>
          <button type="button" :disabled="busy" @click="grantRejected && oauthOwner === pendingConfig.id ? retryProgress(true) : connectWithHeaders(connectionHeaders)">重试连接</button>
          <button type="button" :disabled="busy" @click="editPending(pendingConfig.id)">编辑配置</button>
        </template>
        <section class="connection-outcome" aria-live="polite">
          <p v-if="busy">{{ oauthBusy ? '等待浏览器完成授权…' : '正在连接…' }}</p>
          <template v-else-if="pendingError">
            <h3>{{ pendingIssue.reason }}</h3>
            <p>{{ pendingIssue.advice }}</p>
            <button type="button" @click="details?.show(pendingConfig.name, pendingError)">查看错误详情</button>
          </template>
          <p v-else>正在准备连接…</p>
        </section>
        <ConnectionErrorDialog ref="details" />
      </InspectorWorkspace>
      <InspectorWorkspace
        v-if="activeBinding && activeConfig"
        v-show="view === 'inspector'"
        :inert="view !== 'inspector'"
        :aria-hidden="view !== 'inspector'"
        :server-id="activeConfig.id" :server-name="activeConfig.name"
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
        :list-errors="listErrors"
        :can-open-logs="runningInTauri"
        :active-tab="activeTab"
        :connecting="isConnecting"
        @back="view = 'home'"
        @reconnect="reconnectCurrent"
        @disconnect="disconnectCurrent"
        @tab="activeTab = $event"
        @call="handleCallTool"
        @load-more="loadMorePrompts"
      />
      <section v-if="view === 'connection' && !pendingConfig" class="recovery">
        <p role="alert">{{ connectionError || '找不到要连接的服务器配置。' }}</p>
        <button type="button" @click="view = 'home'">返回首页</button>
      </section>
      <OAuthProgress v-if="progressOpen && oauthOwner" :name="pendingConfig?.name || oauthOwner" :step="oauthStep" :failure="progressFailure" :url="progressUrl" :since="waitingSince"
        @background="progressOpen = false" @cancel="stopProgress" @retry="retryProgress(false)" @reauthorize="retryProgress(true)" @reopen="reopenPage" />
    </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, reactive, ref, watch } from 'vue';
import ConnectionErrorDialog from './components/ConnectionErrorDialog.vue';
import { connectionIssue } from '@/utils/connectionIssue';
import OAuthProgress from './components/OAuthProgress.vue';
import ModuleNav from './components/ModuleNav.vue';
import ModelProfiles from './components/ModelProfiles.vue';
import {version} from '../../src-tauri/tauri.conf.json';
import AgentChat from './components/AgentChat.vue';
import HeaderBar from './components/HeaderBar.vue';
import ServerHome from './components/ServerHome.vue';
import ConnectionView from './components/ConnectionView.vue';
import InspectorWorkspace from './components/InspectorWorkspace.vue';
import { isRunningInTauri, mcpApi } from '@/api/mcpApi';
import { createConnectionSession } from '@/composables/useConnectionSession';
import { createDesktopOAuthFlow } from '@/composables/useDesktopOAuth';
import { createBrowserOAuthFlow } from '@/composables/useBrowserOAuth';
import type { ConnectionConfigSummary, ConnectionStatus, HeaderPair } from '@/types';

interface HomeDraft { id?: string; name: string; url: string; headers: HeaderPair[] }

const runningInTauri = isRunningInTauri();
const section=ref('inspector'), agentOpened=ref(false),revision=ref(0);
function navigate(id:string){section.value=id;if(id==='chat')agentOpened.value=true}
const emptyListErrors = { tools: null, resources: null, prompts: null } as const;
const view = ref<'home' | 'connection' | 'inspector'>('home');
const pendingId = ref<string | null>(null);
const connectionHeaders = ref<HeaderPair[]>([]);
const connectionError = ref('');
const homeError = ref('');
const homeEditId = ref<string | null>(null);
const failedErrors = reactive<Record<string, string>>({});
let attempt = 0;
const inFlightId = ref<string | null>(null);
const collectingHeaders = ref(false);
const details = ref<InstanceType<typeof ConnectionErrorDialog> | null>(null);

const {
  serverUrl, headerInputs, connectionStatus, activeBinding, isConnecting, lastConnectionError,
  negotiatedProtocolVersion, serverCapabilities, serverInfo, clientInfo, sessionId,
  dispose, tools, resources, resourceInspector,
  prompts, promptsNextCursor, listErrors, loadMorePrompts, toolResults,
  callingTools, activeTab, connectionConfigs, selectedConfigId, configNameInput, editDraft,
  loadHistory, saveConfig, editConfig, selectConfig, deleteConfig, connectToServer,
  switchConfig, disconnect, handleCallTool, addHeaderRow, removeHeaderRow,
} = createConnectionSession({ runningInTauri });

const activeConfig = computed(() => connectionConfigs.value.find((item) => item.id === activeBinding.value?.id) ?? null);
const pendingConfig = computed(() => connectionConfigs.value.find((item) => item.id === pendingId.value) ?? null);
const cardStatuses = computed<Record<string, ConnectionStatus>>(() => {
  const result: Record<string, ConnectionStatus> = {};
  for (const config of connectionConfigs.value) result[config.id] = 'disconnected';
  const activeId = activeBinding.value?.id;
  if (activeId != null && connectionStatus.value !== 'disconnected') result[activeId] = connectionStatus.value;
  for (const [id, message] of Object.entries(failedErrors)) if (message && result[id] !== 'connecting') result[id] = 'error';
  if (pendingId.value && busy.value) result[pendingId.value] = 'connecting';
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

const oauthDisplayState = computed(() => runningInTauri ? oauthFlow.state.value : browserOAuthFlow.state.value);
const oauthDisplayError = computed(() => runningInTauri ? oauthFlow.error.value ?? '' : browserOAuthFlow.error.value ?? '');

const oauthOwner = ref<string | null>(null);
const progressOpen = ref(false);
const progressFailure = ref('');
const waitingSince = ref(0);
const restarting = ref(false);
const grantRejected = ref(false);
const progressUrl = computed(() => (runningInTauri ? oauthFlow : browserOAuthFlow).launchUrl.value);
const oauthStep = ref(1);
function beginProgress(id:string) {
  grantRejected.value=false;
  oauthOwner.value=id; progressOpen.value=true; progressFailure.value=''; oauthStep.value=1;
}
async function reopenPage() {
  try {
    if (runningInTauri && oauthFlow.transactionId.value) await mcpApi.reopenOAuthPage(oauthFlow.transactionId.value);
    else if (progressUrl.value) location.assign(progressUrl.value);
  } catch { homeError.value='无法打开系统浏览器，请复制授权链接。'; }
}
async function stopProgress() {
  if (restarting.value) return;
  await cancelConnection();
  oauthOwner.value=null; progressOpen.value=false;
}
async function retryProgress(fresh:boolean) {
  const config=pendingConfig.value;
  if (!config || restarting.value) return;
  fresh = fresh || grantRejected.value;
  restarting.value=true;
  try {
    if (fresh || oauthStep.value < 4) {
      if (runningInTauri) await oauthFlow.cancel(); else browserOAuthFlow.cancel();
    }
    if (fresh) {
      await mcpApi.forgetOAuthCache(config.id);
      if (oauthAuthorizedConfigId.value===config.id) rememberOAuthBinding(null,null);
    }
    progressFailure.value=''; delete failedErrors[config.id];
    if (fresh || oauthStep.value < 4) await startAutomaticOAuth({config_id:config.id,resource:config.url}, true);
    else await connectAfterAuth(config.id, config.url);
  } catch { progressFailure.value='未能重新开始授权，请重试。'; }
  finally { restarting.value=false; }
}
const oauthBusy = computed(() => ['starting', 'waiting-for-callback'].includes(oauthDisplayState.value));
const busy = computed(() => Boolean(inFlightId.value) || isConnecting.value || oauthBusy.value);
const pendingError = computed(() => connectionError.value || lastConnectionError.value || oauthDisplayError.value || '');
const pendingIssue = computed(() => connectionIssue(pendingError.value));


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
  oauthStep.value=4;
  const token = attempt;
  await connectToServer(configId);
  if (token !== attempt || pendingId.value !== configId) return;
  if (connectionStatus.value === 'connected' && activeBinding.value?.id === configId) {
    oauthOwner.value=null; progressOpen.value=false;
    delete failedErrors[configId];
    view.value = 'inspector';
  } else {
    const error = grantRejected.value
      ? '服务器拒绝了当前 OAuth 凭据。点击重试将重新授权。'
      : 'OAuth 已授权，但 MCP 握手连接失败；可重试连接。';
    progressFailure.value=error;
    connectionError.value = error;
    failedErrors[configId] = error;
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
watch(()=>(runningInTauri ? oauthFlow : browserOAuthFlow).exchanging.value, exchanging=>{if(exchanging && oauthOwner.value) oauthStep.value=3;}, {flush:'sync'});
watch(oauthDisplayState, state => {
  if (state==='waiting-for-callback' && oauthStep.value < 3) {oauthStep.value=2;waitingSince.value=Date.now();}
  if (state==='failed') progressFailure.value=oauthDisplayError.value || '授权未能完成，请重试。';
  if (state === 'failed' && pendingId.value && oauthDisplayError.value) {
    connectionError.value = oauthDisplayError.value;
    failedErrors[pendingId.value] = connectionError.value;
  }
});
function openServer(id: string) {
  const config = connectionConfigs.value.find((item) => item.id === id);
  if (!config) return;
  if (oauthOwner.value) {
    if (oauthOwner.value===id) progressOpen.value=true;
    else if (!progressFailure.value) homeError.value='当前仅支持一个活动连接，请先完成或取消正在进行的授权。';
    else { oauthOwner.value=null; progressOpen.value=false; }
    if (oauthOwner.value) return;
  }
  if (busy.value || collectingHeaders.value) return;
  if (activeBinding.value?.id === id && connectionStatus.value === 'connected') {
    view.value = 'inspector';
    return;
  }
  setupPending(config);
  const headers = headersForConfig(config);
  collectingHeaders.value = headers.some((item) => item.name.trim() && !item.value.trim());
  if (collectingHeaders.value) return;
  void connectWithHeaders(headers);
}

async function connectWithHeaders(headers: HeaderPair[]) {
  const config = pendingConfig.value;
  if (!config || busy.value) return;
  collectingHeaders.value = false;
  delete failedErrors[config.id];
  connectionHeaders.value = headers.map((item) => ({ ...item }));
  connectionError.value = '';
  const token = ++attempt;
  inFlightId.value = config.id;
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
    if (inFlightId.value === config.id) inFlightId.value = null;
  }
}

async function cancelConnection() {
  collectingHeaders.value = false;
  const id = pendingId.value;
  attempt++;
  inFlightId.value = null;
  if (isConnecting.value || (id && activeBinding.value?.id === id)) {
    try { await disconnect(); } catch { homeError.value = '关闭连接失败，请稍后重试。'; }
  }
  if (oauthOwner.value || ['starting', 'waiting-for-callback'].includes(oauthDisplayState.value)) {
    if (runningInTauri) await oauthFlow.cancel(); else browserOAuthFlow.cancel();
  }
  connectionHeaders.value = [];
  connectionError.value = '';
  if (id) delete failedErrors[id];
  pendingId.value = null;
  view.value = 'home';
}
function backFromConnection() {
  const id = pendingId.value;
  if (busy.value) {
    if (oauthOwner.value) void stopProgress(); else void cancelConnection();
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
  inFlightId.value = null;
  pendingId.value = null;
  connectionHeaders.value = [];
  connectionError.value = '';
  homeError.value = '';
  view.value = 'home';
  try { await disconnect(); } catch { homeError.value = '当前会话已失效，请重新连接。'; }
}
async function reconnectCurrent() {
  const binding = activeBinding.value;
  if (!binding?.id || busy.value) return;
  const config = connectionConfigs.value.find((item) => item.id === binding.id);
  if (!config) return;
  const headers = binding.headers.map((item) => ({ ...item }));
  connectionError.value = '';
  try { await disconnect(); } catch {
    connectionError.value = '无法关闭当前连接，重连未开始。';
    pendingId.value = config.id;
    connectionHeaders.value = headers;
    view.value = 'connection';
    return;
  }
  setupPending(config);
  view.value = 'connection';
  await connectWithHeaders(headers);
}


async function startAutomaticOAuth(context: { config_id: string | null; resource: string; challenge?: string | null }, userInitiated = false) {
  const configId = context.config_id ?? pendingId.value ?? selectedConfigId.value ?? ensureConfigForUrl(context.resource);
  if (!configId || !context.resource) return;
  if (!runningInTauri && headerInputs.value.some(({ name, value }) => name.trim().toLowerCase() === 'authorization' && value.trim())) return;
  // A challenge during the post-callback handshake is a rejection of the
  // new grant. Wait for a user retry; starting here would create a login loop.
  if (oauthOwner.value === configId && oauthStep.value === 4 && !userInitiated) {
    grantRejected.value = true;
    return;
  }
  beginProgress(configId);
  if (runningInTauri) {
    void oauthFlow.start({ config_id: configId, resource: context.resource, client_name: configNameInput.value || 'MCP Inspector' });
    return;
  }
  const origin = globalThis.location?.origin;
  if (!origin) { browserOAuthFlow.cancel(); return; }
  await browserOAuthFlow.start({ config_id: configId, resource: context.resource, redirect_uri: `${origin}/oauth/callback`, challenge: context.challenge ?? undefined });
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
    beginProgress(config.id);
    browserOAuthFlow.resume({ config_id: config.id, resource: config.url });
    await browserOAuthFlow.completeCallback(globalThis.location.href, globalThis.location, globalThis.history, globalThis.sessionStorage);
    try { globalThis.sessionStorage?.removeItem('mcp-browser-oauth-transaction'); } catch { /* Storage can be unavailable in restricted tabs. */ }
  } catch (error) {
    try { globalThis.sessionStorage?.removeItem('mcp-browser-oauth-transaction'); } catch { /* Storage can be unavailable in restricted tabs. */ }
    try { globalThis.history?.replaceState(null, '', '/oauth/callback'); } catch { /* Ignore history restrictions. */ }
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
.app-layout { min-height: 100vh; background: var(--bg-primary); display:grid;grid-template-columns:auto minmax(0,1fr); }
.module-body{min-width:0}
.main-content { flex: 1; width: 100%; }
.connection-outcome { min-height:240px; display:grid; align-content:center; justify-items:center; gap:10px; text-align:center; }
.connection-outcome p { color:var(--text-secondary); }
.connection-outcome button, .auth-wait button { padding:6px 12px; border:1px solid var(--border-subtle); border-radius:8px; color:var(--primary-color); background:var(--bg-card); cursor:pointer; }
.auth-wait { margin-bottom:16px; }
.recovery { max-width: 640px; margin: 40px auto; padding: 24px; text-align: center; }
</style>
