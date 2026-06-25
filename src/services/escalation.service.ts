// Escalation Service — Phase 8
//
// Handles two flows:
//   1. sendEscalationEmail(conversationId, reason)
//      Sends an internal email to Elad when a conversation needs human attention.
//      Bypasses the Draft approval flow — sent directly via emailProvider.
//      Stores the Outlook conversation_id in EscalationEmail so replies can be matched.
//
//   2. processEscalationReplies()
//      Scans the inbox for replies from Elad's email that match known escalations.
//      Parses his intent (stop / send_followup / remind / nurture / reopen / call).
//      Executes the decision against the LeadConversation.

import { prisma } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { emailProvider } from '../providers/outlook-send.provider';
import { cancelPendingFollowupAttempts } from './conversation.service';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type EladAction = 'stop' | 'send_followup' | 'remind' | 'nurture' | 'reopen' | 'call' | 'unknown';

interface EladDecision {
  action: EladAction;
  days?: number; // only for 'remind'
}

// ─────────────────────────────────────────────────────────────────────────────
// Reason labels (human-readable for email body)
// ─────────────────────────────────────────────────────────────────────────────

const REASON_LABELS: Record<string, string> = {
  max_followups_reached:  'All follow-up attempts were used with no reply from the lead.',
  elad_reminder_due:      'This lead was marked as a soft opportunity. The scheduled reminder period has elapsed.',
  meeting_stuck:          'Meeting scheduling appears stuck after multiple follow-up attempts.',
  rfp_stuck:              'RFP request was received but no progress was made after follow-up attempts.',
  ooo_expired:            'Out-of-office follow-up date has passed with no further reply.',
  high_value_exhausted:   'High-value conversation reached exhausted state.',
};

function reasonLabel(reason: string): string {
  return REASON_LABELS[reason] ?? reason;
}

// ─────────────────────────────────────────────────────────────────────────────
// Recommended next actions per classification
// ─────────────────────────────────────────────────────────────────────────────

