// Phase 6 — Lead Scoring API
// POST /api/scoring/recalculate-all — recompute scores for every lead

import { Router } from 'express';
import { prisma } from '../db';
import { asyncHandler } from '../middleware/error';
import { recalculateLeadScore } from '../services/scoring.service';
import { logger } from '../logger';

const router = Router();

// POST /api/scoring/recalculate-all
// Iterates over all leads and recalculates each score from stored history.
router.post(
  '/recalculate-all',
  asyncHandler(async (_req, res) => {
    const leads = await prisma.lead.findMany({ select: { id: true } });

    let succeeded = 0;
    let failed    = 0;

    const results: Array<{
      leadId: string;
      status: 'ok' | 'error';
      newScore?: number;
      newTemperature?: string;
      reason?: string;
    }> = [];

    for (const { id: leadId } of leads) {
      try {
        const r = await recalculateLeadScore(leadId);
        results.push({
          leadId,
          status:          'ok',
          newScore:        r.newScore,
          newTemperature:  r.newTemperature,
        });
        succeeded++;
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        logger.error('[SCORING] recalculate-all failed for lead', { leadId, error: reason });
        results.push({ leadId, status: 'error', reason });
        failed++;
      }
    }

    res.json({ total: leads.length, succeeded, failed, results });
  })
);

export default router;
