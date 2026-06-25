// Lead Scoring Engine — Phase 6
// Computes a 0–100 score for each lead from stored EmailEvent history.
// Scores are fully reproducible: recalculateLeadScore() deletes and recreates
// LeadScoreEvent rows so calling it twice yields the same result.
//
// Entry points:
//   recalculateLeadScore(leadId)          — rebuild score from history
//   updateLeadScoreAfterEvent(eventId)    — thin wrapper, non-fatal
//   getLeadTemperature(score)             — pure mapping 0-30=cold, 31-70=warm, 71-100=hot

import { prisma } from '../db';
import { logger } from '../logger';

// ─────────────────────────────────────────────────────────────────────────────
// Types
// ─────────────────────────────────────────────────────────────────────────────

export type LeadTemperature = 'cold' | 'warm' | 'hot';

export interface ScoreBreakdown {
  delta: number;
  reason: string;
  source_event_id?: string;
}

export interface RecalculateResult {
  leadId: string;
  previousScore: number;
  newScore: number;
  previousTemperature: string;
  newTemperature: LeadTemperature;
  breakdown: ScoreBreakdown[];
}

// ─────────────────────────────────────────────────────────────────────────────
// Constants
// ─────────────────────────────────────────────────────────────────────────────

// Points added/subtracted per AI classification on a reply event.
const CLASSIFICATION_SCORES: Record<string, number> = {
  interested:       30,
  clarifying:       15,
  meeting_intent:   40,
  rfp_requested:    50,
  soft_opportunity: 10,
  not_interested:  -50,
  unsubscribe:    -100,
  bounce:         -100,
};

// Flat engagement bonus per inbound reply — classification-aware.
// Replaces the old flat +20 that inflated score regardless of reply quality.
const ENGAGEMENT_BONUS: Partial<Record<string, number>> = {
  interested:       20,
  meeting_intent:   20,
  rfp_requested:    20,
  clarifying:       12,
  soft_opportunity:  5,
  // not_interested, unsubscribe, bounce, out_of_office, unknown → 0 (classification delta is the signal)
};

// Fast-reply (+24h) bonus — only meaningful for genuinely engaged replies.
const FAST_REPLY_BONUS: Partial<Record<string, number>> = {
  interested:      10,
  meeting_intent:  10,
  rfp_requested:   10,
  clarifying:       7,
  // soft_opportunity and below → no fast-reply credit
};

// Diminishing returns for engagement/fast-reply bonuses (0-indexed reply position).
// Classification deltas are always at full value — each reply's quality is independent.
function replyDecayFactor(replyIndex: number): number {
  if (replyIndex === 0) return 1.00;
  if (replyIndex === 1) return 0.75;
  if (replyIndex === 2) return 0.50;
  return 0.25;
}

const MS_24H  = 24 * 60 * 60 * 1000;
const MS_7DAY =  7 * 24 * 60 * 60 * 1000;

// ─────────────────────────────────────────────────────────────────────────────
// Pure helpers
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Maps a numeric score to a temperature string.
 *   0–30  → cold
 *   31–70 → warm
 *   71–100 → hot
 */
export function getLeadTemperature(score: number): LeadTemperature {
  if (score >= 71) return 'hot';
  if (score >= 31) return 'warm';
  return 'cold';
}

// ─────────────────────────────────────────────────────────────────────────────
// Core recalculation — builds score from full EmailEvent history
// ─────────────────────────────────────────────────────────────────────────────

