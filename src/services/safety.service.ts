// All safety rules are centralised here.
// runAllSafetyChecks is the single entry point used by both the
// manual-send endpoint and the scheduler.

import { prisma } from '../db';
import { logger } from '../logger';
import { isWithinSendWindow, countTodaySentForCampaign } from './time.service';

export const TERMINAL_LEAD_STATUSES = new Set([
  'Replied',
  'Interested',
  'Clarifying',
  'Soft Opportunity',
  'Meeting Scheduling',
  'Meeting Scheduled',
  'RFP Requested',
  'Closed Won',
  'Bounce',
  'Do Not Contact',
  'Not Interested',
]);

// For reply drafts: only block truly unreachable leads.
// Engaged statuses (Interested, Clarifying, Soft Opportunity, etc.) are set BY the classifier
// just before draft generation — blocking on them would prevent every reply from being sent.
const REPLY_BLOCKED_LEAD_STATUSES = new Set([
  'Bounce',
  'Do Not Contact',
  'Closed Won',
]);

export interface SafetyCheckResult {
  ok: boolean;
  reason?: string;
}

export interface SafetyCheckOpts {
  // When true, allows sending to a lead with "Not Interested" status.
  // Used exclusively for the gracious close reply generated for not_interested events.
  allowNotInterestedClose?: boolean;
  // When true, uses REPLY_BLOCKED_LEAD_STATUSES instead of TERMINAL_LEAD_STATUSES.
  // Reply drafts should be sendable to Interested/Clarifying/Soft Opportunity leads —
  // those statuses are set by the classifier as part of the reply pipeline itself.
  isReplyDraft?: boolean;
}

export async function checkLeadSafety(
  leadId: string,
  opts: SafetyCheckOpts = {}
): Promise<SafetyCheckResult> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) return { ok: false, reason: 'Lead not found' };

  if (lead.email_suppressed) {
    const why = lead.email_suppressed_reason
      ? `: ${lead.email_suppressed_reason}`
      : '';
    return { ok: false, reason: `Lead email is suppressed${why}` };
  }

  const terminalSet = opts.isReplyDraft ? REPLY_BLOCKED_LEAD_STATUSES : TERMINAL_LEAD_STATUSES;
  if (terminalSet.has(lead.status)) {
    if (opts.allowNotInterestedClose && lead.status === 'Not Interested') {
      return { ok: true };
    }
    return { ok: false, reason: `Lead status is terminal: "${lead.status}"` };
  }

  return { ok: true };
}

export async function checkCampaignSafety(
  campaignId: string,
  requireActive: boolean,
  bypassSendWindow = false
): Promise<SafetyCheckResult> {
  const campaign = await prisma.campaign.findUnique({ where: { id: campaignId } });
  if (!campaign) return { ok: false, reason: 'Campaign not found' };

  if (requireActive && campaign.status !== 'active') {
    return { ok: false, reason: `Campaign is not active (status="${campaign.status}")` };
  }

  if (!bypassSendWindow) {
    const withinWindow = isWithinSendWindow(
      campaign.send_window_start,
      campaign.send_window_end,
      campaign.timezone
    );
    if (!withinWindow) {
      return {
        ok: false,
        reason: `Outside send window (${campaign.send_window_start}–${campaign.send_window_end} ${campaign.timezone})`,
      };
    }
  }

  const sentToday = await countTodaySentForCampaign(campaignId, campaign.timezone);
  if (sentToday >= campaign.daily_limit) {
    return {
      ok: false,
      reason: `Daily limit reached: ${sentToday}/${campaign.daily_limit} sent today`,
    };
  }

  return { ok: true };
}

// requireActiveCampaign=true for scheduler, false for manual send
// bypassSendWindow=true for manual send (ignore time-of-day restriction)
export async function runAllSafetyChecks(
  draft: { id: string; lead_id: string; campaign_id: string; status: string; draft_type?: string },
  requireActiveCampaign: boolean,
  bypassSendWindow = false,
  opts: SafetyCheckOpts = {}
): Promise<SafetyCheckResult> {
  if (draft.status === 'sent') {
    return { ok: false, reason: 'Draft has already been sent' };
  }
  if (draft.status === 'sending') {
    return { ok: false, reason: 'Draft is already being processed' };
  }
  if (draft.status !== 'approved') {
    return { ok: false, reason: `Draft is not approved (status="${draft.status}")` };
  }

  const leadCheck = await checkLeadSafety(draft.lead_id, {
    ...opts,
    // Follow-up drafts use the same narrow terminal-status set as reply drafts.
    // Engaged statuses (Interested, Clarifying, etc.) must remain sendable for follow-ups.
    isReplyDraft: draft.draft_type === 'reply' || draft.draft_type === 'followup',
  });
  if (!leadCheck.ok) {
    logger.info('[SAFETY] Lead check failed', { draftId: draft.id, reason: leadCheck.reason });
    return leadCheck;
  }

  // Campaign sequence checks — only for campaign-type drafts, not reply drafts.
  const isCampaignDraft = !draft.draft_type || draft.draft_type === 'campaign';
  if (isCampaignDraft) {
    // Check CampaignLead.status: stops sending if lead was manually stopped, paused, or completed.
    const campaignLead = await prisma.campaignLead.findUnique({
      where: { campaign_id_lead_id: { campaign_id: draft.campaign_id, lead_id: draft.lead_id } },
      select: { status: true },
    });
    if (campaignLead && campaignLead.status !== 'active') {
      const reason = `Campaign lead is not active (status="${campaignLead.status}")`;
      logger.info('[SAFETY] Campaign lead check failed', { draftId: draft.id, leadId: draft.lead_id, reason });
      return { ok: false, reason };
    }

    // Block immediately if the lead has replied — even before the pipeline processes the reply.
    const replyEvent = await prisma.emailEvent.findFirst({
      where: { lead_id: draft.lead_id, campaign_id: draft.campaign_id, event_type: 'reply' },
      select: { id: true },
    });
    if (replyEvent) {
      const reason = 'Lead has replied — campaign sequence stopped';
      logger.info('[SAFETY] Reply detected — blocking campaign draft', {
        draftId: draft.id,
        leadId: draft.lead_id,
        campaignId: draft.campaign_id,
        replyEventId: replyEvent.id,
      });
      return { ok: false, reason };
    }
  }

  const campaignCheck = await checkCampaignSafety(draft.campaign_id, requireActiveCampaign, bypassSendWindow);
  if (!campaignCheck.ok) {
    logger.info('[SAFETY] Campaign check failed', {
      draftId: draft.id,
      reason: campaignCheck.reason,
    });
    return campaignCheck;
  }

  return { ok: true };
}
