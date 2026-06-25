// Inbox processing service — fetches messages from Outlook Graph API,
// matches them to leads, classifies event type, and stores EmailEvents.
// Entry point: fetchAndProcessInbox()

import { prisma } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { getSetting } from './settings.service';
import { outlookGraphClient, GraphMessage } from '../providers/outlook-graph.client';

// ─────────────────────────────────────────────────────────────────────────────
// HTML → plain text (no external dependencies)
// ─────────────────────────────────────────────────────────────────────────────

function stripHtml(html: string): string {
  return html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Event type detection — rule-based, no AI
// ─────────────────────────────────────────────────────────────────────────────

type InboxEventType = 'reply' | 'bounce' | 'out_of_office';

function detectEventType(subject: string, fromEmail: string): InboxEventType {
  if (
    /delivery failure|delivery status notification|undeliverable|mail delivery failed|returned mail|non-delivery report/i.test(
      subject
    ) ||
    /^(mailer-daemon|postmaster)@/i.test(fromEmail)
  ) {
    return 'bounce';
  }

  if (
    /out of office|automatic reply|auto.?reply|vacation reply|away from (the )?office/i.test(
      subject
    )
  ) {
    return 'out_of_office';
  }

  return 'reply';
}

// ─────────────────────────────────────────────────────────────────────────────
// Lead matching — 3-priority cascade
// ─────────────────────────────────────────────────────────────────────────────

interface MatchResult {
  leadId: string | null;
  campaignId: string | null;
  matchMethod: string | null;
}

async function matchMessageToLead(msg: GraphMessage): Promise<MatchResult> {
  // Priority 1: conversation_id matches a sent event in the same thread
  const byConversation = await prisma.emailEvent.findFirst({
    where: { conversation_id: msg.conversationId, event_type: 'sent' },
    orderBy: { created_at: 'desc' },
  });
  if (byConversation?.lead_id) {
    return {
      leadId: byConversation.lead_id,
      campaignId: byConversation.campaign_id ?? null,
      matchMethod: 'conversation_id',
    };
  }

  // Priority 2: In-Reply-To / References header matches a sent event's provider_message_id
  const inReplyTo = msg.internetMessageHeaders
    ?.find((h) => h.name.toLowerCase() === 'in-reply-to')
    ?.value?.trim();
  const references = msg.internetMessageHeaders?.find(
    (h) => h.name.toLowerCase() === 'references'
  )?.value;

  const refIds: string[] = [];
  if (inReplyTo) refIds.push(inReplyTo);
  if (references) {
    refIds.push(...references.split(/\s+/).filter(Boolean));
  }

  if (refIds.length > 0) {
    const byMessageId = await prisma.emailEvent.findFirst({
      where: {
        event_type: 'sent',
        OR: refIds.map((id) => ({ provider_message_id: id })),
      },
      orderBy: { created_at: 'desc' },
    });
    if (byMessageId?.lead_id) {
      return {
        leadId: byMessageId.lead_id,
        campaignId: byMessageId.campaign_id ?? null,
        matchMethod: 'message_id_reply',
      };
    }
  }

  // Priority 3: sender email matches a lead's email address
  const lead = await prisma.lead.findUnique({
    where: { email: msg.from.emailAddress.address.toLowerCase() },
  });
  if (lead) {
    // Priorities 1 and 2 carry campaign context from a matched sent event; Priority 3 does not.
    // Resolve campaign_id from the lead's most recent active CampaignLead so downstream
    // draft generation is not blocked by a null campaign_id.
    const activeCampaignLead = await prisma.campaignLead.findFirst({
      where: {
        lead_id: lead.id,
        campaign: { status: 'active' },
      },
      orderBy: { updated_at: 'desc' },
      select: { campaign_id: true },
    });

    if (activeCampaignLead) {
      logger.info('[INBOX] Priority 3 match — campaign_id resolved from active CampaignLead', {
        leadId: lead.id,
        campaignId: activeCampaignLead.campaign_id,
      });
    } else {
      logger.info('[INBOX] Priority 3 match — no active CampaignLead found, campaign_id will be null', {
        leadId: lead.id,
      });
    }

    return {
      leadId: lead.id,
      campaignId: activeCampaignLead?.campaign_id ?? null,
      matchMethod: 'sender_email',
    };
  }

  return { leadId: null, campaignId: null, matchMethod: null };
}

// ─────────────────────────────────────────────────────────────────────────────
// Process a single message
// ─────────────────────────────────────────────────────────────────────────────

interface ProcessResult {
  outcome: 'stored' | 'duplicate';
  matched: boolean;
}

async function processMessage(msg: GraphMessage): Promise<ProcessResult> {
  // Deduplication — skip if already stored
  const existing = await prisma.emailEvent.findUnique({
    where: { internet_message_id: msg.internetMessageId },
  });
  if (existing) {
    logger.debug('[INBOX] Duplicate — skipping', { internetMessageId: msg.internetMessageId });
    return { outcome: 'duplicate', matched: false };
  }

  const { leadId, campaignId, matchMethod } = await matchMessageToLead(msg);
  const eventType = detectEventType(msg.subject, msg.from.emailAddress.address);

  const bodyText =
    msg.body.contentType.toLowerCase() === 'html'
      ? stripHtml(msg.body.content)
      : msg.body.content;

  const toEmail = msg.toRecipients[0]?.emailAddress.address ?? null;
  const referencesHeader =
    msg.internetMessageHeaders?.find((h) => h.name.toLowerCase() === 'references')?.value ?? null;

  await prisma.emailEvent.create({
    data: {
      lead_id: leadId,
      campaign_id: campaignId,
      event_type: eventType,
      subject: msg.subject,
      body_text: bodyText,
      from_email: msg.from.emailAddress.address,
      to_email: toEmail,
      internet_message_id: msg.internetMessageId,
      conversation_id: msg.conversationId,
      references_header: referencesHeader,
    },
  });

  if (leadId) {
    logger.info('[INBOX] Message matched and stored', {
      internetMessageId: msg.internetMessageId,
      leadId,
      campaignId,
      matchMethod,
      eventType,
    });
  } else {
    logger.info('[INBOX] Unmatched message stored', {
      internetMessageId: msg.internetMessageId,
      fromEmail: msg.from.emailAddress.address,
      subject: msg.subject,
      eventType,
    });
  }

  return { outcome: 'stored', matched: leadId !== null };
}

// ─────────────────────────────────────────────────────────────────────────────
// Public entry point
// ─────────────────────────────────────────────────────────────────────────────

export interface InboxSyncStats {
  processed: number;
  matched: number;
  unmatched: number;
  skipped: number;
  failed: number;
}

export async function fetchAndProcessInbox(): Promise<InboxSyncStats> {
  const stats: InboxSyncStats = {
    processed: 0,
    matched: 0,
    unmatched: 0,
    skipped: 0,
    failed: 0,
  };

  if (!outlookGraphClient.isConfigured()) {
    logger.info('[INBOX] Outlook not configured — skipping inbox sync');
    return stats;
  }

  const account = (getSetting('outlook_user_email') ?? config.outlookUserEmail)!;
  const checkpoint = await prisma.inboxCheckpoint.findUnique({ where: { account } });
  const since = checkpoint?.last_fetched_at ?? undefined;

  logger.info('[INBOX] Starting inbox sync', {
    account,
    since: since?.toISOString() ?? 'default lookback (7 days)',
  });

  let messages: GraphMessage[];
  try {
    messages = await outlookGraphClient.fetchNewMessages(since);
  } catch (err) {
    logger.error('[INBOX] Failed to fetch messages from Graph API', {
      error: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }

  logger.info('[INBOX] Fetched messages from Graph API', { count: messages.length });

  let newestReceivedAt: Date | null = null;

  for (const msg of messages) {
    try {
      const result = await processMessage(msg);

      if (result.outcome === 'duplicate') {
        stats.skipped++;
      } else {
        stats.processed++;
        if (result.matched) {
          stats.matched++;
        } else {
          stats.unmatched++;
        }
      }

      // Track the newest message date to update the checkpoint
      const receivedAt = new Date(msg.receivedDateTime);
      if (!newestReceivedAt || receivedAt > newestReceivedAt) {
        newestReceivedAt = receivedAt;
      }
    } catch (err) {
      logger.error('[INBOX] Failed to process message', {
        internetMessageId: msg.internetMessageId,
        error: err instanceof Error ? err.message : String(err),
      });
      stats.failed++;
    }
  }

  // Advance checkpoint to the newest processed message so next run starts here.
  // Even if some messages failed, we advance — they'll be skipped via dedup on retry.
  if (newestReceivedAt) {
    await prisma.inboxCheckpoint.upsert({
      where: { account },
      create: { account, last_fetched_at: newestReceivedAt },
      update: { last_fetched_at: newestReceivedAt },
    });
    logger.info('[INBOX] Checkpoint updated', {
      account,
      lastFetchedAt: newestReceivedAt.toISOString(),
    });
  }

  logger.info('[INBOX] Sync complete', stats);
  return stats;
}
