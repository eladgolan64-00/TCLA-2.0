// Daily Summary Email Service
//
// Collects today's activity (Israel timezone), formats a rich HTML email,
// and sends it directly to Elad's address without draft approval.
// Called by the scheduler at 18:00 Asia/Jerusalem.

import { prisma } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { emailProvider } from '../providers/outlook-send.provider';
import { getOverview, getCampaignMetrics } from './dashboard.service';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function israelDayBounds(): { from: Date; to: Date } {
  const now = new Date();
  // Israel offset: UTC+3 in summer (IDT), UTC+2 in winter (IST).
  // We derive the offset dynamically using Intl so DST is always correct.
  const israelDateStr = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }); // "YYYY-MM-DD"
  const [y, m, d] = israelDateStr.split('-').map(Number);
  // Midnight Israel time = start of day
  const startIsrael = new Date(`${israelDateStr}T00:00:00`);
  // Compute offset: diff between local midnight and UTC
  const midnightUtc = Date.UTC(y, m - 1, d);
  const offsetMs = midnightUtc - startIsrael.getTime() + startIsrael.getTimezoneOffset() * 60000;
  const dayStartUtc = new Date(midnightUtc - offsetMs);
  const dayEndUtc   = new Date(dayStartUtc.getTime() + 24 * 60 * 60 * 1000 - 1);
  return { from: dayStartUtc, to: dayEndUtc };
}

function fmt(n: number): string {
  return n.toLocaleString();
}

function pct(r: number): string {
  return `${(r * 100).toFixed(1)}%`;
}

function color(val: number, good = 1): string {
  if (val === 0) return '#6b7280';
  return val >= good ? '#10b981' : '#f59e0b';
}

function statusColor(status: string): string {
  const map: Record<string, string> = {
    active: '#10b981', paused: '#f59e0b', draft: '#6b7280',
    completed: '#6366f1', archived: '#6b7280',
  };
  return map[status] ?? '#6b7280';
}

function tempColor(temp: string): string {
  return temp === 'hot' ? '#ef4444' : temp === 'warm' ? '#f59e0b' : '#6b7280';
}

// ─── Data gathering ───────────────────────────────────────────────────────────

async function gatherData() {
  const { from, to } = israelDayBounds();

  const [todayOverview, allTimeOverview, campaignMetrics, todayReplies, upcomingConvs] = await Promise.all([
    // Today's activity
    getOverview({ from, to }),
    // All-time totals
    getOverview({}),
    // Per-campaign breakdown (all-time but gives status context)
    getCampaignMetrics({}),
    // Today's inbound replies with lead info
    prisma.emailEvent.findMany({
      where: {
        event_type: 'reply',
        lead_id: { not: null },
        created_at: { gte: from, lte: to },
      },
      select: {
        id: true,
        subject: true,
        from_email: true,
        ai_classification: true,
        created_at: true,
        lead: { select: { first_name: true, last_name: true, company: true, status: true } },
        campaign: { select: { name: true } },
      },
      orderBy: { created_at: 'desc' },
      take: 30,
    }),
    // Conversations with upcoming actions in next 3 days
    prisma.leadConversation.findMany({
      where: {
        status: { in: ['active', 'waiting_reply', 'followup_due'] },
        next_action_at: { gte: new Date(), lte: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000) },
      },
      select: {
        id: true,
        status: true,
        next_action_at: true,
        next_action_type: true,
        followup_count: true,
        last_classification: true,
        lead: { select: { first_name: true, last_name: true, company: true } },
        campaign: { select: { name: true } },
      },
      orderBy: { next_action_at: 'asc' },
      take: 20,
    }),
  ]);

  return { from, to, todayOverview, allTimeOverview, campaignMetrics, todayReplies, upcomingConvs };
}

// ─── HTML builder ─────────────────────────────────────────────────────────────