function recommendedActions(classification: string | null): string {
  switch (classification) {
    case 'meeting_intent':
      return `- Send one final personal follow-up\n- Call the lead directly\n- Stop follow-up`;
    case 'rfp_requested':
      return `- Send one final follow-up referencing the RFP request\n- Call to confirm receipt\n- Stop follow-up`;
    case 'interested':
      return `- Send one last brief follow-up\n- Remind in 30/60 days\n- Stop follow-up`;
    case 'clarifying':
      return `- Send one more reply addressing their question\n- Stop follow-up`;
    case 'soft_opportunity':
      return `- Move to nurture (remind in 60–90 days)\n- Send one more touch\n- Stop follow-up`;
    case 'out_of_office':
      return `- Send a follow-up now that OOO has expired\n- Remind in 14 days\n- Stop follow-up`;
    default:
      return `- Send one final follow-up\n- Remind in 30/60/90 days\n- Stop follow-up`;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Format date for email
// ─────────────────────────────────────────────────────────────────────────────

function fmtDate(d: Date | null | undefined): string {
  if (!d) return 'Never';
  return d.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
}

// ─────────────────────────────────────────────────────────────────────────────
// Build escalation email content
// ─────────────────────────────────────────────────────────────────────────────

function buildEscalationEmail(opts: {
  conv: {
    id: string;
    status: string;
    last_classification: string | null;
    last_outbound_at: Date | null;
    last_inbound_at: Date | null;
    followup_count: number;
  };
  lead: { first_name: string; last_name: string | null; email: string; company: string; status: string };
  campaignName: string | null;
  reason: string;
}): { subject: string; body: string } {
  const { conv, lead, campaignName, reason } = opts;
  const fullName = `${lead.first_name}${lead.last_name ? ' ' + lead.last_name : ''}`;
  const convTag  = `[ESC-${conv.id.slice(-8).toUpperCase()}]`;

  const subject = `[TCLA Follow-up Needed] ${fullName} @ ${lead.company} ${convTag}`;

  const body = `Hi Elad,

A conversation requires your attention. ${reasonLabel(reason)}

─────────────────────────────
LEAD DETAILS
─────────────────────────────
Name:               ${fullName}
Email:              ${lead.email}
Company:            ${lead.company}
Current CRM Status: ${lead.status}

─────────────────────────────
CONVERSATION DETAILS
─────────────────────────────
Campaign:           ${campaignName ?? 'N/A'}
Conversation Status: ${conv.status}
Last Classification: ${conv.last_classification ?? 'None'}
Last Outbound:      ${fmtDate(conv.last_outbound_at)}
Last Inbound:       ${fmtDate(conv.last_inbound_at)}
Follow-up Attempts: ${conv.followup_count}

─────────────────────────────
REASON FOR ESCALATION
─────────────────────────────
${reasonLabel(reason)}

─────────────────────────────
RECOMMENDED NEXT ACTIONS
─────────────────────────────
${recommendedActions(conv.last_classification)}

─────────────────────────────
HOW TO RESPOND
─────────────────────────────
Simply reply to this email with one of:
  • "stop" — close the conversation, no more follow-ups
  • "send one last follow-up" — create one more draft for your approval
  • "remind me in X days/weeks/months" — schedule a reminder
  • "move to nurture" — pause for 90 days
  • "reopen" — restart the follow-up lifecycle
  • "call them" — log a call recommendation

Reference: Conversation ID ${conv.id}

—
TCLA Automated Sales System`;

  return { subject, body };
}

// ─────────────────────────────────────────────────────────────────────────────
// sendEscalationEmail — public entry point for conversation.service
// ─────────────────────────────────────────────────────────────────────────────

export async function sendEscalationEmail(conversationId: string, reason: string): Promise<void> {
  const conv = await prisma.leadConversation.findUnique({
    where: { id: conversationId },
    include: {
      lead: { select: { first_name: true, last_name: true, email: true, company: true, status: true } },
      campaign: { select: { name: true } },
    },
  });

  if (!conv || !conv.lead) {
    logger.error('[ESCALATION] Conversation or lead not found', { conversationId });
    return;
  }

  const { subject, body } = buildEscalationEmail({
    conv,
    lead: conv.lead,
    campaignName: conv.campaign?.name ?? null,
    reason,
  });

  let messageId: string | undefined;
  let outlookConversationId: string | undefined;

  if (config.testMode) {
    // TEST_MODE: skip actual send, log the full email so you can inspect it
    messageId             = `test-msg-${Date.now()}`;
    outlookConversationId = `test-conv-${Date.now()}`;
    logger.info('[ESCALATION] TEST_MODE — email NOT sent (logged below)', {
      conversationId,
      to:      config.eladEmail,
      reason,
      subject,
      body,
    });
  } else {
    try {
      const result = await emailProvider.sendEmail({
        to:      config.eladEmail,
        from:    config.emailFrom,
        subject,
        body,
      });
      messageId             = result.messageId;
      outlookConversationId = result.conversationId;
    } catch (err) {
      logger.error('[ESCALATION] Failed to send escalation email', {
        conversationId,
        error: err instanceof Error ? err.message : String(err),
      });
      // Don't rethrow — escalation failure must not block the conversation lifecycle
      return;
    }
  }

  await prisma.escalationEmail.create({
    data: {
      conversation_id:         conversationId,
      lead_id:                 conv.lead_id,
      reason,
      email_subject:           subject,
      email_body:              body,
      provider_message_id:     messageId ?? null,
      outlook_conversation_id: outlookConversationId ?? null,
    },
  });

  await prisma.leadConversation.update({
    where: { id: conversationId },
    data:  { escalation_sent_at: new Date() },
  });

  logger.info('[ESCALATION] Escalation email sent', {
    conversationId,
    to:      config.eladEmail,
    reason,
    messageId,
    outlookConversationId,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// parseEladDecision — keyword/pattern intent parser
// ─────────────────────────────────────────────────────────────────────────────

function parseEladDecision(bodyText: string): EladDecision {
  const text = bodyText.toLowerCase();

  if (/\b(stop|no more|drop it|done|close|finished|won't buy|not worth it|stop chasing)\b/.test(text)) {
    return { action: 'stop' };
  }

  // "send one last follow-up", "send a follow-up", "draft a follow-up", "yes send"
  if (
    /\bsend.{0,20}(last|one more|final|another|a)?\s*follow.?up\b/i.test(text) ||
    /\bone more.{0,20}follow.?up\b/i.test(text) ||
    /\b(write|draft|create|go ahead|yes|ok|sure).{0,20}follow.?up\b/i.test(text)
  ) {
    return { action: 'send_followup' };
  }

  // "remind me in X days/weeks/months"
  const reminderMatch = text.match(/remind.{0,20}in\s+(\d+)\s*(day|week|month)/i);
  if (reminderMatch) {
    const n    = parseInt(reminderMatch[1], 10);
    const unit = reminderMatch[2].toLowerCase();
    const days = unit.startsWith('day') ? n : unit.startsWith('week') ? n * 7 : n * 30;
    return { action: 'remind', days };
  }

  if (/\b(nurture|keep warm|long.?term|not now|later|park|pipeline)\b/i.test(text)) {
    return { action: 'nurture' };
  }

  if (/\b(reopen|re-open|restart|try again|go again)\b/i.test(text)) {
    return { action: 'reopen' };
  }

  if (/\b(call|phone|ring|reach out by phone)\b/i.test(text)) {
    return { action: 'call' };
  }

  return { action: 'unknown' };
}

// ─────────────────────────────────────────────────────────────────────────────
// executeEladDecision — apply Elad's parsed command to the conversation
// ─────────────────────────────────────────────────────────────────────────────

async function executeEladDecision(
  escalation: { id: string; conversation_id: string },
  decision: EladDecision,
  replyBody: string | null
): Promise<void> {
  const { conversation_id: convId } = escalation;

  const conv = await prisma.leadConversation.findUnique({ where: { id: convId } });
  if (!conv) {
    logger.error('[ESCALATION] Conversation not found for Elad decision', { convId });
    return;
  }

  logger.info('[ESCALATION] Executing Elad decision', {
    conversationId: convId,
    action: decision.action,
    days: decision.days,
  });

  switch (decision.action) {
    case 'stop': {
      await cancelPendingFollowupAttempts(convId);
      await prisma.leadConversation.update({
        where: { id: convId },
        data: { status: 'closed', next_action_at: null, next_action_type: null },
      });
      logger.info('[ESCALATION] Conversation closed by Elad', { conversationId: convId });
      break;
    }

    case 'send_followup': {
      // Lazy import to avoid circular dependency
      const { evaluateFollowups } = await import('./conversation.service');
      const attemptNumber = conv.followup_count + 1;

      // Re-open conversation so the next evaluation picks it up immediately
      await prisma.leadConversation.update({
        where: { id: convId },
        data: {
          status: 'waiting_reply',
          next_action_at: new Date(), // trigger immediately
          next_action_type: 'create_followup_draft',
          max_followups: attemptNumber, // allow one more attempt
        },
      });
      // Run evaluation immediately instead of waiting for the next scheduler tick
      await evaluateFollowups();
      break;
    }

    case 'remind': {
      const days       = decision.days ?? 30;
      const remindAt   = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
      await prisma.leadConversation.update({
        where: { id: convId },
        data: {
          status:           'paused',
          next_action_at:   remindAt,
          next_action_type: 'elad_reminder',
        },
      });
      logger.info('[ESCALATION] Elad reminder set', { conversationId: convId, days, remindAt });
      break;
    }

    case 'nurture': {
      const nurtureAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
      await prisma.leadConversation.update({
        where: { id: convId },
        data: {
          status:           'paused',
          next_action_at:   nurtureAt,
          next_action_type: 'elad_reminder',
        },
      });
      logger.info('[ESCALATION] Conversation moved to nurture (90 days)', { conversationId: convId });
      break;
    }

    case 'reopen': {
      await prisma.leadConversation.update({
        where: { id: convId },
        data: {
          status:           'active',
          followup_count:   0,
          next_action_at:   null,
          next_action_type: null,
        },
      });
      logger.info('[ESCALATION] Conversation reopened by Elad', { conversationId: convId });
      break;
    }

    case 'call':
    case 'unknown': {
      // Pause and log — do not take risky automated action
      await prisma.leadConversation.update({
        where: { id: convId },
        data: { status: 'paused', next_action_at: null, next_action_type: null },
      });
      logger.info('[ESCALATION] Elad suggested call or unclear intent — conversation paused', {
        conversationId: convId,
        action: decision.action,
        replyPreview: replyBody?.slice(0, 200),
      });
      break;
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// processEscalationReplies — called by scheduler
//
// Finds unmatched EmailEvents from Elad's email address whose Outlook
// conversation_id matches a pending EscalationEmail record.
// ─────────────────────────────────────────────────────────────────────────────

export async function processEscalationReplies(): Promise<number> {
  const eladEmail = config.eladEmail;

  // Load all escalations still awaiting a reply
  const pendingEscalations = await prisma.escalationEmail.findMany({
    where: {
      reply_received_at:       null,
      outlook_conversation_id: { not: null },
    },
    select: {
      id:                      true,
      conversation_id:         true,
      outlook_conversation_id: true,
      provider_message_id:     true,
    },
  });

  if (pendingEscalations.length === 0) return 0;

  const outlookConvIds = pendingEscalations
    .map((e) => e.outlook_conversation_id)
    .filter(Boolean) as string[];

  // Find unprocessed emails FROM Elad matching those conversation threads
  const replies = await prisma.emailEvent.findMany({
    where: {
      from_email:      { contains: eladEmail },
      conversation_id: { in: outlookConvIds },
      OR: [{ pipeline_status: null }, { pipeline_status: 'skipped' }],
    },
    orderBy: { created_at: 'asc' },
    select: { id: true, conversation_id: true, body_text: true, created_at: true },
  });

  if (replies.length === 0) return 0;

  logger.info('[ESCALATION] Processing replies from Elad', { count: replies.length });

  let processed = 0;

  for (const reply of replies) {
    const escalation = pendingEscalations.find(
      (e) => e.outlook_conversation_id === reply.conversation_id
    );
    if (!escalation) continue;

    try {
      const decision = parseEladDecision(reply.body_text ?? '');

      logger.info('[ESCALATION] Elad reply parsed', {
        escalationId:   escalation.id,
        conversationId: escalation.conversation_id,
        action:         decision.action,
        days:           decision.days,
      });

      await executeEladDecision(escalation, decision, reply.body_text ?? null);

      await prisma.escalationEmail.update({
        where: { id: escalation.id },
        data: {
          reply_received_at: reply.created_at,
          reply_event_id:    reply.id,
          reply_body:        reply.body_text?.slice(0, 2000) ?? null,
          decision_taken:    decision.action,
          updated_at:        new Date(),
        },
      });

      // Mark the email event so pipeline doesn't pick it up
      await prisma.emailEvent.update({
        where: { id: reply.id },
        data:  { pipeline_status: 'processed', processed_at: new Date() },
      });

      processed++;
    } catch (err) {
      logger.error('[ESCALATION] Failed to process Elad reply', {
        replyEventId:   reply.id,
        escalationId:   escalation.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  logger.info('[ESCALATION] Reply processing complete', { processed });
  return processed;
}
