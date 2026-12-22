import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  ConnectResult,
  HeaderPair,
  Prompt,
  PromptCompletion,
  PromptPage,
  PromptResult,
  Resource,
  ResourceContent,
  ResourceEvent,
  ResourcePage,
  ResourceReadResult,
  ResourceTemplatePage,
  ServerRequestDecision,
  ServerRequestEnvelope,
  Tool,
} from '@/types';
import { createSseParser, parseSseEvents, runEventListener } from './streamableHttp';

export interface RpcRequest {
  jsonrpc: '2.0';
  id: number;
  method: string;
  params?: unknown;
}

interface NegotiatedBrowserSession {
  session_id: string | null;
  /** Value of the Mcp-Session-Id response header, sent back on later requests when present. */
  transport_session_id: string | null;
  protocol_version: string;
  capabilities: Record<string, unknown>;
  server_info: Record<string, unknown> | null;
  client_info: Record<string, unknown>;
  config_id: string | null;
  resourceSubscriptions?: Map<string | null, BrowserResourceSubscription>;
}

interface BrowserResourceSubscription {
  id: number;
  controller: AbortController;
}

const MCP_LATEST_VERSION = '2026-07-28';
const MCP_LATEST_INITIALIZE_VERSION = '2025-11-25';
const CLIENT_INFO = { name: 'mcp-inspector', version: '0.0.9' };
const CLIENT_CAPABILITIES: Record<string, unknown> = {};

export interface TauriInvoker {
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

export interface FetchLike {
  (input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface AuthorizationRequiredContext {
  config_id: string | null;
  resource: string;
  /** The raw WWW-Authenticate challenge, when the browser transport could read it. */
  challenge: string | null;
}

export interface McpApiOptions {
  isTauri: () => boolean;
  tokenStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  invoke?: TauriInvoker['invoke'];
  listen?: typeof listen;
  fetch?: FetchLike;
  onServerMessage?: (message: unknown) => void;
  onServerRequest?: (request: ServerRequestEnvelope) => void;
  onServerRequestCancelled?: (request: { sessionId: string; requestId: number | string }) => void;
  onSessionExpired?: () => void;
  onAuthorizationRequired?: (context: AuthorizationRequiredContext) => Promise<void> | void;
}

const STREAMABLE_ACCEPT = 'application/json, text/event-stream';

/** Matches `mcp_core::AUTHORIZATION_REQUIRED_ERROR`: the desktop handshake hit
 * a 401 Bearer challenge and automatic OAuth should start. */
const DESKTOP_AUTHORIZATION_REQUIRED_ERROR = 'authorization required';
const DESKTOP_AUTHORIZATION_CHALLENGE_MISSING_ERROR = 'authorization challenge is missing';

/** True when a desktop connect error is one of the authorization signals the
 * Rust backend emits — a Bearer challenge ("authorization required") or a
 * bare 401 without any challenge ("authorization challenge is missing").
 * Both markers may carry the raw error detail appended after a colon since
 * the raw-detail product decision, hence prefix matching. */
function isDesktopAuthorizationSignal(message: string): boolean {
  return message === DESKTOP_AUTHORIZATION_REQUIRED_ERROR
    || message.startsWith(`${DESKTOP_AUTHORIZATION_REQUIRED_ERROR}:`)
    || message === DESKTOP_AUTHORIZATION_CHALLENGE_MISSING_ERROR
    || message.startsWith(`${DESKTOP_AUTHORIZATION_CHALLENGE_MISSING_ERROR}:`)
    || message === 'OAuth authorization is required for this configuration';
}

// A restored grant uses a different Rust transport and error envelope than
// the initial unauthenticated probe. Do not classify every handshake failure
// as an expired token (e.g. timeouts, 403, or version negotiation).
function isRejectedDesktopGrant(message: string): boolean {
  if (message === 'OAuth authorization is no longer valid') return true;
  if (!message.startsWith('OAuth-authenticated MCP handshake failed:')) return false;
  return /\b(?:HTTP(?:\/\d(?:\.\d)?)?\s+401|401\s+Unauthorized|status(?: code)?[ :=]+401|invalid_token|invalid_grant|authorization required)\b/i.test(message);
}

export interface RemoteConnectOptions {
  oauth_config_id?: string;
}

export interface DesktopOAuthStartOptions {
  config_id: string;
  resource: string;
  client_name?: string;
  preregistered_client_id?: string;
  client_secret_ref?: string;
  cimd_metadata_url?: string;
  scopes?: string[];
}

export interface DesktopOAuthStartResult {
  authorization_url?: string;
  transaction_id: string;
  redirect_uri: string;
  authorization_started: boolean;
}

export type DesktopCredentialSlot = 'oauth-client-secret';

export interface DesktopCredentialStoreOptions {
  config_id: string;
  slot: DesktopCredentialSlot;
  value: string;
}

export interface DesktopCredentialStoreResult {
  reference: string;
  persisted: boolean;
  diagnostic: string | null;
}

export interface DesktopOAuthStatus {
  exchanging?: boolean;
  transaction_id: string;
  state: 'waiting-for-callback' | 'authorized' | 'failed' | 'cancelled';
  error: string | null;
}

export interface ClearAuthorizationResult {
  config_id: string;
  local_cleared: boolean;
  remote_revoked: boolean;
  remote_revoke_status: 'revoked' | 'failed' | 'unsupported';
  credential_store_warning?: boolean;
  diagnostic?: string | null;
}

export interface OAuthScopeUpgradeOptions {
  config_id: string;
  resource: string;
  required_scope: string;
}

export interface OAuthScopeUpgradeResult {
  transaction_id: string;
  redirect_uri: string;
  authorization_started: boolean;
  authorization_url: string;
}

function defaultIsTauri(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return !!(win.__TAURI_IPC__ || win.__TAURI_METADATA__ || win.__TAURI_INTERNALS__ || win.__TAURI__);
}

export interface BrowserOAuthOptions {
  config_id: string;
  resource: string;
  redirect_uri?: string;
  challenge?: string;
  preregistered_client_id?: string;
  cimd_metadata_url?: string;
  scopes?: string[];
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  tokenStorage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  now?: () => number;
}

export interface BrowserOAuthStartResult {
  transaction_id: string;
  authorization_url: string;
  redirect_uri: string;
  state: string;
}

export interface BrowserOAuthScopeUpgradeResult extends BrowserOAuthStartResult {}

interface BrowserOAuthTransaction extends Omit<BrowserOAuthOptions, 'redirect_uri'> {
  redirect_uri: string;
  transaction_id: string;
  state: string;
  code_verifier: string;
  issuer: string;
  token_endpoint: string;
  resource_scopes: string[];
  expires_at: number;
}

interface OAuthProtectedResourceMetadata {
  resource?: unknown;
  authorization_servers?: unknown;
  scopes_supported?: unknown;
}

interface OAuthAuthorizationServerMetadata {
  issuer?: unknown;
  authorization_endpoint?: unknown;
  token_endpoint?: unknown;
  registration_endpoint?: unknown;
  client_id_metadata_document_supported?: unknown;
  response_types_supported?: unknown;
  code_challenge_methods_supported?: unknown;
  scopes_supported?: unknown;
}

const BROWSER_OAUTH_TRANSACTION_KEY = 'mcp-browser-oauth-transaction';
const BROWSER_OAUTH_TOKEN_PREFIX = 'mcp-inspector-browser-oauth:';
const BROWSER_OAUTH_TRANSACTION_TTL_MS = 5 * 60 * 1000;

interface BrowserOAuthTokenRecord {
  resource: string;
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
  token_endpoint?: string;
  client_id?: string;
}

function browserOAuthTokenStorage(explicit?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>) {
  if (explicit) return explicit;
  if (typeof localStorage === 'undefined') return null;
  return localStorage;
}

function browserOAuthStorage(explicit?: BrowserOAuthOptions['storage']) {
  if (explicit) return explicit;
  if (typeof sessionStorage === 'undefined') throw new Error('Browser OAuth storage is unavailable.');
  return sessionStorage;
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((byte) => { binary += String.fromCharCode(byte); });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomUrlSafeString(size = 32): string {
  const bytes = new Uint8Array(size);
  crypto.getRandomValues(bytes);
  return base64Url(bytes);
}

export class ToolRpcError extends Error {
  readonly code: number | undefined;
  readonly data: unknown;

  constructor(error: { code?: unknown; message?: unknown; data?: unknown }) {
    const message = typeof error.message === 'string' ? error.message : 'MCP server rejected the request.';
    super(message);
    this.name = 'ToolRpcError';
    this.code = typeof error.code === 'number' ? error.code : undefined;
    this.data = error.data;
  }
}

export class OAuthInsufficientScopeError extends Error {
  readonly requiredScope: string | null;

  constructor(requiredScope: string | null) {
    super(requiredScope ? `MCP operation requires additional authorization scope: ${requiredScope}` : 'MCP operation requires additional authorization.');
    this.name = 'OAuthInsufficientScopeError';
    this.requiredScope = requiredScope;
  }
}

function requiredScopeFromChallenge(challenge: string | null): string | null {
  if (!challenge) return null;
  const [scheme, ...parts] = challenge.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return null;
  const parameters = parts.join(' ');
  const error = parameters.match(/(?:^|,)\s*error="([^"]+)"/i)?.[1];
  if (error !== 'insufficient_scope') return null;
  return parameters.match(/(?:^|,)\s*scope="([^"]*)"/i)?.[1] || null;
}

function bearerChallenge(value: string | null): string | null {
  if (!value) return null;
  const challenge = value.trim();
  if (!/^Bearer(?:\s|$)/i.test(challenge)) return null;
  return challenge;
}

function hasAuthorizationHeader(headers: HeaderPair[]): boolean {
  return headers.some(({ name, value }) => name.trim().toLowerCase() === 'authorization' && value.trim().length > 0);
}

function assertHttpsEndpoint(value: unknown, field: string, issuer: string): string {
  if (typeof value !== 'string') throw new Error('OAuth discovery metadata is incomplete.');
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) {
    throw new Error('OAuth discovery metadata contains an unsafe endpoint.');
  }
  if (field === 'issuer' && parsed.href.replace(/\/$/, '') !== issuer.replace(/\/$/, '')) {
    throw new Error('OAuth authorization server issuer did not match discovery.');
  }
  return parsed.href;
}

async function readOAuthJson(fetcher: FetchLike, url: string): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetcher(url, { headers: { Accept: 'application/json' }, redirect: 'error' });
  } catch {
    throw new Error('OAuth discovery failed; check network access and CORS settings.');
  }
  if (!response.ok) throw new Error('OAuth discovery failed.');
  let value: unknown;
  try { value = await response.json(); } catch { throw new Error('OAuth discovery metadata is invalid.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OAuth discovery metadata is invalid.');
  return value as Record<string, unknown>;
}

