// Full Pipeline Integration — Phase 7
// Orchestrates: classify → score → decision → draft generation for inbound reply events.
//
// Entry points:
//   processInboundEvent(eventId)  — process a single EmailEvent through the full pipeline
//   processPendingEvents()        — batch process all eligible reply events
//
// Idempotency guarantees:
//   - pipeline_status='processed' events are skipped (not re-processed)
//   - pipeline_status='processing' events are skipped (concurrent-run guard)
//   - classifyEvent()         skips already-classified events
//   - recalculateLeadScore()  is fully reproducible (deletes + recreates LeadScoreEvent rows)
//   - runDecisionForEvent()   skips events that already have a DecisionLog
//   - generateReplyForEvent() skips events whose reply_draft already exists (source_event_id @unique)

import { prisma } from '../db';
import { logger } from '../logger';
import { classifyEvent, isClassificationConfigured } from './classify.service';
import { generateReplyForEvent } from './reply.service';
import { runDecisionForEvent } from './decision.service';
import { recalculateLeadScore } from './scoring.service';
import { updateConversationOnInbound } from './conversation.service';

// ─────────────────────────────────────────────────────────────────────────────
// Campaign sequence stop — called as soon as a reply is confirmed for a lead.
// Idempotent: safe to call multiple times for the same event.
// ─────────────────────────────────────────────────────────────────────────────

