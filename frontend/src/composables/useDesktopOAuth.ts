import { ref } from 'vue';
import type {
  DesktopOAuthStartOptions,
  DesktopOAuthStatus,
  McpApiService,
} from '@/api/mcpApi';

export type DesktopOAuthBinding = Pick<DesktopOAuthStartOptions, 'config_id' | 'resource'>;

export type DesktopOAuthApi = Pick<
  McpApiService,
  'authorizeDesktop' | 'desktopOAuthStatus' | 'cancelDesktopOAuth'
> & Partial<Pick<McpApiService, 'cancelOAuthPreparation' | 'watchOAuthProgress'>>;

export type DesktopOAuthState = 'idle' | 'starting' | 'waiting-for-callback' | 'authorized' | 'failed';

export interface DesktopOAuthFlowOptions {
  pollIntervalMs?: number;
  wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}

const SAFE_START_ERROR = 'OAuth 授权未能启动，请检查服务器与客户端配置。';
const SAFE_STATUS_ERROR = 'OAuth 授权状态无法读取，请重试或重新开始授权。';
const SAFE_CANCEL_ERROR = '无法取消 OAuth 授权，请关闭授权窗口后重试。';
const SAFE_CONNECT_ERROR = 'OAuth 已授权，但 MCP 握手连接失败；可重试连接。';

function waitWithAbort(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, milliseconds);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function createDesktopOAuthFlow(
  api: DesktopOAuthApi,
  options: DesktopOAuthFlowOptions = {},
  onAuthorized?: (binding: DesktopOAuthBinding) => Promise<void> | void,
) {
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const wait = options.wait ?? waitWithAbort;
  const state = ref<DesktopOAuthState>('idle');
  const transactionId = ref<string | null>(null);
  const redirectUri = ref<string | null>(null);
  const error = ref<string | null>(null);
  const launchUrl = ref('');
  const exchanging = ref(false);
  let preparingId: string | null = null;
  let generation = 0;
  let controller: AbortController | null = null;
  let startPromise: Promise<void> | null = null;

  async function start(payload: DesktopOAuthStartOptions): Promise<void> {
    if (startPromise) await cancel(false);
    const currentGeneration = ++generation;
    const currentController = new AbortController();
    controller = currentController;
    launchUrl.value = ''; exchanging.value = false; transactionId.value = null;
    state.value = 'starting';
    error.value = null;
    preparingId = payload.config_id;
    let unsubscribe: (() => void) | undefined;
    let wake: (() => void) | undefined;
    const operation = (async () => {
    try {
      const started = await api.authorizeDesktop(payload);
      if (currentGeneration !== generation || currentController.signal.aborted) {
        await api.cancelDesktopOAuth(started.transaction_id).catch(() => undefined);
        return;
      }
      preparingId = null;
      transactionId.value = started.transaction_id;
      redirectUri.value = started.redirect_uri;
      launchUrl.value = started.authorization_url ?? '';
      if (!started.authorization_started) throw new Error('authorization did not start');
      state.value = 'waiting-for-callback';
      unsubscribe = await api.watchOAuthProgress?.(started.transaction_id, phase => {
        if (currentGeneration !== generation) return;
        if (phase === 'exchanging') { exchanging.value = true; launchUrl.value = ''; }
        wake?.();
      }).catch(() => undefined);

      while (!currentController.signal.aborted && currentGeneration === generation) {
        const status: DesktopOAuthStatus = await api.desktopOAuthStatus(started.transaction_id);
        if (currentGeneration !== generation || currentController.signal.aborted) return;
        exchanging.value ||= Boolean(status.exchanging);
        if (exchanging.value || status.state !== 'waiting-for-callback') launchUrl.value = '';
        if (status.state === 'authorized') {
          state.value = 'authorized';
          try {
            await onAuthorized?.({ config_id: payload.config_id, resource: payload.resource });
          } catch {
            if (currentGeneration === generation && !currentController.signal.aborted) {
              error.value = SAFE_CONNECT_ERROR;
            }
          }
          return;
        }
        if (status.state === 'failed') {
          state.value = 'failed';
          error.value = status.error === 'timeout' ? '等待授权超时，请重试。' : status.error === 'denied' ? '授权被拒绝。' : SAFE_STATUS_ERROR;
          return;
        }
        // Reconcile missed events and older backends using the transaction snapshot.
        await Promise.race([wait(pollIntervalMs, currentController.signal), new Promise<void>(resolve => { wake = resolve; })]);
        wake = undefined;
      }
    } catch {
      if (currentGeneration !== generation || currentController.signal.aborted) return;
      state.value = 'failed';
      error.value = transactionId.value ? SAFE_STATUS_ERROR : SAFE_START_ERROR;
    }
    })();
    startPromise = operation;
    try {
      await operation;
    } finally {
      unsubscribe?.();
      if (startPromise === operation) startPromise = null;
    }
  }

  async function cancel(clearState = true): Promise<void> {
    launchUrl.value = '';
    generation++;
    controller?.abort();
    controller = null;
    const preparing = preparingId;
    preparingId = null;
    if (preparing && api.cancelOAuthPreparation) {
      try { await api.cancelOAuthPreparation(preparing); await startPromise; }
      catch { error.value = SAFE_CANCEL_ERROR; }
    }
    const pendingId = transactionId.value;
    if (pendingId) {
      try {
        await api.cancelDesktopOAuth(pendingId);
      } catch {
        error.value = SAFE_CANCEL_ERROR;
      }
    }
    if (clearState) {
      transactionId.value = null;
      redirectUri.value = null;
      state.value = 'idle';
      if (error.value !== SAFE_CANCEL_ERROR) error.value = null;
    }
  }

  function clearError(): void {
    error.value = null;
  }

  return { launchUrl, exchanging, state, transactionId, redirectUri, error, start, cancel, clearError };
}
