// Decision Engine — Phase 5
// Determines what to do with each classified inbound event and its reply draft.
// Entry points: runDecisionForEvent(), runDecisionEngine()

import { prisma } from '../db';
import { logger } from '../logger';
import { deriveTemperature } from './reply.service';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

type DecisionAction = 'send_reply' | 'wait' | 'skip' | 'stop';
type DecisionTone   = 'soft' | 'balanced' | 'direct';
type DecisionGoal   = 'build_trust' | 'answer' | 'push_meeting' | 'close';
type Temperature    = 'cold' | 'warm' | 'hot';

interface DecisionOutput {
  action: DecisionAction;
  tone?: DecisionTone;
  goal?: DecisionGoal;
  reason: string;
}

export interface DecisionResult {
  status: 'decided' | 'skipped' | 'error';
  action?: DecisionAction;
  reason?: string;
  logId?: string;
}

export interface DecisionBatchStats {
  processed: number;
  auto_approved: number;
  waited: number;
  stopped: number;
  skipped: number;
  errors: number;
  details: Array<{
    event_id: string;
    status: DecisionResult['status'];
    action?: DecisionAction;
    reason?: string;
  }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

// Minimum prior interactions before sending a gracious close on not_interested.
const NOT_INTERESTED_CLOSE_THRESHOLD = 2;

// For reply-draft decisions: only block leads that are truly unreachable.
// Engaged statuses (Interested, Clarifying, Soft Opportunity, etc.) are set BY
// the classifier just before the decision engine runs — blocking on them would
// prevent every reply draft from being generated.
// This mirrors the same logic already used in generateReplyForEvent().
const REPLY_STOP_STATUSES = new Set([
  'Bounce',
  'Do Not Contact',
  'Closed Won',
]);

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

function toneForTemperature(temperature: Temperature): DecisionTone {
  if (temperature === 'hot')  return 'direct';
  if (temperature === 'warm') return 'balanced';
  return 'soft';
}

// Upgrades event-derived temperature using stored lead history, by at most one
// step. Prevents cold→hot jumps; stored context is a floor, not a ceiling.
// E.g. derived=cold, stored=hot → effective=warm (not hot).
function upgradeTemperature(derived: Temperature, stored: Temperature): Temperature {
  const rank: Record<Temperature, number> = { cold: 0, warm: 1, hot: 2 };
  if (rank[stored] <= rank[derived]) return derived;
  return derived === 'cold' ? 'warm' : 'hot';
}

// ─────────────────────────────────────────────────────────────────────────────
// Core decision logic (pure, no DB access)
// ─────────────────────────────────────────────────────────────────────────────

function computeDecision(opts: {
  classification: string;
  temperature: Temperature;
  interactionCount: number;
}): DecisionOutput {
  const { classification, temperature, interactionCount } = opts;

  switch (classification) {
    case 'interested':
      if (temperature === 'hot') {
        return {
          action: 'send_reply',
          tone: 'direct',
          goal: 'push_meeting',
          reason: 'hot interested lead — reply immediately to push meeting',
        };
      }
      if (temperature === 'warm') {
        return {
          action: 'send_reply',
          tone: 'balanced',
          goal: 'push_meeting',
          reason: 'warm interested lead — send reply',
        };
      }
      // cold: hold for human review
      return {
        action: 'wait',
        tone: 'soft',
        goal: 'build_trust',
        reason: 'cold interested lead — hold for human review before replying',
      };

    case 'clarifying':
      // Always reply; tone scales with temperature.
      return {
        action: 'send_reply',
        tone: toneForTemperature(temperature),
        goal: 'answer',
        reason: `clarifying question — reply with ${toneForTemperature(temperature)} tone`,
      };

    case 'soft_opportunity':
      return {
        action: 'wait',
        tone: 'soft',
        goal: 'build_trust',
        reason: 'soft opportunity — do not reply immediately; schedule a future follow-up',
      };

    case 'not_interested':
      return {
        action: 'send_reply',
        tone: 'soft',
        goal: 'close',
        reason: 'not interested — always send gracious close reply',
      };

    case 'meeting_intent':
    case 'rfp_requested':
      return {
        action: 'send_reply',
        tone: 'direct',
        goal: 'push_meeting',
        reason: `${classification} detected — immediate reply to schedule`,
      };

    default:
      return {
        action: 'skip',
        reason: `classification "${classification}" has no decision rule`,
      };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Single-event decision
// ─────────────────────────────────────────────────────────────────────────────

export async function runDecisionForEvent(eventId: string): Promise<DecisionResult> {
  const event = await prisma.emailEvent.findUnique({
    where: { id: eventId },
    include: {
      lead: {
        select: {
          id: true,
          status: true,
          email_suppressed: true,
          email_suppressed_reason: true,
          lead_score: true,
          lead_temperature: true,
        },
      },
      reply_draft: { select: { id: true, status: true } },
      decision:    { select: { id: true } },
    },
  });

  if (!event) {
    return { status: 'error', reason: 'EmailEvent not found' };
  }

  // ── Idempotency ──────────────────────────────────────────────────────────
  if (event.decision) {
    return { status: 'skipped', reason: 'decision already logged', logId: event.decision.id };
  }

  // ── Safety gate 1: must be fully classified ──────────────────────────────
  if (event.classification_status !== 'classified') {
    logger.info('[DECISION] Skipped — not classified', {
      eventId,
      classification_status: event.classification_status,
    });
    return {
      status: 'skipped',
      reason: `classification_status is "${event.classification_status ?? 'null'}", expected "classified"`,
    };
  }

  if (!event.ai_classification) {
    return { status: 'skipped', reason: 'event has no ai_classification' };
  }

  // ── Safety gate 2: must have a linked lead ───────────────────────────────
  if (!event.lead_id || !event.lead) {
    return { status: 'skipped', reason: 'event has no linked lead' };
  }

  const lead = event.lead;

  // ── Safety gate 3: lead must not be suppressed ───────────────────────────
  if (lead.email_suppressed) {
    logger.info('[DECISION] Skipped — lead suppressed', { eventId, leadId: event.lead_id });
    return { status: 'skipped', reason: 'lead email is suppressed' };
  }

  // ── Collect context signals ──────────────────────────────────────────────
  const [interactionCount, lastSentEvent] = await Promise.all([
    prisma.emailEvent.count({
      where: { lead_id: event.lead_id, event_type: 'sent' },
    }),
    prisma.emailEvent.findFirst({
      where: { lead_id: event.lead_id, event_type: 'sent' },
      orderBy: { created_at: 'desc' },
      select: { created_at: true },
    }),
  ]);

  const timeSinceLastReplyMs = lastSentEvent
    ? event.created_at.getTime() - lastSentEvent.created_at.getTime()
    : null;

  // ── Derive temperature (used for both decision and scheduling) ───────────
  // Start from the current event's signals, then lift by at most one step
  // using the lead's stored historical temperature.
  const derivedTemperature = deriveTemperature(event.ai_classification, event.interest_level);
  const storedTemperature  = (lead.lead_temperature ?? 'cold') as Temperature;
  const temperature        = upgradeTemperature(derivedTemperature, storedTemperature);

  // ── Safety gate 4: unreachable lead → force stop ─────────────────────────
  // Uses REPLY_STOP_STATUSES (narrower than TERMINAL_LEAD_STATUSES) because
  // engaged statuses like 'Interested' and 'Clarifying' are set by the classifier
  // in the step immediately before this runs — blocking on them would prevent
  // every reply draft.
  const isNotInterestedClose = event.ai_classification === 'not_interested';
  const isTerminal = REPLY_STOP_STATUSES.has(lead.status) && !isNotInterestedClose;

  logger.info('[DECISION] Terminal check', {
    eventId,
    leadStatus: lead.status,
    aiClassification: event.ai_classification,
    isTerminal,
    isNotInterestedClose,
    note: isTerminal
      ? `BLOCKING draft: lead.status="${lead.status}" is in REPLY_STOP_STATUSES (unreachable lead)`
      : `Passing terminal check — proceeding to computeDecision()`,
  });

  const decision: DecisionOutput = isTerminal
    ? { action: 'stop', reason: `lead status "${lead.status}" is terminal` }
    : computeDecision({ classification: event.ai_classification, temperature, interactionCount });

  const draft = event.reply_draft;

  // ── Apply decision ───────────────────────────────────────────────────────
  try {
    const log = await prisma.$transaction(async (tx) => {
      if (draft && draft.status === 'pending') {
        if (decision.action === 'skip' || decision.action === 'stop') {
          await tx.draft.update({
            where: { id: draft.id },
            data: { status: 'cancelled' },
          });
        }
        // 'send_reply' and 'wait' → leave draft as pending for human review
      }

      return tx.decisionLog.create({
        data: {
          event_id: eventId,
          lead_id:  event.lead_id!,
          draft_id: draft?.id ?? null,
          action:   decision.action,
          tone:     decision.tone   ?? null,
          goal:     decision.goal   ?? null,
          reason:   decision.reason,
        },
      });
    });

    logger.info('[DECISION] Decision made', {
      eventId,
      leadId:              event.lead_id,
      action:              decision.action,
      tone:                decision.tone,
      goal:                decision.goal,
      derivedTemperature,
      storedTemperature,
      effectiveTemperature: temperature,
      leadScore:           lead.lead_score,
      interactionCount,
      timeSinceLastReplyHrs: timeSinceLastReplyMs != null
        ? (timeSinceLastReplyMs / 3_600_000).toFixed(1)
        : null,
      reason: decision.reason,
    });

    return { status: 'decided', action: decision.action, reason: decision.reason, logId: log.id };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    logger.error('[DECISION] Transaction failed', { eventId, error: reason });
    return { status: 'error', reason };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Batch: run decision engine over all eligible classified events
// ─────────────────────────────────────────────────────────────────────────────

export async function runDecisionEngine(): Promise<DecisionBatchStats> {
  const stats: DecisionBatchStats = {
    processed:    0,
    auto_approved: 0,
    waited:       0,
    stopped:      0,
    skipped:      0,
    errors:       0,
    details:      [],
  };

  // Eligible: classified reply events that have a draft but no decision yet.
  const events = await prisma.emailEvent.findMany({
    where: {
      event_type:            'reply',
      classification_status: 'classified',
      lead_id:               { not: null },
      reply_draft:           { isNot: null },
      decision:              { is: null },
    },
    orderBy: { classified_at: 'asc' },
    take: 100,
    select: { id: true },
  });

  logger.info('[DECISION] Starting engine run', { count: events.length });

  for (const { id: eventId } of events) {
    stats.processed++;
    try {
      const result = await runDecisionForEvent(eventId);

      if (result.status === 'decided') {
        if      (result.action === 'send_reply') stats.auto_approved++;
        else if (result.action === 'wait')       stats.waited++;
        else if (result.action === 'stop')       stats.stopped++;
        else                                     stats.skipped++;   // skip action
      } else if (result.status === 'skipped') {
        stats.skipped++;
      } else {
        stats.errors++;
      }

      stats.details.push({
        event_id: eventId,
        status:   result.status,
        ...(result.action ? { action: result.action } : {}),
        ...(result.reason ? { reason: result.reason } : {}),
      });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.error('[DECISION] Unexpected error', { eventId, error: reason });
      stats.errors++;
      stats.details.push({ event_id: eventId, status: 'error', reason });
    }
  }

  logger.info('[DECISION] Engine run complete', {
    processed:    stats.processed,
    auto_approved: stats.auto_approved,
    waited:       stats.waited,
    stopped:      stats.stopped,
    skipped:      stats.skipped,
    errors:       stats.errors,
  });

  return stats;
}