async function stopCampaignOnReply(leadId: string, campaignId: string | null): Promise<void> {
  const leadFilter = campaignId
    ? { lead_id: leadId, campaign_id: campaignId, status: 'active' }
    : { lead_id: leadId, status: 'active' };

  const draftFilter = campaignId
    ? { lead_id: leadId, campaign_id: campaignId, draft_type: { in: ['campaign', 'followup'] }, status: { in: ['pending', 'approved'] } }
    : { lead_id: leadId, draft_type: { in: ['campaign', 'followup'] }, status: { in: ['pending', 'approved'] } };

  const [stoppedLeads, cancelledDrafts] = await Promise.all([
    prisma.campaignLead.updateMany({ where: leadFilter, data: { status: 'stopped' } }),
    prisma.draft.updateMany({ where: draftFilter, data: { status: 'cancelled' } }),
  ]);

  logger.info('[PIPELINE] Campaign sequence stopped due to reply', {
    leadId,
    campaignId: campaignId ?? 'all',
    campaignLeadsStopped: stoppedLeads.count,
    draftsCancelled: cancelledDrafts.count,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export interface PipelineResult {
  eventId: string;
  leadId: string | null;
  status: 'processed' | 'skipped' | 'failed';
  reason?: string;
  classification?: string;
  confidence?: number | null;
  scoreBefore?: number;
  scoreAfter?: number;
  temperature?: string;
  decisionAction?: string;
  draftCreated?: boolean;
  draftId?: string;
}

export interface PipelineBatchStats {
  total: number;
  processed: number;
  skipped: number;
  failed: number;
  results: PipelineResult[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Single-event pipeline
// ─────────────────────────────────────────────────────────────────────────────

export async function processInboundEvent(eventId: string): Promise<PipelineResult> {
  // ── Step 1: Load event ────────────────────────────────────────────────────
  const event = await prisma.emailEvent.findUnique({
    where: { id: eventId },
    include: {
      lead: { select: { id: true, lead_score: true } },
    },
  });

  if (!event) {
    logger.warn('[PIPELINE] EmailEvent not found', { eventId });
    return { eventId, leadId: null, status: 'failed', reason: 'EmailEvent not found' };
  }

  // ── Step 2: Validate eligibility ──────────────────────────────────────────

  // Only process inbound replies
  if (event.event_type !== 'reply') {
    logger.info('[PIPELINE] Skipping non-reply event', { eventId, event_type: event.event_type });
    return {
      eventId,
      leadId: event.lead_id,
      status: 'skipped',
      reason: `event_type is "${event.event_type}", expected "reply"`,
    };
  }

  // Must be matched to a lead
  if (!event.lead_id) {
    logger.info('[PIPELINE] Skipping unmatched event (no lead_id)', { eventId });
    return { eventId, leadId: null, status: 'skipped', reason: 'event has no lead_id (unmatched inbox message)' };
  }

  // Idempotency: already fully processed
  if (event.pipeline_status === 'processed') {
    logger.info('[PIPELINE] Already processed — skipping', { eventId });
    return {
      eventId,
      leadId: event.lead_id,
      status: 'skipped',
      reason: 'already processed',
      classification: event.ai_classification ?? undefined,
      confidence: event.ai_confidence,
    };
  }

  // Concurrent-run guard
  if (event.pipeline_status === 'processing') {
    logger.info('[PIPELINE] Concurrent processing detected — skipping', { eventId });
    return { eventId, leadId: event.lead_id, status: 'skipped', reason: 'concurrent processing detected' };
  }

  // ── Step 2.5: Immediately stop campaign sequence ──────────────────────────
  // Do this before marking in-flight so the campaign is stopped even if
  // pipeline processing fails later. Idempotent — safe on failed retries.
  await stopCampaignOnReply(event.lead_id, event.campaign_id ?? null);

  // ── Step 3: Mark as in-flight ─────────────────────────────────────────────
  await prisma.emailEvent.update({
    where: { id: eventId },
    data: { pipeline_status: 'processing', pipeline_error: null },
  });

  const scoreBefore = event.lead?.lead_score ?? 0;
  const partial: Omit<PipelineResult, 'status'> = { eventId, leadId: event.lead_id };

  try {
    // ── Step 4: Classify ──────────────────────────────────────────────────
    // Skip re-classification if already classified.
    // Skip events already waiting for human review (needs_review) — do not overwrite.
    if (event.classification_status === 'needs_review') {
      const reason = 'classification is pending human review';
      logger.info('[PIPELINE] Skipping — needs human review', { eventId });
      await prisma.emailEvent.update({
        where: { id: eventId },
        data: { pipeline_status: 'skipped', pipeline_error: reason },
      });
      return { ...partial, status: 'skipped', reason };
    }

    if (event.classification_status !== 'classified') {
      if (!isClassificationConfigured()) {
        const reason = 'classification not configured (OPENAI_API_KEY missing)';
        logger.warn('[PIPELINE] ' + reason, { eventId });
        await prisma.emailEvent.update({
          where: { id: eventId },
          data: { pipeline_status: 'skipped', pipeline_error: reason },
        });
        return { ...partial, status: 'skipped', reason };
      }
      logger.info('[PIPELINE] Classifying event', { eventId });
      await classifyEvent(eventId);
    }

    // ── Step 5: Reload classification result ─────────────────────────────
    const classified = await prisma.emailEvent.findUnique({
      where: { id: eventId },
      select: {
        classification_status: true,
        ai_classification: true,
        ai_confidence: true,
      },
    });

    partial.classification = classified?.ai_classification ?? undefined;
    partial.confidence = classified?.ai_confidence ?? null;

    // If still not classified (needs_review, failed) → skip rest of pipeline
    if (classified?.classification_status !== 'classified') {
      const reason = `classification_status="${classified?.classification_status ?? 'null'}" — human review required or classification failed`;
      logger.info('[PIPELINE] Skipping after classification', { eventId, reason });
      await prisma.emailEvent.update({
        where: { id: eventId },
        data: { pipeline_status: 'skipped', pipeline_error: reason },
      });
      return { ...partial, status: 'skipped', reason };
    }

    // ── Step 6: Recalculate lead score (non-fatal) ────────────────────────
    let scoreAfter = scoreBefore;
    try {
      const scoreResult = await recalculateLeadScore(event.lead_id);
      scoreAfter      = scoreResult.newScore;
      partial.temperature = scoreResult.newTemperature;
    } catch (scoreErr) {
      logger.warn('[PIPELINE] Score recalculation failed (non-fatal)', {
        eventId,
        error: scoreErr instanceof Error ? scoreErr.message : String(scoreErr),
      });
    }
    partial.scoreBefore = scoreBefore;
    partial.scoreAfter  = scoreAfter;

    // ── Step 7: Run decision engine ───────────────────────────────────────
    // IMPORTANT: run BEFORE generating the draft.
    // The decision engine auto-approves existing pending drafts when action='send_reply'.
    // By running it first (while no draft exists), the draft created in step 8 stays pending.
    logger.info('[AUTO_REPLY] Running decision engine', { eventId });
    const decisionResult = await runDecisionForEvent(eventId);

    // Always read the persisted decision action — handles both new decisions and already-logged ones.
    const decisionLog = await prisma.decisionLog.findUnique({
      where: { event_id: eventId },
      select: { action: true },
    });
    const decisionAction = decisionLog?.action;
    partial.decisionAction = decisionAction;

    logger.info('[PIPELINE] Decision engine result', {
      eventId,
      decisionEngineStatus: decisionResult.status,
      action: decisionAction,
      reason: decisionResult.reason,
    });

    // ── Step 8: Generate reply draft ─────────────────────────────────────
    // Draft is created for both 'send_reply' and 'wait' decisions so the user
    // always has something to review and approve in the Drafts page.
    // 'stop' and 'skip' decisions mean "do not reply" — no draft is generated.
    // All drafts stay 'pending' (no auto-approval here).
    partial.draftCreated = false;

    const shouldGenerateDraft = decisionAction === 'send_reply' || decisionAction === 'wait';

    logger.info('[AUTO_REPLY] Draft gate', {
      eventId,
      decisionAction,
      shouldGenerateDraft,
      decisionStatus: decisionResult.status,
      decisionReason: decisionResult.reason,
    });

    if (shouldGenerateDraft) {
      logger.info('[DRAFT] Generating reply draft', { eventId, decisionAction });
      const genResult = await generateReplyForEvent(eventId);
      partial.draftCreated = genResult.status === 'generated';
      partial.draftId      = genResult.draftId;

      if (genResult.status === 'generated') {
        logger.info('[DRAFT] Draft saved successfully', { eventId, draftId: genResult.draftId });
      } else if (genResult.status === 'skipped') {
        logger.info('[DRAFT] Draft generation skipped', { eventId, reason: genResult.reason });
      } else if (genResult.status === 'error') {
        // Non-fatal: log but continue; pipeline still counts as processed.
        logger.warn('[DRAFT] Draft generation failed (non-fatal)', {
          eventId,
          error: genResult.reason,
        });
      }
    } else {
      logger.warn('[AUTO_REPLY] No draft generated — decision blocked it', {
        eventId,
        decisionAction: decisionAction ?? 'undefined',
        decisionReason: decisionResult.reason,
        note: 'If decisionAction is "stop" and lead was just classified, this is the known terminal-status bug',
      });
    }

    // ── Step 9: Mark processed ────────────────────────────────────────────
    await prisma.emailEvent.update({
      where: { id: eventId },
      data: { pipeline_status: 'processed', processed_at: new Date(), pipeline_error: null },
    });

    // ── Step 10: Update conversation lifecycle (non-fatal) ────────────────
    // Must run AFTER pipeline_status='processed' so idempotent retries are
    // skipped before we reach this point. The conversation update uses
    // classified.ai_classification which is resolved in step 5.
    if (event.lead_id && classified?.ai_classification) {
      updateConversationOnInbound(
        event.lead_id,
        event.campaign_id ?? null,
        classified.ai_classification,
        event.created_at
      ).catch((err) => {
        logger.error('[PIPELINE] Conversation update failed (non-fatal)', {
          eventId,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }

    const result: PipelineResult = { ...partial, status: 'processed' };

    logger.info('[PIPELINE] Event fully processed', {
      eventId,
      leadId:         event.lead_id,
      classification: result.classification,
      confidence:     result.confidence,
      scoreBefore,
      scoreAfter,
      temperature:    result.temperature,
      decisionAction,
      draftCreated:   result.draftCreated,
      draftId:        result.draftId,
    });

    return result;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.error('[PIPELINE] Processing failed', { eventId, error: reason });

    // Mark as failed so it can be retried
    await prisma.emailEvent.update({
      where: { id: eventId },
      data: { pipeline_status: 'failed', pipeline_error: reason },
    }).catch(() => {
      // If even the status update fails (e.g., DB down), log and continue
      logger.error('[PIPELINE] Could not write failed status', { eventId });
    });

    return { ...partial, status: 'failed', reason };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Batch pipeline runner
// ─────────────────────────────────────────────────────────────────────────────

export async function processPendingEvents(): Promise<PipelineBatchStats> {
  // Eligible: inbound reply events matched to a lead, not yet successfully processed.
  // Includes: null (new), pending, failed (retryable). Excludes: processed, processing, skipped.
  const events = await prisma.emailEvent.findMany({
    where: {
      event_type: 'reply',
      lead_id:    { not: null },
      OR: [
        { pipeline_status: null },
        { pipeline_status: 'pending' },
        { pipeline_status: 'failed' },
      ],
    },
    orderBy: { created_at: 'asc' },
    take: 50,
    select: { id: true },
  });

  const stats: PipelineBatchStats = {
    total:     events.length,
    processed: 0,
    skipped:   0,
    failed:    0,
    results:   [],
  };

  logger.info('[PIPELINE] Starting batch run', { count: events.length });

  for (const { id: eventId } of events) {
    const result = await processInboundEvent(eventId);
    stats.results.push(result);

    if      (result.status === 'processed') stats.processed++;
    else if (result.status === 'skipped')   stats.skipped++;
    else                                    stats.failed++;
  }

  logger.info('[PIPELINE] Batch run complete', {
    total:     stats.total,
    processed: stats.processed,
    skipped:   stats.skipped,
    failed:    stats.failed,
  });

  return stats;
}
