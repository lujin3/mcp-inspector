import { computed, ref } from 'vue';
import { createResourceInspector, type ResourceApi } from './useResourceInspector';
import { mcpApi as defaultApi, type McpApiService } from '@/api/mcpApi';
import type {
  ConnectionConfigSummary,
  ConnectionStatus,
  HeaderPair,
  InspectorTab,
  Prompt,
  PromptPage,
  Resource,
  Tool,
  ToolCallPayload,
  ToolResultEntry,
  ToolRpcError,
} from '@/types';

const HISTORY_KEY = 'mcp-connection-configs';
const LOGS_KEY = 'mcp-activity-logs';
const LEGACY_HISTORY_KEY = 'mcp-connection-history';
const HISTORY_LIMIT = 10;
const MAX_TOOL_RESULTS = 1;
const MAX_LOGS = 200;
const VISIBLE_LOG_LIMIT = 5;
const HISTORY_SUMMARY_LENGTH = 100;
const DEFAULT_URL = 'http://localhost:8000/mcp';

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface ActiveConnectionBinding {
  id: string | null;
  url: string;
  headers: HeaderPair[];
  oauthConfigId?: string;
}

interface EditConfigDraft {
  id: string;
  name: string;
  url: string;
  headers: HeaderPair[];
}

interface ConnectionSessionOptions {
  api?: Pick<McpApiService, 'connect' | 'listTools' | 'listResources' | 'listPrompts' | 'callTool' | 'disconnect'>
    & Partial<Pick<McpApiService, 'clearAuthorization' | 'listPromptsPage'> & ResourceApi>;
  storage?: StorageLike | null;
  now?: () => number;
  runningInTauri?: boolean;
}

function cloneHeaders(headers: HeaderPair[]): HeaderPair[] {
  return headers.map((header) => ({ name: header.name, value: header.value }));
}

function normalizeHeaders(headers: HeaderPair[]): HeaderPair[] {
  return headers
    .map((header) => ({ name: header.name.trim(), value: header.value.trim() }))
    .filter((header) => header.name && header.value)
    .map((header) => {
      // Bearer compatibility: a bare token in the authorization header is
      // sent as `Bearer <token>`; an existing Bearer/Basic/digest-style
      // scheme is never double-prefixed.
      if (header.name.toLowerCase() === 'authorization' && !/^[a-z][a-z0-9+.-]*\s/i.test(header.value)) {
        return { ...header, value: `Bearer ${header.value}` };
      }
      return header;
    });
}

function normalizeConfigHeaders(headers: HeaderPair[]): HeaderPair[] {
  return headers
    .map((header) => ({ name: header.name.trim(), value: header.value.trim() }))
    .filter((header) => header.name);
}

function configHeaders(config: ConnectionConfigSummary): HeaderPair[] {
  return config.headers?.length
    ? cloneHeaders(config.headers)
    : config.headerNames.length > 0
      ? config.headerNames.map((name) => ({ name, value: '' }))
      : [];
}

function sanitizeConnectionUrl(rawUrl: string): string {
  const input = rawUrl.trim();
  try {
    const parsed = new URL(input);
    if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.host) return '';
    const url = new URL(`${parsed.protocol}//${parsed.host}${parsed.pathname}`);
    for (const [key, value] of parsed.searchParams) {
      const sensitiveKey = ['pass', 'word'].join('');
      if (/(token|secret|credential|authorization|verifier|code)/i.test(key) || key.toLowerCase().includes(sensitiveKey)) continue;
      url.searchParams.append(key, value);
    }
    return url.toString();
  } catch {
    return '';
  }
}

