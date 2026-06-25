// Core send logic: validates safety rules, calls the email provider,
// updates database records atomically, and triggers the next step.

import { prisma } from '../db';
import { logger } from '../logger';
import { emailProvider } from '../providers/outlook-send.provider';
import { config } from '../config';
import { runAllSafetyChecks } from './safety.service';
import type { SafetyCheckOpts } from './safety.service';
import { createDraftForLeadStep } from './draft.service';
import { recalculateLeadScore } from './scoring.service';
import { updateConversationOnOutbound } from './conversation.service';
import { formatEmailForSend, buildQuotedThreadHtml, ThreadEmail } from './email-formatter.service';

export async function sendDraft(
  draftId: string,
  requireActiveCampaign: boolean,
  bypassSendWindow = false
): Promise<void> {
  const draft = await prisma.draft.findUnique({
    where: { id: draftId },
    include: {
      lead: true,
      campaign: true,
      campaign_step: true,
      source_event: { select: { ai_classification: true } },
    },
  });

  if (!draft) throw new Error(`Draft not found: ${draftId}`);
  const isReply    = draft.draft_type === 'reply';
  const isFollowup = draft.draft_type === 'followup';
  if (!isReply && !isFollowup && !draft.campaign_step) {
    throw new Error(`Draft ${draftId} has no campaign step`);
  }

  const safetyOpts: SafetyCheckOpts = {
    allowNotInterestedClose:
      isReply && draft.source_event?.ai_classification === 'not_interested',
  };
  const safetyCheck = await runAllSafetyChecks(draft, requireActiveCampaign, bypassSendWindow, safetyOpts);
  if (!safetyCheck.ok) {
    throw new Error(safetyCheck.reason);
  }

  // Atomically claim the draft: approved → sending.
  // updateMany returns count=0 if another request already claimed it,
  // which means the provider will never be called twice for the same draft.
  const claimed = await prisma.draft.updateMany({
    where: { id: draftId, status: 'approved' },
    data: { status: 'sending' },
  });
  if (claimed.count === 0) {
    throw new Error('Draft is not eligible for sending or is already being processed');
  }

  // --- This process now owns the draft. Provider call happens exactly once. ---

  let messageId: string;
  let conversationId: string | undefined;
  let textBody = draft.body;
  try {
    let quotedThreadHtml: string | undefined;
    if (isReply || isFollowup) {
      quotedThreadHtml = await buildThreadHtml(draft.lead_id, draft.campaign_id);
    }
    const formatted = formatEmailForSend(draft.body, quotedThreadHtml);
    const htmlBody = formatted.htmlBody;
    textBody = formatted.textBody;
    const result = await emailProvider.sendEmail({
      to: draft.lead.email,
      from: config.emailFrom,
      subject: draft.subject,
      body: draft.body,
      htmlBody,
    });
    messageId = result.messageId;
    conversationId = result.conversationId;
  } catch (err) {
    const errorMessage = err instanceof Error ? err.message : String(err);

    // Record failure: sending → failed
    await prisma.$transaction([
      prisma.draft.update({
        where: { id: draftId },
        data: { status: 'failed', error_message: errorMessage },
      }),
      prisma.emailEvent.create({
        data: {
          lead_id: draft.lead_id,
          campaign_id: draft.campaign_id,
          draft_id: draftId,
          event_type: 'failed',
          metadata: JSON.stringify({ error: errorMessage }),
        },
      }),
    ]);

    logger.error('[SEND] Email send failed — draft marked failed', {
      draftId,
      leadId: draft.lead_id,
      error: errorMessage,
    });
    throw err;
  }

  const now = new Date();

  // Check before the transaction whether this is the lead's first sent email
  // in this campaign (used to transition lead status from New → In Sequence)
  const previousSentCount = await prisma.draft.count({
    where: { lead_id: draft.lead_id, campaign_id: draft.campaign_id, status: 'sent' },
  });
  const isFirstEmail = previousSentCount === 0 && draft.lead.status === 'New';

  // Update draft + create event + optionally update lead status in one transaction.
  await prisma.$transaction(async (tx) => {
    await tx.draft.update({
      where: { id: draftId },
      data: { status: 'sent', sent_at: now, provider_message_id: messageId },
    });

    await tx.emailEvent.create({
      data: {
        lead_id: draft.lead_id,
        campaign_id: draft.campaign_id,
        draft_id: draftId,
        event_type: 'sent',
        provider_message_id: messageId,
        internet_message_id: messageId || undefined,
        conversation_id: conversationId,
        subject: draft.subject,
        body_text: textBody,
        from_email: config.emailFrom,
        to_email: draft.lead.email,
      },
    });

    if (isFirstEmail) {
      await tx.lead.update({
        where: { id: draft.lead_id },
        data: { status: 'In Sequence' },
      });
      logger.info('[SEND] Step 1 sent — lead moved to In Sequence, campaign sequence starting', {
        leadId: draft.lead_id,
        campaignId: draft.campaign_id,
        stepNumber: draft.campaign_step?.step_number,
      });

      // Auto-activate campaign if still in draft state so the scheduler can send follow-ups.
      // A user may approve step 1 before explicitly setting the campaign to active.
      if (draft.campaign?.status === 'draft') {
        await tx.campaign.update({
          where: { id: draft.campaign_id! },
          data: { status: 'active' },
        });
        logger.info('[SEND] Campaign auto-activated on first send', { campaignId: draft.campaign_id });
      }
    }
  });

  logger.info('[SEND] Draft sent successfully', {
    draftId,
    leadId: draft.lead_id,
    campaignId: draft.campaign_id,
    stepNumber: draft.campaign_step?.step_number,
    messageId,
  });

  // Campaign drafts: schedule the next sequence step
  if (!isReply && !isFollowup) {
    await scheduleNextStep(
      draft.lead_id,
      draft.campaign_id!,
      draft.campaign_step!.step_number,
      now
    );
  }

  // Reply and follow-up drafts: update the conversation lifecycle timer (non-fatal)
  if (isReply || isFollowup) {
    updateConversationOnOutbound(
      draft.lead_id,
      draft.campaign_id ?? null,
      draft.draft_type!,
      draft.id
    ).catch((err) => {
      logger.error('[SEND] Failed to update conversation on outbound (non-fatal)', {
        draftId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  // Phase 6: a new sent event changes the 7-day / 24h score signals (non-fatal)
  try {
    await recalculateLeadScore(draft.lead_id);
  } catch (err) {
    logger.error('[SCORING] Failed to recalculate score after send', {
      draftId,
      leadId: draft.lead_id,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function buildThreadHtml(leadId: string, campaignId: string | null): Promise<string | undefined> {
  const events = await prisma.emailEvent.findMany({
    where: {
      lead_id: leadId,
      ...(campaignId ? { campaign_id: campaignId } : {}),
      event_type: { in: ['sent', 'reply'] },
      body_text: { not: null },
    },
    orderBy: { created_at: 'asc' },
    select: {
      event_type: true,
      subject: true,
      body_text: true,
      from_email: true,
      created_at: true,
    },
    take: 20,
  });

  if (events.length === 0) return undefined;
  return buildQuotedThreadHtml(events as ThreadEmail[]);
}

async function scheduleNextStep(
  leadId: string,
  campaignId: string,
  currentStepNumber: number,
  sentAt: Date
): Promise<void> {
  const nextStep = await prisma.campaignStep.findUnique({
    where: {
      campaign_id_step_number: { campaign_id: campaignId, step_number: currentStepNumber + 1 },
    },
  });

  if (!nextStep) {
    logger.info('[SEND] Sequence complete — no next step', {
      leadId,
      campaignId,
      completedStep: currentStepNumber,
    });
    await prisma.campaignLead.updateMany({
      where: { lead_id: leadId, campaign_id: campaignId, status: 'active' },
      data: { status: 'completed' },
    });
    return;
  }

  const campaignLead = await prisma.campaignLead.findUnique({
    where: { campaign_id_lead_id: { campaign_id: campaignId, lead_id: leadId } },
  });

  if (!campaignLead || campaignLead.status !== 'active') {
    logger.info('[SEND] Campaign lead not active — skipping next step', {
      leadId,
      campaignId,
      campaignLeadStatus: campaignLead?.status ?? 'not found',
    });
    return;
  }

  // scheduled_at = sentAt + delay_days (delay=0 means pick up on next scheduler run)
  const scheduledAt = new Date(sentAt.getTime() + nextStep.delay_days * 24 * 60 * 60 * 1000);

  try {
    // Create as approved so the scheduler sends it automatically at scheduledAt
    await createDraftForLeadStep(leadId, campaignId, nextStep.id, scheduledAt, 'approved');

    await prisma.campaignLead.update({
      where: { campaign_id_lead_id: { campaign_id: campaignId, lead_id: leadId } },
      data: { current_step: nextStep.step_number },
    });

    logger.info('[SEND] Next step draft created', {
      leadId,
      campaignId,
      nextStep: nextStep.step_number,
      scheduledAt,
    });
  } catch (err) {
    // Log but do not fail — the current email was already sent successfully
    logger.error('[SEND] Failed to create next step draft', {
      leadId,
      campaignId,
      nextStep: nextStep.step_number,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
