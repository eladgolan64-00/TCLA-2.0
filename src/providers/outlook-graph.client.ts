// Microsoft Graph API client — authentication and inbox message fetching.
// Uses OAuth2 Delegated flow (Authorization Code + refresh_token).
// One-time setup: visit http://localhost:3000/api/auth/outlook to authorize.

import { config } from '../config';
import { logger } from '../logger';
import { getSetting } from '../services/settings.service';
import { getAccessToken, isAuthorized } from '../services/outlook-token.service';

export interface GraphMessage {
  id: string;
  subject: string;
  body: { content: string; contentType: string };
  from: { emailAddress: { address: string; name: string } };
  toRecipients: Array<{ emailAddress: { address: string; name: string } }>;
  internetMessageId: string;
  conversationId: string;
  internetMessageHeaders: Array<{ name: string; value: string }> | null;
  receivedDateTime: string;
}

interface MessagesPage {
  value: GraphMessage[];
  '@odata.nextLink'?: string;
}

const DEFAULT_LOOKBACK_DAYS = 7;

class OutlookGraphClient {
  isConfigured(): boolean {
    const clientId = getSetting('outlook_client_id') ?? config.outlookClientId;
    const tenantId = getSetting('outlook_tenant_id') ?? config.outlookTenantId;
    return !!(clientId && tenantId && isAuthorized());
  }

  // Fetches all messages received after `since`, following @odata.nextLink pages.
  async fetchNewMessages(since?: Date): Promise<GraphMessage[]> {
    const token     = await getAccessToken();
    const userEmail = getSetting('outlook_user_email') ?? config.outlookUserEmail;

    const filterDate = since
      ? since.toISOString()
      : new Date(Date.now() - DEFAULT_LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();

    const select = [
      'id',
      'subject',
      'body',
      'from',
      'toRecipients',
      'internetMessageId',
      'conversationId',
      'internetMessageHeaders',
      'receivedDateTime',
    ].join(',');

    const params = new URLSearchParams({
      $filter:  `receivedDateTime ge ${filterDate}`,
      $orderby: 'receivedDateTime asc',
      $top:     '50',
      $select:  select,
    });

    // Use /me/ for delegated auth; fall back to /users/{email}/ if email is set
    const base = userEmail
      ? `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(userEmail)}`
      : 'https://graph.microsoft.com/v1.0/me';

    let url: string | undefined = `${base}/messages?${params}`;
    const all: GraphMessage[] = [];

    while (url) {
      const res = await fetch(url, {
        headers: {
          Authorization:    `Bearer ${token}`,
          ConsistencyLevel: 'eventual',
        },
      });

      if (!res.ok) {
        const text = await res.text();
        throw new Error(`Graph messages request failed (${res.status}): ${text}`);
      }

      const page = (await res.json()) as MessagesPage;
      all.push(...page.value);
      url = page['@odata.nextLink'];

      logger.debug('[GRAPH] Fetched message page', {
        count: page.value.length,
        hasNextPage: !!url,
      });
    }

    return all;
  }
}

export const outlookGraphClient = new OutlookGraphClient();