function challengeParameter(challenge: string | undefined, name: string): string | null {
  if (!challenge) return null;
  const parameters = challenge.replace(/^Bearer\s+/i, '');
  const match = parameters.match(new RegExp(`(?:^|,)\\s*${name}\\s*=\\s*"([^"]*)"`, 'i'));
  return match?.[1] ?? null;
}

function protectedResourceMetadataUrl(resourceUrl: URL, challenge?: string): string {
  const hinted = challengeParameter(challenge, 'resource_metadata');
  if (hinted) {
    const metadata = new URL(hinted);
    if (metadata.protocol !== 'https:' || metadata.username || metadata.password || metadata.hash) {
      throw new Error('OAuth discovery metadata contains an unsafe endpoint.');
    }
    return metadata.href;
  }
  const resourcePath = resourceUrl.pathname === '/' ? '' : resourceUrl.pathname;
  return `${resourceUrl.origin}/.well-known/oauth-protected-resource${resourcePath}`;
}

/** Root-path protected resource metadata fallback. Gateways that answer the
 * MCP endpoint with a bare 401 often publish their metadata at the origin
 * root; the path-derived variant misses it. */
function rootProtectedResourceMetadataUrl(resourceUrl: URL): string {
  return `${resourceUrl.origin}/.well-known/oauth-protected-resource`;
}

/** True when a metadata document's `resource` covers the requested resource
 * URL: equal, or a same-origin path prefix of it (mirrors the identifier
 * matching of the MCP spec — a gateway may declare its bare origin while
 * serving the MCP endpoint on a nested path). */
function metadataCoversResource(declared: unknown, requested: string): boolean {
  if (typeof declared !== 'string' || !declared) return false;
  let declaredUrl: URL;
  let requestedUrl: URL;
  try {
    declaredUrl = new URL(declared);
    requestedUrl = new URL(requested);
  } catch {
    return false;
  }
  if (declaredUrl.origin !== requestedUrl.origin) return false;
  const declaredPath = declaredUrl.pathname.replace(/\/$/, '') || '/';
  const requestedPath = requestedUrl.pathname;
  if (declaredPath === requestedPath) return true;
  return requestedPath.startsWith(declaredPath.endsWith('/') ? declaredPath : `${declaredPath}/`);
}

/** MCP Authorization well-known location: the tenant path is kept and the
 * well-known segment is appended to it, so issuer paths are not dropped. */
function authorizationServerMetadataUrl(issuerUrl: URL): string {
  const path = issuerUrl.pathname === '/' || issuerUrl.pathname === '' ? '' : issuerUrl.pathname.replace(/\/$/, '');
  return `${issuerUrl.origin}${path}/.well-known/oauth-authorization-server`;
}

export interface LogCursor { day:number; offset:number }
export interface LogRow { offset:number; time:string; level:string; message:string }
export interface LogPage { path:string; day:number; rows:LogRow[]; newer:LogCursor; older:LogCursor|null; reset:boolean; missing:boolean }

export class McpApiService {
  private nextMessageId = 0;
  private readonly isTauri: () => boolean;
  private readonly invokeFn: TauriInvoker['invoke'];
  private readonly listenFn: typeof listen;
  private readonly fetchFn: FetchLike;
  private readonly negotiatedSessions = new Map<string, NegotiatedBrowserSession>();
  private readonly listeners = new Map<string, AbortController>();
  private readonly resourceObservers = new Map<string, (event: ResourceEvent) => void>();
  private readonly serverRequestObservers = new Map<string, (request: ServerRequestEnvelope) => void>();
  private readonly browserPendingServerRequests = new Map<string, { sessionKey: string; url: string; headers: HeaderPair[]; session: NegotiatedBrowserSession; request: ServerRequestEnvelope }>();
  private readonly tauriServerRequestListeners = new Map<string, Promise<() => void>>();
  private readonly tauriServerRequestCancellationListeners = new Map<string, Promise<() => void>>();
  private browserConnectionGeneration = 0;
  private readonly onServerMessage?: (message: unknown) => void;
  private readonly initialServerRequestObserver?: (request: ServerRequestEnvelope) => void;
  private readonly serverRequestCancelledObservers = new Map<string, (request: { sessionId: string; requestId: number | string }) => void>();
  private readonly onSessionExpired?: () => void;
  private sessionExpiredHandler?: () => void;
  private authorizationRequiredHandler?: (context: AuthorizationRequiredContext) => Promise<void> | void;
  private browserOAuthTransactionId: string | null = null;
  private browserOAuthStorage: BrowserOAuthOptions['storage'] | null = null;
  private browserOAuthGeneration = 0;
  private readonly browserOAuthTokens = new Map<string, BrowserOAuthTokenRecord>();
  private browserOAuthTokenStorage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = null;
  private readonly browserActiveConfigByResource = new Map<string, string | null>();
  private readonly browserSessionBindings = new Map<string, { configId: string | null; resource: string }>();

  constructor(options?: Partial<McpApiOptions>) {
    this.isTauri = options?.isTauri ?? defaultIsTauri;
    this.invokeFn = options?.invoke ?? invoke;
    this.listenFn = options?.listen ?? listen;
    this.fetchFn = options?.fetch ?? ((input, init) => fetch(input, init));
    this.onServerMessage = options?.onServerMessage;
    this.initialServerRequestObserver = options?.onServerRequest;
    this.onSessionExpired = options?.onSessionExpired;
    this.authorizationRequiredHandler = options?.onAuthorizationRequired;
    this.browserOAuthTokenStorage = options?.tokenStorage ?? null;
  }

  setAuthorizationRequiredHandler(handler?: (context: AuthorizationRequiredContext) => Promise<void> | void): void {
    this.authorizationRequiredHandler = handler;
  }

  setSessionExpiredHandler(handler?: () => void): void {
    this.sessionExpiredHandler = handler;
  }

  private nextId(): number {
    this.nextMessageId += 1;
    return this.nextMessageId;
  }

  private browserSessionKey(url: string, headers: HeaderPair[], configId: string | null = null): string {
    return JSON.stringify([configId, url, headers.map(({ name, value }) => [name.toLowerCase(), value]).sort(([a], [b]) => a.localeCompare(b))]);
  }

  private browserOAuthTokenKey(configId: string, url: string): string {
    return `${configId}\u0000${url}`;
  }

  private browserOAuthTokenStorageKey(configId: string): string {
    return `${BROWSER_OAUTH_TOKEN_PREFIX}${encodeURIComponent(configId)}`;
  }

  private readBrowserToken(configId: string, url: string): BrowserOAuthTokenRecord | undefined {
    const key = this.browserOAuthTokenKey(configId, url);
    const cached = this.browserOAuthTokens.get(key);
    if (cached) return cached;
    const storage = this.browserOAuthTokenStorage ?? browserOAuthTokenStorage();
    if (!storage) return undefined;
    try {
      const raw = storage.getItem(this.browserOAuthTokenStorageKey(configId));
      if (!raw) return undefined;
      const parsed = JSON.parse(raw) as Partial<BrowserOAuthTokenRecord>;
      if (typeof parsed.access_token !== 'string' || !parsed.access_token || parsed.resource !== url) return undefined;
      const record: BrowserOAuthTokenRecord = {
        resource: url,
        access_token: parsed.access_token,
        ...(typeof parsed.refresh_token === 'string' && parsed.refresh_token ? { refresh_token: parsed.refresh_token } : {}),
        ...(typeof parsed.expires_at === 'number' ? { expires_at: parsed.expires_at } : {}),
        ...(typeof parsed.token_endpoint === 'string' ? { token_endpoint: parsed.token_endpoint } : {}),
        ...(typeof parsed.client_id === 'string' ? { client_id: parsed.client_id } : {}),
      };
      this.browserOAuthTokens.set(key, record);
      return record;
    } catch {
      return undefined;
    }
  }

  private saveBrowserToken(configId: string, url: string, record: BrowserOAuthTokenRecord): void {
    const key = this.browserOAuthTokenKey(configId, url);
    this.browserOAuthTokens.set(key, record);
    const storage = this.browserOAuthTokenStorage ?? browserOAuthTokenStorage();
    if (!storage) return;
    try {
      storage.setItem(this.browserOAuthTokenStorageKey(configId), JSON.stringify(record));
    } catch {
      // Keep the in-memory token when persistent storage is unavailable.
    }
  }

  private deleteBrowserToken(configId: string, url?: string): void {
    if (url) {
      this.browserOAuthTokens.delete(this.browserOAuthTokenKey(configId, url));
      const storage = this.browserOAuthTokenStorage ?? browserOAuthTokenStorage();
      if (storage) {
        try {
          const raw = storage.getItem(this.browserOAuthTokenStorageKey(configId));
          if (raw) {
            const parsed = JSON.parse(raw) as Partial<BrowserOAuthTokenRecord>;
            if (parsed.resource === url) storage.removeItem(this.browserOAuthTokenStorageKey(configId));
          }
        } catch { /* Storage may be unavailable during teardown. */ }
      }
      return;
    }
    for (const key of this.browserOAuthTokens.keys()) {
      if (key.startsWith(`${configId}\u0000`)) this.browserOAuthTokens.delete(key);
    }
    const storage = this.browserOAuthTokenStorage ?? browserOAuthTokenStorage();
    if (storage) {
      try { storage.removeItem(this.browserOAuthTokenStorageKey(configId)); } catch { /* Storage may be unavailable during teardown. */ }
    }
  }

