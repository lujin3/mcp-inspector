<template>
  <div class="app-layout">
    <HeaderBar 
      :status="connectionStatus" 
    />
    
    <main class="main-content">
      <div class="workspace">
        <!-- Left Sidebar: Connection Panel -->
        <aside class="sidebar">
          <section class="panel connection-panel">
            <div class="panel-header">
              <div class="panel-title">
                <div class="panel-icon connection-icon">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83"/>
                  </svg>
                </div>
                <div>
                  <h2>连接配置</h2>
                  <p class="panel-subtitle">配置 MCP 服务器连接</p>
                </div>
              </div>
            </div>

            <div class="connection-form">
              <!-- Server URL -->
              <div class="form-group">
                <label class="form-label">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
                  </svg>
                  服务器地址
                </label>
                <div class="url-input-wrapper">
                  <input 
                    class="form-input" 
                    v-model="serverUrl" 
                    placeholder="http://localhost:8000/mcp"
                    :disabled="connectionStatus === 'connected'"
                  />
                  <!-- History Button -->
                  <div class="history-dropdown-container">
                    <button 
                      class="btn-icon history-btn" 
                      @click="showHistoryDropdown = !showHistoryDropdown"
                      :title="showHistoryDropdown ? '关闭历史记录' : '历史记录'"
                      :disabled="connectionStatus === 'connected'"
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <circle cx="12" cy="12" r="10"/>
                        <polyline points="12 6 12 12 16 14"/>
                      </svg>
                    </button>
                    <!-- Dropdown Menu -->
                    <div v-if="showHistoryDropdown" class="history-dropdown animate-fadeIn">
                       <div class="history-title">已保存配置</div>
                       <div v-if="connectionHistory.length === 0" class="history-empty">暂无已保存配置</div>
                       <div v-else class="history-list">
                         <div 
                           v-for="(item, index) in connectionHistory" 
                           :key="item.timestamp" 
                           class="history-item"
                           @click="switchConfigWithOAuth(item.id)"
                         >
                           <div class="history-item-content">
                             <div class="history-url" :class="{ active: selectedConfigId === item.id }">{{ item.name }}</div>
                             <div class="history-url">{{ item.url }}</div>
                             <div class="history-meta">
                               <span v-if="item.headerCount" class="history-badge">{{ item.headerCount }} Headers</span>
                               <span class="history-time">{{ formatHistoryTime(item.timestamp) }}</span>
                             </div>
                           </div>
                           <div class="history-actions">
                             <button class="btn-icon-small" @click.stop="beginEditConfig(item.id)" title="编辑配置">编辑</button>
                             <button class="btn-icon-small" @click.stop="moveConfig(item.id, Math.max(index - 1, 0))" :disabled="index === 0" title="上移">↑</button>
                             <button class="btn-icon-small" @click.stop="moveConfig(item.id, Math.min(index + 1, connectionConfigs.length - 1))" :disabled="index === connectionConfigs.length - 1" title="下移">↓</button>
                             <button
                               class="delete-history-btn"
                               @click.stop="deleteConfig(item.id)"
                               title="删除此配置"
                             >
                             <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                               <line x1="18" y1="6" x2="6" y2="18"/>
                               <line x1="6" y1="6" x2="18" y2="18"/>
                             </svg>
                             </button>
                           </div>
                         </div>
                       </div>
                    </div>
                    <!-- Overlay for closing -->
                    <div 
                      v-if="showHistoryDropdown" 
                      class="dropdown-overlay" 
                      @click="showHistoryDropdown = false"
                    ></div>
                  </div>
                </div>
              </div>

              <div class="form-group">
                <label class="form-label" for="config-name">配置名称</label>
                <input id="config-name" class="form-input" v-model="configNameInput" placeholder="例如：本地开发" :disabled="connectionStatus === 'connected'" />
              </div>

              <!-- Headers -->
              <div class="form-group">
                <label class="form-label">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/>
                    <rect x="8" y="2" width="8" height="4" rx="1" ry="1"/>
                  </svg>
                  请求头 (可选)
                </label>
                <div class="headers-list">
                  <div class="header-row" v-for="(header, index) in headerInputs" :key="index">
                    <input
                      v-model="header.name"
                      class="form-input header-name"
                      placeholder="Header 名称"
                      :disabled="connectionStatus === 'connected'"
                    />
                    <input
                      v-model="header.value"
                      class="form-input header-value"
                      placeholder="Token（自动加 Bearer 前缀）"
                      :disabled="connectionStatus === 'connected'"
                    />
                    <button 
                      class="btn-icon btn-remove" 
                      @click="removeHeaderRow(index)"
                      :disabled="connectionStatus === 'connected'"
                      title="移除"
                    >
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <line x1="18" y1="6" x2="6" y2="18"/>
                        <line x1="6" y1="6" x2="18" y2="18"/>
                      </svg>
                    </button>
                  </div>
                </div>
                <button 
                  class="btn-text" 
                  @click="addHeaderRow"
                  v-if="connectionStatus !== 'connected'"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="12" y1="5" x2="12" y2="19"/>
                    <line x1="5" y1="12" x2="19" y2="12"/>
                  </svg>
                  添加请求头
                </button>
              </div>

              <p v-if="!runningInTauri" class="panel-subtitle">
                浏览器模式在连接收到 401 时自动完成 OAuth 发现、PKCE 与回调，令牌仅驻留内存。
              </p>
              <section v-if="!runningInTauri" class="oauth-panel" aria-labelledby="browser-oauth-title">
                <h3 id="browser-oauth-title">浏览器 OAuth 授权</h3>
                <p class="panel-subtitle">连接受保护服务器时自动开始；无需填写任何授权参数。</p>
                <ol class="oauth-stages" aria-label="浏览器 OAuth 授权阶段">
                  <li v-for="(stage, index) in browserOAuthStages" :key="stage" :class="authorizationStageClass(browserOAuthState, index, browserOAuthStages.length)">
                    <span class="oauth-stage-marker" aria-hidden="true">{{ index + 1 }}</span>
                    <span>{{ stage }}</span>
                  </li>
                </ol>
                <p v-if="hasManualHeaders" class="oauth-error" role="alert">OAuth 与手动请求头不能同时使用。请清空请求头值后再授权或连接。</p>
                <div class="action-buttons">
                  <button v-if="browserOAuthBusy" class="btn btn-danger" @click="cancelBrowserOAuth">取消授权</button>
                </div>
                <p v-if="browserOAuthState === 'starting'" role="status" aria-live="polite">正在发现授权服务器…</p>
                <p v-else-if="browserOAuthState === 'waiting-for-callback'" role="status" aria-live="polite">正在等待同源授权回调…</p>
                <p v-else-if="browserOAuthState === 'authorized'" role="status" aria-live="polite">浏览器 OAuth 与 MCP 握手已完成。</p>
                <p v-if="browserOAuthError" class="oauth-error" role="alert">{{ browserOAuthError }}</p>
              </section>
              <section v-if="runningInTauri" class="oauth-panel" aria-labelledby="oauth-title">
                <h3 id="oauth-title">OAuth 授权</h3>
                <p class="panel-subtitle">连接受保护服务器时自动开始；令牌只保存在桌面安全存储。</p>
                <ol class="oauth-stages" aria-label="桌面 OAuth 授权阶段">
                  <li v-for="(stage, index) in desktopOAuthStages" :key="stage" :class="authorizationStageClass(oauthState, index, desktopOAuthStages.length)">
                    <span class="oauth-stage-marker" aria-hidden="true">{{ index + 1 }}</span>
                    <span>{{ stage }}</span>
                  </li>
                </ol>
                <p v-if="hasManualHeaders" class="oauth-error" role="alert">OAuth 与手动请求头不能同时使用。请清空请求头值后再授权或连接。</p>
                <div class="action-buttons">
                  <button v-if="oauthBusy" class="btn btn-danger" @click="cancelOAuth">取消授权</button>
                </div>
                <p v-if="oauthState === 'starting'" role="status" aria-live="polite">正在发现授权服务器…</p>
                <p v-else-if="oauthState === 'waiting-for-callback'" role="status" aria-live="polite">
                  请在系统浏览器中完成授权。回调地址：{{ oauthRedirectUri }}
                </p>
                <p v-else-if="oauthState === 'authorized'" role="status" aria-live="polite">
                  {{ connectionStatus === 'connected' && oauthAuthorizedConfigId === selectedConfigId && oauthAuthorizedResource === serverUrl.trim() ? 'OAuth 握手完成，MCP 会话已连接。' : connectionStatus === 'error' ? 'OAuth 授权已完成，但 MCP 连接失败；可重试连接。' : oauthAuthorizedConfigId !== selectedConfigId || oauthAuthorizedResource !== serverUrl.trim() ? 'OAuth 授权绑定到其他配置或资源；恢复对应地址后可连接。' : '授权完成，正在建立经过 OAuth 握手的 MCP 会话…' }}
                </p>
                <p v-if="oauthError" class="oauth-error" role="alert">{{ oauthError }}</p>
              </section>

              <!-- Action Buttons -->
              <div class="action-buttons">
                <button
                  v-if="connectionStatus !== 'connected'"
                  class="btn btn-secondary"
                  :disabled="isConnecting || !serverUrl.trim()"
                  @click="commitConfigDraft"
                >
                  {{ editingConfigId ? '更新配置' : '保存配置' }}
                </button>
                <button
                  v-if="connectionStatus !== 'connected'"
                  class="btn btn-primary"
                  :disabled="isConnecting || oauthBusy || (oauthState === 'authorized' && (oauthAuthorizedConfigId !== selectedConfigId || oauthAuthorizedResource !== serverUrl.trim())) || (oauthState === 'authorized' && oauthAuthorizedConfigId === selectedConfigId && oauthAuthorizedResource === serverUrl.trim() && hasManualHeaders)"
                  @click="connectCurrentTransport"
                >
                  <svg v-if="!isConnecting" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M13 2L3 14h9l-1 8 10-12h-9l1-8z"/>
                  </svg>
                  <span v-else class="loading-spinner"></span>
                  {{ isConnecting ? '连接中...' : (oauthState === 'authorized' && oauthAuthorizedConfigId === selectedConfigId && oauthAuthorizedResource === serverUrl.trim() ? 'OAuth 连接' : '连接服务器') }}
                </button>
                <button 
                  v-else
                  class="btn btn-danger" 
                  @click="disconnect"
                >
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <line x1="18" y1="6" x2="6" y2="18"/>
                    <line x1="6" y1="6" x2="18" y2="18"/>
                  </svg>
                  断开连接
                </button>
                <button class="btn btn-secondary" @click="restartCurrentConnection" title="重启连接">
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2"/>
                  </svg>
                </button>
              </div>

              <!-- Connection Info -->
              <div v-if="lastConnectSummary" class="connection-info">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/>
                  <path d="M12 16v-4"/>
                  <path d="M12 8h.01"/>
                </svg>
                <span>{{ lastConnectSummary }}</span>
              </div>
            </div>
          </section>

          <!-- History Panel moved to sidebar -->
          <section class="panel history-panel">
            <div class="panel-header history-header">
              <div class="panel-title compact">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/>
                  <polyline points="12 6 12 12 16 14"/>
                </svg>
                <h3>活动日志</h3>
              </div>
              <div class="history-actions">
                <span class="count-badge small">{{ logs.length }}</span>
                <button class="btn-icon-small" @click="clearLogs" title="清空日志">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline points="3 6 5 6 21 6"/>
                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
                  </svg>
                </button>
              </div>
            </div>
            <div class="history-content">
              <div v-if="logs.length === 0" class="empty-logs">
                <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                  <rect x="3" y="4" width="18" height="16" rx="2"/>
                  <line x1="7" y1="9" x2="17" y2="9"/>
                  <line x1="7" y1="13" x2="13" y2="13"/>
                </svg>
                <p>暂无活动记录</p>
              </div>
              <div v-else class="log-list">
                <div
                  v-for="(entry, idx) in visibleHistory"
                  :key="'log-' + idx"
                  class="log-item"
                >
                  <details class="log-details">
                    <summary>
                      <span class="log-index">{{ logs.length - idx }}</span>
                      <span class="log-text">{{ summarizeLog(entry) }}</span>
                    </summary>
                    <pre class="log-full">{{ entry }}</pre>
                  </details>
                </div>
              </div>
              <div v-if="logs.length > historyLimit" class="history-footer">
                <button class="btn-text small" @click="historyExpanded = !historyExpanded">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <polyline :points="historyExpanded ? '18 15 12 9 6 15' : '6 9 12 15 18 9'"/>
                  </svg>
                  {{ historyExpanded ? '收起' : `显示全部 ${logs.length} 条` }}
                </button>
              </div>
            </div>
          </section>
        </aside>

        <!-- Main Area -->
        <div class="main-area">
          <!-- Inspector Panel -->
          <section class="panel inspector-panel">
            <div class="panel-header inspector-header">
              <div class="panel-title">
                <div class="panel-icon inspector-icon">
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/>
                    <path d="M12 22V12"/>
                    <path d="M3.3 7L12 12l8.7-5"/>
                  </svg>
                </div>
                <div>
                  <h2>Inspector</h2>
                  <p class="panel-subtitle">探索工具、资源和提示</p>
                  <p v-if="negotiatedProtocolVersion" class="panel-subtitle">
                    MCP {{ negotiatedProtocolVersion }} · {{ serverInfo?.name || '服务器信息未提供' }}
                  </p>
                </div>
              </div>
              
              <!-- Tab Switcher -->
              <div class="tab-switcher">
                <button
                  v-for="tab in tabOptions"
                  :key="tab.value"
                  class="tab-button"
                  :class="{ active: activeTab === tab.value }"
                  @click="activeTab = tab.value"
                >
                  <svg v-if="tab.value === 'tools'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>
                  </svg>
                  <svg v-else-if="tab.value === 'resources'" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/>
                    <path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>
                  </svg>
                  <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
                  </svg>
                  {{ tab.label }}
                  <span v-if="getTabCount(tab.value)" class="tab-badge">
                    {{ getTabCount(tab.value) }}
                  </span>
                </button>
              </div>
            </div>

            <!-- Tab Content -->
            <div class="tab-content">
              <!-- Tools Tab -->
              <div v-if="activeTab === 'tools'" class="tab-panel animate-fadeIn">
                <ToolList 
                  :tools="tools" 
                  :callingTools="callingTools"
                  :results="toolResults"
                  @call="handleCallTool" 
                />
              </div>

              <!-- Resources Tab -->
              <div v-else-if="activeTab === 'resources'" class="tab-panel animate-fadeIn">
                <ResourcePanel :resources="resources" :inspector="resourceInspector" />
              </div>

              <!-- Prompts Tab -->
              <div v-else-if="activeTab === 'prompts'" class="tab-panel animate-fadeIn">
                <PromptPanel :prompts="prompts" :api="mcpApi" :url="serverUrl" :headers="headerInputs" :next-cursor="promptsNextCursor" @load-more="loadMorePrompts" />
              </div>
            </div>
          </section>
          <ServerRequestPanel
            :pending-requests="pendingServerRequests"
            @respond="respondToServerRequestById"
          />
        </div>
      </div>
    </main>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue';