export async function recalculateLeadScore(leadId: string): Promise<RecalculateResult> {
  const lead = await prisma.lead.findUnique({ where: { id: leadId } });
  if (!lead) throw new Error(`Lead not found: ${leadId}`);

  const previousScore       = lead.lead_score;
  const previousTemperature = lead.lead_temperature;

  // Load all email events for this lead, chronologically
  const allEvents = await prisma.emailEvent.findMany({
    where: { lead_id: leadId },
    orderBy: { created_at: 'asc' },
  });

  const sentEvents  = allEvents.filter((e) => e.event_type === 'sent');
  const replyEvents = allEvents.filter((e) => e.event_type === 'reply');

  // Check whether the lead has finished any campaign sequence
  const completedCampaignLead = await prisma.campaignLead.findFirst({
    where: { lead_id: leadId, status: 'completed' },
  });

  const breakdown: ScoreBreakdown[] = [];
  let rawScore = 0;

  // ── Per-reply scoring ─────────────────────────────────────────────────────
  for (let i = 0; i < replyEvents.length; i++) {
    const reply = replyEvents[i];
    const cls   = reply.ai_classification ?? 'unknown';
    const decay = replyDecayFactor(i);

    // Engagement bonus: classification-aware + diminishing returns
    const engBonus = ENGAGEMENT_BONUS[cls];
    if (engBonus) {
      const delta = Math.round(engBonus * decay);
      breakdown.push({
        delta,
        reason: `inbound reply — ${cls} (engagement ×${decay})`,
        source_event_id: reply.id,
      });
      rawScore += delta;
    }

    // Fast-reply bonus: only for genuinely engaged types, also decayed
    const fastBonus = FAST_REPLY_BONUS[cls];
    if (fastBonus) {
      const prevSent = sentEvents.filter((e) => e.created_at < reply.created_at).at(-1);
      if (prevSent && (reply.created_at.getTime() - prevSent.created_at.getTime()) <= MS_24H) {
        const delta = Math.round(fastBonus * decay);
        breakdown.push({
          delta,
          reason: `reply within 24h — ${cls} (fast-reply ×${decay})`,
          source_event_id: reply.id,
        });
        rawScore += delta;
      }
    }

    // Classification delta — always at full value (each reply's quality is independent)
    if (CLASSIFICATION_SCORES[cls] !== undefined) {
      const delta = CLASSIFICATION_SCORES[cls];
      breakdown.push({ delta, reason: cls, source_event_id: reply.id });
      rawScore += delta;
    }
  }

  // +10 once for multiple replies in the same lead's thread
  if (replyEvents.length >= 2) {
    breakdown.push({ delta: 10, reason: 'multiple replies in thread' });
    rawScore += 10;
  }

  // ── Negative: sequence completed with no reply ever ───────────────────────
  if (completedCampaignLead && replyEvents.length === 0) {
    breakdown.push({ delta: -20, reason: 'no reply after sequence end' });
    rawScore -= 20;
  }

  // ── Negative: no reply for 7+ days after last outbound ───────────────────
  if (sentEvents.length > 0) {
    const lastSent  = sentEvents.at(-1)!;
    const lastReply = replyEvents
      .filter((r) => r.created_at > lastSent.created_at)
      .at(-1);

    const daysSinceLastSent = (Date.now() - lastSent.created_at.getTime()) / MS_7DAY;
    if (!lastReply && daysSinceLastSent >= 1) {
      // 1 × MS_7DAY = 7 days
      breakdown.push({ delta: -10, reason: 'no reply for 7+ days after last outbound' });
      rawScore -= 10;
    }
  }

  // ── Time decay: penalise stale engagement ────────────────────────────────
  // Applied only when the lead has replied at least once. Leads that never
  // replied are already penalised by the "no reply after sequence" / "7-day"
  // rules above; this rule prevents historically-warm leads from staying
  // warm forever after they go silent.
  if (replyEvents.length > 0) {
    const lastInbound = replyEvents.at(-1)!;
    const daysStale   = (Date.now() - lastInbound.created_at.getTime()) / MS_24H;
    if (daysStale >= 90) {
      breakdown.push({ delta: -30, reason: 'last inbound reply 90+ days ago — decay' });
      rawScore -= 30;
    } else if (daysStale >= 60) {
      breakdown.push({ delta: -20, reason: 'last inbound reply 60–89 days ago — decay' });
      rawScore -= 20;
    } else if (daysStale >= 30) {
      breakdown.push({ delta: -10, reason: 'last inbound reply 30–59 days ago — decay' });
      rawScore -= 10;
    }
  }

  // ── Clamp to [0, 100] ─────────────────────────────────────────────────────
  const newScore       = Math.min(100, Math.max(0, rawScore));
  const newTemperature = getLeadTemperature(newScore);

  // ── Persist atomically ───────────────────────────────────────────────────
  await prisma.$transaction(async (tx) => {
    await tx.lead.update({
      where: { id: leadId },
      data: { lead_score: newScore, lead_temperature: newTemperature },
    });

    // Wipe previous score history so recalculation is idempotent
    await tx.leadScoreEvent.deleteMany({ where: { lead_id: leadId } });

    if (breakdown.length > 0) {
      await tx.leadScoreEvent.createMany({
        data: breakdown.map((b) => ({
          lead_id:         leadId,
          delta:           b.delta,
          reason:          b.reason,
          source_event_id: b.source_event_id ?? null,
        })),
      });
    }
  });

  const temperatureChanged = previousTemperature !== newTemperature;

  logger.info('[SCORING] Lead score recalculated', {
    leadId,
    previousScore,
    newScore,
    previousTemperature,
    newTemperature,
    temperatureChanged,
    reasons: breakdown.map(
      (b) => `${b.delta > 0 ? '+' : ''}${b.delta} (${b.reason})`
    ),
  });

  return {
    leadId,
    previousScore,
    newScore,
    previousTemperature,
    newTemperature,
    breakdown,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// Thin event-triggered wrapper (non-fatal: errors are logged, not propagated)
// ─────────────────────────────────────────────────────────────────────────────

export async function updateLeadScoreAfterEvent(eventId: string): Promise<void> {
  let leadId: string | null = null;

  try {
    const event = await prisma.emailEvent.findUnique({
      where: { id: eventId },
      select: { lead_id: true },
    });
    leadId = event?.lead_id ?? null;
    if (!leadId) return;

    await recalculateLeadScore(leadId);
  } catch (err) {
    logger.error('[SCORING] Failed to update lead score after event', {
      eventId,
      leadId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
