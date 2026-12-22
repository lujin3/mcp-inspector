import type { McpApiService } from '@/api/mcpApi';

const CALLBACK_PATH = '/oauth/callback';

export type BrowserCallbackLocation = Pick<Location, 'origin' | 'pathname' | 'href'>;
export type BrowserCallbackHistory = Pick<History, 'replaceState'>;
export type BrowserCallbackStorage = Pick<Storage, 'getItem' | 'removeItem'>;
export type BrowserOAuthCallbackApi = Pick<McpApiService, 'completeBrowserOAuth'>;

export async function handleBrowserOAuthCallback(
  api: BrowserOAuthCallbackApi,
  location: BrowserCallbackLocation,
  history: BrowserCallbackHistory,
  _storage?: BrowserCallbackStorage,
  expectedConfigId?: string,
): Promise<'completed' | 'not-callback'> {
  if (location.pathname !== CALLBACK_PATH) return 'not-callback';

  const callbackUrl = new URL(location.href);
  const callbackOrigin = callbackUrl.origin;
  const safeCallbackUrl = new URL(CALLBACK_PATH, location.origin).href;
  history.replaceState(null, '', safeCallbackUrl);
  if (callbackOrigin !== location.origin || callbackUrl.pathname !== CALLBACK_PATH || callbackUrl.hash || !callbackUrl.searchParams.has('state')) {
    throw new Error('OAuth callback was rejected.');
  }

  try {
    await api.completeBrowserOAuth(callbackUrl.href, expectedConfigId);
  } catch {
    throw new Error('OAuth callback could not be completed; please restart authorization.');
  }
  return 'completed';
}