import HeaderBar from './components/HeaderBar.vue';
import ToolList from './components/ToolList.vue';
import ResourcePanel from './components/ResourcePanel.vue';
import PromptPanel from './components/PromptPanel.vue';
import ServerRequestPanel from './components/ServerRequestPanel.vue';
import { isRunningInTauri, mcpApi } from '@/services/mcpApi';
import { createConnectionSession } from '@/composables/useConnectionSession';
import { createDesktopOAuthFlow } from '@/composables/useDesktopOAuth';
import { createBrowserOAuthFlow } from '@/composables/useBrowserOAuth';

const runningInTauri = isRunningInTauri();
const oauthAuthorizedConfigId = ref<string | null>(null);
const oauthAuthorizedResource = ref<string | null>(null);
const oauthFlow = createDesktopOAuthFlow(mcpApi, {}, async (payload) => {
  oauthAuthorizedConfigId.value = payload.config_id;
  oauthAuthorizedResource.value = payload.resource;
  if (selectedConfigId.value !== payload.config_id || serverUrl.value.trim() !== payload.resource) return;
  // No isConnecting guard here: the flow starts fire-and-forget from the 401
  // handler inside the outer connect await; by callback time that connect
  // has settled, and guarding would silently drop this reconnect.
  await connectToServer(payload.config_id);
  if (connectionStatus.value !== 'connected') throw new Error(lastConnectionError.value || 'MCP handshake failed');
});
const oauthState = oauthFlow.state;
const oauthRedirectUri = oauthFlow.redirectUri;
const oauthError = oauthFlow.error;
const oauthBusy = computed(() => ['starting', 'waiting-for-callback'].includes(oauthState.value));
const hasManualHeaders = computed(() => headerInputs.value.some(({ name, value }) => name.trim() && value.trim()));
const browserOAuthFlow = createBrowserOAuthFlow(mcpApi, {
  getBinding: () => selectedConfigId.value && serverUrl.value.trim()
    ? { config_id: selectedConfigId.value, resource: serverUrl.value.trim() }
    : null,
  onAuthorized: async (binding) => {
    oauthAuthorizedConfigId.value = binding.config_id;
    oauthAuthorizedResource.value = binding.resource;
    if (selectedConfigId.value !== binding.config_id || serverUrl.value.trim() !== binding.resource) return;
    await connectToServer(binding.config_id);
    if (connectionStatus.value !== 'connected') throw new Error(lastConnectionError.value || 'MCP handshake failed');
  },
});
const browserOAuthState = browserOAuthFlow.state;
const browserOAuthError = browserOAuthFlow.error;
const browserOAuthBusy = computed(() => ['starting', 'waiting-for-callback'].includes(browserOAuthState.value));
const desktopOAuthStages = ['发现授权服务器', '准备 PKCE 事务', '等待系统浏览器回调', '换票并完成 MCP 握手'];
const browserOAuthStages = ['发现授权服务器', '准备同源 PKCE 事务', '等待顶层页面回调', '换票并完成 MCP 握手'];