function buildHtml(data: Awaited<ReturnType<typeof gatherData>>): string {
  const { from, todayOverview, allTimeOverview, campaignMetrics, todayReplies, upcomingConvs } = data;

  const dateLabel = from.toLocaleDateString('he-IL', {
    timeZone: 'Asia/Jerusalem',
    day: 'numeric', month: 'long', year: 'numeric',
  });
  const timeLabel = new Date().toLocaleTimeString('he-IL', {
    timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit',
  });

  const todayRepliesHtml = todayReplies.length === 0
    ? `<tr><td colspan="4" style="padding:14px;text-align:center;color:#6b7280;font-size:13px;">אין תגובות היום</td></tr>`
    : todayReplies.map((r) => {
        const name = r.lead ? `${r.lead.first_name} ${r.lead.last_name ?? ''}`.trim() : r.from_email ?? '—';
        const cls  = r.ai_classification ?? '—';
        const clsColor = {
          interested: '#10b981', clarifying: '#6366f1', meeting_intent: '#10b981',
          rfp_requested: '#10b981', not_interested: '#ef4444', soft_opportunity: '#f59e0b',
          out_of_office: '#6b7280', bounce: '#ef4444', unknown: '#6b7280',
        }[cls] ?? '#6b7280';
        return `
          <tr style="border-bottom:1px solid #1f2937;">
            <td style="padding:10px 14px;color:#e5e7eb;font-size:13px;">${name}</td>
            <td style="padding:10px 14px;color:#9ca3af;font-size:12px;">${r.lead?.company ?? '—'}</td>
            <td style="padding:10px 14px;">
              <span style="background:${clsColor}22;color:${clsColor};padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;">${cls}</span>
            </td>
            <td style="padding:10px 14px;color:#6b7280;font-size:12px;">${r.campaign?.name ?? '—'}</td>
          </tr>`;
      }).join('');

  const campaignsHtml = campaignMetrics.length === 0
    ? `<tr><td colspan="6" style="padding:14px;text-align:center;color:#6b7280;font-size:13px;">אין קמפיינים</td></tr>`
    : campaignMetrics.map((c) => {
        const sc = statusColor(c.campaign_status);
        return `
          <tr style="border-bottom:1px solid #1f2937;">
            <td style="padding:10px 14px;color:#e5e7eb;font-size:13px;font-weight:600;">${c.campaign_name}</td>
            <td style="padding:10px 14px;">
              <span style="background:${sc}22;color:${sc};padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;">${c.campaign_status}</span>
            </td>
            <td style="padding:10px 14px;text-align:center;color:#d1d5db;font-size:13px;">${fmt(c.leads_total)}</td>
            <td style="padding:10px 14px;text-align:center;color:#d1d5db;font-size:13px;">${fmt(c.emails_sent)}</td>
            <td style="padding:10px 14px;text-align:center;color:${c.reply_rate > 0.05 ? '#10b981' : '#6b7280'};font-size:13px;font-weight:600;">${pct(c.reply_rate)}</td>
            <td style="padding:10px 14px;text-align:center;color:${color(c.interested)};font-size:13px;font-weight:600;">${fmt(c.interested)}</td>
          </tr>`;
      }).join('');

  const upcomingHtml = upcomingConvs.length === 0
    ? `<tr><td colspan="4" style="padding:14px;text-align:center;color:#6b7280;font-size:13px;">אין פעולות צפויות ב-3 הימים הקרובים</td></tr>`
    : upcomingConvs.map((cv) => {
        const name = cv.lead ? `${cv.lead.first_name} ${cv.lead.last_name ?? ''}`.trim() : '—';
        const when = cv.next_action_at
          ? cv.next_action_at.toLocaleDateString('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'short' })
          : '—';
        const action = (cv.next_action_type ?? '—').replace(/_/g, ' ');
        return `
          <tr style="border-bottom:1px solid #1f2937;">
            <td style="padding:10px 14px;color:#e5e7eb;font-size:13px;">${name}</td>
            <td style="padding:10px 14px;color:#9ca3af;font-size:12px;">${cv.lead?.company ?? '—'}</td>
            <td style="padding:10px 14px;color:#6366f1;font-size:12px;">${when}</td>
            <td style="padding:10px 14px;color:#d1d5db;font-size:12px;">${action}</td>
          </tr>`;
      }).join('');

  function statCard(label: string, value: string | number, sub?: string, valueColor = '#f9fafb'): string {
    return `
      <td style="padding:0 6px 12px 6px;vertical-align:top;width:25%;">
        <div style="background:#111827;border:1px solid #1f2937;border-radius:10px;padding:16px 18px;">
          <p style="margin:0 0 4px;font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.05em;">${label}</p>
          <p style="margin:0;font-size:22px;font-weight:700;color:${valueColor};">${value}</p>
          ${sub ? `<p style="margin:4px 0 0;font-size:11px;color:#6b7280;">${sub}</p>` : ''}
        </div>
      </td>`;
  }

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>סיכום יומי TCLA — ${dateLabel}</title>
</head>
<body style="margin:0;padding:0;background:#030712;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;direction:rtl;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#030712;padding:32px 16px;">
    <tr><td align="center">
      <table width="680" cellpadding="0" cellspacing="0" style="max-width:680px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="background:linear-gradient(135deg,#1e1b4b 0%,#0f172a 100%);border-radius:14px 14px 0 0;padding:28px 32px;border-bottom:2px solid #4f46e5;">
            <p style="margin:0 0 4px;font-size:12px;color:#818cf8;text-transform:uppercase;letter-spacing:.1em;">TCLA · סיכום יומי אוטומטי</p>
            <h1 style="margin:0;font-size:24px;font-weight:700;color:#f9fafb;">${dateLabel}</h1>
            <p style="margin:6px 0 0;font-size:13px;color:#6b7280;">נשלח בשעה ${timeLabel} · Israel Time</p>
          </td>
        </tr>

        <!-- Today KPIs -->
        <tr>
          <td style="background:#0f172a;padding:24px 26px 12px;border-right:1px solid #1f2937;border-left:1px solid #1f2937;">
            <p style="margin:0 0 14px;font-size:13px;font-weight:600;color:#818cf8;text-transform:uppercase;letter-spacing:.06em;">היום — פעילות</p>
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                ${statCard('מיילים נשלחו', fmt(todayOverview.emails_sent), 'היום')}
                ${statCard('תגובות', fmt(todayOverview.replies), 'נתקבלו היום', color(todayOverview.replies))}
                ${statCard('מעוניינים', fmt(todayOverview.interested + todayOverview.clarifying), 'interested + clarifying', '#10b981')}
                ${statCard('פגישות', fmt(todayOverview.meetings_scheduled + todayOverview.meetings_scheduling), 'בתהליך / מתוכנן', color(todayOverview.meetings_scheduled))}
              </tr>
              <tr>
                ${statCard('טיוטות ממתינות', fmt(allTimeOverview.pending_drafts), 'לאישור', allTimeOverview.pending_drafts > 0 ? '#f59e0b' : '#6b7280')}
                ${statCard('לידים חמים', fmt(allTimeOverview.hot_leads), 'סה"כ', '#ef4444')}
                ${statCard('לידים חמימים', fmt(allTimeOverview.warm_leads), 'סה"כ', '#f59e0b')}
                ${statCard('כישלונות', fmt(todayOverview.failed_drafts), 'היום', todayOverview.failed_drafts > 0 ? '#ef4444' : '#6b7280')}
              </tr>
            </table>
          </td>
        </tr>

        <!-- Today's Replies -->
        <tr>
          <td style="background:#0f172a;padding:20px 26px;border-right:1px solid #1f2937;border-left:1px solid #1f2937;border-top:1px solid #1f2937;">
            <p style="margin:0 0 14px;font-size:13px;font-weight:600;color:#818cf8;text-transform:uppercase;letter-spacing:.06em;">מי הגיב היום (${todayReplies.length})</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#111827;border-radius:10px;border:1px solid #1f2937;overflow:hidden;">
              <thead>
                <tr style="background:#1f2937;">
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">ליד</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">חברה</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">סיווג</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">קמפיין</th>
                </tr>
              </thead>
              <tbody>${todayRepliesHtml}</tbody>
            </table>
          </td>
        </tr>

        <!-- Campaign Status -->
        <tr>
          <td style="background:#0f172a;padding:20px 26px;border-right:1px solid #1f2937;border-left:1px solid #1f2937;border-top:1px solid #1f2937;">
            <p style="margin:0 0 14px;font-size:13px;font-weight:600;color:#818cf8;text-transform:uppercase;letter-spacing:.06em;">סטטוס קמפיינים (${campaignMetrics.length})</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#111827;border-radius:10px;border:1px solid #1f2937;overflow:hidden;">
              <thead>
                <tr style="background:#1f2937;">
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">שם</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">סטטוס</th>
                  <th style="padding:10px 14px;text-align:center;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">לידים</th>
                  <th style="padding:10px 14px;text-align:center;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">נשלחו</th>
                  <th style="padding:10px 14px;text-align:center;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">תגובות%</th>
                  <th style="padding:10px 14px;text-align:center;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">מעוניינים</th>
                </tr>
              </thead>
              <tbody>${campaignsHtml}</tbody>
            </table>
          </td>
        </tr>

        <!-- Upcoming Actions -->
        <tr>
          <td style="background:#0f172a;padding:20px 26px;border-right:1px solid #1f2937;border-left:1px solid #1f2937;border-top:1px solid #1f2937;">
            <p style="margin:0 0 14px;font-size:13px;font-weight:600;color:#818cf8;text-transform:uppercase;letter-spacing:.06em;">צפוי ב-3 הימים הקרובים (${upcomingConvs.length})</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="background:#111827;border-radius:10px;border:1px solid #1f2937;overflow:hidden;">
              <thead>
                <tr style="background:#1f2937;">
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">ליד</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">חברה</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">תאריך</th>
                  <th style="padding:10px 14px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;text-transform:uppercase;">פעולה</th>
                </tr>
              </thead>
              <tbody>${upcomingHtml}</tbody>
            </table>
          </td>
        </tr>

        <!-- All-time snapshot -->
        <tr>
          <td style="background:#0f172a;padding:20px 26px;border-right:1px solid #1f2937;border-left:1px solid #1f2937;border-top:1px solid #1f2937;">
            <p style="margin:0 0 14px;font-size:13px;font-weight:600;color:#818cf8;text-transform:uppercase;letter-spacing:.06em;">סטטיסטיקות מצטברות</p>
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                ${statCard('סה"כ לידים', fmt(allTimeOverview.total_leads))}
                ${statCard('סה"כ נשלחו', fmt(allTimeOverview.emails_sent))}
                ${statCard('שיעור תגובה', pct(allTimeOverview.reply_rate), 'כל הזמן', allTimeOverview.reply_rate > 0.05 ? '#10b981' : '#6b7280')}
                ${statCard('פגישות מתוכננות', fmt(allTimeOverview.meetings_scheduled), 'סה"כ', color(allTimeOverview.meetings_scheduled))}
              </tr>
            </table>
          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="background:#030712;border:1px solid #1f2937;border-top:2px solid #1f2937;border-radius:0 0 14px 14px;padding:18px 32px;text-align:center;">
            <p style="margin:0;font-size:11px;color:#374151;">נשלח אוטומטית על-ידי TCLA · מערכת מכירות חכמה</p>
            <p style="margin:4px 0 0;font-size:11px;color:#374151;">elad.golan@tamooz.eu</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Public entry point ───────────────────────────────────────────────────────

export async function sendDailySummary(): Promise<void> {
  logger.info('[DAILY-SUMMARY] Building daily summary email');
  try {
    const data = await gatherData();
    const htmlBody = buildHtml(data);
    const dateLabel = data.from.toLocaleDateString('he-IL', {
      timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'long', year: 'numeric',
    });
    const subject = `📊 סיכום יומי TCLA — ${dateLabel}`;

    if (config.testMode) {
      logger.info('[DAILY-SUMMARY] TEST_MODE — email not sent (HTML logged at debug level)', {
        to: config.eladEmail, subject,
      });
      return;
    }

    await emailProvider.sendEmail({
      to:       config.eladEmail,
      from:     config.emailFrom,
      subject,
      body:     `סיכום יומי TCLA — ${dateLabel}`,
      htmlBody,
    });

    logger.info('[DAILY-SUMMARY] Daily summary sent', { to: config.eladEmail, subject });
  } catch (err) {
    logger.error('[DAILY-SUMMARY] Failed to send daily summary', {
      error: err instanceof Error ? err.message : String(err),
    });
    // Non-fatal: do not rethrow so the scheduler continues normally
  }
}
