// Console stub — logs emails instead of sending them.
// Replace with OutlookProvider or SendGridProvider in Phase 2.
// Only this file needs to change; the interface stays the same.

import { EmailProvider, SendEmailParams, SendEmailResult } from './email.interface';
import { logger } from '../logger';

class ConsoleEmailProvider implements EmailProvider {
  readonly name = 'ConsoleEmailProvider';

  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    const messageId = `console_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    logger.info('[EMAIL PROVIDER] Email logged (stub — not actually sent)', {
      provider: this.name,
      messageId,
      to: params.to,
      from: params.from,
      subject: params.subject,
      bodyPreview: `${params.body.slice(0, 120)}${params.body.length > 120 ? '...' : ''}`,
    });

    return { messageId };
  }
}

// Single shared instance — import `emailProvider` everywhere
export const emailProvider: EmailProvider = new ConsoleEmailProvider();
