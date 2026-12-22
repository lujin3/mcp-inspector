import { ref } from 'vue';
import type { BrowserOAuthOptions, BrowserOAuthStartResult, McpApiService } from '@/api/mcpApi';
import { handleBrowserOAuthCallback, type BrowserCallbackHistory, type BrowserCallbackLocation, type BrowserCallbackStorage } from './browserOAuthCallback';

export type BrowserOAuthBinding = Pick<BrowserOAuthOptions, 'config_id' | 'resource'>;
export type BrowserOAuthApi = Pick<McpApiService, 'beginBrowserOAuth' | 'completeBrowserOAuth' | 'cancelBrowserOAuth'>;
export type BrowserOAuthState = 'idle' | 'starting' | 'waiting-for-callback' | 'authorized' | 'failed';

export interface BrowserOAuthFlowOptions {
  navigate?: (url: string) => void;
  getBinding: () => BrowserOAuthBinding | null;
  onAuthorized?: (binding: BrowserOAuthBinding) => Promise<void> | void;
}

const SAFE_START_ERROR = '浏览器 OAuth 授权未能启动，请检查服务器与客户端配置。';
const SAFE_CALLBACK_ERROR = '浏览器 OAuth 回调未能完成，请重新开始授权。';

export function createBrowserOAuthFlow(api: BrowserOAuthApi, options: BrowserOAuthFlowOptions) {
  const state = ref<BrowserOAuthState>('idle');
  const transactionId = ref<string | null>(null);
  const error = ref<string | null>(null);
  const launchUrl = ref('');
  const exchanging = ref(false);
  let generation = 0;
  let bound: BrowserOAuthBinding | null = null;
  const navigate = options.navigate ?? ((url: string) => globalThis.location.assign(url));

  async function start(payload: BrowserOAuthOptions): Promise<void> {
    generation++;
    const current = generation;
    launchUrl.value = ''; exchanging.value = false;
    state.value = 'starting';
    error.value = null;
    bound = { config_id: payload.config_id, resource: payload.resource };
    try {
      const started: BrowserOAuthStartResult = await api.beginBrowserOAuth(payload);
      if (generation !== current) return;
      transactionId.value = started.transaction_id;
      state.value = 'waiting-for-callback';
      launchUrl.value = started.authorization_url;
      navigate(started.authorization_url);
    } catch {
      if (generation !== current) return;
      state.value = 'failed';
      error.value = SAFE_START_ERROR;
    }
  }

  async function completeCallback(
    callbackUrl: string,
    location?: BrowserCallbackLocation,
    history?: BrowserCallbackHistory,
    storage?: BrowserCallbackStorage,
  ): Promise<'completed' | 'not-callback'> {
    if (!location || !history) {
      const parsed = new URL(callbackUrl);
      location = { origin: parsed.origin, pathname: parsed.pathname, href: callbackUrl };
      history = { replaceState: () => undefined };
    }
    if (location.pathname !== '/oauth/callback') return 'not-callback';
    const current = generation;
    const active = options.getBinding();
    if (!bound || !active || active.config_id !== bound.config_id || active.resource !== bound.resource) {
      api.cancelBrowserOAuth();
      state.value = 'failed';
      error.value = SAFE_CALLBACK_ERROR;
      throw new Error(SAFE_CALLBACK_ERROR);
    }
    try {
      exchanging.value = true; launchUrl.value = '';
      const outcome = await handleBrowserOAuthCallback(api, location, history, storage, bound.config_id);
      if (outcome === 'not-callback') return outcome;
      if (generation !== current) return 'completed';
      state.value = 'authorized';
      try {
        await options.onAuthorized?.({ ...bound });
      } catch (err) {
        if (generation === current) {
          state.value = 'failed';
              error.value = 'OAuth 已授权，但 MCP 握手连接失败；可重试连接。';
        }
        throw new Error('OAuth callback could not be completed; please restart authorization.');
      }
      return 'completed';
    } catch {
      if (generation === current) {
        state.value = 'failed';
        if (!error.value) error.value = SAFE_CALLBACK_ERROR;
      }
      throw new Error(SAFE_CALLBACK_ERROR);
    }
  }

  function resume(binding: BrowserOAuthBinding): void {
    generation++;
    bound = { ...binding };
    transactionId.value = null;
    error.value = null;
    state.value = 'waiting-for-callback';
  }

  function cancel(): void {
    generation++;
    launchUrl.value = ''; exchanging.value = false;
    api.cancelBrowserOAuth();
    transactionId.value = null;
    bound = null;
    state.value = 'idle';
    error.value = null;
  }

  return { launchUrl, exchanging, state, transactionId, error, start, resume, completeCallback, cancel };
}
