// OAuth2 Authorization Code flow for Microsoft Graph (Delegated permissions).
// One-time login: user visits /api/auth/outlook → signs in → tokens stored in DB.
// Subsequent calls auto-refresh the access_token via the stored refresh_token.
//
// Required Azure AD app setup:
//   - Platform: Web, Redirect URI: http://localhost:3000/api/auth/outlook/callback
//   - Delegated permissions: Mail.Read, Mail.Send, offline_access (already configured)

import { config } from '../config';
import { getSetting, storeSetting } from './settings.service';
import { logger } from '../logger';

const SCOPES = ['Mail.Read', 'Mail.Send', 'offline_access'];

const KEY_ACCESS_TOKEN  = 'outlook_access_token';
const KEY_REFRESH_TOKEN = 'outlook_refresh_token';
const KEY_EXPIRES_AT    = 'outlook_token_expires_at';

const REDIRECT_URI =
  process.env.OUTLOOK_REDIRECT_URI ?? 'http://localhost:3000/api/auth/outlook/callback';

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

function resolvedConfig() {
  return {
    clientId:     getSetting('outlook_client_id')     ?? config.outlookClientId,
    clientSecret: getSetting('outlook_client_secret') ?? config.outlookClientSecret,
    tenantId:     getSetting('outlook_tenant_id')     ?? config.outlookTenantId,
  };
}

export function isOAuthConfigured(): boolean {
  const c = resolvedConfig();
  return !!(c.clientId && c.clientSecret && c.tenantId);
}

// True once the user has completed the one-time login and a refresh_token is stored.
export function isAuthorized(): boolean {
  return !!getSetting(KEY_REFRESH_TOKEN);
}

export function getAuthUrl(): string {
  const c = resolvedConfig();
  const params = new URLSearchParams({
    client_id:     c.clientId!,
    response_type: 'code',
    redirect_uri:  REDIRECT_URI,
    scope:         SCOPES.join(' '),
    response_mode: 'query',
  });
  return `https://login.microsoftonline.com/${c.tenantId}/oauth2/v2.0/authorize?${params}`;
}

// Called by the /callback route after Microsoft redirects back with a code.
export async function handleCallback(code: string): Promise<void> {
  const c = resolvedConfig();
  const body = new URLSearchParams({
    client_id:     c.clientId!,
    client_secret: c.clientSecret!,
    code,
    redirect_uri:  REDIRECT_URI,
    grant_type:    'authorization_code',
  });

  const tokens = await postToken(c.tenantId!, body);
  await storeTokens(tokens);
  logger.info('[OAUTH] Outlook authorization successful — tokens stored');
}

// Returns a valid access_token, refreshing automatically if it has expired.
export async function getAccessToken(): Promise<string> {
  const expiresAt   = Number(getSetting(KEY_EXPIRES_AT) ?? '0');
  const accessToken = getSetting(KEY_ACCESS_TOKEN);

  if (accessToken && Date.now() < expiresAt - 60_000) {
    return accessToken;
  }

  const refreshToken = getSetting(KEY_REFRESH_TOKEN);
  if (!refreshToken) {
    throw new Error(
      'Outlook not authorized — open http://localhost:3000/api/auth/outlook in your browser to connect'
    );
  }

  logger.debug('[OAUTH] Access token expired — refreshing via refresh_token');
  const c = resolvedConfig();
  const body = new URLSearchParams({
    client_id:     c.clientId!,
    client_secret: c.clientSecret!,
    refresh_token: refreshToken,
    grant_type:    'refresh_token',
    scope:         SCOPES.join(' '),
  });

  const tokens = await postToken(c.tenantId!, body);
  await storeTokens(tokens);
  logger.debug('[OAUTH] Access token refreshed successfully');
  return tokens.access_token;
}

async function postToken(tenantId: string, body: URLSearchParams): Promise<TokenResponse> {
  const res = await fetch(
    `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }
  );

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`OAuth token request failed (${res.status}): ${text}`);
  }

  return res.json() as Promise<TokenResponse>;
}

async function storeTokens(tokens: TokenResponse): Promise<void> {
  const expiresAt = Date.now() + tokens.expires_in * 1000;
  await storeSetting(KEY_ACCESS_TOKEN, tokens.access_token, true);
  await storeSetting(KEY_EXPIRES_AT,   String(expiresAt),   false);
  if (tokens.refresh_token) {
    await storeSetting(KEY_REFRESH_TOKEN, tokens.refresh_token, true);
  }
}
