// Conversation Lifecycle Service — Phase 8
//
// Manages the LeadConversation state machine that tracks what happens after
// the system sends a reply to a lead. The pipeline and send service call into
// this service to update the lifecycle. The scheduler runs evaluateFollowups()
// every 10 minutes to create follow-up drafts when timers expire.
//
// Public entry points:
//   updateConversationOnInbound(leadId, campaignId, classification, eventId, eventAt)
//     — called by pipeline.service after a reply event is classified
//   updateConversationOnOutbound(leadId, campaignId, draftType)
//     — called by send.service after a reply or followup draft is sent
//   evaluateFollowups()
//     — called by the scheduler every 10 minutes
//   cancelPendingFollowupAttempts(conversationId)
//     — exported so pipeline.service can call it when a new reply cancels follow-ups

import OpenAI from 'openai';
import { prisma } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { getSetting } from './settings.service';
import { getSkill } from './skills.service';
import type { LeadConversation } from '@prisma/client';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

interface FollowupPolicy {
  waitDays: number;
  maxFollowups: number;
  action: 'create_followup_draft' | 'elad_reminder';
  exhaustedAction: 'close' | 'escalate_to_elad';
}

export interface FollowupEvalStats {
  evaluated: number;
  draftsCreated: number;
  escalationsSent: number;
  closed: number;
  skipped: number;
  errors: number;
}

// Lead statuses that close a conversation and block all follow-up
const CONVERSATION_CLOSE_STATUSES = new Set([
  'Bounce',
  'Do Not Contact',
  'Closed Won',
  'Not Interested',
]);

// Classifications that immediately close a conversation on inbound
const CLOSING_CLASSIFICATIONS = new Set([
  'not_interested',
  'bounce',
  'unsubscribe',
]);

// After these classifications are sent (outbound), no timer is set
const NO_FOLLOWUP_AFTER_SEND = new Set([
  'not_interested',
  'bounce',
  'unsubscribe',
  'out_of_office',
]);

// ─────────────────────────────────────────────────────────────────────────────
// Policy
// ─────────────────────────────────────────────────────────────────────────────