function authorizationStageClass(state: string, index: number, total: number): string {
  if (state === 'failed') return 'failed';
  if (state === 'idle') return 'pending';
  if (state === 'authorized') return 'complete';
  const activeIndex = state === 'starting' ? 0 : state === 'waiting-for-callback' ? Math.min(2, total - 1) : total - 1;
  return index < activeIndex ? 'complete' : index === activeIndex ? 'active' : 'pending';
}

const tabOptions = [
  { value: 'tools', label: 'Tools' },
  { value: 'resources', label: 'Resources' },
  { value: 'prompts', label: 'Prompts' },
] as const;

const {
  serverUrl,
  headerInputs,
  connectionStatus,
  isConnecting,
  lastConnectSummary,
  negotiatedProtocolVersion,
  serverCapabilities,
  serverInfo,
  clientInfo,
  sessionId,
  pendingServerRequests,
  respondToServerRequest,
  dispose,
  tools,
  resources,
  resourceInspector,
  prompts,
  promptsNextCursor,
  loadMorePrompts,
  logs,
  historyExpanded,
  visibleHistory,
  toolResults,
  callingTools,
  activeTab,
  connectionHistory,
  connectionConfigs,
  selectedConfigId,
  configNameInput,
  editingConfigId,
  showHistoryDropdown,
  summarizeLog,
  addHeaderRow,
  removeHeaderRow,
  clearLogs,
  loadHistory,
  selectHistory,
  selectConfig,
  deleteConfig,
  commitConfigDraft,
  saveConfig,
  deleteHistoryItem,
  formatHistoryTime,
  getTabCount,
  connectToServer,
  switchConfig,
  beginEditConfig,
  moveConfig,
  disconnect,
  restartConnection,
  handleCallTool,
} = createConnectionSession({ runningInTauri });