  private async refreshBrowserTokenIfNeeded(url: string, configId?: string): Promise<void> {
    if (!configId) return;
    const record = this.readBrowserToken(configId, url);
    if (!record?.refresh_token || !record.token_endpoint || !record.client_id || !record.expires_at) return;
    if (Date.now() < record.expires_at - 30_000) return;
    try {
      const response = await this.fetchFn(record.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams({
          grant_type: 'refresh_token',
          refresh_token: record.refresh_token,
          client_id: record.client_id,
          resource: url,
        }),
        redirect: 'error',
      });
      if (!response.ok) return;
      const payload = await response.json() as Record<string, unknown>;
      if (typeof payload.access_token !== 'string' || !payload.access_token) return;
      const expiresIn = typeof payload.expires_in === 'number' ? payload.expires_in : undefined;
      this.saveBrowserToken(configId, url, {
        ...record,
        access_token: payload.access_token,
        refresh_token: typeof payload.refresh_token === 'string' && payload.refresh_token ? payload.refresh_token : record.refresh_token,
        expires_at: expiresIn !== undefined ? Date.now() + expiresIn * 1000 : undefined,
      });
    } catch {
      // Let the next request surface an authorization challenge.
    }
  }

  private storeBrowserTokenFromPayload(transaction: BrowserOAuthTransaction, payload: Record<string, unknown>): void {
    if (typeof payload.access_token !== 'string' || !payload.access_token) throw new Error('OAuth token response is invalid.');
    const expiresIn = typeof payload.expires_in === 'number' && Number.isFinite(payload.expires_in) ? payload.expires_in : undefined;
    const now = transaction.now?.() ?? Date.now();
    const clientId = transaction.preregistered_client_id ?? transaction.cimd_metadata_url;
    this.saveBrowserToken(transaction.config_id, transaction.resource, {
      resource: transaction.resource,
      access_token: payload.access_token,
      ...(typeof payload.refresh_token === 'string' && payload.refresh_token ? { refresh_token: payload.refresh_token } : {}),
      ...(expiresIn !== undefined ? { expires_at: now + expiresIn * 1000 } : {}),
      token_endpoint: transaction.token_endpoint,
      ...(clientId ? { client_id: clientId } : {}),
    });
  }

  private tokenHeaders(url: string, headers: HeaderPair[], configId?: string): HeaderPair[] {
    if (!configId) return headers;
    const activeConfig = this.browserActiveConfigByResource.get(url);
    if (activeConfig !== undefined && activeConfig !== configId) return headers;
    const token = this.readBrowserToken(configId, url)?.access_token;
    if (!token) return headers;
    return [...headers.filter(({ name }) => name.toLowerCase() !== 'authorization'), { name: 'Authorization', value: `Bearer ${token}` }];
  }

  private async sendRpc(url: string, headers: HeaderPair[], payload: RpcRequest, transportSessionId?: string | null, configId?: string, signal?: AbortSignal): Promise<Response> {
    await this.refreshBrowserTokenIfNeeded(url, configId);
    const headerMap: Record<string, string> = { 'Content-Type': 'application/json' };
    this.tokenHeaders(url, headers, configId).forEach(({ name, value }) => {
      if (name && value) headerMap[name] = value;
    });
    headerMap.Accept = STREAMABLE_ACCEPT;
    if (transportSessionId) headerMap['Mcp-Session-Id'] = transportSessionId;
    try {
      return await this.fetchFn(url, { method: 'POST', headers: headerMap, body: JSON.stringify(payload), signal, redirect: 'error' });
    } catch (error) {
      if (error instanceof TypeError) {
        throw new Error('Connection failed. Possible CORS issue or server unreachable.');
      }
      throw new Error('Connection failed while contacting the MCP server.');
    }
  }

  private async rpcRequest(
    url: string,
    headers: HeaderPair[],
    method: string,
    params?: unknown,
    meta?: Record<string, unknown>,
    configId?: string | null,
  ): Promise<unknown> {
    if (!url) throw new Error('Not connected to any server.');
    return (await this.rpcRequestDetailed(url, headers, method, params, meta, configId)).result;
  }

  private routeBrowserMessage(
    sessionKey: string,
    url: string,
    headers: HeaderPair[],
    session: NegotiatedBrowserSession,
    message: unknown,
  ): void {
    const envelope = message as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: Record<string, unknown> } | null;
    if (envelope?.jsonrpc !== '2.0') return;
    if (envelope.method === 'elicitation/create') {
      if (typeof envelope.id !== 'number' && typeof envelope.id !== 'string') return;
      const params = envelope.params ?? {};
      const kind = params.mode === 'url' ? 'urlElicitation' : 'formElicitation';
      const request: ServerRequestEnvelope = {
        sessionId: session.session_id ?? sessionKey,
        requestId: envelope.id,
        kind,
        payload: params,
      };
      this.browserPendingServerRequests.set(`${sessionKey}:${String(envelope.id)}`, { sessionKey, url, headers, session, request });
      this.initialServerRequestObserver?.(request);
      this.serverRequestObservers.forEach((observer) => observer(request));
      return;
    }
    if (envelope.method === 'notifications/cancelled' && envelope.params &&
      (typeof envelope.params.requestId === 'number' || typeof envelope.params.requestId === 'string')) {
      const requestId = envelope.params.requestId;
      const pendingKey = `${sessionKey}:${String(requestId)}`;
      const pending = this.browserPendingServerRequests.get(pendingKey);
      if (!pending || pending.session.session_id !== session.session_id) return;
      this.browserPendingServerRequests.delete(pendingKey);
      const cancelled = { sessionId: pending.request.sessionId, requestId };
      this.serverRequestCancelledObservers.forEach((observer) => observer(cancelled));
    }
  }

  /** Sends one request and also returns the transport session id the server assigned, if any. */
  private async rpcRequestDetailed(
    url: string,
    headers: HeaderPair[],
    method: string,
    params?: unknown,
    meta?: Record<string, unknown>,
    configId?: string | null,
  ): Promise<{ result: unknown; transportSessionId: string | null }> {
    if (!url) throw new Error('Not connected to any server.');
    const id = this.nextId();
    const payload: RpcRequest = {
      jsonrpc: '2.0', id, method,
      params: meta ? { ...((params ?? {}) as Record<string, unknown>), _meta: meta } : params,
    };
    const session = this.getBrowserSession(url, headers, configId ?? null);
    const response = await this.sendRpc(url, headers, payload, session?.transport_session_id, configId ?? undefined);
    if (!response.ok) {
      const requiredScope = requiredScopeFromChallenge(response.headers.get('WWW-Authenticate'));
      if (requiredScope !== null) throw new OAuthInsufficientScopeError(requiredScope);
      throw new Error(`MCP request failed (HTTP ${response.status}).`);
    }
    const transportSessionId = response.headers.get('Mcp-Session-Id');
    const data = await this.readJsonRpcResponse(
      response,
      id,
      session ? this.browserSessionKey(url, headers, session.config_id) : undefined,
      session ? url : undefined,
      session ? headers : undefined,
      session,
    );
    if (!data || typeof data !== 'object') throw new Error('MCP server returned an invalid JSON-RPC response.');
    const message = data as { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: unknown };
    if (message.jsonrpc !== '2.0' || message.id !== id || ('result' in message) === ('error' in message)) {
      throw new Error('MCP server returned an invalid JSON-RPC response.');
    }
    if ('error' in message) {
      const error = message.error && typeof message.error === 'object' ? message.error as { code?: unknown; message?: unknown; data?: unknown } : {};
      throw new ToolRpcError(error);
    }
    if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) {
      throw new Error('MCP server returned an invalid result.');
    }
    return { result: message.result, transportSessionId };
  }

  /** Reads a JSON-RPC response and routes any interleaved server requests before returning the matching response. */
  private async readJsonRpcResponse(
    response: Response,
    id: number,
    sessionKey?: string,
    url?: string,
    headers?: HeaderPair[],
    session?: NegotiatedBrowserSession,
  ): Promise<unknown> {
    const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
    let messages: unknown[];
    if (contentType.startsWith('text/event-stream')) {
      let text: string;
      try { text = await response.text(); } catch { throw new Error('MCP server returned an invalid JSON-RPC response.'); }
      messages = parseSseEvents(text).flatMap((event) => {
        if (event.event !== undefined && event.event !== 'message') return [];
        try { return [JSON.parse(event.data)]; } catch { return []; }
      });
    } else {
      let data: unknown;
      try { data = await response.json(); } catch { throw new Error('MCP server returned an invalid JSON response.'); }
      messages = Array.isArray(data) ? data : [data];
    }
    let matching: unknown;
    for (const message of messages) {
      const envelope = message as { id?: unknown; method?: unknown } | null;
      if (envelope && typeof envelope === 'object' && envelope.method !== undefined && sessionKey && url && headers && session) {
        this.routeBrowserMessage(sessionKey, url, headers, session, message);
      }
      if (envelope && typeof envelope === 'object' && envelope.id === id && envelope.method === undefined) matching = message;
    }
    if (!matching) throw new Error('MCP server returned an invalid JSON-RPC response.');
    return matching;
  }

  private async sendServerRequestResponse(
    url: string,
    headers: HeaderPair[],
    session: NegotiatedBrowserSession,
    requestId: number | string,
    kind: ServerRequestEnvelope['kind'],
    decision: ServerRequestDecision,
  ): Promise<void> {
    await this.refreshBrowserTokenIfNeeded(url, session.config_id ?? undefined);
    const headerMap: Record<string, string> = { 'Content-Type': 'application/json', Accept: STREAMABLE_ACCEPT };
    this.tokenHeaders(url, headers, session.config_id ?? undefined).forEach(({ name, value }) => {
      if (name && value) headerMap[name] = value;
    });
    if (session.transport_session_id) headerMap['Mcp-Session-Id'] = session.transport_session_id;
    const response = await this.fetchFn(url, {
      method: 'POST',
      headers: headerMap,
      redirect: 'error',
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: requestId,
        result: { action: decision.action, ...(decision.action === 'accept' && decision.content !== undefined ? { content: decision.content } : {}) },
      }),
    });
    if (!response.ok && response.status !== 202) throw new Error(`MCP server request response failed (HTTP ${response.status}).`);
  }

  private async sendNotification(url: string, headers: HeaderPair[], method: string, transportSessionId?: string | null, configId?: string | null, params?: Record<string, unknown>): Promise<void> {
    await this.refreshBrowserTokenIfNeeded(url, configId ?? undefined);
    const headerMap: Record<string, string> = { 'Content-Type': 'application/json' };
    this.tokenHeaders(url, headers, configId ?? undefined).forEach(({ name, value }) => { if (name && value) headerMap[name] = value; });
    headerMap.Accept = STREAMABLE_ACCEPT;
    if (transportSessionId) headerMap['Mcp-Session-Id'] = transportSessionId;
    try {
      const response = await this.fetchFn(url, {
        method: 'POST', headers: headerMap, redirect: 'error',
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
      });
      if (!response.ok) throw new Error(`MCP notification failed (HTTP ${response.status}).`);
    } catch (error) {
      if (error instanceof TypeError) throw new Error('Connection failed. Possible CORS issue or server unreachable.');
      if (error instanceof Error && error.message.startsWith('MCP notification failed')) throw error;
      throw new Error('Connection failed while contacting the MCP server.');
    }
  }

  private async discoverBrowserSession(url: string, headers: HeaderPair[], configId: string | null = null): Promise<NegotiatedBrowserSession> {
    const id = this.nextId();
    const response = await this.sendRpc(url, headers, { jsonrpc: '2.0', id, method: 'server/discover', params: {} }, undefined, configId ?? undefined);
    if (!response.ok) {
      const challenge = bearerChallenge(response.headers.get('WWW-Authenticate'));
      if (response.status === 401 && !hasAuthorizationHeader(headers)) {
        // 401 means authorization is required. A Bearer challenge supplies
        // the metadata hint; without one the flow still runs and falls back
        // to standard well-known discovery (gateways that answer 401 with a
        // bare body rely on this).
        await this.authorizationRequiredHandler?.({ config_id: configId, resource: url, challenge: challenge ?? null });
        throw new Error('OAuth authorization required before MCP handshake.');
      }
      throw new Error(`MCP discovery failed (HTTP ${response.status}).`);
    }
    const transportSessionId = response.headers.get('Mcp-Session-Id');
    const envelope = await this.readJsonRpcResponse(response, id);
    if (!envelope || typeof envelope !== 'object') throw new Error('MCP server returned an invalid discovery response.');
    const message = envelope as { jsonrpc?: unknown; id?: unknown; result?: unknown; error?: { code?: unknown } };
    if (message.jsonrpc !== '2.0' || message.id !== id) throw new Error('MCP server returned an invalid discovery response.');
    if (message.error) {
      if (message.error.code !== -32601) throw new Error('MCP server rejected protocol discovery.');
      return await this.initializeLegacySession(url, headers, configId);
    }
    if (!message.result || typeof message.result !== 'object' || Array.isArray(message.result)) {
      throw new Error('MCP server returned an invalid discovery response.');
    }
    const result = message.result as Record<string, unknown>;
    if (!Array.isArray(result.supportedVersions) || !result.supportedVersions.every((item) => typeof item === 'string') ||
      !result.capabilities || typeof result.capabilities !== 'object' || Array.isArray(result.capabilities)) {
      throw new Error('MCP server returned an invalid discovery response.');
    }
    const serverVersions = result.supportedVersions as string[];
    const supported = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
    const protocolVersion = supported.find((version) => serverVersions.includes(version));
    if (!protocolVersion) throw new Error('No compatible MCP protocol version was found.');
    const meta = result._meta as Record<string, unknown> | undefined;
    const info = meta?.['io.modelcontextprotocol/serverInfo'];
    return {
      session_id: `${Date.now()}-${this.nextId()}`,
      transport_session_id: transportSessionId,
      protocol_version: protocolVersion,
      capabilities: result.capabilities as Record<string, unknown>,
      server_info: info && typeof info === 'object' && !Array.isArray(info) ? info as Record<string, unknown> : null,
      client_info: CLIENT_INFO,
      config_id: configId,
    };
  }

  private async initializeLegacySession(url: string, headers: HeaderPair[], configId: string | null = null): Promise<NegotiatedBrowserSession> {
    const initialization = await this.rpcRequestDetailed(url, headers, 'initialize', {
      protocolVersion: MCP_LATEST_INITIALIZE_VERSION,
      capabilities: CLIENT_CAPABILITIES,
      clientInfo: CLIENT_INFO,
    }, undefined, configId);
    const result = initialization.result as Record<string, unknown>;
    if (typeof result.protocolVersion !== 'string' || !result.capabilities || typeof result.capabilities !== 'object' ||
      Array.isArray(result.capabilities) || !result.serverInfo || typeof result.serverInfo !== 'object' || Array.isArray(result.serverInfo)) {
      throw new Error('MCP server returned an invalid initialization response.');
    }
    const supported = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26'];
    if (!supported.includes(result.protocolVersion)) throw new Error('No compatible MCP protocol version was found.');
    await this.sendNotification(url, headers, 'notifications/initialized', initialization.transportSessionId);
    return {
      session_id: `${Date.now()}-${this.nextId()}`,
      transport_session_id: initialization.transportSessionId,
      protocol_version: result.protocolVersion,
      capabilities: result.capabilities as Record<string, unknown>,
      server_info: result.serverInfo as Record<string, unknown>,
      client_info: CLIENT_INFO,
      config_id: configId,
    };
  }

  private requestMeta(session: NegotiatedBrowserSession): Record<string, unknown> | undefined {
    if (session.protocol_version !== MCP_LATEST_VERSION) return undefined;
    return {
      'io.modelcontextprotocol/protocolVersion': session.protocol_version,
      'io.modelcontextprotocol/clientInfo': CLIENT_INFO,
      'io.modelcontextprotocol/clientCapabilities': CLIENT_CAPABILITIES,
    };
  }

  async connect(
    url: string,
    headers: HeaderPair[] = [],
    options?: RemoteConnectOptions,
  ): Promise<ConnectResult> {
    if (!['http:', 'https:'].includes(new URL(url).protocol)
      || (options && Object.keys(options).some((key) => key !== 'oauth_config_id'))) {
      throw new Error('Only Streamable HTTP connections are supported.');
    }
    const configId = options?.oauth_config_id ?? null;
    if (this.isTauri()) {
      const payload = {
        url,
        headers,
        ...(configId ? { oauth_config_id: configId } : {}),
      };
      try {
        return await this.invokeFn<ConnectResult>('connect_mcp', { payload });
      } catch (error) {
        const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
        if ((isDesktopAuthorizationSignal(message) || (configId && isRejectedDesktopGrant(message))) && !hasAuthorizationHeader(headers)) {
          // A 401 during the desktop handshake — with or without a usable
          // challenge: the caller decides how to start the automatic OAuth
          // flow (well-known discovery may still find the server), then
          // reconnects.
          await this.authorizationRequiredHandler?.({ config_id: configId, resource: url, challenge: null });
          throw new Error('OAuth authorization required');
        }
        throw error;
      }
    }
    const previousConfig = this.browserActiveConfigByResource.get(url) ?? null;
    this.browserConnectionGeneration++;
    this.clearBrowserSessionsForResource(url, previousConfig);
    this.browserActiveConfigByResource.set(url, configId);
    const generation = this.browserConnectionGeneration;
    const sessionKey = this.browserSessionKey(url, headers, configId);
    this.stopResourceStreams(this.negotiatedSessions.get(sessionKey));
    this.clearBrowserSessionState(sessionKey);
    this.negotiatedSessions.delete(sessionKey);
    this.stopListener(sessionKey);
    try {
      const session = await this.discoverBrowserSession(url, headers, configId);
      if (generation !== this.browserConnectionGeneration) throw new Error('MCP connection was closed.');
      this.negotiatedSessions.set(sessionKey, session);
      this.browserSessionBindings.set(sessionKey, { configId, resource: url });
      this.startListener(sessionKey, url, headers, session, configId);
      return {
        connected: true,
        url,
        headers,
        protocol_version: session.protocol_version,
        capabilities: session.capabilities,
        server_info: session.server_info,
        client_info: session.client_info,
        session_id: session.session_id,
      };
    } catch (error) {
      if (generation === this.browserConnectionGeneration) {
        this.negotiatedSessions.delete(sessionKey);
        this.browserSessionBindings.delete(sessionKey);
      }
      throw error;
    }
  }

  private getBrowserSession(url: string, headers: HeaderPair[], configId: string | null = null): NegotiatedBrowserSession | undefined {
    return this.negotiatedSessions.get(this.browserSessionKey(url, headers, configId));
  }

  private clearBrowserSessionState(sessionKey: string): void {
    this.browserPendingServerRequests.forEach((pending, key) => {
      if (pending.sessionKey === sessionKey) this.browserPendingServerRequests.delete(key);
    });
  }

  private clearBrowserSessionsForResource(url: string, configId: string | null): void {
    for (const [sessionKey, binding] of this.browserSessionBindings) {
      if (binding.resource !== url || binding.configId !== configId) continue;
      this.stopResourceStreams(this.negotiatedSessions.get(sessionKey));
      this.clearBrowserSessionState(sessionKey);
      this.stopListener(sessionKey);
      this.negotiatedSessions.delete(sessionKey);
      this.browserSessionBindings.delete(sessionKey);
    }
  }

  /** Keeps one GET event stream per browser session; messages from a replaced or closed session are dropped. */
  private startListener(sessionKey: string, url: string, headers: HeaderPair[], session: NegotiatedBrowserSession, configId: string | null = null): void {
    this.stopListener(sessionKey);
    const controller = new AbortController();
    this.listeners.set(sessionKey, controller);
    const streamHeaders: Record<string, string> = {};
    headers.forEach(({ name, value }) => { if (name && value) streamHeaders[name] = value; });
    const oauthToken = configId ? this.readBrowserToken(configId, url)?.access_token : undefined;
    if (oauthToken) {
      Object.keys(streamHeaders).forEach((name) => { if (name.toLowerCase() === 'authorization') delete streamHeaders[name]; });
      streamHeaders.Authorization = `Bearer ${oauthToken}`;
    }
    if (session.transport_session_id) streamHeaders['Mcp-Session-Id'] = session.transport_session_id;
    const isCurrent = () => this.listeners.get(sessionKey) === controller && !controller.signal.aborted;
    runEventListener({
      url,
      headers: streamHeaders,
      fetch: this.fetchFn,
      signal: controller.signal,
      onMessage: (message) => {
        if (!isCurrent()) return;
        this.onServerMessage?.(message);
        this.routeBrowserMessage(sessionKey, url, headers, session, message);
        const envelope = message as { jsonrpc?: unknown; method?: unknown; params?: Record<string, unknown> } | null;
        if (!envelope || envelope.jsonrpc !== '2.0' || session.protocol_version === MCP_LATEST_VERSION || !session.session_id) return;
        const observer = this.resourceObservers.get(session.session_id);
        if (envelope.method === 'notifications/resources/list_changed') observer?.({ kind: 'listChanged' });
        if (envelope.method === 'notifications/resources/updated' && typeof envelope.params?.uri === 'string') {
          observer?.({ kind: 'updated', uri: envelope.params.uri });
        }
      },
      onSessionExpired: () => {
        if (!isCurrent()) return;
        this.stopResourceStreams(session);
        this.clearBrowserSessionState(sessionKey);
        this.negotiatedSessions.delete(sessionKey);
        this.browserSessionBindings.delete(sessionKey);
        this.listeners.delete(sessionKey);
        this.sessionExpiredHandler?.();
        this.onSessionExpired?.();
      },
    }).catch(() => { /* Listener failures are reported through the session state, not thrown. */ });
  }

  private stopListener(sessionKey: string): void {
    this.listeners.get(sessionKey)?.abort();
    this.listeners.delete(sessionKey);
  }

  async listTools(url: string, headers: HeaderPair[] = []): Promise<Tool[]> {
    if (this.isTauri()) return await this.invokeFn<Tool[]>('list_tools');
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('tools' in session.capabilities)) return [];
    const result = await this.rpcRequest(url, headers, 'tools/list', undefined, this.requestMeta(session), configId) as { tools?: Tool[] };
    return Array.isArray(result.tools) ? result.tools.map((tool) => ({
      ...tool,
      input_schema: tool.input_schema ?? tool.inputSchema,
      output_schema: tool.output_schema ?? tool.outputSchema,
    })) : [];
  }

  async listResourcesPage(url: string, headers: HeaderPair[] = [], cursor?: string | null): Promise<ResourcePage> {
    if (this.isTauri()) {
      return this.invokeFn<ResourcePage>('list_resources_page', { payload: { cursor: cursor ?? null } });
    }
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('resources' in session.capabilities)) return { resources: [], nextCursor: null };
    const params = cursor != null ? { cursor } : undefined;
    const result = await this.rpcRequest(url, headers, 'resources/list', params, this.requestMeta(session), configId) as { resources?: Resource[]; nextCursor?: string };
    return {
      resources: Array.isArray(result.resources) ? result.resources.map((resource) => ({
        ...resource, mime_type: resource.mime_type ?? (resource as Resource & { mimeType?: string }).mimeType,
      })) : [],
      nextCursor: this.resourceCursor(result.nextCursor),
    };
  }

  async listResources(url: string, headers: HeaderPair[] = []): Promise<Resource[]> {
    if (this.isTauri()) return this.invokeFn<Resource[]>('list_resources');
    const firstPage = await this.listResourcesPage(url, headers);
    return firstPage.resources;
  }

  async listResourceTemplatesPage(url: string, headers: HeaderPair[] = [], cursor?: string | null): Promise<ResourceTemplatePage> {
    if (this.isTauri()) {
      const page = await this.invokeFn<{ resourceTemplates: ResourceTemplatePage['resource_templates']; nextCursor: string | null }>(
        'list_resource_templates_page', { payload: { cursor: cursor ?? null } },
      );
      return { resource_templates: page.resourceTemplates, nextCursor: page.nextCursor };
    }
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('resources' in session.capabilities)) return { resource_templates: [], nextCursor: null };
    const params = cursor != null ? { cursor } : undefined;
    const result = await this.rpcRequest(url, headers, 'resources/templates/list', params, this.requestMeta(session), configId) as { resourceTemplates?: ResourceTemplatePage['resource_templates']; resource_templates?: ResourceTemplatePage['resource_templates']; nextCursor?: string };
    return {
      resource_templates: (result.resourceTemplates ?? result.resource_templates ?? []).map((template) => ({
        ...template,
        uri_template: template.uri_template ?? (template as unknown as { uriTemplate: string }).uriTemplate,
        mime_type: template.mime_type ?? (template as unknown as { mimeType?: string }).mimeType,
      })),
      nextCursor: this.resourceCursor(result.nextCursor),
    };
  }

  async readResource(url: string, headers: HeaderPair[] = [], resourceUri: string): Promise<ResourceReadResult> {
    let result: { contents?: Array<Record<string, unknown>> };
    if (this.isTauri()) {
      result = await this.invokeFn('read_resource', { payload: { uri: resourceUri } });
    } else {
      const session = this.requireResourceSession(url, headers);
      result = await this.rpcRequest(url, headers, 'resources/read', { uri: resourceUri },
        this.requestMeta(session), session.config_id) as typeof result;
    }
    const contents: ResourceContent[] = Array.isArray(result.contents) ? result.contents.flatMap((content) => {
      if (!content || typeof content.uri !== 'string') return [];
      return [{
        uri: content.uri,
        ...(typeof content.mimeType === 'string' ? { mime_type: content.mimeType } : {}),
        ...(typeof content.text === 'string' ? { text: content.text } : {}),
        ...(typeof content.blob === 'string' ? { blob: content.blob } : {}),
      }];
    }) : [];
    return { contents };
  }

  private resourceCursor(cursor: unknown): string | null {
    if (cursor === undefined || cursor === null) return null;
    if (typeof cursor !== 'string' || !cursor) throw new Error('MCP server returned an invalid pagination cursor.');
    return cursor;
  }

  private requireResourceSession(url: string, headers: HeaderPair[], subscribe = false) {
    const session = this.getBrowserSession(url, headers, this.browserActiveConfigByResource.get(url) ?? null);
    if (!session) throw new Error('MCP session is not connected.');
    const capabilities = session.capabilities.resources as { subscribe?: boolean } | undefined;
    if (!capabilities) throw new Error('The connected MCP server does not support resources.');
    if (subscribe && capabilities.subscribe !== true) {
      throw new Error('The connected MCP server does not support resource subscriptions.');
    }
    return session;
  }

  async watchResourceEvents(url: string, headers: HeaderPair[], sessionId: string, observer: (event: ResourceEvent) => void) {
    if (this.isTauri()) {
      return listen<ResourceEvent & { sessionId: string }>('mcp-resource-notification', ({ payload }) => {
        if (payload.sessionId === sessionId) observer(payload);
      });
    }
    const session = this.requireResourceSession(url, headers);
    if (session.session_id !== sessionId) throw new Error('MCP session was replaced.');
    this.resourceObservers.set(sessionId, observer);
    const capabilities = session.capabilities.resources as { listChanged?: boolean };
    if (session.protocol_version === MCP_LATEST_VERSION && capabilities.listChanged === true) {
      void this.openResourceStream(url, headers, session, null).catch(() => {
        if (this.resourceObservers.get(sessionId) === observer) observer({ kind: 'listWatchEnded' });
      });
    }
    return () => this.resourceObservers.delete(sessionId);
  }

  private stopResourceStreams(session?: NegotiatedBrowserSession) {
    if (session?.session_id) this.resourceObservers.delete(session.session_id);
    session?.resourceSubscriptions?.forEach(({ controller }) => controller.abort());
    session?.resourceSubscriptions?.clear();
  }

  private async openResourceStream(url: string, headers: HeaderPair[], session: NegotiatedBrowserSession, uri: string | null) {
    const subscriptions = session.resourceSubscriptions ??= new Map();
    if (subscriptions.has(uri)) throw new Error('Resource subscription is already active.');
    const id = this.nextId();
    const controller = new AbortController();
    const notifications = uri === null ? { resourcesListChanged: true } : { resourceSubscriptions: [uri] };
    subscriptions.set(uri, { id, controller });
    return new Promise<void>((resolve, reject) => {
      let acknowledged = false;
      const signal = controller.signal;
      const timeout = setTimeout(() => controller.abort(), 10000);
      const onAbort = () => reject(new Error('MCP resource subscription was interrupted.'));
      signal.addEventListener('abort', onAbort, { once: true });
      void (async () => {
        const response = await this.sendRpc(url, headers, {
          jsonrpc: '2.0', id, method: 'subscriptions/listen',
          params: { notifications, _meta: this.requestMeta(session) },
        }, session.transport_session_id, session.config_id ?? undefined, signal);
        if (!response.ok || !response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')) {
          await response.body?.cancel();
          throw new Error('MCP subscription did not return an event stream.');
        }
        const parser = createSseParser();
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        const cancelReader = () => { void reader.cancel().catch(() => {}); };
        signal.addEventListener('abort', cancelReader, { once: true });
        try {
          while (!signal.aborted) {
            const { done, value } = await reader.read();
            if (done || signal.aborted) return;
            for (const event of parser.feed(decoder.decode(value, { stream: true }))) {
              if (signal.aborted) return;
              if (event.event && event.event !== 'message') continue;
              const message = JSON.parse(event.data);
              if (message?.jsonrpc !== '2.0') continue;
              const params = message.params;
              if (message.id === id || (message.method === 'notifications/cancelled' && params?.requestId === id)) return;
              if (params?._meta?.['io.modelcontextprotocol/subscriptionId'] !== id) continue;
              if (!acknowledged) {
                const accepted = params.notifications;
                const matches = uri === null ? accepted?.resourcesListChanged === true
                  : Array.isArray(accepted?.resourceSubscriptions) && accepted.resourceSubscriptions.includes(uri);
                if (message.method !== 'notifications/subscriptions/acknowledged' || !matches) return;
                acknowledged = true;
                clearTimeout(timeout);
                resolve();
                continue;
              }
              const update = uri === null && message.method === 'notifications/resources/list_changed' ? { kind: 'listChanged' } as const
                : uri !== null && message.method === 'notifications/resources/updated' && params.uri === uri ? { kind: 'updated', uri } as const
                  : undefined;
              if (update) {
                this.onServerMessage?.(message);
                if (session.session_id) this.resourceObservers.get(session.session_id)?.(update);
              }
            }
          }
        } finally {
          cancelReader();
          reader.releaseLock();
          signal.removeEventListener('abort', cancelReader);
        }
      })().catch(() => { /* Expose a fixed lifecycle error to the caller. */ }).finally(() => {
        clearTimeout(timeout);
        signal.removeEventListener('abort', onAbort);
        if (subscriptions.get(uri)?.id !== id) return;
        subscriptions.delete(uri);
        if (!acknowledged) reject(new Error('MCP server did not confirm the resource subscription.'));
        else if (!signal.aborted && session.session_id) {
          this.resourceObservers.get(session.session_id)?.(uri === null ? { kind: 'listWatchEnded' } : { kind: 'ended', uri });
        }
      });
    });
  }

  async subscribeResource(url: string, headers: HeaderPair[], uri: string): Promise<void> {
    if (this.isTauri()) return this.invokeFn('subscribe_resource', { payload: { uri } });
    const session = this.requireResourceSession(url, headers, true);
    if (session.protocol_version === MCP_LATEST_VERSION) return this.openResourceStream(url, headers, session, uri);
    await this.rpcRequest(url, headers, 'resources/subscribe', { uri }, undefined, session.config_id);
  }

  async unsubscribeResource(url: string, headers: HeaderPair[], uri: string): Promise<void> {
    if (this.isTauri()) {
      await this.invokeFn('unsubscribe_resource', { payload: { uri } });
      return;
    }
    const session = this.requireResourceSession(url, headers, true);
    if (session.protocol_version !== MCP_LATEST_VERSION) {
      await this.rpcRequest(url, headers, 'resources/unsubscribe', { uri }, undefined, session.config_id);
      return;
    }
    const subscription = session.resourceSubscriptions?.get(uri);
    if (!subscription) return;
    await this.sendNotification(url, headers, 'notifications/cancelled', session.transport_session_id, session.config_id,
      { requestId: subscription.id });
    subscription.controller.abort();
  }

  async listPromptsPage(url: string, headers: HeaderPair[] = [], cursor?: string | null): Promise<PromptPage> {
    if (this.isTauri()) {
      const page = await this.invokeFn<{ prompts: Prompt[]; nextCursor: string | null }>('list_prompts_page', { payload: { cursor: cursor ?? null } });
      return { prompts: page.prompts, nextCursor: page.nextCursor };
    }
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('prompts' in session.capabilities)) return { prompts: [], nextCursor: null };
    const params = cursor != null ? { cursor } : undefined;
    const result = await this.rpcRequest(url, headers, 'prompts/list', params, this.requestMeta(session), configId) as { prompts?: Prompt[]; nextCursor?: unknown };
    return {
      prompts: Array.isArray(result.prompts) ? result.prompts : [],
      nextCursor: this.resourceCursor(result.nextCursor),
    };
  }

  async listPrompts(url: string, headers: HeaderPair[] = []): Promise<Prompt[]> {
    return (await this.listPromptsPage(url, headers)).prompts;
  }

  async getPrompt(url: string, headers: HeaderPair[] = [], name: string, args: Record<string, unknown> = {}): Promise<PromptResult> {
    if (this.isTauri()) return this.invokeFn<PromptResult>('get_prompt', { payload: { name, arguments: args } });
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('prompts' in session.capabilities)) throw new Error('The connected MCP server does not support prompts.');
    const result = await this.rpcRequest(url, headers, 'prompts/get', { name, arguments: args }, this.requestMeta(session), configId) as PromptResult;
    return { ...result, messages: Array.isArray(result.messages) ? result.messages : [] };
  }

  async completePromptArgument(
    url: string,
    headers: HeaderPair[] = [],
    promptName: string,
    argumentName: string,
    value: string,
    context?: { arguments?: Record<string, string> },
  ): Promise<PromptCompletion> {
    if (this.isTauri()) return this.invokeFn<PromptCompletion>('complete_prompt_argument', { payload: {
      prompt_name: promptName, argument_name: argumentName, value, context: context ?? null,
    } });
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('completions' in session.capabilities)) throw new Error('The connected MCP server does not support prompt completions.');
    const result = await this.rpcRequest(url, headers, 'completion/complete', {
      ref: { type: 'ref/prompt', name: promptName },
      argument: { name: argumentName, value },
      ...(context ? { context } : {}),
    }, this.requestMeta(session), configId) as { completion?: PromptCompletion };
    if (!result.completion || !Array.isArray(result.completion.values)) throw new Error('MCP server returned an invalid prompt completion.');
    return result.completion;
  }

  async beginBrowserOAuth(options: BrowserOAuthOptions): Promise<BrowserOAuthStartResult> {
    if (this.isTauri()) throw new Error('Browser OAuth is available only in a web browser.');
    const resource = new URL(options.resource);
    if (!['https:', 'http:'].includes(resource.protocol) || resource.username || resource.password || resource.hash) {
      throw new Error('OAuth resource URL is invalid.');
    }
    if (typeof globalThis.location?.origin !== 'string') throw new Error('Browser OAuth requires a top-level browser context.');
    const redirect = new URL(options.redirect_uri ?? `${globalThis.location.origin}/oauth/callback`);
    const currentOrigin = globalThis.location.origin;
    const currentProtocol = globalThis.location.protocol;
    if (redirect.origin !== currentOrigin || redirect.protocol !== currentProtocol || redirect.pathname !== '/oauth/callback' || redirect.username || redirect.password) {
      throw new Error('OAuth callback must use the same origin and the registered callback path.');
    }
    const storage = browserOAuthStorage(options.storage);
    const resourceUrl = resource.href;
    // Discovery candidates: the challenge hint or the path-derived variant
    // first (per MCP/RFC 8414), then the origin-root fallback for gateways
    // that publish metadata at the host root while serving the MCP endpoint
    // on a nested path.
    const metadataCandidates = [protectedResourceMetadataUrl(resource, options.challenge)];
    if (!options.challenge) metadataCandidates.push(rootProtectedResourceMetadataUrl(resource));
    let issuer: string | null = null;
    let resourceScopes: string[] = [];
    let lastDiscoveryError: unknown = null;
    for (const candidate of metadataCandidates) {
      try {
        const fetched = await readOAuthJson(this.fetchFn, candidate) as OAuthProtectedResourceMetadata;
        const servers = fetched.authorization_servers;
        if (metadataCoversResource(fetched.resource, resourceUrl)
          && Array.isArray(servers)
          && typeof servers[0] === 'string') {
          issuer = servers[0];
          resourceScopes = Array.isArray(fetched.scopes_supported)
            ? fetched.scopes_supported.filter((scope): scope is string => typeof scope === 'string')
            : [];
          break;
        }
      } catch (error) {
        lastDiscoveryError = error;
      }
    }
    if (!issuer) {
      if (lastDiscoveryError instanceof Error) throw lastDiscoveryError;
      throw new Error('Protected resource metadata did not identify the requested resource.');
    }
    const issuerUrl = new URL(issuer);
    if (issuerUrl.protocol !== 'https:' || issuerUrl.username || issuerUrl.password || issuerUrl.hash) throw new Error('OAuth issuer URL is invalid.');
    const metadataUrl = authorizationServerMetadataUrl(issuerUrl);
    const metadata = await readOAuthJson(this.fetchFn, metadataUrl) as OAuthAuthorizationServerMetadata;
    const discoveredIssuer = assertHttpsEndpoint(metadata.issuer, 'issuer', issuerUrl.href);
    const authorizationEndpoint = assertHttpsEndpoint(metadata.authorization_endpoint, 'authorization_endpoint', discoveredIssuer);
    const tokenEndpoint = assertHttpsEndpoint(metadata.token_endpoint, 'token_endpoint', discoveredIssuer);
    if (!Array.isArray(metadata.response_types_supported) || !metadata.response_types_supported.includes('code') ||
      !Array.isArray(metadata.code_challenge_methods_supported) || !metadata.code_challenge_methods_supported.includes('S256')) {
      throw new Error('OAuth server does not support authorization code with PKCE S256.');
    }
    let clientId = options.preregistered_client_id ?? options.cimd_metadata_url;
    if (options.cimd_metadata_url && !options.preregistered_client_id) {
      if (metadata.client_id_metadata_document_supported !== true) {
        throw new Error('OAuth server does not support client metadata documents.');
      }
      const cimd = new URL(options.cimd_metadata_url);
      if (cimd.protocol !== 'https:' || cimd.username || cimd.password || cimd.hash) throw new Error('CIMD URL must be a valid HTTPS URL.');
    }
    if (!clientId && typeof metadata.registration_endpoint === 'string') {
      const registrationEndpoint = new URL(metadata.registration_endpoint);
      if (registrationEndpoint.protocol !== 'https:' || registrationEndpoint.username || registrationEndpoint.password || registrationEndpoint.hash) {
        throw new Error('OAuth registration endpoint is invalid.');
      }
      const registrationResponse = await this.fetchFn(registrationEndpoint.href, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          client_name: 'MCP Inspector',
          redirect_uris: [redirect.href],
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          application_type: 'web',
        }),
        redirect: 'error',
      }).catch(() => { throw new Error('OAuth client registration failed; check network access and CORS settings.'); });
      if (!registrationResponse.ok) throw new Error('OAuth client registration failed.');
      let registration: unknown;
      try { registration = await registrationResponse.json(); } catch { throw new Error('OAuth client registration response is invalid.'); }
      if (!registration || typeof registration !== 'object' || typeof (registration as Record<string, unknown>).client_id !== 'string') {
        throw new Error('OAuth client registration response is invalid.');
      }
      clientId = (registration as Record<string, unknown>).client_id as string;
    }
    if (!clientId) throw new Error('OAuth client registration is not available.');
    const state = randomUrlSafeString();
    const codeVerifier = randomUrlSafeString(48);
    const challengeDigest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    const codeChallenge = base64Url(new Uint8Array(challengeDigest));
    const challengeScopes = challengeParameter(options.challenge, 'scope')?.split(/\s+/).filter(Boolean) ?? [];
    const requestedScopes = challengeScopes.length ? challengeScopes : (resourceScopes.length ? resourceScopes : (options.scopes ?? []));
    const authorizationUrl = new URL(authorizationEndpoint);
    authorizationUrl.searchParams.set('response_type', 'code');
    authorizationUrl.searchParams.set('client_id', clientId);
    authorizationUrl.searchParams.set('redirect_uri', redirect.href);
    authorizationUrl.searchParams.set('state', state);
    authorizationUrl.searchParams.set('code_challenge_method', 'S256');
    authorizationUrl.searchParams.set('code_challenge', codeChallenge);
    authorizationUrl.searchParams.set('resource', resourceUrl);
    if (requestedScopes.length) authorizationUrl.searchParams.set('scope', requestedScopes.join(' '));
    const transactionId = randomUrlSafeString(16);
    const transaction: BrowserOAuthTransaction = {
      ...options,
      preregistered_client_id: clientId,
      resource: resourceUrl,
      redirect_uri: redirect.href,
      storage: undefined,
      tokenStorage: undefined,
      now: undefined,
      transaction_id: transactionId,
      state,
      code_verifier: codeVerifier,
      issuer: discoveredIssuer,
      token_endpoint: tokenEndpoint,
      resource_scopes: resourceScopes,
      expires_at: (options.now?.() ?? Date.now()) + BROWSER_OAUTH_TRANSACTION_TTL_MS,
    };
    try {
      storage.setItem(BROWSER_OAUTH_TRANSACTION_KEY, JSON.stringify(transaction));
    } catch {
      throw new Error('Browser OAuth transaction could not be stored in this tab.');
    }
    this.browserOAuthTransactionId = transactionId;
    this.browserOAuthStorage = storage;
    if (options.tokenStorage) this.browserOAuthTokenStorage = options.tokenStorage;
    this.browserOAuthGeneration++;
    return { transaction_id: transactionId, authorization_url: authorizationUrl.href, redirect_uri: redirect.href, state };
  }

  async beginBrowserOAuthScopeUpgrade(
    challenge: string,
  ): Promise<BrowserOAuthScopeUpgradeResult> {
    if (this.isTauri()) throw new Error('Browser OAuth is available only in a web browser.');
    const storage = browserOAuthStorage(this.browserOAuthStorage ?? undefined);
    let raw: string | null;
    try { raw = storage.getItem(BROWSER_OAUTH_TRANSACTION_KEY); } catch { throw new Error('Browser OAuth transaction is unavailable.'); }
    if (!raw) throw new Error('Browser OAuth transaction is unavailable or already used.');
    let current: BrowserOAuthTransaction;
    try { current = JSON.parse(raw) as BrowserOAuthTransaction; } catch { throw new Error('Browser OAuth transaction is invalid.'); }
    const requiredScope = requiredScopeFromChallenge(challenge);
    if (!requiredScope) throw new Error('OAuth scope upgrade challenge was rejected.');
    if ((current.now?.() ?? Date.now()) > current.expires_at) throw new Error('OAuth authorization expired; please start again.');

    const currentScopes = current.resource_scopes.length ? current.resource_scopes : (current.scopes ?? []);
    const scopes = [...new Set([...currentScopes, ...requiredScope.split(/\s+/).filter(Boolean)])];
    const state = randomUrlSafeString();
    const codeVerifier = randomUrlSafeString(48);
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(codeVerifier));
    const codeChallenge = base64Url(new Uint8Array(digest));
    const issuerUrl = new URL(current.issuer);
    const metadataUrl = authorizationServerMetadataUrl(issuerUrl);
    const metadata = await readOAuthJson(this.fetchFn, metadataUrl) as OAuthAuthorizationServerMetadata;
    const endpoint = assertHttpsEndpoint(metadata.authorization_endpoint, 'authorization_endpoint', current.issuer);
    const upgradeUrl = new URL(endpoint);
    upgradeUrl.searchParams.set('response_type', 'code');
    upgradeUrl.searchParams.set('client_id', current.preregistered_client_id ?? current.cimd_metadata_url ?? '');
    upgradeUrl.searchParams.set('redirect_uri', current.redirect_uri);
    upgradeUrl.searchParams.set('state', state);
    upgradeUrl.searchParams.set('code_challenge_method', 'S256');
    upgradeUrl.searchParams.set('code_challenge', codeChallenge);
    upgradeUrl.searchParams.set('resource', current.resource);
    upgradeUrl.searchParams.set('scope', scopes.join(' '));
    const transaction: BrowserOAuthTransaction = {
      ...current,
      transaction_id: randomUrlSafeString(16),
      state,
      code_verifier: codeVerifier,
      resource_scopes: scopes,
      expires_at: (current.now?.() ?? Date.now()) + BROWSER_OAUTH_TRANSACTION_TTL_MS,
    };
    try { storage.setItem(BROWSER_OAUTH_TRANSACTION_KEY, JSON.stringify(transaction)); } catch { throw new Error('Browser OAuth transaction could not be stored in this tab.'); }
    this.browserOAuthTransactionId = transaction.transaction_id;
    this.browserOAuthGeneration++;
    return { transaction_id: transaction.transaction_id, authorization_url: upgradeUrl.href, redirect_uri: transaction.redirect_uri, state };
  }

  async completeBrowserOAuthScopeUpgrade(callbackUrl: string): Promise<void> {
    if (this.isTauri()) throw new Error('Browser OAuth is available only in a web browser.');
    const storage = browserOAuthStorage(this.browserOAuthStorage ?? undefined);
    let raw: string | null;
    try { raw = storage.getItem(BROWSER_OAUTH_TRANSACTION_KEY); } catch { throw new Error('Browser OAuth transaction is unavailable.'); }
    if (!raw) throw new Error('Browser OAuth transaction is unavailable or already used.');
    let transaction: BrowserOAuthTransaction;
    try { transaction = JSON.parse(raw) as BrowserOAuthTransaction; } catch { throw new Error('Browser OAuth transaction is invalid.'); }
    try { storage.removeItem(BROWSER_OAUTH_TRANSACTION_KEY); } catch { throw new Error('Browser OAuth transaction could not be consumed.'); }
    this.browserOAuthTransactionId = null;
    const callback = new URL(callbackUrl);
    const redirect = new URL(transaction.redirect_uri);
    if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || callback.hash || callback.username || callback.password) throw new Error('OAuth callback was rejected.');
    const state = callback.searchParams.get('state');
    const code = callback.searchParams.get('code');
    if (!state || state !== transaction.state || !code || callback.searchParams.get('error')) throw new Error('OAuth callback was rejected.');
    const response = await this.fetchFn(transaction.token_endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: transaction.redirect_uri, client_id: transaction.preregistered_client_id ?? transaction.cimd_metadata_url ?? '', code_verifier: transaction.code_verifier, resource: transaction.resource }),
      redirect: 'error',
    }).catch(() => { throw new Error('OAuth token exchange failed; check network access and CORS settings.'); });
    if (!response.ok) throw new Error('OAuth token exchange failed.');
    let payload: unknown;
    try { payload = await response.json(); } catch { throw new Error('OAuth token response is invalid.'); }
    if (!payload || typeof payload !== 'object' || typeof (payload as Record<string, unknown>).access_token !== 'string') throw new Error('OAuth token response is invalid.');
    this.storeBrowserTokenFromPayload(transaction, payload as Record<string, unknown>);
    this.browserActiveConfigByResource.set(transaction.resource, transaction.config_id);
  }

  async completeBrowserOAuth(callbackUrl: string, expectedConfigId?: string): Promise<ConnectResult> {
    const storage = browserOAuthStorage(this.browserOAuthStorage ?? undefined);
    let raw: string | null;
    try { raw = storage.getItem(BROWSER_OAUTH_TRANSACTION_KEY); } catch { throw new Error('Browser OAuth transaction is unavailable.'); }
    if (!raw) throw new Error('Browser OAuth transaction is unavailable or already used.');
    let transaction: BrowserOAuthTransaction;
    try { transaction = JSON.parse(raw) as BrowserOAuthTransaction; } catch { throw new Error('Browser OAuth transaction is invalid.'); }
    if (!transaction || typeof transaction !== 'object' || !transaction.transaction_id || !transaction.state || !transaction.code_verifier || !transaction.resource || !transaction.redirect_uri || !transaction.token_endpoint || !transaction.issuer) {
      throw new Error('Browser OAuth transaction is invalid.');
    }
    if (this.browserOAuthTransactionId && this.browserOAuthTransactionId !== transaction.transaction_id) throw new Error('Browser OAuth transaction was replaced.');
    if (expectedConfigId && transaction.config_id !== expectedConfigId) throw new Error('Browser OAuth transaction does not match the selected configuration.');
    try { storage.removeItem(BROWSER_OAUTH_TRANSACTION_KEY); } catch { throw new Error('Browser OAuth transaction could not be consumed.'); }
    const transactionGeneration = this.browserOAuthGeneration;
    this.browserOAuthTransactionId = null;
    const callback = new URL(callbackUrl);
    const redirect = new URL(transaction.redirect_uri);
    if (callback.origin !== redirect.origin || callback.pathname !== redirect.pathname || callback.hash || callback.username || callback.password) throw new Error('OAuth callback was rejected.');
    if ((transaction.now?.() ?? Date.now()) > transaction.expires_at) throw new Error('OAuth authorization expired; please start again.');
    const states = callback.searchParams.getAll('state');
    const codes = callback.searchParams.getAll('code');
    const errors = callback.searchParams.getAll('error');
    if (states.length !== 1 || states[0] !== transaction.state || codes.length > 1 || errors.length > 1 || (codes.length !== 1) === (errors.length !== 1)) {
      throw new Error('OAuth callback was rejected.');
    }
    if (errors.length) throw new Error('OAuth authorization was denied.');
    const code = codes[0];
    const tokenResponse = await this.fetchFn(transaction.token_endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: transaction.redirect_uri,
        client_id: transaction.preregistered_client_id ?? transaction.cimd_metadata_url ?? '',
        code_verifier: transaction.code_verifier,
        resource: transaction.resource,
      }),
      redirect: 'error',
    }).catch(() => { throw new Error('OAuth token exchange failed; check network access and CORS settings.'); });
    if (!tokenResponse.ok) throw new Error('OAuth token exchange failed.');
    let tokenPayload: unknown;
    try { tokenPayload = await tokenResponse.json(); } catch { throw new Error('OAuth token response is invalid.'); }
    if (!tokenPayload || typeof tokenPayload !== 'object' || typeof (tokenPayload as Record<string, unknown>).access_token !== 'string') throw new Error('OAuth token response is invalid.');
    if (transactionGeneration !== this.browserOAuthGeneration || this.browserOAuthTransactionId !== null) {
      throw new Error('Browser OAuth transaction was cancelled or replaced.');
    }
    this.storeBrowserTokenFromPayload(transaction, tokenPayload as Record<string, unknown>);
    this.browserActiveConfigByResource.set(transaction.resource, transaction.config_id);
    const result = await this.connect(transaction.resource, [], { oauth_config_id: transaction.config_id });
    return result;
  }

  cancelBrowserOAuth(): void {
    this.browserOAuthGeneration++;
    try { (this.browserOAuthStorage ?? browserOAuthStorage()).removeItem(BROWSER_OAUTH_TRANSACTION_KEY); } catch { /* Storage may be unavailable during teardown. */ }
    this.browserOAuthTransactionId = null;
  }

  private cancelBrowserOAuthForConfig(configId: string): void {
    try {
      const storage = this.browserOAuthStorage ?? browserOAuthStorage();
      const raw = storage.getItem(BROWSER_OAUTH_TRANSACTION_KEY);
      const transaction = raw ? JSON.parse(raw) as Partial<BrowserOAuthTransaction> : null;
      if (transaction?.config_id === configId) this.cancelBrowserOAuth();
    } catch {
      // Storage may be unavailable during teardown.
    }
  }

  clearBrowserOAuth(configId: string, resource?: string): void {
    const removedResources = new Set<string>();
    if (resource) {
      this.deleteBrowserToken(configId, resource);
      removedResources.add(resource);
    } else {
      this.deleteBrowserToken(configId);
      for (const [url, activeConfig] of this.browserActiveConfigByResource) {
        if (activeConfig === configId) removedResources.add(url);
      }
    }
    for (const [sessionKey, binding] of this.browserSessionBindings) {
      if (binding.configId === configId && (!resource || binding.resource === resource)) {
        this.stopListener(sessionKey);
        this.stopResourceStreams(this.negotiatedSessions.get(sessionKey));
        this.clearBrowserSessionState(sessionKey);
        this.negotiatedSessions.delete(sessionKey);
        this.browserSessionBindings.delete(sessionKey);
      }
    }
    for (const removedResource of removedResources) {
      if (this.browserActiveConfigByResource.get(removedResource) === configId) this.browserActiveConfigByResource.delete(removedResource);
    }
    if (this.browserOAuthTransactionId) {
      this.cancelBrowserOAuthForConfig(configId);
    }
  }

  async storeDesktopCredential(options: DesktopCredentialStoreOptions): Promise<DesktopCredentialStoreResult> {
    if (!this.isTauri()) throw new Error('Desktop credential storage requires the desktop app.');
    if (options.slot !== 'oauth-client-secret') throw new Error('Unsupported credential slot.');
    if (!options.value) throw new Error('Desktop credential value is required.');
    return await this.invokeFn<DesktopCredentialStoreResult>('store_credential', { payload: options });
  }

  async authorizeDesktop(options: DesktopOAuthStartOptions): Promise<DesktopOAuthStartResult> {
    if (!this.isTauri()) throw new Error('OAuth authorization requires the desktop app.');
    const payload = options as DesktopOAuthStartOptions & { client_secret?: unknown };
    if ('client_secret' in payload) {
      throw new Error('Desktop OAuth client secrets must use a secure credential reference.');
    }
    return await this.invokeFn<DesktopOAuthStartResult>('authorize_mcp', { payload: options });
  }

  async clearAuthorization(configId: string): Promise<ClearAuthorizationResult> {
    if (!this.isTauri()) {
      this.clearBrowserOAuth(configId);
      return { config_id: configId, local_cleared: true, remote_revoked: false, remote_revoke_status: 'unsupported', credential_store_warning: false, diagnostic: null };
    }
    return await this.invokeFn<ClearAuthorizationResult>('clear_authorization', { configId });
  }

  watchOAuthProgress(id: string, notify: (phase: string) => void) {
    return listen<[string, string]>('oauth-progress', ({payload}) => {
      if (payload[0] === id) notify(payload[1]);
    });
  }
  async cancelOAuthPreparation(configId: string) {
    await this.invokeFn('cancel_oauth_preparation', { configId });
  }
  async reopenOAuthPage(transactionId: string) {
    await this.invokeFn('reopen_oauth_page', { transactionId });
  }
  async forgetOAuthCache(configId: string) {
    if (this.isTauri()) await this.invokeFn('forget_oauth_cache', { configId });
    else this.clearBrowserOAuth(configId);
  }
  async desktopOAuthStatus(transactionId: string): Promise<DesktopOAuthStatus> {
    if (!this.isTauri()) throw new Error('OAuth authorization requires the desktop app.');
    return await this.invokeFn<DesktopOAuthStatus>('oauth_mcp_status', { transactionId });
  }

  async cancelDesktopOAuth(transactionId: string): Promise<void> {
    if (!this.isTauri()) throw new Error('OAuth authorization requires the desktop app.');
    await this.invokeFn<void>('cancel_oauth_mcp', { transactionId });
  }

  async beginOAuthScopeUpgrade(
    options: OAuthScopeUpgradeOptions,
  ): Promise<OAuthScopeUpgradeResult> {
    if (!this.isTauri()) throw new Error('OAuth authorization requires the desktop app.');
    return await this.invokeFn<OAuthScopeUpgradeResult>('begin_oauth_scope_upgrade', {
      payload: options,
    });
  }

  onServerRequestCancelled(observer: (request: { sessionId: string; requestId: number | string }) => void): () => void {
    const key = `${Date.now()}-${Math.random()}`;
    this.serverRequestCancelledObservers.set(key, observer);
    if (!this.isTauri()) return () => this.serverRequestCancelledObservers.delete(key);
    const listener = this.listenFn<{ sessionId: string; requestId: string }>('mcp-server-request-cancelled', ({ payload }) => {
      observer({ sessionId: payload.sessionId, requestId: payload.requestId });
    });
    this.tauriServerRequestCancellationListeners.set(key, listener);
    return () => {
      this.serverRequestCancelledObservers.delete(key);
      const pending = this.tauriServerRequestCancellationListeners.get(key);
      this.tauriServerRequestCancellationListeners.delete(key);
      void pending?.then((unlisten) => unlisten()).catch(() => {});
    };
  }

  onServerRequest(observer: (request: ServerRequestEnvelope) => void): () => void {
    const key = `${Date.now()}-${Math.random()}`;
    this.serverRequestObservers.set(key, observer);
    if (!this.isTauri()) return () => this.serverRequestObservers.delete(key);
    const listener = this.listenFn<{ sessionId: string; request: ServerRequestEnvelope }>('mcp-server-request', ({ payload }) => {
      const request = { ...payload.request, sessionId: payload.sessionId };
      observer(request);
    });
    this.tauriServerRequestListeners.set(key, listener);
    return () => {
      this.serverRequestObservers.delete(key);
      const pending = this.tauriServerRequestListeners.get(key);
      this.tauriServerRequestListeners.delete(key);
      void pending?.then((unlisten) => unlisten()).catch(() => {});
    };
  }

  async respondServerRequest(sessionId: string, requestId: number | string, decision: ServerRequestDecision): Promise<void> {
    if (this.isTauri()) {
      await this.invokeFn<void>('respond_server_request', {
        payload: { sessionId, requestId: String(requestId), action: decision.action, content: decision.action === 'accept' ? decision.content : undefined },
      });
      return;
    }
    const pendingKey = [...this.browserPendingServerRequests.entries()]
      .find(([, pending]) => pending.request.sessionId === sessionId && pending.request.requestId === requestId)?.[0];
    const pending = pendingKey ? this.browserPendingServerRequests.get(pendingKey) : undefined;
    if (!pending) throw new Error('MCP server request is no longer pending.');
    if (pending.session.session_id !== sessionId) throw new Error('MCP session was replaced.');
    await this.sendServerRequestResponse(pending.url, pending.headers, pending.session, requestId, pending.request.kind, decision);
    this.browserPendingServerRequests.delete(pendingKey!);
  }

  private clearServerRequests(): void {
    this.browserPendingServerRequests.clear();
  }

  async disconnect(): Promise<void> {
    this.browserConnectionGeneration++;
    this.clearServerRequests();
    if (this.isTauri()) await this.invokeFn<void>('disconnect_mcp');
    this.listeners.forEach((controller) => controller.abort());
    this.listeners.clear();
    this.negotiatedSessions.forEach((session) => this.stopResourceStreams(session));
    this.negotiatedSessions.clear();
    this.browserSessionBindings.clear();
    this.browserActiveConfigByResource.clear();
  }

  /** Opens the backend log directory with the system file manager (desktop only). */
  async readApplicationLogs(serverId:string, before:LogCursor|null, after:LogCursor|null):Promise<LogPage> {
    return this.invokeFn<LogPage>('read_application_logs', {serverId,before,after});
  }
  async openLogDirectory(day?:number): Promise<void> {
    if (!this.isTauri()) return;
    await this.invokeFn<void>('open_log_directory', { day });
  }

  async callTool(url: string, headers: HeaderPair[], name: string, args?: Record<string, unknown>): Promise<unknown> {
    if (this.isTauri()) return await this.invokeFn('call_tool', { payload: { name, args: args ?? null } });
    const configId = this.browserActiveConfigByResource.get(url) ?? null;
    const session = this.getBrowserSession(url, headers, configId);
    if (!session) throw new Error('MCP session is not connected.');
    if (!('tools' in session.capabilities)) throw new Error('The connected MCP server does not support tools.');
    return await this.rpcRequest(url, headers, 'tools/call', { name, arguments: args ?? {} }, this.requestMeta(session), configId);
  }
}

export const mcpApi = new McpApiService();

export function isRunningInTauri(): boolean {
  return defaultIsTauri();
}
