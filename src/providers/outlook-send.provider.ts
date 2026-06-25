// Outlook Graph API email sender — Delegated (OAuth2) flow.
// Uses the same access_token managed by outlook-token.service.ts.
// Falls back to console stub with a warning if the user hasn't authorized yet.

import { EmailProvider, SendEmailParams, SendEmailResult } from './email.interface';
import { logger } from '../logger';
import { config } from '../config';
import { getSetting } from '../services/settings.service';
import { getAccessToken, isAuthorized } from '../services/outlook-token.service';

interface CreatedMessage {
  id: string;
  internetMessageId: string;
  conversationId: string;
}

class OutlookSendProvider implements EmailProvider {
  readonly name = 'OutlookSendProvider';

  isConfigured(): boolean {
    return isAuthorized();
  }

  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    if (!this.isConfigured()) {
      const messageId = `console_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
      logger.warn(
        '[EMAIL PROVIDER] Outlook not authorized — email NOT sent. ' +
        'Visit http://localhost:3000/api/auth/outlook to connect.',
        { to: params.to, subject: params.subject, messageId }
      );
      return { messageId };
    }

    const token     = await getAccessToken();
    const userEmail = getSetting('outlook_user_email') ?? config.outlookUserEmail;

    const base = userEmail
      ? `https://graph.microsoft.com/v1.0/users/${encodeURIComponent(userEmail)}`
      : 'https://graph.microsoft.com/v1.0/me';

    // Step 1: Create the message as a draft
    const createRes = await fetch(`${base}/messages`, {
      method: 'POST',
      headers: {
        Authorization:  `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        subject: params.subject,
        body:    params.htmlBody
          ? { contentType: 'HTML', content: params.htmlBody }
          : { contentType: 'Text', content: params.body },
        toRecipients: [{ emailAddress: { address: params.to } }],
      }),
    });

    if (!createRes.ok) {
      const text = await createRes.text();
      throw new Error(`Graph create message failed (${createRes.status}): ${text}`);
    }

    const created = (await createRes.json()) as CreatedMessage;

    // Step 2: Send the draft
    const sendRes = await fetch(`${base}/messages/${created.id}/send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });

    if (!sendRes.ok) {
      const text = await sendRes.text();
      // Clean up orphaned draft so it doesn't sit in the Drafts folder
      await fetch(`${base}/messages/${created.id}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => undefined);
      throw new Error(`Graph send message failed (${sendRes.status}): ${text}`);
    }

    // internetMessageId = SMTP Message-ID header, used for reply matching via In-Reply-To
    const messageId = created.internetMessageId || created.id;

    logger.info('[GRAPH SEND] Email sent via Outlook Graph (delegated)', {
      provider: this.name,
      to: params.to,
      subject: params.subject,
      messageId,
      conversationId: created.conversationId,
    });

    return { messageId, conversationId: created.conversationId };
  }
}

export const emailProvider: EmailProvider = new OutlookSendProvider();