async function respondToServerRequestById(requestId: number | string, decision: import('@/types').ServerRequestDecision) {
  const request = pendingServerRequests.value.find((candidate) => candidate.requestId === requestId);
  if (request) await respondToServerRequest(request, decision);
}

// A 401 Bearer challenge on the initial Streamable HTTP handshake starts the
// automatic OAuth flow: no parameter input, no manual authorization button.
mcpApi.setAuthorizationRequiredHandler((context) => startAutomaticOAuth(context));

async function restartCurrentConnection() {
  const oauthConfigId = oauthAuthorizedConfigId.value === selectedConfigId.value && oauthAuthorizedResource.value === serverUrl.value.trim()
    ? selectedConfigId.value ?? undefined
    : undefined;
  await restartConnection(oauthConfigId);
}

async function switchConfigWithOAuth(id: string) {
  const config = connectionConfigs.value.find((item) => item.id === id);
  const useOAuth = id === oauthAuthorizedConfigId.value && config?.url === oauthAuthorizedResource.value;
  await switchConfig(id, useOAuth ? id : undefined);
}

/** Starts OAuth with automatic discovery: no resource, issuer, scope, client,
 * or callback parameters are ever taken from user input. The 401 handler
 * fires inside the connect await, so isConnecting is true at this point —
 * the flows guard against re-entry themselves; do not gate on it here.
 * When the user pasted a protected URL without saving a configuration yet,
 * persist one first so the backend authorization flow (and its config-bound
 * credentials) has a stable config id to bind to.
 * The desktop flow is started but not awaited: awaiting it here would run
 * the onAuthorized reconnect while the outer connect still holds
 * isConnecting, silently dropping the reconnect (the user would have to
 * press connect again). The flow itself reconnects after the callback. */