function computePolicy(classification: string | null): FollowupPolicy | null {
  switch (classification) {
    case 'interested':
      return { waitDays: 3, maxFollowups: 2, action: 'create_followup_draft', exhaustedAction: 'close' };

    case 'clarifying':
      return { waitDays: 3, maxFollowups: 1, action: 'create_followup_draft', exhaustedAction: 'close' };

    case 'meeting_intent':
      return { waitDays: 2, maxFollowups: 2, action: 'create_followup_draft', exhaustedAction: 'escalate_to_elad' };

    case 'rfp_requested':
      return { waitDays: 2, maxFollowups: 2, action: 'create_followup_draft', exhaustedAction: 'escalate_to_elad' };

    case 'soft_opportunity':
      // No customer-facing follow-up; Elad reminder after 45 days
      return { waitDays: 45, maxFollowups: 0, action: 'elad_reminder', exhaustedAction: 'escalate_to_elad' };

    default:
      return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Date helpers
// ─────────────────────────────────────────────────────────────────────────────

function addBusinessDays(date: Date, days: number): Date {
  const result = new Date(date);
  let added = 0;
  while (added < days) {
    result.setDate(result.getDate() + 1);
    const dow = result.getDay();
    if (dow !== 0 && dow !== 6) added++; // skip Sat/Sun
  }
  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI client (lazy, reuses reply.service pattern)
// ─────────────────────────────────────────────────────────────────────────────

let _openai: OpenAI | null = null;
let _openaiKey: string | undefined;

function getOpenAIClient(): OpenAI {
  const apiKey = getSetting('openai_api_key') ?? config.openaiApiKey;
  if (!apiKey) throw new Error('OPENAI_API_KEY not configured');
  if (!_openai || _openaiKey !== apiKey) {
    _openai = new OpenAI({ apiKey });
    _openaiKey = apiKey;
  }
  return _openai;
}

function isAIConfigured(): boolean {
  return Boolean(getSetting('openai_api_key') ?? config.openaiApiKey);
}

// ─────────────────────────────────────────────────────────────────────────────
// Conversation lookup helpers
// ─────────────────────────────────────────────────────────────────────────────

async function findConversation(
  leadId: string,
  campaignId: string | null
): Promise<LeadConversation | null> {
  // Prefer an open conversation for this lead+campaign
  const open = await prisma.leadConversation.findFirst({
    where: {
      lead_id: leadId,
      campaign_id: campaignId,
      status: { notIn: ['closed'] },
    },
    orderBy: { created_at: 'desc' },
  });
  if (open) return open;

  // Fallback: most recent conversation (even closed) — used for context
  return prisma.leadConversation.findFirst({
    where: { lead_id: leadId, campaign_id: campaignId },
    orderBy: { created_at: 'desc' },
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Cancel pending follow-up attempts + their drafts
// Called when a new inbound reply arrives, making queued follow-ups obsolete.
// ─────────────────────────────────────────────────────────────────────────────

export async function cancelPendingFollowupAttempts(conversationId: string): Promise<number> {
  const attempts = await prisma.followupAttempt.findMany({
    where: { conversation_id: conversationId, status: { in: ['pending', 'draft_created'] } },
    select: { id: true, draft_id: true },
  });

  if (attempts.length === 0) return 0;

  const draftIds = attempts.map((a) => a.draft_id).filter(Boolean) as string[];
  if (draftIds.length > 0) {
    await prisma.draft.updateMany({
      where: { id: { in: draftIds }, status: { in: ['pending', 'approved'] } },
      data: { status: 'cancelled' },
    });
  }

  await prisma.followupAttempt.updateMany({
    where: { id: { in: attempts.map((a) => a.id) } },
    data: { status: 'cancelled', cancelled_at: new Date(), reason: 'inbound_reply_received' },
  });

  logger.info('[CONVERSATION] Cancelled pending follow-up attempts', {
    conversationId,
    attemptCount: attempts.length,
    draftCount: draftIds.length,
  });

  return attempts.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// Close a conversation and cancel any pending attempts
// ─────────────────────────────────────────────────────────────────────────────

async function closeConversation(conversationId: string, reason: string): Promise<void> {
  await cancelPendingFollowupAttempts(conversationId);
  await prisma.leadConversation.update({
    where: { id: conversationId },
    data: { status: 'closed', next_action_at: null, next_action_type: null },
  });
  logger.info('[CONVERSATION] Conversation closed', { conversationId, reason });
}

// ─────────────────────────────────────────────────────────────────────────────
// updateConversationOnInbound
// Called by pipeline.service after a reply is classified.
// Creates or updates the LeadConversation for this lead.
// ─────────────────────────────────────────────────────────────────────────────

export async function updateConversationOnInbound(
  leadId: string,
  campaignId: string | null,
  classification: string,
  eventCreatedAt: Date
): Promise<void> {
  try {
    const existing = await findConversation(leadId, campaignId);
    const now = new Date();

    // Always cancel pending follow-ups when a new inbound arrives
    if (existing) {
      await cancelPendingFollowupAttempts(existing.id);
    }

    // ── Close immediately for terminal classifications ────────────────────
    if (CLOSING_CLASSIFICATIONS.has(classification)) {
      if (existing && existing.status !== 'closed') {
        await prisma.leadConversation.update({
          where: { id: existing.id },
          data: {
            status: 'closed',
            last_inbound_at: eventCreatedAt,
            last_classification: classification,
            next_action_at: null,
            next_action_type: null,
          },
        });
        logger.info('[CONVERSATION] Closed on terminal classification', {
          leadId, campaignId, classification, conversationId: existing.id,
        });
      }
      return;
    }

    // ── OOO: pause until the scheduled follow-up date ─────────────────────
    if (classification === 'out_of_office') {
      const lead = await prisma.lead.findUnique({
        where: { id: leadId },
        select: { ooo_followup_at: true },
      });
      // ooo_followup_at is set by classify.service (5–7 days); fall back to 7 days
      const nextActionAt = lead?.ooo_followup_at ?? addBusinessDays(now, 7);

      if (existing) {
        await prisma.leadConversation.update({
          where: { id: existing.id },
          data: {
            status: 'paused',
            last_inbound_at: eventCreatedAt,
            last_classification: classification,
            next_action_at: nextActionAt,
            next_action_type: 'ooo_review',
            followup_count: 0,
          },
        });
        logger.info('[CONVERSATION] Paused for OOO', {
          leadId, conversationId: existing.id, nextActionAt,
        });
      } else {
        await prisma.leadConversation.create({
          data: {
            lead_id: leadId,
            campaign_id: campaignId,
            status: 'paused',
            last_inbound_at: eventCreatedAt,
            last_classification: classification,
            next_action_at: nextActionAt,
            next_action_type: 'ooo_review',
            followup_count: 0,
            max_followups: 0,
          },
        });
        logger.info('[CONVERSATION] Created (OOO)', { leadId, campaignId, nextActionAt });
      }
      return;
    }

    // ── soft_opportunity: long-delay Elad reminder, no customer draft ────
    if (classification === 'soft_opportunity') {
      const policy = computePolicy('soft_opportunity')!;
      const nextActionAt = new Date(now.getTime() + policy.waitDays * 24 * 60 * 60 * 1000);

      if (existing) {
        await prisma.leadConversation.update({
          where: { id: existing.id },
          data: {
            status: 'paused',
            last_inbound_at: eventCreatedAt,
            last_classification: classification,
            next_action_at: nextActionAt,
            next_action_type: 'elad_reminder',
            followup_count: 0,
            max_followups: policy.maxFollowups,
          },
        });
        logger.info('[CONVERSATION] Updated for soft_opportunity', {
          leadId, conversationId: existing.id, nextActionAt,
        });
      } else {
        await prisma.leadConversation.create({
          data: {
            lead_id: leadId,
            campaign_id: campaignId,
            status: 'paused',
            last_inbound_at: eventCreatedAt,
            last_classification: classification,
            next_action_at: nextActionAt,
            next_action_type: 'elad_reminder',
            followup_count: 0,
            max_followups: policy.maxFollowups,
          },
        });
        logger.info('[CONVERSATION] Created (soft_opportunity)', { leadId, campaignId, nextActionAt });
      }
      return;
    }

    // ── Active classification (interested, clarifying, meeting_intent, rfp_requested) ──
    // next_action_at is NOT set here — it will be set after we send the reply (updateConversationOnOutbound).
    const policy = computePolicy(classification);

    if (existing) {
      await prisma.leadConversation.update({
        where: { id: existing.id },
        data: {
          status: 'active',
          last_inbound_at: eventCreatedAt,
          last_classification: classification,
          next_action_at: null,
          next_action_type: null,
          followup_count: 0, // reset — fresh inbound means fresh lifecycle
          max_followups: policy?.maxFollowups ?? 2,
        },
      });
      logger.info('[CONVERSATION] Updated on inbound', {
        leadId, classification, conversationId: existing.id,
      });
    } else {
      await prisma.leadConversation.create({
        data: {
          lead_id: leadId,
          campaign_id: campaignId,
          status: 'active',
          last_inbound_at: eventCreatedAt,
          last_classification: classification,
          followup_count: 0,
          max_followups: policy?.maxFollowups ?? 2,
        },
      });
      logger.info('[CONVERSATION] Created on inbound', { leadId, campaignId, classification });
    }
  } catch (err) {
    logger.error('[CONVERSATION] updateConversationOnInbound failed (non-fatal)', {
      leadId, campaignId, classification,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// updateConversationOnOutbound
// Called by send.service after a reply or followup draft is sent.
// Starts the follow-up timer.
// ─────────────────────────────────────────────────────────────────────────────

export async function updateConversationOnOutbound(
  leadId: string,
  campaignId: string | null,
  draftType: string,
  draftId?: string
): Promise<void> {
  if (draftType !== 'reply' && draftType !== 'followup') return;

  try {
    const conversation = await findConversation(leadId, campaignId);
    if (!conversation || conversation.status === 'closed') return;

    const now = new Date();
    const classification = conversation.last_classification;

    // Mark the FollowupAttempt as completed when a followup draft is sent
    if (draftType === 'followup' && draftId) {
      await prisma.followupAttempt.updateMany({
        where: { draft_id: draftId, status: 'draft_created' },
        data: { status: 'completed', executed_at: now },
      });
    }

    // For closing/OOO classifications, no timer needed after send
    if (classification && NO_FOLLOWUP_AFTER_SEND.has(classification)) {
      await prisma.leadConversation.update({
        where: { id: conversation.id },
        data: { last_outbound_at: now, awaiting_reply_since: now },
      });
      return;
    }

    // soft_opportunity: reset the Elad reminder timer from send date
    if (classification === 'soft_opportunity') {
      const nextActionAt = new Date(now.getTime() + 45 * 24 * 60 * 60 * 1000);
      await prisma.leadConversation.update({
        where: { id: conversation.id },
        data: {
          status: 'paused',
          last_outbound_at: now,
          awaiting_reply_since: now,
          next_action_at: nextActionAt,
          next_action_type: 'elad_reminder',
        },
      });
      logger.info('[CONVERSATION] Outbound sent — soft_opportunity timer reset', {
        conversationId: conversation.id, leadId, nextActionAt,
      });
      return;
    }

    const policy = computePolicy(classification);
    if (!policy) {
      // No policy — just record the outbound timestamp
      await prisma.leadConversation.update({
        where: { id: conversation.id },
        data: { last_outbound_at: now, awaiting_reply_since: now, status: 'waiting_reply' },
      });
      return;
    }

    // Start the follow-up timer from when the outbound was sent
    const nextActionAt = addBusinessDays(now, policy.waitDays);

    await prisma.leadConversation.update({
      where: { id: conversation.id },
      data: {
        status: 'waiting_reply',
        last_outbound_at: now,
        awaiting_reply_since: now,
        next_action_at: nextActionAt,
        next_action_type: policy.action,
      },
    });

    logger.info('[CONVERSATION] Outbound sent — follow-up timer started', {
      conversationId: conversation.id,
      leadId,
      classification,
      nextActionAt,
      draftType,
    });
  } catch (err) {
    logger.error('[CONVERSATION] updateConversationOnOutbound failed (non-fatal)', {
      leadId, campaignId, draftType,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Follow-up draft AI generation
// ─────────────────────────────────────────────────────────────────────────────

function buildFollowupPrompt(opts: {
  lead: { first_name: string; last_name: string | null; company: string; role: string | null };
  classification: string | null;
  attemptNumber: number;
  sentHistory: Array<{ subject: string | null; body_text: string | null; created_at: Date }>;
  lastReplyBody: string | null;
  companyProfile: string;
  campaignNotes: string | null;
  schedulingLink: string | undefined;
  writingSkill: string;
}): string {
  const { lead, classification, attemptNumber, sentHistory, lastReplyBody, companyProfile, campaignNotes, schedulingLink, writingSkill } = opts;

  const historyLines = sentHistory.length > 0
    ? sentHistory
        .map((e, i) => {
          const date = e.created_at.toISOString().slice(0, 10);
          return `[Our email ${i + 1} — ${date}]\nSubject: ${e.subject ?? '(none)'}\n${(e.body_text ?? '').slice(0, 400)}`;
        })
        .join('\n\n')
    : '(no prior emails found)';

  const lastReplySection = lastReplyBody?.trim()
    ? `## Their Last Reply\n${lastReplyBody.slice(0, 500)}`
    : '## Their Last Reply\n(no reply received from this lead)';

  const toneInstruction = attemptNumber === 1
    ? 'This is the first follow-up. Keep the tone warm and low-pressure — a gentle nudge, not a chase.'
    : 'This is the final follow-up. Be a little more direct but remain respectful. Make it clear you\'re checking in one last time.';

  const classificationCtx = classification
    ? `The lead previously replied with: "${classification}".`
    : 'There is no prior reply from this lead.';

  const ctaNote = schedulingLink
    ? `If relevant, include the scheduling link: ${schedulingLink}`
    : 'Suggest a brief call as the next step.';

  const companySection = companyProfile.trim()
    ? `## Company Context\n${companyProfile.trim()}\n\nNever use placeholder text like [Your Company].`
    : '## Company Context\n(Not configured — write generically but professionally, no placeholders.)';

  const campaignSection = campaignNotes?.trim()
    ? `## Campaign Notes\n${campaignNotes.trim()}`
    : '';

  const skillSection = writingSkill.trim()
    ? `## Writing Style Skill\nThe following rules govern how every email must be written. These rules override any generic writing instructions below.\n\n${writingSkill.trim()}`
    : '';

  const subjectInstruction = sentHistory.length > 0 && sentHistory[0].subject
    ? `Reuse the last email's subject with a "Re: " prefix if it doesn't already start with "Re:". Last subject: "${sentHistory[0].subject}"`
    : 'Use a natural follow-up subject like "Following up" or "Checking in".';

  return `You are writing a follow-up email on behalf of a B2B sales team.
The lead has not replied to a previous outreach and we are following up.
${classificationCtx}

${companySection}

${campaignSection ? campaignSection + '\n\n---\n\n' : ''}${skillSection ? skillSection + '\n\n---\n\n' : ''}## Tone Instructions
${toneInstruction}
Keep the email to 3–5 sentences maximum. Do not repeat verbatim what was said before.
Be human, direct, and genuine. No corporate filler.

## Lead
- Name: ${lead.first_name}${lead.last_name ? ' ' + lead.last_name : ''}
- Company: ${lead.company}
- Role: ${lead.role ?? 'Unknown'}

## Our Prior Emails
${historyLines}

${lastReplySection}

## Call to Action
${ctaNote}

## Subject
${subjectInstruction}

## Output Format
Return ONLY this JSON object — no markdown, no explanation:
{
  "subject": "...",
  "body": "..."
}

MANDATORY RULES FOR THE BODY FIELD — NO EXCEPTIONS:
1. The body MUST start with the greeting: Hi ${lead.first_name},
   Never skip the greeting. Never start directly with the email body.
2. The body MUST NOT include a signature, sign-off, or closing line. Do not write "Best,",
   "Regards,", your name, or any valediction. End the body with the last sentence of the
   message only. The professional HTML signature is appended automatically by the system.

Do not omit or alter either requirement under any circumstances.`;
}

async function callOpenAIForFollowup(prompt: string): Promise<{ subject: string; body: string }> {
  const client = getOpenAIClient();
  const response = await client.chat.completions.create({
    model: getSetting('openai_model') ?? 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0.4,
    max_tokens: 500,
  });

  const raw = response.choices[0]?.message?.content?.trim() ?? '';
  if (!raw) throw new Error('OpenAI returned empty response for follow-up generation');

  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  let parsed: unknown;
  try { parsed = JSON.parse(cleaned); } catch {
    throw new Error(`Follow-up generation: invalid JSON: ${cleaned.slice(0, 200)}`);
  }

  const obj = parsed as Record<string, unknown>;
  if (typeof obj.subject !== 'string' || typeof obj.body !== 'string') {
    throw new Error(`Follow-up generation: missing subject or body: ${cleaned.slice(0, 200)}`);
  }
  return { subject: obj.subject, body: obj.body };
}

// ─────────────────────────────────────────────────────────────────────────────
// createFollowupDraftForConversation
// Creates a pending Draft (draft_type='followup') for the given conversation.
// ─────────────────────────────────────────────────────────────────────────────

async function createFollowupDraftForConversation(
  conv: LeadConversation & { lead?: { first_name: string; last_name: string | null; company: string; role: string | null } | null; campaign?: { name: string; notes: string | null } | null },
  attemptNumber: number
): Promise<{ success: boolean; draftId?: string; reason?: string }> {
  if (!conv.campaign_id) {
    return { success: false, reason: 'no campaign_id on conversation — cannot create draft' };
  }

  // Load lead and campaign if not already included
  const [lead, campaign] = await Promise.all([
    prisma.lead.findUnique({
      where: { id: conv.lead_id },
      select: { first_name: true, last_name: true, company: true, role: true, status: true, email_suppressed: true },
    }),
    prisma.campaign.findUnique({
      where: { id: conv.campaign_id },
      select: { name: true, notes: true },
    }),
  ]);

  if (!lead) return { success: false, reason: 'lead not found' };
  if (lead.email_suppressed) return { success: false, reason: 'lead email suppressed' };

  // Load recent sent history and last inbound reply
  const [sentHistory, lastReply] = await Promise.all([
    prisma.emailEvent.findMany({
      where: { lead_id: conv.lead_id, event_type: 'sent' },
      orderBy: { created_at: 'desc' },
      take: 3,
      select: { subject: true, body_text: true, created_at: true },
    }),
    prisma.emailEvent.findFirst({
      where: { lead_id: conv.lead_id, event_type: 'reply' },
      orderBy: { created_at: 'desc' },
      select: { body_text: true },
    }),
  ]);

  const companyProfile = getSetting('company_profile') ?? '';
  const schedulingLink = getSetting('scheduling_link') ?? config.schedulingLink;
  const writingSkill = getSkill('content_writing_elad');

  let subject: string;
  let body: string;

  if (isAIConfigured()) {
    try {
      const prompt = buildFollowupPrompt({
        lead,
        classification: conv.last_classification,
        attemptNumber,
        sentHistory: sentHistory.reverse(),
        lastReplyBody: lastReply?.body_text ?? null,
        companyProfile,
        campaignNotes: campaign?.notes ?? null,
        schedulingLink,
        writingSkill,
      });
      const generated = await callOpenAIForFollowup(prompt);
      subject = generated.subject;
      body = generated.body;
      if (!/^Hi\b/i.test(body.trimStart())) {
        body = `Hi ${lead.first_name},\n\n` + body.trimStart();
        logger.info('[CONVERSATION] Followup greeting prepended', { conversationId: conv.id });
      }
    } catch (err) {
      logger.warn('[CONVERSATION] AI follow-up generation failed — using fallback', {
        conversationId: conv.id, error: err instanceof Error ? err.message : String(err),
      });
      subject = sentHistory[0]?.subject ? `Re: ${sentHistory[0].subject.replace(/^Re:\s*/i, '')}` : 'Following up';
      body = `Hi ${lead.first_name},\n\nJust following up on my previous message. Happy to connect at your convenience.`;
    }
  } else {
    subject = sentHistory[0]?.subject ? `Re: ${sentHistory[0].subject.replace(/^Re:\s*/i, '')}` : 'Following up';
    body = `Hi ${lead.first_name},\n\nJust following up on my previous message. Happy to connect at your convenience.`;
  }

  subject = subject.replace(/—/g, '-').replace(/–/g, '-');
  body    = body.replace(/—/g, '-').replace(/–/g, '-');

  const draft = await prisma.draft.create({
    data: {
      lead_id: conv.lead_id,
      campaign_id: conv.campaign_id,
      campaign_step_id: null,
      conversation_id: conv.id,
      draft_type: 'followup',
      subject,
      body,
      status: 'pending',
    },
  });

  logger.info('[CONVERSATION] Follow-up draft created', {
    conversationId: conv.id,
    leadId: conv.lead_id,
    draftId: draft.id,
    attemptNumber,
    subject,
  });

  return { success: true, draftId: draft.id };
}

// ─────────────────────────────────────────────────────────────────────────────
// Evaluator — called from scheduler every 10 minutes
// ─────────────────────────────────────────────────────────────────────────────

async function handleFollowupDue(
  conv: LeadConversation & { lead: { id: string; status: string; email_suppressed: boolean; first_name: string; last_name: string | null; email: string; company: string } | null; campaign: { id: string; name: string } | null }
): Promise<'draft_created' | 'exhausted' | 'skipped' | 'error'> {
  const { sendEscalationEmail } = await import('./escalation.service');

  if (conv.followup_count >= conv.max_followups) {
    // Exhausted all follow-ups
    try {
      await prisma.leadConversation.update({
        where: { id: conv.id },
        data: { status: 'exhausted', next_action_at: null, next_action_type: null },
      });
      await sendEscalationEmail(conv.id, 'max_followups_reached');
      logger.info('[CONVERSATION] Exhausted — escalation sent', {
        conversationId: conv.id, leadId: conv.lead_id, followup_count: conv.followup_count,
      });
      return 'exhausted';
    } catch (err) {
      logger.error('[CONVERSATION] Failed to exhaust conversation', {
        conversationId: conv.id, error: err instanceof Error ? err.message : String(err),
      });
      return 'error';
    }
  }

  const attemptNumber = conv.followup_count + 1;

  // Idempotency: don't create a second draft for the same attempt
  const existingAttempt = await prisma.followupAttempt.findUnique({
    where: { conversation_id_attempt_number: { conversation_id: conv.id, attempt_number: attemptNumber } },
    select: { id: true, status: true },
  });
  if (existingAttempt && existingAttempt.status !== 'failed') {
    logger.info('[CONVERSATION] Attempt already exists — clearing stale timer', {
      conversationId: conv.id, attemptNumber, status: existingAttempt.status,
    });
    await prisma.leadConversation.update({
      where: { id: conv.id },
      data: { next_action_at: null },
    });
    return 'skipped';
  }

  const result = await createFollowupDraftForConversation(conv as LeadConversation, attemptNumber);
  if (!result.success || !result.draftId) {
    logger.error('[CONVERSATION] Follow-up draft creation failed', {
      conversationId: conv.id, reason: result.reason,
    });
    return 'error';
  }

  // Record the attempt
  await prisma.followupAttempt.upsert({
    where: { conversation_id_attempt_number: { conversation_id: conv.id, attempt_number: attemptNumber } },
    create: {
      conversation_id: conv.id,
      attempt_number: attemptNumber,
      draft_id: result.draftId,
      status: 'draft_created',
      scheduled_at: conv.next_action_at,
      executed_at: new Date(),
    },
    update: {
      draft_id: result.draftId,
      status: 'draft_created',
      executed_at: new Date(),
    },
  });

  await prisma.leadConversation.update({
    where: { id: conv.id },
    data: {
      status: 'followup_due',
      followup_count: conv.followup_count + 1,
      next_action_at: null,
      next_action_type: null,
    },
  });

  return 'draft_created';
}

async function handleEladReminder(
  conv: LeadConversation & { lead: { id: string; status: string; email_suppressed: boolean; first_name: string; last_name: string | null; email: string; company: string } | null; campaign: { id: string; name: string } | null }
): Promise<void> {
  const { sendEscalationEmail } = await import('./escalation.service');
  await sendEscalationEmail(conv.id, 'elad_reminder_due');
  await prisma.leadConversation.update({
    where: { id: conv.id },
    data: { next_action_at: null, next_action_type: null, escalation_sent_at: new Date() },
  });
  logger.info('[CONVERSATION] Elad reminder sent', { conversationId: conv.id });
}

async function handleOooReview(
  conv: LeadConversation & { lead: { id: string; status: string; email_suppressed: boolean; first_name: string; last_name: string | null; email: string; company: string } | null; campaign: { id: string; name: string } | null }
): Promise<void> {
  // OOO period expired — create a follow-up draft for human approval
  const result = await createFollowupDraftForConversation(conv as LeadConversation, conv.followup_count + 1);
  if (!result.success || !result.draftId) {
    logger.error('[CONVERSATION] OOO review draft creation failed', {
      conversationId: conv.id, reason: result.reason,
    });
    return;
  }

  await prisma.followupAttempt.create({
    data: {
      conversation_id: conv.id,
      attempt_number: conv.followup_count + 1,
      draft_id: result.draftId,
      status: 'draft_created',
      scheduled_at: conv.next_action_at,
      executed_at: new Date(),
    },
  });

  await prisma.leadConversation.update({
    where: { id: conv.id },
    data: {
      status: 'followup_due',
      followup_count: conv.followup_count + 1,
      next_action_at: null,
      next_action_type: null,
    },
  });

  logger.info('[CONVERSATION] OOO review draft created', {
    conversationId: conv.id, draftId: result.draftId,
  });
}

export async function evaluateFollowups(): Promise<FollowupEvalStats> {
  const stats: FollowupEvalStats = {
    evaluated: 0, draftsCreated: 0, escalationsSent: 0, closed: 0, skipped: 0, errors: 0,
  };

  const now = new Date();

  const conversations = await prisma.leadConversation.findMany({
    where: {
      status: { notIn: ['closed', 'exhausted'] },
      next_action_at: { lte: now },
    },
    include: {
      lead: {
        select: {
          id: true, status: true, email_suppressed: true,
          first_name: true, last_name: true, email: true, company: true,
        },
      },
      campaign: { select: { id: true, name: true } },
    },
    orderBy: { next_action_at: 'asc' },
    take: 20,
  });

  logger.info('[CONVERSATION] Follow-up evaluation started', { count: conversations.length });

  for (const conv of conversations) {
    stats.evaluated++;

    logger.info('[CONVERSATION] Evaluating', {
      conversationId:   conv.id,
      leadId:           conv.lead_id,
      status:           conv.status,
      next_action_type: conv.next_action_type,
      followup_count:   conv.followup_count,
      max_followups:    conv.max_followups,
      classification:   conv.last_classification,
    });

    try {
      // Safety: skip if lead is terminal or suppressed
      if (!conv.lead || conv.lead.email_suppressed || CONVERSATION_CLOSE_STATUSES.has(conv.lead.status)) {
        logger.info('[CONVERSATION] TERMINAL LEAD — closing conversation, no draft will be created', {
          conversationId: conv.id,
          leadId:         conv.lead_id,
          leadStatus:     conv.lead?.status ?? 'missing',
          suppressed:     conv.lead?.email_suppressed ?? false,
        });
        await closeConversation(conv.id, `lead_status:${conv.lead?.status ?? 'missing'}`);
        stats.closed++;
        continue;
      }

      // Check no newer inbound reply arrived after awaiting_reply_since
      const newerReply = await prisma.emailEvent.findFirst({
        where: {
          lead_id: conv.lead_id,
          event_type: 'reply',
          created_at: { gt: conv.awaiting_reply_since ?? conv.created_at },
        },
        select: { id: true },
      });
      if (newerReply) {
        // Pipeline should have already handled this — clear the stale timer
        await prisma.leadConversation.update({
          where: { id: conv.id },
          data: { next_action_at: null },
        });
        logger.info('[CONVERSATION] Newer reply found — stale timer cleared', { conversationId: conv.id });
        stats.skipped++;
        continue;
      }

      switch (conv.next_action_type) {
        case 'create_followup_draft': {
          const outcome = await handleFollowupDue(conv);
          if (outcome === 'draft_created') stats.draftsCreated++;
          else if (outcome === 'exhausted') stats.escalationsSent++;
          else if (outcome === 'skipped') stats.skipped++;
          else stats.errors++;
          break;
        }
        case 'elad_reminder': {
          await handleEladReminder(conv);
          stats.escalationsSent++;
          break;
        }
        case 'ooo_review': {
          await handleOooReview(conv);
          stats.draftsCreated++;
          break;
        }
        default: {
          logger.warn('[CONVERSATION] Unknown next_action_type — clearing stale timer', {
            conversationId: conv.id, next_action_type: conv.next_action_type,
          });
          await prisma.leadConversation.update({
            where: { id: conv.id },
            data: { next_action_at: null },
          });
          stats.skipped++;
        }
      }
    } catch (err) {
      logger.error('[CONVERSATION] Error evaluating conversation', {
        conversationId: conv.id,
        error: err instanceof Error ? err.message : String(err),
      });
      stats.errors++;
    }
  }

  logger.info('[CONVERSATION] Follow-up evaluation complete', stats);
  return stats;
}
