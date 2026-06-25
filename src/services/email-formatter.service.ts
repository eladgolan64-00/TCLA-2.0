// Converts plain-text email bodies to HTML and appends the configured HTML signature.
// Called in send.service.ts immediately before emailProvider.sendEmail().
// Draft.body always stays plain text — this transform happens only at send time.

import { getSetting } from './settings.service';

export interface FormattedEmail {
  htmlBody: string;
  textBody: string;
}

// ── Default signature (used when signature_html setting is not configured) ────

const DEFAULT_HTML_SIG = `<!-- TCLA-SIG-BEGIN -->
<table cellpadding="0" cellspacing="0" border="0" style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin-top:24px;">
  <tr>
    <td style="padding-bottom:3px;"><strong style="color:#1a1a1a;font-size:18px;">Elad Golan</strong></td>
  </tr>
  <tr>
    <td style="color:#555555;font-size:14px;padding-bottom:4px;">Business Development Manager</td>
  </tr>
  <tr>
    <td style="color:#e07800;font-size:14px;font-weight:bold;padding-bottom:12px;">Tamooz Marketing Communications</td>
  </tr>
  <tr>
    <td height="1" bgcolor="#cccccc" style="background-color:#cccccc;font-size:1px;line-height:1px;">&nbsp;</td>
  </tr>
  <tr>
    <td style="padding-top:10px;">
      <table cellpadding="0" cellspacing="0" border="0">
        <tr>
          <td style="vertical-align:top;padding-right:32px;font-size:13px;color:#333333;line-height:1.9;">
            <span style="color:#e07800;font-weight:bold;">T:</span>&nbsp;<a href="tel:+442038087802" style="color:#333333;text-decoration:none;">+44.203.808.7802</a><br>
            <span style="color:#e07800;font-weight:bold;">M:</span>&nbsp;<a href="tel:+442045771334" style="color:#333333;text-decoration:none;">+44.204.577.1334</a>
          </td>
          <td style="vertical-align:top;font-size:13px;color:#333333;line-height:1.9;">
            <span style="color:#e07800;font-weight:bold;">E:</span>&nbsp;<a href="mailto:elad.golan@tamooz.eu" style="color:#333333;text-decoration:none;">elad.golan@tamooz.eu</a><br>
            <span style="color:#e07800;font-weight:bold;">W:</span>&nbsp;<a href="https://www.tamooz.net" style="color:#e07800;text-decoration:underline;">www.tamooz.net</a>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>
<!-- TCLA-SIG-END -->`;

const DEFAULT_TEXT_SIG = `Best,

Elad Golan
Business Development Manager
Tamooz Marketing Communications

T: +44.203.808.7802
M: +44.204.577.1334
E: elad.golan@tamooz.eu
W: www.tamooz.net`;

// ── Duplicate signature detection ─────────────────────────────────────────────

const SIG_PATTERNS = [
  /\n+best,?\s*\n+elad\s+golan/i,
  /\n+kind regards,?\s*\n+elad/i,
  /\n+regards,?\s*\n+elad\s+golan/i,
  /<!-- TCLA-SIG-BEGIN -->/i,
];

function hasExistingSignature(text: string): boolean {
  return SIG_PATTERNS.some(p => p.test(text));
}

// Strip any trailing plain-text sign-off so we don't end up with a dangling
// "Best, Elad Golan" before the HTML signature block.
const TRAILING_SIGNOFF = /\n+best,?\s*\n+elad\s+golan\s*$/i;

function stripTrailingSignoff(text: string): string {
  return text.replace(TRAILING_SIGNOFF, '');
}

// ── Plain text → email-safe HTML ──────────────────────────────────────────────

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function plainTextToHtml(text: string): string {
  const paragraphs = text.split(/\n{2,}/);
  const htmlParagraphs = paragraphs
    .map(para => {
      const escaped = escapeHtml(para.trim());
      const withBr = escaped.replace(/\n/g, '<br>');
      return `<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">${withBr}</p>`;
    })
    .filter(p => p !== '<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;"></p>');
  return htmlParagraphs.join('\n');
}

// ── Quoted thread builder ─────────────────────────────────────────────────────

export interface ThreadEmail {
  event_type: string;
  subject: string | null;
  body_text: string | null;
  from_email: string | null;
  created_at: Date;
}

export function buildQuotedThreadHtml(events: ThreadEmail[]): string {
  if (events.length === 0) return '';

  // Build from oldest to newest so each email wraps the older one in a nested blockquote —
  // this is the standard Outlook / Gmail thread format that all email clients understand.
  const items = events.map(ev => {
    const from = escapeHtml(ev.from_email ?? (ev.event_type === 'sent' ? 'Elad Golan' : 'Lead'));
    const date = ev.created_at.toLocaleDateString('en-GB', {
      weekday: 'short', day: '2-digit', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
    const subject = escapeHtml(ev.subject ?? '');
    const body = escapeHtml(ev.body_text ?? '').replace(/\n/g, '<br>');

    return `<div style="border-top:1px solid #e0e0e0;margin-top:16px;padding-top:12px;">
  <p style="margin:0 0 8px 0;font-family:Arial,Helvetica,sans-serif;font-size:12px;color:#666666;line-height:1.6;">
    <b>From:</b> ${from}<br>
    <b>Date:</b> ${date}<br>
    <b>Subject:</b> ${subject}
  </p>
  <div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;color:#333333;line-height:1.6;">${body}</div>
</div>`;
  }).join('\n');

  return `<blockquote type="cite" style="margin:16px 0 0 0;padding:0 0 0 14px;border-left:3px solid #cccccc;">
  ${items}
</blockquote>`;
}

// ── Main export ───────────────────────────────────────────────────────────────

export function formatEmailForSend(plainTextBody: string, quotedThreadHtml?: string): FormattedEmail {
  const rawSigHtml = getSetting('signature_html');
  const sigHtml = (rawSigHtml && /<[a-z]/i.test(rawSigHtml)) ? rawSigHtml : DEFAULT_HTML_SIG;
  const sigText = getSetting('signature_text') ?? DEFAULT_TEXT_SIG;

  const alreadySigned = hasExistingSignature(plainTextBody);

  const cleanBody = alreadySigned
    ? stripTrailingSignoff(plainTextBody)
    : plainTextBody;

  const bodyHtml = plainTextToHtml(cleanBody.trim());

  const htmlBody = `<!DOCTYPE html>
<html>
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#ffffff;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff;">
  <tr>
    <td style="padding:24px 24px 0 24px;max-width:600px;">
      ${bodyHtml}
      ${sigHtml}
      ${quotedThreadHtml ?? ''}
    </td>
  </tr>
</table>
</body>
</html>`;

  const textBody = alreadySigned
    ? cleanBody.trim()
    : `${plainTextBody.trim()}\n\n${sigText}`;

  return { htmlBody, textBody };
}