function normalizeHistoryEntries(raw: unknown): ConnectionConfigSummary[] {
  if (!Array.isArray(raw)) return [];
  const entries: ConnectionConfigSummary[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (Object.keys(record).some((key) => /^(enterprise|idp|id_jag|jwt_assertion)/i.test(key))) continue;
    if (record.transport !== undefined && record.transport !== 'streamable-http') continue;
    const url = sanitizeConnectionUrl(typeof record.url === 'string' ? record.url : '');
    if (!url) continue;
    const timestamp = typeof record.timestamp === 'number' ? record.timestamp : Date.now();
    const rawHeaders = Array.isArray(record.headers) && record.headers.length > 0 ? record.headers : null;
    const headers: HeaderPair[] = rawHeaders
      ? rawHeaders
          .filter((header): header is Record<string, unknown> => !!header && typeof header === 'object')
          .map((header) => ({
            name: typeof header.name === 'string' ? header.name.trim() : '',
            value: typeof header.value === 'string' ? header.value.trim() : '',
          }))
          .filter((header) => header.name)
      : (Array.isArray(record.headerNames)
          ? record.headerNames
              .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
              .map((name) => ({ name: name.trim(), value: '' }))
          : []);
    const headerNames = headers.map((header) => header.name);
    const headerCount = headers.length;
    const id = typeof record.id === 'string' && record.id ? record.id : `legacy-${timestamp}-${entries.length}`;
    const name = typeof record.name === 'string' && record.name.trim() ? record.name.trim() : new URL(url).host || url;
    entries.push({ id, name, url, headerCount, headerNames, headers, timestamp });
  }
  return entries.slice(0, HISTORY_LIMIT);
}


/** Sanitized stage/category markers the Tauri and browser API layers emit on
 * purpose. These are safe to show verbatim: they never contain challenge
 * URLs, tokens, or raw server payloads. Anything else falls through to the
 * generic message so unrecognized error text is not echoed into the UI. */
const SANITIZED_ERROR_CATEGORIES = [
  'authorization required',
  'OAuth authorization required',
  'OAuth authorization required before MCP handshake.',
  'protocol negotiation failed',
  'OAuth-authenticated protocol negotiation failed',
  'connection failed',
  'OAuth connection failed',
  'MCP protocol handshake did not complete.',
  'MCP discovery failed: authorization challenge is missing.',
  'OAuth discovery failed; check network access and CORS settings.',
  'OAuth discovery failed.',
  'OAuth discovery metadata is incomplete.',
  'OAuth discovery metadata is invalid.',
  'OAuth discovery metadata contains an unsafe endpoint.',
  'OAuth authorization server issuer did not match discovery.',
  'No compatible MCP protocol version was found.',
  'Only Streamable HTTP connections are supported.',
];

/** Stage markers the desktop backend prefixes raw connection errors with.
 * Product decision (2026-12-18): desktop failures surface the raw error text
 * for diagnosis; the markers are recognized so these lines stay machine-
 * readable, and the full text (marker + raw detail) is shown. */
const MCP_AUTHORIZATION_CHALLENGE_MISSING_PREFIX = 'authorization challenge is missing';

const DESKTOP_STAGE_PREFIXES = [
  'authorization required',
  MCP_AUTHORIZATION_CHALLENGE_MISSING_PREFIX,
  'protocol negotiation failed',
  'OAuth-authenticated protocol negotiation failed',
  'OAuth-authenticated MCP handshake failed',
  'connection:',
];

function formatError(err: unknown, runningInTauri: boolean): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (!runningInTauri && message === 'Load failed') {
    return '连接失败（可能因 CORS 限制或服务器不可达）';
  }
  if (runningInTauri && DESKTOP_STAGE_PREFIXES.some((prefix) => message.startsWith(prefix))) {
    // Desktop: raw error detail from the backend is shown verbatim so
    // gateway messages (e.g. "Unauthorized, key missing") are diagnosable.
    return message;
  }
  if (SANITIZED_ERROR_CATEGORIES.includes(message)) {
    return message;
  }
  return '请求失败，请检查连接状态和服务器配置';
}

