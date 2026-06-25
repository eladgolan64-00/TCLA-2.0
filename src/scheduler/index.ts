// Scheduler — runs every 10 minutes via node-cron.
// Finds approved drafts that are due and sends them, respecting all safety rules.
// After sending, evaluates follow-up timers and processes any Elad escalation replies.
// An in-process lock prevents overlapping runs.

import cron from 'node-cron';
import { prisma } from '../db';
import { logger } from '../logger';
import { sendDraft } from '../services/send.service';
import { runAllSafetyChecks } from '../services/safety.service';
import { evaluateFollowups } from '../services/conversation.service';
import { processEscalationReplies } from '../services/escalation.service';
import { sendDailySummary } from '../services/daily-summary.service';

let isRunning = false;

export async function runScheduledSends(): Promise<{
  sent: number;
  skipped: number;
  failed: number;
}> {
  if (isRunning) {
    logger.info('[SCHEDULER] Previous run still in progress — skipping this tick');
    return { sent: 0, skipped: 0, failed: 0 };
  }

  isRunning = true;
  const stats = { sent: 0, skipped: 0, failed: 0 };

  try {
    const now = new Date();

    // Fetch all approved drafts whose scheduled_at is in the past (or unset)
    const candidates = await prisma.draft.findMany({
      where: {
        status: 'approved',
        OR: [{ scheduled_at: null }, { scheduled_at: { lte: now } }],
      },
      select: { id: true, lead_id: true, campaign_id: true, status: true, draft_type: true },
      orderBy: { scheduled_at: 'asc' },
    });

    logger.info('[SCHEDULER] Run started', { candidateCount: candidates.length });

    for (const draft of candidates) {
      // Pre-check safety rules to log skip reasons before attempting send
      const safetyCheck = await runAllSafetyChecks(draft, true);

      if (!safetyCheck.ok) {
        logger.info('[SCHEDULER] Skipping draft', {
          draftId: draft.id,
          leadId: draft.lead_id,
          campaignId: draft.campaign_id,
          reason: safetyCheck.reason,
        });
        stats.skipped++;
        continue;
      }

      try {
        // sendDraft re-checks safety + uses an in-transaction status guard
        // to prevent double-sends even under concurrent scheduler ticks
        await sendDraft(draft.id, true);
        stats.sent++;
      } catch (err) {
        logger.error('[SCHEDULER] Failed to send draft', {
          draftId: draft.id,
          error: err instanceof Error ? err.message : String(err),
        });
        stats.failed++;
      }
    }

    logger.info('[SCHEDULER] Run complete', stats);

    // ── Phase 8: Follow-up evaluation ────────────────────────────────────
    // Runs after the send loop so any drafts approved and sent in this tick
    // have already updated their conversation timers before we evaluate.
    try {
      const followupStats = await evaluateFollowups();
      if (followupStats.evaluated > 0) {
        logger.info('[SCHEDULER] Follow-up evaluation done', followupStats);
      }
    } catch (err) {
      logger.error('[SCHEDULER] Follow-up evaluation failed (non-fatal)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    // ── Phase 8: Elad escalation reply processing ─────────────────────────
    try {
      const replied = await processEscalationReplies();
      if (replied > 0) {
        logger.info('[SCHEDULER] Escalation replies processed', { count: replied });
      }
    } catch (err) {
      logger.error('[SCHEDULER] Escalation reply processing failed (non-fatal)', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  } finally {
    isRunning = false;
  }

  return stats;
}

export function startScheduler(): void {
  // Every 10 minutes: "*/10 * * * *"
  cron.schedule('*/10 * * * *', () => {
    runScheduledSends().catch((err) => {
      logger.error('[SCHEDULER] Unhandled error in scheduled run', { error: err });
    });
  });

  // Daily summary email at 18:00 Israel time (Asia/Jerusalem handles DST automatically)
  cron.schedule('0 18 * * *', () => {
    sendDailySummary().catch((err) => {
      logger.error('[SCHEDULER] Unhandled error in daily summary', { error: err });
    });
  }, { timezone: 'Asia/Jerusalem' });

  logger.info('[SCHEDULER] Scheduler started — sends every 10 min, daily summary at 18:00 Israel time');
}
