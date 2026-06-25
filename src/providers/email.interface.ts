// EmailProvider is the only interface the rest of the system talks to.
// Swap implementations (Outlook Graph, SendGrid, etc.) by replacing the
// export in console.provider.ts — no other files need to change.

export interface SendEmailParams {
  to: string;
  from: string;
  subject: string;
  body: string;
  htmlBody?: string; // if present, the provider sends HTML; body is kept for audit logging
}

export interface SendEmailResult {
  messageId: string;
  conversationId?: string;
}

export interface EmailProvider {
  readonly name: string;
  sendEmail(params: SendEmailParams): Promise<SendEmailResult>;
}