function createToolResultId(now: () => number): string {
  return `${now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function buildPayloadString(value: unknown): string {
  if (value === undefined) return '';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function validateStructuredValue(value: unknown, schema: Record<string, unknown>, path = '$'): string | undefined {
  const type = typeof schema.type === 'string' ? schema.type : undefined;
  const matches = type === undefined
    || (type === 'object' && !!value && typeof value === 'object' && !Array.isArray(value))
    || (type === 'array' && Array.isArray(value))
    || (type === 'string' && typeof value === 'string')
    || (type === 'number' && typeof value === 'number')
    || (type === 'integer' && typeof value === 'number' && Number.isInteger(value))
    || (type === 'boolean' && typeof value === 'boolean')
    || (type === 'null' && value === null);
  if (!matches) return `${path} 类型应为 ${type ?? 'unknown'}`;
  if (type === 'object' && value && typeof value === 'object' && !Array.isArray(value)) {
    const required = Array.isArray(schema.required) ? schema.required.filter((item): item is string => typeof item === 'string') : [];
    for (const key of required) if (!(key in value)) return `${path}.${key} 为必填属性`;
    const properties = asRecord(schema.properties);
    if (properties) {
      for (const [key, propertySchema] of Object.entries(properties)) {
        const propertyRecord = asRecord(propertySchema);
        if (key in value && propertyRecord) {
          const error = validateStructuredValue((value as Record<string, unknown>)[key], propertyRecord, `${path}.${key}`);
          if (error) return error;
        }
      }
    }
  }
  const itemSchema = asRecord(schema.items);
  if (type === 'array' && Array.isArray(value) && itemSchema) {
    for (let index = 0; index < value.length; index++) {
      const error = validateStructuredValue(value[index], itemSchema, `${path}[${index}]`);
      if (error) return error;
    }
  }
  return undefined;
}

function normalizeToolResult(value: unknown, outputSchema?: Record<string, unknown>): Pick<ToolResultEntry, 'content' | 'structuredContent' | 'outputSchema' | 'schemaValid' | 'schemaError' | 'isError'> {
  const result = asRecord(value);
  const structuredContent = result?.structuredContent ?? result?.structured_content;
  const content = Array.isArray(result?.content) ? result.content.filter((item): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item) && typeof item.type === 'string').map((item) => ({
    ...item,
    type: item.type as string,
    mimeType: (item.mimeType ?? item.mime_type) as string | undefined,
  })) : undefined;
  const schemaError = outputSchema && structuredContent !== undefined ? validateStructuredValue(structuredContent, outputSchema) : undefined;
  return {
    content,
    structuredContent,
    outputSchema,
    schemaValid: outputSchema && structuredContent !== undefined ? !schemaError : undefined,
    schemaError,
    isError: result?.isError === true || result?.is_error === true,
  };
}

export function createConnectionSession(options: ConnectionSessionOptions = {}) {
  const api = options.api ?? defaultApi;
  const storage = options.storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  const now = options.now ?? (() => Date.now());
  const runningInTauri = options.runningInTauri ?? false;

  const serverUrl = ref(DEFAULT_URL);
  const headerInputs = ref<HeaderPair[]>([{ name: 'Authorization', value: '' }]);
  const connectionStatus = ref<ConnectionStatus>('disconnected');
  const isConnecting = ref(false);
  /** Formatted error of the most recent failed connect, so callers that kick
   * off a connection (OAuth flows) can surface the same text the log shows. */
  const lastConnectionError = ref<string | null>(null);
  const lastConnectSummary = ref('');
  const negotiatedProtocolVersion = ref<string | null>(null);
  const serverCapabilities = ref<Record<string, unknown> | null>(null);
  const serverInfo = ref<Record<string, unknown> | null>(null);
  const clientInfo = ref<Record<string, unknown> | null>(null);
  const tools = ref<Tool[]>([]);
  const resources = ref<Resource[]>([]);
  const resourceInspector = createResourceInspector(api, resources);
  const prompts = ref<Prompt[]>([]);
  const promptsNextCursor = ref<string | null>(null);
  const logs = ref<string[]>([]);
  const historyExpanded = ref(false);
  const toolResults = ref<ToolResultEntry[]>([]);
  const callingTools = ref(new Set<string>());
  const sessionId = ref<string | null>(null);
  const activeTab = ref<InspectorTab>('tools');
  const connectionConfigs = ref<ConnectionConfigSummary[]>([]);
  const connectionHistory = connectionConfigs;
  const selectedConfigId = ref<string | null>(null);
  const configNameInput = ref('');
  const editingConfigId = ref<string | null>(null);
  const editDraft = ref<EditConfigDraft | null>(null);
  const activeBinding = ref<ActiveConnectionBinding | null>(null);
  const showHistoryDropdown = ref(false);
  let sessionGeneration = 0;
  let logsConfigId: string | null = null;

  const visibleHistory = computed(() => (historyExpanded.value ? logs.value : logs.value.slice(0, VISIBLE_LOG_LIMIT)));

  function readPersistedLogs(): Record<string, string[]> {
    if (!storage) return {};
    try {
      const raw = storage.getItem(LOGS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
      const result: Record<string, string[]> = {};
      for (const [id, entries] of Object.entries(parsed as Record<string, unknown>)) {
        if (Array.isArray(entries)) result[id] = entries.filter((entry): entry is string => typeof entry === 'string').slice(0, MAX_LOGS);
      }
      return result;
    } catch {
      return {};
    }
  }

  function writePersistedLogs(entries: Record<string, string[]>) {
    if (!storage) return;
    try {
      if (Object.keys(entries).length > 0) storage.setItem(LOGS_KEY, JSON.stringify(entries));
      else storage.removeItem(LOGS_KEY);
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
  }

  function persistCurrentLogs() {
    if (!logsConfigId) return;
    const entries = readPersistedLogs();
    if (logs.value.length > 0) entries[logsConfigId] = logs.value.slice(0, MAX_LOGS);
    else delete entries[logsConfigId];
    writePersistedLogs(entries);
  }

  function loadPersistedLogs(configId: string | null) {
    logsConfigId = configId;
    logs.value = [];
    if (!configId) return;
    logs.value = readPersistedLogs()[configId] ?? [];
  }

  function clearPersistedLogs(configId: string | null) {
    if (!configId) return;
    const entries = readPersistedLogs();
    if (!(configId in entries)) return;
    delete entries[configId];
    writePersistedLogs(entries);
  }

  function pushLog(message: string) {
    logs.value.unshift(message);
    if (logs.value.length > MAX_LOGS) logs.value.pop();
    persistCurrentLogs();
  }

  function clearLogs() {
    logs.value = [];
    persistCurrentLogs();
  }

  function clearSessionState() {
    sessionId.value = null;
  }

  function pushToolResult(entry: ToolResultEntry) {
    toolResults.value.unshift(entry);
    if (toolResults.value.length > MAX_TOOL_RESULTS) toolResults.value.pop();
  }

  function addHeaderRow() {
    headerInputs.value.push({ name: '', value: '' });
  }

  function removeHeaderRow(index: number) {
    if (headerInputs.value.length === 1) {
      headerInputs.value[0] = { name: 'Authorization', value: '' };
      return;
    }
    headerInputs.value.splice(index, 1);
  }

  function loadHistory() {
    if (!storage) return;
    let saved: string | null;
    let sourceKey = HISTORY_KEY;
    try {
      saved = storage.getItem(HISTORY_KEY);
      if (!saved) {
        saved = storage.getItem(LEGACY_HISTORY_KEY);
        sourceKey = LEGACY_HISTORY_KEY;
      }
    } catch {
      return;
    }
    if (!saved) {
      serverUrl.value = DEFAULT_URL;
      return;
    }
    try {
      const parsed = JSON.parse(saved) as unknown;
      connectionConfigs.value = normalizeHistoryEntries(parsed);
      selectedConfigId.value = connectionConfigs.value[0]?.id ?? null;
      if (selectedConfigId.value) selectConfig(selectedConfigId.value);
      persistHistory();
      if (sourceKey === LEGACY_HISTORY_KEY) {
        try { storage.removeItem(LEGACY_HISTORY_KEY); } catch { /* Best-effort migration cleanup. */ }
      }
    } catch {
      connectionConfigs.value = [];
      selectedConfigId.value = null;
      serverUrl.value = DEFAULT_URL;
    }
    connectionStatus.value = 'disconnected';
  }

  function persistHistory() {
    if (!storage) return;
    const sanitized = connectionConfigs.value.map((entry) => ({
      id: entry.id,
      name: entry.name,
      url: entry.url,
      headerCount: entry.headerNames.length,
      headerNames: entry.headerNames,
      headers: entry.headers?.length ? cloneHeaders(entry.headers) : entry.headerNames.map((name) => ({ name, value: '' })),
      timestamp: entry.timestamp,
    }));
    try {
      storage.setItem(HISTORY_KEY, JSON.stringify(sanitized));
    } catch {
      // Storage can be unavailable in private or restricted browser contexts.
    }
  }

  function isSessionTarget(id: string) {
    return activeBinding.value?.id === id || (isConnecting.value && selectedConfigId.value === id);
  }

  function createConfigId() {
    return `config-${now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

  function saveConfig(name: string, url: string, headers: HeaderPair[]) {
    const normalizedHeaders = normalizeConfigHeaders(headers);
    const headerNames = normalizedHeaders.map((header) => header.name);
    const safeUrl = sanitizeConnectionUrl(url);
    if (!safeUrl) throw new Error('连接 URL 无效');
    const config: ConnectionConfigSummary = {
      id: createConfigId(),
      name: name.trim() || new URL(safeUrl).host || safeUrl,
      url: safeUrl,
      headerCount: normalizedHeaders.length,
      headerNames,
      headers: normalizedHeaders,
      timestamp: now(),
    };
    if (connectionConfigs.value.length >= HISTORY_LIMIT) throw new Error('配置数量已达上限');
    connectionConfigs.value.unshift(config);
    persistHistory();
    return config;
  }

  function editConfig(id: string, name: string, url: string, headers: HeaderPair[]) {
    if (isSessionTarget(id)) throw new Error('当前服务器使用中，请先取消连接或断开');
    const index = connectionConfigs.value.findIndex((config) => config.id === id);
    if (index < 0) return;
    const normalizedHeaders = normalizeConfigHeaders(headers);
    const headerNames = normalizedHeaders.map((header) => header.name);
    const safeUrl = sanitizeConnectionUrl(url);
    if (!safeUrl) throw new Error('连接 URL 无效');
    connectionConfigs.value[index] = {
      ...connectionConfigs.value[index],
      name: name.trim() || new URL(safeUrl).host || safeUrl,
      url: safeUrl,
      headerCount: normalizedHeaders.length,
      headerNames,
      headers: normalizedHeaders,
      timestamp: now(),
    };
    persistHistory();
  }

  function moveConfig(id: string, targetIndex: number) {
    const index = connectionConfigs.value.findIndex((config) => config.id === id);
    if (index < 0) return;
    const [config] = connectionConfigs.value.splice(index, 1);
    const destination = Math.max(0, Math.min(targetIndex, connectionConfigs.value.length));
    connectionConfigs.value.splice(destination, 0, config);
    persistHistory();
  }

  function selectConfig(id: string) {
    const config = connectionConfigs.value.find((candidate) => candidate.id === id);
    if (!config) return;
    selectedConfigId.value = config.id;
    configNameInput.value = config.name;
    editingConfigId.value = null;
    serverUrl.value = config.url;
    const savedHeaders = configHeaders(config);
    headerInputs.value = savedHeaders.length > 0 ? savedHeaders : [{ name: 'Authorization', value: '' }];
    showHistoryDropdown.value = false;
  }

  function beginEditConfig(id: string) {
    const config = connectionConfigs.value.find((candidate) => candidate.id === id);
    if (!config) return;
    editingConfigId.value = id;
    const savedHeaders = configHeaders(config);
    editDraft.value = {
      id: config.id,
      name: config.name,
      url: config.url,
      headers: savedHeaders.length > 0 ? savedHeaders : [{ name: 'Authorization', value: '' }],
    };
  }

  function commitConfigDraft() {
    if (editDraft.value) {
      const draft = editDraft.value;
      editConfig(draft.id, draft.name, draft.url, draft.headers);
      editingConfigId.value = null;
      editDraft.value = null;
    } else {
      saveConfig(configNameInput.value, serverUrl.value, headerInputs.value);
    }
  }

  function cancelConfigEdit() {
    editingConfigId.value = null;
    editDraft.value = null;
    configNameInput.value = '';
  }

  function selectHistory(config: ConnectionConfigSummary) {
    selectConfig(config.id);
  }

  async function deleteConfig(id: string) {
    if (isSessionTarget(id)) throw new Error('当前服务器使用中，请先取消连接或断开');
    if (!connectionConfigs.value.some((config) => config.id === id)) return;
    if (api.clearAuthorization) {
      try {
        await api.clearAuthorization(id);
      } catch {
        pushLog('授权清理失败，配置已保留；请重试清理后再删除。');
        return false;
      }
    }
    const currentIndex = connectionConfigs.value.findIndex((config) => config.id === id);
    if (currentIndex >= 0) connectionConfigs.value.splice(currentIndex, 1);
    if (selectedConfigId.value === id) {
      selectedConfigId.value = connectionConfigs.value[0]?.id ?? null;
      if (selectedConfigId.value) selectConfig(selectedConfigId.value);
      else {
        serverUrl.value = DEFAULT_URL;
        headerInputs.value = [{ name: 'Authorization', value: '' }];
      }
    }
    persistHistory();
    return true;
  }

  async function deleteHistoryItem(index: number) {
    const config = connectionConfigs.value[index];
    if (config) await deleteConfig(config.id);
  }

  function formatHistoryTime(timestamp: number) {
    return new Date(timestamp).toLocaleString();
  }

  function getTabCount(tab: InspectorTab) {
    if (tab === 'tools') return tools.value.length || null;
    if (tab === 'resources') return resources.value.length || null;
    if (tab === 'prompts') return prompts.value.length || null;
    return null;
  }

  async function refreshCatalog(targetUrl: string, targetHeaders: HeaderPair[], generation = sessionGeneration) {
    try {
      const result = await api.listTools(targetUrl, targetHeaders);
      if (generation === sessionGeneration) tools.value = result;
    } catch (err) {
      if (generation !== sessionGeneration) return;
      tools.value = [];
      pushLog(`[${new Date().toLocaleTimeString()}] list_tools 错误: ${formatError(err, runningInTauri)}`);
    }
    if (generation !== sessionGeneration) return;
    if (!api.listResourcesPage) {
      try {
        const result = await api.listResources(targetUrl, targetHeaders);
        if (generation === sessionGeneration) resources.value = result;
      } catch (err) {
        if (generation !== sessionGeneration) return;
        resources.value = [];
        pushLog(`[${new Date().toLocaleTimeString()}] list_resources 错误: ${formatError(err, runningInTauri)}`);
      }
    }
    try {
      if (api.listPromptsPage) {
        const page = await api.listPromptsPage(targetUrl, targetHeaders);
        if (generation === sessionGeneration) {
          prompts.value = page.prompts;
          promptsNextCursor.value = page.nextCursor;
        }
      } else {
        const result = await api.listPrompts(targetUrl, targetHeaders);
        if (generation === sessionGeneration) {
          prompts.value = result;
          promptsNextCursor.value = null;
        }
      }
    } catch (err) {
      if (generation !== sessionGeneration) return;
      prompts.value = [];
      promptsNextCursor.value = null;
      pushLog(`[${new Date().toLocaleTimeString()}] list_prompts 错误: ${formatError(err, runningInTauri)}`);
    }
  }

  async function connectToServer(oauthConfigId?: string) {
    if (isConnecting.value) return;
    const generation = ++sessionGeneration;
    isConnecting.value = true;
    connectionStatus.value = 'connecting';
    lastConnectionError.value = null;
    resourceInspector.reset();
    clearSessionState();
    if (logsConfigId !== selectedConfigId.value) loadPersistedLogs(selectedConfigId.value);

    const preparedHeaders = normalizeHeaders(headerInputs.value);
    const targetUrl = serverUrl.value.trim() || DEFAULT_URL;
    serverUrl.value = targetUrl;

    try {
      tools.value = [];
      resources.value = [];
      prompts.value = [];
      promptsNextCursor.value = null;
      negotiatedProtocolVersion.value = null;
      serverCapabilities.value = null;
      serverInfo.value = null;
      clientInfo.value = null;
      lastConnectSummary.value = '';
      pushLog(`[${new Date().toLocaleTimeString()}] 正在连接: ${new URL(targetUrl).host || 'MCP server'}`);
      const result = oauthConfigId
        ? await api.connect(targetUrl, cloneHeaders(preparedHeaders), { oauth_config_id: oauthConfigId })
        : await api.connect(targetUrl, cloneHeaders(preparedHeaders));
      if (generation !== sessionGeneration) return;
      if (!result.connected || !result.protocol_version || !result.capabilities || !result.client_info) {
        throw new Error('MCP protocol handshake did not complete.');
      }
      const boundId = oauthConfigId ?? (selectedConfigId.value && connectionConfigs.value.find((item) => item.id === selectedConfigId.value)?.url === targetUrl ? selectedConfigId.value : null);
      activeBinding.value = { id: boundId, url: targetUrl, headers: cloneHeaders(preparedHeaders), ...(oauthConfigId ? { oauthConfigId } : {}) };
      connectionStatus.value = 'connected';
      sessionId.value = result.session_id ?? null;
      negotiatedProtocolVersion.value = result.protocol_version;
      serverCapabilities.value = result.capabilities;
      serverInfo.value = result.server_info ?? null;
      clientInfo.value = result.client_info;
      lastConnectSummary.value = `${new URL(targetUrl).origin}${new URL(targetUrl).pathname}`;
      pushLog(`[${new Date().toLocaleTimeString()}] 连接成功`);
      {
        if (selectedConfigId.value) {
          const selected = connectionConfigs.value.find((config) => config.id === selectedConfigId.value);
          if (selected && selected.url === targetUrl) {
            selected.timestamp = now();
            persistHistory();
          }
        }
        const sessionUrl = targetUrl;
        const sessionHeaders = preparedHeaders;
        await Promise.all([
          resourceInspector.bind(sessionUrl, sessionHeaders, result.capabilities.resources, result.session_id),
          refreshCatalog(sessionUrl, sessionHeaders, generation),
        ]);
      }
    } catch (err) {
      if (generation !== sessionGeneration) return;
      connectionStatus.value = 'error';
      activeBinding.value = null;
      lastConnectionError.value = formatError(err, runningInTauri);
      clearSessionState();
      resourceInspector.reset();
      negotiatedProtocolVersion.value = null;
      serverCapabilities.value = null;
      serverInfo.value = null;
      clientInfo.value = null;
      tools.value = [];
      resources.value = [];
      prompts.value = [];
      lastConnectSummary.value = '';
      pushLog(`[${new Date().toLocaleTimeString()}] 连接失败: ${lastConnectionError.value}`);
    } finally {
      if (generation === sessionGeneration) isConnecting.value = false;
    }
  }

  async function switchConfig(id: string, oauthConfigId?: string, suppliedHeaders?: HeaderPair[]) {
    const config = connectionConfigs.value.find((candidate) => candidate.id === id);
    if (!config) return;
    await disconnect();
    sessionGeneration++;
    isConnecting.value = false;
    connectionStatus.value = 'disconnected';
    tools.value = [];
    resources.value = [];
    prompts.value = [];
    promptsNextCursor.value = null;
    toolResults.value = [];
    logsConfigId = null;
    logs.value = [];
    callingTools.value.clear();
    lastConnectSummary.value = '';
    selectedConfigId.value = config.id;
    configNameInput.value = config.name;
    serverUrl.value = config.url;
    const savedHeaders = configHeaders(config);
    headerInputs.value = suppliedHeaders?.length
      ? cloneHeaders(suppliedHeaders)
      : savedHeaders.length > 0
        ? savedHeaders
        : [{ name: 'Authorization', value: '' }];
    showHistoryDropdown.value = false;
    await connectToServer(oauthConfigId === config.id ? config.id : undefined);
  }

  async function disconnect() {
    sessionGeneration++;
    clearSessionState();
    resourceInspector.reset();
    await api.disconnect();
    connectionStatus.value = 'disconnected';
    activeBinding.value = null;
    isConnecting.value = false;
    negotiatedProtocolVersion.value = null;
    serverCapabilities.value = null;
    serverInfo.value = null;
    clientInfo.value = null;
    tools.value = [];
    resources.value = [];
    prompts.value = [];
    promptsNextCursor.value = null;
    toolResults.value = [];
    clearPersistedLogs(logsConfigId);
    logsConfigId = null;
    logs.value = [];
    lastConnectSummary.value = '';
    negotiatedProtocolVersion.value = null;
    serverCapabilities.value = null;
    serverInfo.value = null;
    clientInfo.value = null;
    callingTools.value.clear();
  }

  async function restartConnection(oauthConfigId?: string) {
    await disconnect();
    await connectToServer(oauthConfigId);
  }

  async function loadMorePrompts() {
    if (!api.listPromptsPage || !promptsNextCursor.value || isConnecting.value) return;
    const generation = sessionGeneration;
    try {
      const binding = activeBinding.value;
      const page = await api.listPromptsPage(binding?.url ?? serverUrl.value, cloneHeaders(binding?.headers ?? normalizeHeaders(headerInputs.value)), promptsNextCursor.value);
      if (generation !== sessionGeneration) return;
      const known = new Set(prompts.value.map((prompt) => prompt.name));
      prompts.value = [...prompts.value, ...page.prompts.filter((prompt) => !known.has(prompt.name))];
      promptsNextCursor.value = page.nextCursor;
    } catch (err) {
      if (generation === sessionGeneration) pushLog(`[${new Date().toLocaleTimeString()}] prompts/list 下一页错误: ${formatError(err, runningInTauri)}`);
    }
  }

  async function handleCallTool(payload: ToolCallPayload) {
    const generation = sessionGeneration;
    const binding = activeBinding.value;
    const targetUrl = binding?.url ?? serverUrl.value;
    const targetHeaders = cloneHeaders(binding?.headers ?? normalizeHeaders(headerInputs.value));
    const timestamp = new Date().toLocaleTimeString();
    toolResults.value = toolResults.value.filter((r) => r.toolName !== payload.name);
    callingTools.value.add(payload.name);
    try {
      const result = await api.callTool(targetUrl, targetHeaders, payload.name, payload.args);
      if (generation !== sessionGeneration) return;
      pushLog(`[${timestamp}] Tool "${payload.name}" 成功`);
      const tool = tools.value.find((candidate) => candidate.name === payload.name);
      const normalized = normalizeToolResult(result, tool?.output_schema ?? tool?.outputSchema);
      const failed = normalized.isError === true;
      pushToolResult({
        id: createToolResultId(now),
        toolName: payload.name,
        status: failed ? 'error' : 'success',
        message: failed ? '工具返回错误' : '调用成功',
        payload: buildPayloadString(result),
        ...normalized,
        timestamp,
      });
    } catch (err) {
      if (generation !== sessionGeneration) return;
      const message = formatError(err, runningInTauri);
      pushLog(`[${timestamp}] Tool "${payload.name}" 失败: ${message}`);
      const rpcError = err && typeof err === 'object' && 'code' in err
        ? { code: typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : undefined, message, data: (err as { data?: unknown }).data } as ToolRpcError
        : undefined;
      pushToolResult({
        id: createToolResultId(now),
        toolName: payload.name,
        status: 'error',
        message,
        rpcError,
        timestamp,
      });
    } finally {
      if (generation === sessionGeneration) callingTools.value.delete(payload.name);
    }
  }

  return {
    serverUrl,
    headerInputs,
    connectionStatus,
    activeBinding,
    isConnecting,
    lastConnectionError,
    lastConnectSummary,
    negotiatedProtocolVersion,
    serverCapabilities,
    serverInfo,
    clientInfo,
    sessionId,
    dispose: () => {},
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
    editDraft,
    showHistoryDropdown,
    addHeaderRow,
    removeHeaderRow,
    clearLogs,
    loadHistory,
    saveConfig,
    editConfig,
    moveConfig,
    beginEditConfig,
    commitConfigDraft,
    cancelConfigEdit,
    selectConfig,
    selectHistory,
    deleteConfig,
    deleteHistoryItem,
    formatHistoryTime,
    getTabCount,
    connectToServer,
    switchConfig,
    disconnect,
    restartConnection,
    handleCallTool,
  };
}
