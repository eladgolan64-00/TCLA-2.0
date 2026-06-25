// AI reply classification service — Phase 3
// Classifies inbound EmailEvent records (event_type='reply') using OpenAI.
// Entry points: classifyPendingEvents(), classifyEvent(), approveClassification(), rejectClassification()

import OpenAI from 'openai';
import { prisma } from '../db';
import { logger } from '../logger';
import { config } from '../config';
import { getSetting } from './settings.service';
import { TERMINAL_LEAD_STATUSES } from './safety.service';
import { updateLeadScoreAfterEvent } from './scoring.service';

// ─────────────────────────────────────────────────────────────────────────────
// Types & constants
// ─────────────────────────────────────────────────────────────────────────────

export const ALLOWED_CLASSIFICATIONS = [
  'interested',
  'clarifying',
  'not_interested',
  'soft_opportunity',
  'meeting_intent',
  'rfp_requested',
  'out_of_office',
  'bounce',
  'unsubscribe',
  'unknown',
] as const;

export type Classification = (typeof ALLOWED_CLASSIFICATIONS)[number];

export interface ClassificationResult {
  classification: Classification;
  confidence: number;
  reason: string;
  recommended_status: string;
  requires_human_review: boolean;
}

export interface ApplyResult {
  classificationStatus: 'classified' | 'needs_review';
  leadStatusChanged: boolean;
  leadSuppressed: boolean;
  skipReason?: string;
}

export interface ClassifyBatchStats {
  classified: number;
  needs_review: number;
  failed: number;
  skipped: number;
}

// Maps AI classification to lead CRM status.
// bounce, out_of_office, unsubscribe, and unknown are handled separately.
export const CLASSIFICATION_STATUS_MAP: Partial<Record<Classification, string>> = {
  interested: 'Interested',
  clarifying: 'Clarifying',
  not_interested: 'Not Interested',
  soft_opportunity: 'Soft Opportunity',
  meeting_intent: 'Meeting Scheduling',
  rfp_requested: 'RFP Requested',
  // unsubscribe → DNC handled explicitly (compliance bypass of terminal guard)
  // unknown → always needs_review, never auto-mapped
};

// Standard auto-apply threshold
const CONFIDENCE_THRESHOLD = 0.85;

// High-risk classifications need a higher bar to auto-apply.
// Below 0.95 → always needs_review so a human can confirm.
const HIGH_RISK_CONFIDENCE_THRESHOLD = 0.95;
const HIGH_RISK_CLASSIFICATIONS = new Set<Classification>([
  'not_interested',
  'unsubscribe',
  'rfp_requested',
]);

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI client (lazy init — skipped when OPENAI_API_KEY is absent)
// ─────────────────────────────────────────────────────────────────────────────

let _openai: OpenAI | null = null;
let _openaiKey: string | undefined;

function getOpenAIClient(): OpenAI {
  const apiKey = getSetting('openai_api_key') ?? config.openaiApiKey;
  if (!apiKey) {
    throw new Error('OPENAI_API_KEY is not configured — classification is unavailable');
  }
  if (!_openai || _openaiKey !== apiKey) {
    _openai = new OpenAI({ apiKey });
    _openaiKey = apiKey;
  }
  return _openai;
}

export function isClassificationConfigured(): boolean {
  return Boolean(getSetting('openai_api_key') ?? config.openaiApiKey);
}

// ─────────────────────────────────────────────────────────────────────────────
// Prompt builder
// ─────────────────────────────────────────────────────────────────────────────