async function startAutomaticOAuth(context: { config_id: string | null; resource: string; challenge?: string | null }) {
  const configId = context.config_id ?? selectedConfigId.value ?? ensureConfigForUrl(context.resource);
  if (!configId || !context.resource) return;
  if (runningInTauri) {
    void oauthFlow.start({
      config_id: configId,
      resource: context.resource,
      client_name: configNameInput.value || 'MCP Inspector',
    });
    return;
  }
  if (hasManualHeaders.value) return;
  const origin = globalThis.location?.origin;
  if (!origin) {
    browserOAuthFlow.cancel();
    return;
  }
  await browserOAuthFlow.start({
    config_id: configId,
    resource: context.resource,
    redirect_uri: `${origin}/oauth/callback`,
    challenge: context.challenge ?? undefined,
  });
}

/** A 401-handled connect can arrive before any configuration was saved (the
 * user just pasted a URL). Creates one named after the URL host so the
 * backend has a stable config id to bind credentials to, then returns it. */
function ensureConfigForUrl(url: string): string | null {
  try {
    const config = saveConfig(configNameInput.value || new URL(url).host, url, headerInputs.value);
    return config.id;
  } catch {
    // saveConfig throws on an invalid URL; the connect already failed on it.
    return null;
  }
}

async function cancelOAuth() {
  await oauthFlow.cancel();
}

function cancelBrowserOAuth() {
  browserOAuthFlow.cancel();
}

async function restoreBrowserOAuthCallback() {
  if (runningInTauri || globalThis.location?.pathname !== '/oauth/callback') return;
  const binding = selectedConfigId.value && serverUrl.value.trim()
    ? { config_id: selectedConfigId.value, resource: serverUrl.value.trim() }
    : null;
  if (!binding) return;
  browserOAuthFlow.resume(binding);
  try {
    await browserOAuthFlow.completeCallback(globalThis.location.href, globalThis.location, globalThis.history, globalThis.sessionStorage);
  } catch {
    // The composable exposes a sanitized error for the OAuth panel.
  }
}

async function connectCurrentTransport() {
  if (oauthState.value === 'authorized' && oauthAuthorizedConfigId.value === selectedConfigId.value && oauthAuthorizedResource.value === serverUrl.value.trim() && connectionStatus.value !== 'connected') {
    oauthFlow.clearError();
    const authorizedConfigId = selectedConfigId.value;
    await connectToServer(authorizedConfigId ?? undefined);
    return;
  }
  await connectToServer(oauthAuthorizedConfigId.value === selectedConfigId.value && oauthAuthorizedResource.value === serverUrl.value.trim() ? selectedConfigId.value ?? undefined : undefined);
}

