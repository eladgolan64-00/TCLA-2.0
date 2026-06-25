// Client-side mirror of the server-side plain-text → HTML converter.
// Shows how the email body will look when rendered in an email client.
// Does NOT fetch the real HTML signature from Settings — shows a static placeholder.

interface Props {
  body: string;
  className?: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function plainTextToHtml(text: string): string {
  const paragraphs = text.split(/\n{2,}/);
  return paragraphs
    .map(para => {
      const trimmed = para.trim();
      if (!trimmed) return '';
      const withBr = escapeHtml(trimmed).replace(/\n/g, '<br>');
      return `<p style="margin:0 0 14px 0;font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">${withBr}</p>`;
    })
    .filter(Boolean)
    .join('\n');
}

const SIGNATURE_PLACEHOLDER = `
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
            <span style="color:#e07800;font-weight:bold;">T:</span>&nbsp;+44.203.808.7802<br>
            <span style="color:#e07800;font-weight:bold;">M:</span>&nbsp;+44.204.577.1334
          </td>
          <td style="vertical-align:top;font-size:13px;color:#333333;line-height:1.9;">
            <span style="color:#e07800;font-weight:bold;">E:</span>&nbsp;elad.golan@tamooz.eu<br>
            <span style="color:#e07800;font-weight:bold;">W:</span>&nbsp;<span style="color:#e07800;text-decoration:underline;">www.tamooz.net</span>
          </td>
        </tr>
      </table>
    </td>
  </tr>
</table>`;

export default function EmailPreview({ body, className = '' }: Props) {
  const bodyHtml = plainTextToHtml(body);
  const fullHtml = `${bodyHtml}${SIGNATURE_PLACEHOLDER}`;

  return (
    <div
      className={`bg-white rounded-lg px-5 py-4 text-sm overflow-y-auto max-h-80 ${className}`}
      dangerouslySetInnerHTML={{ __html: fullHtml }}
    />
  );
}