async function buildPrompt(event: {
  id: string;
  lead_id: string;
  subject: string | null;
  body_text: string | null;
}): Promise<string> {
  const lead = await prisma.lead.findUnique({
    where: { id: event.lead_id },
    select: { status: true, company: true, role: true },
  });

  // Last 3 outbound emails for conversation context (oldest first)
  const sentEvents = await prisma.emailEvent.findMany({
    where: { lead_id: event.lead_id, event_type: 'sent' },
    orderBy: { created_at: 'desc' },
    take: 3,
    select: { subject: true, body_text: true, created_at: true },
  });

  const contextLines = sentEvents
    .reverse()
    .map((e, i) => {
      const date = e.created_at.toISOString().slice(0, 10);
      return `[Outbound ${i + 1} — ${date}]\nSubject: ${e.subject ?? '(none)'}\n${(e.body_text ?? '').slice(0, 300)}`;
    })
    .join('\n\n');

  return `You are an email reply classifier for a B2B cold email system.
Classify the inbound email reply below and return ONLY a JSON object — no markdown, no extra text.

Lead info:
- Current CRM status: ${lead?.status ?? 'Unknown'}
- Company: ${lead?.company ?? 'Unknown'}
- Role: ${lead?.role ?? 'Unknown'}

Inbound email:
Subject: ${event.subject ?? '(no subject)'}
Body:
${(event.body_text ?? '').slice(0, 1500)}

Our recent outbound emails to this lead (conversation context):
${contextLines || '(no prior outbound emails found)'}

Classify this inbound email into exactly ONE of:
- interested: lead is interested in learning more
- clarifying: lead is asking a question or wants info before deciding
- not_interested: lead has clearly declined
- soft_opportunity: lead is not ready now but open to future contact
- meeting_intent: lead wants to schedule a call or meeting
- rfp_requested: lead wants a proposal, pricing, or formal document
- out_of_office: automated out-of-office or vacation reply
- bounce: email delivery failure or mailer-daemon message
- unsubscribe: lead requests removal from contact list
- unknown: intent cannot be determined with reasonable confidence

Return ONLY this JSON object:
{
  "classification": "<one of the 10 categories>",
  "confidence": <0.0–1.0>,
  "reason": "<one to two sentences, max 100 words>",
  "recommended_status": "<suggested CRM status>",
  "requires_human_review": <true|false>
}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// OpenAI call + response parsing
// ─────────────────────────────────────────────────────────────────────────────

async function callOpenAI(prompt: string): Promise<ClassificationResult> {
  const client = getOpenAIClient();

  const response = await client.chat.completions.create({
    model: getSetting('openai_model') ?? 'gpt-4o-mini',
    messages: [{ role: 'user', content: prompt }],
    temperature: 0,
    max_tokens: 300,
  });

  const raw = response.choices[0]?.message?.content?.trim() ?? '';
  if (!raw) throw new Error('OpenAI returned an empty response');

  // Strip accidental markdown code fences
  const cleaned = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new Error(`OpenAI response is not valid JSON: ${cleaned.slice(0, 200)}`);
  }

  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('OpenAI response is not a JSON object');
  }

  const obj = parsed as Record<string, unknown>;

  if (typeof obj.classification !== 'string') {
    throw new Error(`Missing or invalid "classification" field: ${JSON.stringify(obj)}`);
  }
  if (!ALLOWED_CLASSIFICATIONS.includes(obj.classification as Classification)) {
    throw new Error(`Unknown classification value: "${obj.classification}"`);
  }
  if (typeof obj.confidence !== 'number') {
    throw new Error(`Missing or invalid "confidence" field: ${JSON.stringify(obj)}`);
  }

  return {
    classification: obj.classification as Classification,
    confidence: Math.min(1, Math.max(0, obj.confidence)),
    reason: typeof obj.reason === 'string' ? obj.reason : '',
    recommended_status: typeof obj.recommended_status === 'string' ? obj.recommended_status : '',
    requires_human_review: Boolean(obj.requires_human_review),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Interest level — derived signal, computed from classification + body text.
// Pure function: no DB access, no side-effects.
//
// Rules:
//   meeting_intent | rfp_requested          → high
//   interested + explicit-intent keywords   → high
//   interested (vague/short)                → medium
//   clarifying + 2+ question marks          → medium
//   clarifying (single question)            → low
//   soft_opportunity                        → medium
//   all other classifications               → null (not applicable)
// ─────────────────────────────────────────────────────────────────────────────

const EXPLICIT_INTENT_RE =
  /\b(call|demo|schedule|meeting|chat|discuss|connect|learn more|tell me more|next steps?|hear more|set up|book|available|when can|free time|interested in talking|jump on|hop on)\b/i;

export function computeInterestLevel(
  classification: Classification,
  bodyText: string | null
): 'low' | 'medium' | 'high' | null {
  if (classification === 'meeting_intent' || classification === 'rfp_requested') return 'high';

  if (classification === 'interested') {
    return EXPLICIT_INTENT_RE.test(bodyText ?? '') ? 'high' : 'medium';
  }

  if (classification === 'clarifying') {
    const questionCount = (bodyText ?? '').match(/\?/g)?.length ?? 0;
    return questionCount >= 2 ? 'medium' : 'low';
  }

  if (classification === 'soft_opportunity') return 'medium';

  return null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Apply classification result to a lead (exported for testability)
//
// Safety rules (evaluated in order):
//   1. bounce          — bypass terminal guard, suppress lead (data fact)
//   2. out_of_office   — never changes status; schedules ooo_followup_at
//   3. unknown         — always needs_review; no status change
//   4. high-risk check — not_interested | unsubscribe | rfp_requested need >= 0.95
//   5. unsubscribe     — compliance bypass of terminal guard (passed step 4)
//   6. terminal guard  — any remaining classification on a terminal lead → needs_review
//   7. low confidence  — < 0.85 → needs_review
//   8. status mapping  — auto-apply from CLASSIFICATION_STATUS_MAP
// ─────────────────────────────────────────────────────────────────────────────

export async function applyClassificationResult(
  event: { id: string; lead_id: string | null },
  result: ClassificationResult,
  opts: { forceApply?: boolean } = {}
): Promise<ApplyResult> {
  if (!event.lead_id) {
    return {
      classificationStatus: 'needs_review',
      leadStatusChanged: false,
      leadSuppressed: false,
      skipReason: 'no lead_id on event',
    };
  }

  const lead = await prisma.lead.findUnique({ where: { id: event.lead_id } });
  if (!lead) {
    return {
      classificationStatus: 'needs_review',
      leadStatusChanged: false,
      leadSuppressed: false,
      skipReason: 'lead not found',
    };
  }

  const isLeadTerminal = TERMINAL_LEAD_STATUSES.has(lead.status);
  const isHighConfidence = opts.forceApply || result.confidence >= CONFIDENCE_THRESHOLD;

  // ── 1. Bounce: suppress lead (bypasses terminal guard — data fact) ─────────
  if (result.classification === 'bounce') {
    if (!isHighConfidence) {
      logger.info('[CLASSIFY] bounce below confidence threshold → needs_review', {
        leadId: lead.id, confidence: result.confidence,
      });
      return { classificationStatus: 'needs_review', leadStatusChanged: false, leadSuppressed: false };
    }
    await prisma.lead.update({
      where: { id: lead.id },
      data: { status: 'Bounce', email_suppressed: true, email_suppressed_reason: 'bounce' },
    });
    logger.info('[CLASSIFY] Lead suppressed (bounce) — auto-applied', {
      leadId: lead.id, eventId: event.id,
    });
    return { classificationStatus: 'classified', leadStatusChanged: true, leadSuppressed: true };
  }

  // ── 2. OOO: schedule follow-up; never change lead status ──────────────────
  if (result.classification === 'out_of_office') {
    const followupDays = 5 + Math.floor(Math.random() * 3); // 5–7 days
    const oooFollowupAt = new Date(Date.now() + followupDays * 24 * 60 * 60 * 1000);
    await prisma.lead.update({ where: { id: lead.id }, data: { ooo_followup_at: oooFollowupAt } });
    logger.info('[CLASSIFY] OOO — follow-up scheduled, status unchanged', {
      leadId: lead.id, followupDays, oooFollowupAt: oooFollowupAt.toISOString(),
    });
    return { classificationStatus: 'classified', leadStatusChanged: false, leadSuppressed: false };
  }

  // ── 3. Unknown: always needs human review, never auto-map ─────────────────
  if (result.classification === 'unknown') {
    logger.info('[CLASSIFY] unknown classification → needs_review (no status change)', {
      leadId: lead.id, confidence: result.confidence,
    });
    return {
      classificationStatus: 'needs_review',
      leadStatusChanged: false,
      leadSuppressed: false,
      skipReason: 'classification is unknown',
    };
  }

  // ── 4. High-risk threshold (not_interested | unsubscribe | rfp_requested) ──
  if (!opts.forceApply && HIGH_RISK_CLASSIFICATIONS.has(result.classification)) {
    if (result.confidence < HIGH_RISK_CONFIDENCE_THRESHOLD) {
      logger.info('[CLASSIFY] High-risk classification below 0.95 threshold → needs_review', {
        leadId: lead.id,
        classification: result.classification,
        confidence: result.confidence,
        threshold: HIGH_RISK_CONFIDENCE_THRESHOLD,
      });
      return {
        classificationStatus: 'needs_review',
        leadStatusChanged: false,
        leadSuppressed: false,
        skipReason: `high-risk classification requires confidence >= ${HIGH_RISK_CONFIDENCE_THRESHOLD}`,
      };
    }
  }

  // ── 5. Unsubscribe: compliance — bypasses terminal guard ──────────────────
  // (already passed high-risk check above, so confidence >= 0.95 or forceApply)
  if (result.classification === 'unsubscribe') {
    const alreadyDnc = lead.status === 'Do Not Contact';
    if (!alreadyDnc) {
      await prisma.lead.update({ where: { id: lead.id }, data: { status: 'Do Not Contact' } });
    }
    logger.info('[CLASSIFY] unsubscribe — Lead marked Do Not Contact', {
      leadId: lead.id, eventId: event.id, alreadyDnc, autoApplied: true,
    });
    return { classificationStatus: 'classified', leadStatusChanged: !alreadyDnc, leadSuppressed: false };
  }

  // ── 6. Terminal lead guard ────────────────────────────────────────────────
  if (isLeadTerminal && !opts.forceApply) {
    logger.info('[CLASSIFY] Lead is terminal — needs_review, status not changed', {
      leadId: lead.id,
      currentStatus: lead.status,
      classification: result.classification,
      confidence: result.confidence,
    });
    return {
      classificationStatus: 'needs_review',
      leadStatusChanged: false,
      leadSuppressed: false,
      skipReason: `lead is in terminal status "${lead.status}"`,
    };
  }

  // ── 7. Low confidence ─────────────────────────────────────────────────────
  if (!isHighConfidence) {
    logger.info('[CLASSIFY] Low confidence → needs_review', {
      leadId: lead.id,
      classification: result.classification,
      confidence: result.confidence,
      threshold: CONFIDENCE_THRESHOLD,
    });
    return { classificationStatus: 'needs_review', leadStatusChanged: false, leadSuppressed: false };
  }

  // ── 8. Apply status mapping ───────────────────────────────────────────────
  const newStatus = CLASSIFICATION_STATUS_MAP[result.classification];
  if (newStatus) {
    await prisma.lead.update({ where: { id: lead.id }, data: { status: newStatus } });
    logger.info('[CLASSIFY] Lead status updated — auto-applied', {
      leadId: lead.id,
      oldStatus: lead.status,
      newStatus,
      classification: result.classification,
      confidence: result.confidence,
    });
    return { classificationStatus: 'classified', leadStatusChanged: true, leadSuppressed: false };
  }

  return { classificationStatus: 'classified', leadStatusChanged: false, leadSuppressed: false };
}

// ─────────────────────────────────────────────────────────────────────────────
// Classify a single event (full AI flow)
// ─────────────────────────────────────────────────────────────────────────────

export async function classifyEvent(eventId: string): Promise<void> {
  const event = await prisma.emailEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new Error(`EmailEvent not found: ${eventId}`);

  if (event.classification_status === 'classified') {
    logger.info('[CLASSIFY] Already classified — skipping', { eventId });
    return;
  }

  // Mark as pending immediately to guard against concurrent re-runs
  await prisma.emailEvent.update({
    where: { id: eventId },
    data: { classification_status: 'pending' },
  });

  let result: ClassificationResult;
  try {
    const prompt = await buildPrompt({
      id: event.id,
      lead_id: event.lead_id!,
      subject: event.subject,
      body_text: event.body_text,
    });
    result = await callOpenAI(prompt);
    logger.info('[CLASSIFY] AI returned classification', {
      eventId,
      classification: result.classification,
      confidence: result.confidence,
      requiresHumanReview: result.requires_human_review,
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    await prisma.emailEvent.update({
      where: { id: eventId },
      data: { classification_status: 'failed', classification_reason: reason, classified_at: new Date() },
    });
    logger.error('[CLASSIFY] Classification failed', { eventId, error: reason });
    return;
  }

  const interestLevel = computeInterestLevel(result.classification, event.body_text);

  // Load current lead status BEFORE applying — the decision engine will read the UPDATED status,
  // so log what it was before for debugging the terminal-status flow.
  const leadBeforeApply = event.lead_id
    ? await prisma.lead.findUnique({ where: { id: event.lead_id }, select: { status: true } })
    : null;
  logger.info('[CLASSIFICATION] Applying classification result', {
    eventId,
    classification: result.classification,
    confidence: result.confidence,
    leadStatusBefore: leadBeforeApply?.status ?? 'unknown',
  });

  const applyResult = await applyClassificationResult(event, result);

  const leadAfterApply = event.lead_id
    ? await prisma.lead.findUnique({ where: { id: event.lead_id }, select: { status: true } })
    : null;
  logger.info('[CLASSIFICATION] Lead status after apply', {
    eventId,
    classificationStatus: applyResult.classificationStatus,
    leadStatusAfter: leadAfterApply?.status ?? 'unknown',
    leadStatusChanged: applyResult.leadStatusChanged,
    skipReason: applyResult.skipReason,
    warning: applyResult.classificationStatus === 'classified' && leadAfterApply?.status
      ? `Decision engine will see lead.status="${leadAfterApply.status}" — if this is in TERMINAL_LEAD_STATUSES, decision will be "stop" and no draft will be created`
      : undefined,
  });

  await prisma.emailEvent.update({
    where: { id: eventId },
    data: {
      ai_classification: result.classification,
      ai_confidence: result.confidence,
      classification_status: applyResult.classificationStatus,
      classification_reason: result.reason,
      classified_at: new Date(),
      interest_level: interestLevel,
    },
  });

  const autoApplied = applyResult.classificationStatus === 'classified';
  logger.info(autoApplied ? '[CLASSIFY] Event auto-applied' : '[CLASSIFY] Event needs_review', {
    eventId,
    classification: result.classification,
    confidence: result.confidence,
    interestLevel,
    autoApplied,
    leadStatusChanged: applyResult.leadStatusChanged,
    leadSuppressed: applyResult.leadSuppressed,
    ...(applyResult.skipReason ? { skipReason: applyResult.skipReason } : {}),
  });

  // Phase 6: recalculate lead score from full history (non-fatal)
  await updateLeadScoreAfterEvent(eventId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Batch classify all pending inbound reply events
// ─────────────────────────────────────────────────────────────────────────────

export async function classifyPendingEvents(): Promise<ClassifyBatchStats> {
  const stats: ClassifyBatchStats = { classified: 0, needs_review: 0, failed: 0, skipped: 0 };

  const events = await prisma.emailEvent.findMany({
    where: {
      event_type: 'reply',
      lead_id: { not: null },
      OR: [{ classification_status: null }, { classification_status: 'pending' }],
    },
    orderBy: { created_at: 'asc' },
    take: 50,
  });

  logger.info('[CLASSIFY] Starting batch classification', { count: events.length });

  for (const event of events) {
    try {
      await classifyEvent(event.id);
      const updated = await prisma.emailEvent.findUnique({
        where: { id: event.id },
        select: { classification_status: true },
      });
      const status = updated?.classification_status;
      if (status === 'classified') stats.classified++;
      else if (status === 'needs_review') stats.needs_review++;
      else if (status === 'failed') stats.failed++;
      else stats.skipped++;
    } catch (err) {
      logger.error('[CLASSIFY] Unexpected error during batch', {
        eventId: event.id,
        error: err instanceof Error ? err.message : String(err),
      });
      stats.failed++;
    }
  }

  logger.info('[CLASSIFY] Batch complete', stats);
  return stats;
}

// ─────────────────────────────────────────────────────────────────────────────
// Human review: approve a needs_review classification
// Applies lead status changes that were held back due to low confidence or
// terminal status. forceApply=true bypasses all automatic guards.
// ─────────────────────────────────────────────────────────────────────────────

export async function approveClassification(eventId: string): Promise<void> {
  const event = await prisma.emailEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new Error(`EmailEvent not found: ${eventId}`);
  if (event.classification_status !== 'needs_review') {
    throw new Error(
      `Event is not in needs_review state (current: "${event.classification_status}")`
    );
  }
  if (!event.ai_classification) {
    throw new Error('Event has no ai_classification to approve');
  }

  const result: ClassificationResult = {
    classification: event.ai_classification as Classification,
    confidence: 1.0,
    reason: event.classification_reason ?? '',
    recommended_status: '',
    requires_human_review: false,
  };

  const applyResult = await applyClassificationResult(event, result, { forceApply: true });

  await prisma.emailEvent.update({
    where: { id: eventId },
    data: {
      classification_status: 'classified',
      classified_at: new Date(),
      // Reset pipeline state so the next batch run (or an immediate re-trigger)
      // picks this event up and generates a reply draft.
      pipeline_status: null,
      pipeline_error: null,
    },
  });

  logger.info('[CLASSIFY] Classification approved by human', {
    eventId,
    classification: event.ai_classification,
    leadStatusChanged: applyResult.leadStatusChanged,
    leadSuppressed: applyResult.leadSuppressed,
  });

  // Phase 6: recalculate lead score now that classification is confirmed (non-fatal)
  await updateLeadScoreAfterEvent(eventId);
}

// ─────────────────────────────────────────────────────────────────────────────
// Human review: reject a needs_review classification (no lead changes applied)
// ─────────────────────────────────────────────────────────────────────────────

export async function rejectClassification(eventId: string): Promise<void> {
  const event = await prisma.emailEvent.findUnique({ where: { id: eventId } });
  if (!event) throw new Error(`EmailEvent not found: ${eventId}`);
  if (event.classification_status !== 'needs_review') {
    throw new Error(
      `Event is not in needs_review state (current: "${event.classification_status}")`
    );
  }

  await prisma.emailEvent.update({
    where: { id: eventId },
    data: {
      classification_status: 'failed',
      classification_reason: 'Manually rejected by reviewer',
      classified_at: new Date(),
    },
  });

  logger.info('[CLASSIFY] Classification rejected by human', { eventId });
}