onMounted(() => {
  loadHistory();
  void restoreBrowserOAuthCallback();
});

onUnmounted(() => {
  mcpApi.setAuthorizationRequiredHandler(undefined);
  dispose();
  void oauthFlow.cancel();
  browserOAuthFlow.cancel();
});
</script>

<style scoped>
.app-layout {
  min-height: 100vh;
  background: 
    radial-gradient(ellipse 80% 50% at 20% -10%, rgba(139, 92, 246, 0.15), transparent),
    radial-gradient(ellipse 60% 40% at 80% 10%, rgba(6, 182, 212, 0.12), transparent),
    var(--bg-primary);
  display: flex;
  flex-direction: column;
}

.main-content {
  flex: 1;
  max-width: 1920px;
  width: 100%;
  margin: 0 auto;
  padding: 24px;
}

.workspace {
  display: grid;
  grid-template-columns: 340px 1fr;
  gap: 24px;
  min-height: calc(100vh - 140px);
}

.sidebar {
  display: flex;
  flex-direction: column;
  gap: 24px;
}

.panel {
  background: var(--bg-card);
  backdrop-filter: blur(20px);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-xl);
  overflow: hidden;
}

.connection-panel {
  /* Remove sticky position to allow sidebar scrolling with logs */
  position: relative;
  top: 0;
}

.panel-header {
  padding: 20px;
  border-bottom: 1px solid var(--border-subtle);
}

.panel-title {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.panel-title.compact {
  align-items: center;
  gap: 8px;
}

.panel-title.compact h3 {
  margin: 0;
  font-size: 0.95rem;
}

.panel-icon {
  width: 42px;
  height: 42px;
  border-radius: var(--radius-md);
  display: flex;
  align-items: center;
  justify-content: center;
  color: white;
  flex-shrink: 0;
}

.connection-icon {
  background: linear-gradient(135deg, #8b5cf6, #6366f1);
}

.inspector-icon {
  background: var(--primary-gradient);
  width: 46px;
  height: 46px;
}

.panel-title h2 {
  margin: 0;
  font-size: 1.1rem;
  font-weight: 600;
  color: var(--text-primary);
}

.panel-subtitle {
  margin: 2px 0 0;
  font-size: 0.82rem;
  color: var(--text-muted);
}

.connection-form {
  padding: 20px;
  display: flex;
  flex-direction: column;
  gap: 18px;
}

.form-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.form-label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 0.82rem;
  font-weight: 500;
  color: var(--text-secondary);
}

.form-input {
  width: 100%;
  padding: 11px 14px;
  background: var(--input-bg);
  border: 1px solid var(--border-light);
  border-radius: var(--radius-md);
  color: var(--text-primary);
  font-size: 0.9rem;
  transition: all var(--transition-fast);
}

.url-input-wrapper {
  position: relative;
  display: flex;
  gap: 8px;
  align-items: center;
}

.history-btn {
  flex-shrink: 0;
  width: 42px;
  height: 42px;
  border-radius: var(--radius-md);
  border-color: var(--border-light);
}

.history-dropdown-container {
  position: relative;
}

.history-dropdown {
  position: absolute;
  top: 100%;
  right: 0;
  margin-top: 8px;
  width: 320px;
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-lg);
  z-index: 100;
  padding: 8px 0;
  backdrop-filter: blur(20px);
}

.history-title {
  padding: 8px 16px;
  font-size: 0.8rem;
  font-weight: 600;
  color: var(--text-muted);
  border-bottom: 1px solid var(--border-subtle);
  margin-bottom: 4px;
}

.history-empty {
  padding: 24px;
  text-align: center;
  color: var(--text-dim);
  font-size: 0.85rem;
}

.history-list {
  max-height: 240px;
  overflow-y: auto;
}

.history-item {
  padding: 10px 16px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  cursor: pointer;
  transition: background var(--transition-fast);
  gap: 12px;
}

.history-item:hover {
  background: var(--bg-tertiary);
}

.history-item-content {
  flex: 1;
  min-width: 0;
}

.history-url {
  font-size: 0.88rem;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  margin-bottom: 4px;
  font-family: var(--font-mono);
}

.history-meta {
  display: flex;
  align-items: center;
  gap: 8px;
}

.history-badge {
  font-size: 0.7rem;
  padding: 1px 6px;
  background: var(--badge-bg);
  border-radius: var(--radius-full);
  color: var(--text-secondary);
}

.history-time {
  font-size: 0.72rem;
  color: var(--text-dim);
}

.delete-history-btn {
  width: 24px;
  height: 24px;
  border: none;
  background: transparent;
  color: var(--text-dim);
  border-radius: var(--radius-full);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  opacity: 0;
  transition: all var(--transition-fast);
}

