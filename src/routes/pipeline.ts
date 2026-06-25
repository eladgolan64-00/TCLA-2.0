// Pipeline routes — Phase 7
// POST /api/pipeline/process-pending        — batch process all eligible reply events
// POST /api/pipeline/events/:event_id/process — process a single event by ID

import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../middleware/error';
import { processInboundEvent, processPendingEvents } from '../services/pipeline.service';

const router = Router();

// POST /api/pipeline/process-pending
// Processes all inbound reply events with pipeline_status in (null, pending, failed).
router.post(
  '/process-pending',
  asyncHandler(async (_req, res) => {
    const stats = await processPendingEvents();
    res.json(stats);
  })
);

// POST /api/pipeline/events/:event_id/process
// Process a single EmailEvent through the full pipeline.
router.post(
  '/events/:event_id/process',
  asyncHandler(async (req, res) => {
    const { event_id } = z
      .object({ event_id: z.string().min(1) })
      .parse(req.params);

    const result = await processInboundEvent(event_id);
    // Return 500 only for hard failures; skips are intentional and return 200.
    res.status(result.status === 'failed' ? 500 : 200).json(result);
  })
);

export default router;