.history-item:hover .delete-history-btn {
  opacity: 1;
}

.delete-history-btn:hover {
  background: var(--error-bg);
  color: var(--error);
}

.dropdown-overlay {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 90;
  cursor: default;
}

.form-input:focus {
  outline: none;
  border-color: var(--border-focus);
  box-shadow: 0 0 0 3px rgba(139, 92, 246, 0.15);
}

.form-input:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.form-input::placeholder {
  color: var(--text-dim);
}

.headers-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.header-row {
  display: grid;
  grid-template-columns: 1fr 1fr 32px;
  gap: 8px;
  align-items: center;
}

.btn-icon {
  width: 32px;
  height: 32px;
  background: var(--badge-bg);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--transition-fast);
}

.btn-icon:hover:not(:disabled) {
  background: var(--error-bg);
  border-color: rgba(239, 68, 68, 0.3);
  color: var(--error);
}

.btn-icon:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.btn-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 0;
  background: none;
  border: none;
  color: var(--primary-color);
  font-size: 0.82rem;
  font-weight: 500;
  cursor: pointer;
  transition: color var(--transition-fast);
}

.btn-text:hover {
  color: var(--primary-hover);
}

.btn-text.small {
  font-size: 0.8rem;
}

.action-buttons {
  display: flex;
  gap: 10px;
  margin-top: 4px;
}

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 12px 18px;
  border: none;
  border-radius: var(--radius-md);
  font-size: 0.9rem;
  font-weight: 600;
  cursor: pointer;
  transition: all var(--transition-fast);
}

.btn-primary {
  flex: 1;
  background: var(--primary-gradient);
  color: white;
  box-shadow: 0 4px 12px rgba(139, 92, 246, 0.25);
}

.btn-primary:hover:not(:disabled) {
  transform: translateY(-1px);
  box-shadow: 0 6px 16px rgba(139, 92, 246, 0.35);
}

.btn-primary:disabled {
  opacity: 0.7;
  cursor: not-allowed;
  transform: none;
}

.btn-danger {
  flex: 1;
  background: var(--error-bg);
  color: var(--error);
  border: 1px solid rgba(239, 68, 68, 0.3);
}

.btn-danger:hover {
  background: rgba(239, 68, 68, 0.25);
}

.btn-secondary {
  background: var(--badge-bg);
  color: var(--text-secondary);
  border: 1px solid var(--border-subtle);
  padding: 12px;
}

.btn-secondary:hover {
  background: rgba(255, 255, 255, 0.1);
  border-color: var(--border-light);
}

.loading-spinner {
  width: 16px;
  height: 16px;
  border: 2px solid rgba(255, 255, 255, 0.3);
  border-top-color: white;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.oauth-panel {
  margin-top: 18px;
  padding: 16px;
  border: 1px solid var(--border-color, rgba(148, 163, 184, 0.28));
  border-radius: 12px;
  background: var(--bg-secondary, rgba(15, 23, 42, 0.24));
}

.oauth-panel h3 {
  margin: 0 0 8px;
  font-size: 15px;
}

.oauth-stages {
  display: grid;
  gap: 6px;
  margin: 12px 0 16px;
  padding: 0;
  list-style: none;
}

.oauth-stages li {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--text-dim);
  font-size: 0.78rem;
}

.oauth-stage-marker {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--border-subtle);
  border-radius: 50%;
  font-size: 0.7rem;
  font-weight: 600;
}

.oauth-stages li.active {
  color: var(--primary-color);
}

.oauth-stages li.active .oauth-stage-marker {
  border-color: var(--primary-color);
  background: rgba(139, 92, 246, 0.15);
}

.oauth-stages li.complete {
  color: var(--success);
}

.oauth-stages li.complete .oauth-stage-marker {
  border-color: rgba(16, 185, 129, 0.4);
  background: var(--success-bg);
}

.oauth-stages li.failed {
  color: var(--error);
}

.oauth-stages li.failed .oauth-stage-marker {
  border-color: rgba(239, 68, 68, 0.4);
  background: var(--error-bg);
}

.oauth-error {
  color: var(--color-danger, #ef4444);
}

.connection-info {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  background: var(--info-bg);
  border: 1px solid rgba(59, 130, 246, 0.2);
  border-radius: var(--radius-md);
  font-size: 0.82rem;
  color: var(--info);
}

.connection-info svg {
  flex-shrink: 0;
}

.main-area {
  display: flex;
  flex-direction: column;
  gap: 24px;
  min-width: 0;
}

.inspector-panel {
  flex: 1;
  display: flex;
  flex-direction: column;
}

.inspector-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 16px;
}

.tab-switcher {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
}

.tab-button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 8px 14px;
  background: transparent;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-full);
  color: var(--text-muted);
  font-size: 0.85rem;
  font-weight: 500;
  cursor: pointer;
  transition: all var(--transition-fast);
}

.tab-button:hover {
  border-color: var(--border-light);
  color: var(--text-secondary);
}

.tab-button.active {
  background: rgba(139, 92, 246, 0.15);
  border-color: rgba(139, 92, 246, 0.4);
  color: var(--primary-color);
}

.tab-badge {
  padding: 2px 7px;
  background: var(--badge-bg);
  border-radius: var(--radius-full);
  font-size: 0.72rem;
  font-weight: 600;
}

.tab-button.active .tab-badge {
  background: rgba(139, 92, 246, 0.3);
}

.tab-content {
  flex: 1;
  padding: 20px;
}

.tab-panel {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.results-section {
  background: rgba(0, 0, 0, 0.2);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  padding: 16px;
}

.section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.section-header h3 {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  font-size: 0.9rem;
  font-weight: 600;
  color: var(--text-secondary);
}

.count-badge {
  padding: 3px 10px;
  background: rgba(139, 92, 246, 0.15);
  color: var(--primary-color);
  border-radius: var(--radius-full);
  font-size: 0.75rem;
  font-weight: 600;
}

.count-badge.small {
  padding: 2px 8px;
  font-size: 0.7rem;
}

.results-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}

.result-card {
  background: var(--bg-card);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  padding: 14px;
  transition: all var(--transition-fast);
}

.result-card.success {
  border-left: 3px solid var(--success);
}

.result-card.error {
  border-left: 3px solid var(--error);
}

.result-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 8px;
}

.result-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.result-status-icon {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
}

.result-status-icon.success {
  background: var(--success-bg);
  color: var(--success);
}

.result-status-icon.error {
  background: var(--error-bg);
  color: var(--error);
}

.result-title strong {
  font-size: 0.9rem;
  color: var(--text-primary);
}

.result-header time {
  font-size: 0.75rem;
  color: var(--text-dim);
  font-family: 'JetBrains Mono', monospace;
}

.result-message {
  margin: 0 0 8px;
  font-size: 0.85rem;
}

.result-message.success {
  color: var(--success);
}

.result-message.error {
  color: var(--error);
}

.result-payload {
  margin: 0;
  padding: 10px;
  background: var(--input-bg);
  border-radius: var(--radius-sm);
  font-size: 0.78rem;
  color: var(--text-secondary);
  overflow: auto;
  max-height: 150px;
  font-family: 'JetBrains Mono', monospace;
}

.history-panel {
  max-height: 300px;
  display: flex;
  flex-direction: column;
}

.history-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 14px 16px;
}

.history-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.btn-icon-small {
  width: 28px;
  height: 28px;
  background: var(--badge-bg);
  border: none;
  border-radius: var(--radius-sm);
  color: var(--text-muted);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: all var(--transition-fast);
}

.btn-icon-small:hover {
  background: var(--error-bg);
  color: var(--error);
}

.history-content {
  flex: 1;
  overflow-y: auto;
  padding: 0 16px 16px;
}

.empty-logs {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 24px;
  color: var(--text-dim);
  text-align: center;
}

.empty-logs svg {
  margin-bottom: 8px;
  opacity: 0.5;
}

.empty-logs p {
  margin: 0;
  font-size: 0.85rem;
}

.log-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.log-item {
  background: var(--panel-bg-subtle);
  border-radius: var(--radius-sm);
  overflow: hidden;
}

.log-details summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  cursor: pointer;
  transition: background var(--transition-fast);
}

.log-details summary:hover {
  background: var(--badge-bg);
}

.log-index {
  width: 22px;
  height: 22px;
  background: rgba(139, 92, 246, 0.15);
  color: var(--primary-color);
  border-radius: var(--radius-sm);
  font-size: 0.7rem;
  font-weight: 600;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.log-text {
  font-size: 0.82rem;
  color: var(--text-secondary);
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.log-full {
  margin: 0;
  padding: 12px;
  background: var(--input-bg);
  font-size: 0.78rem;
  color: var(--text-muted);
  white-space: pre-wrap;
  word-break: break-all;
  font-family: 'JetBrains Mono', monospace;
}

.history-footer {
  padding-top: 8px;
  text-align: center;
}

.animate-fadeIn {
  animation: fadeIn var(--transition-normal) ease-out;
}

@keyframes fadeIn {
  from { opacity: 0; }
  to { opacity: 1; }
}

@media (max-width: 1024px) {
  .workspace {
    grid-template-columns: 1fr;
  }
  
  .connection-panel {
    position: static;
  }
}

@media (max-width: 640px) {
  .main-content {
    padding: 16px;
  }
  
  .action-buttons {
    flex-direction: column;
  }
  
  .btn-primary,
  .btn-danger {
    flex: auto;
  }
  
  .inspector-header {
    flex-direction: column;
    gap: 12px;
  }
  
  .tab-switcher {
    width: 100%;
  }
  
  .tab-button {
    flex: 1;
    justify-content: center;
  }
}
</style>
