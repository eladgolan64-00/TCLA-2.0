import { Router, Request, Response } from 'express';
import { runDecisionEngine, runDecisionForEvent } from '../services/decision.service';
import { logger } from '../logger';

const router = Router();

// POST /api/decision/run
// Processes all classified reply events that have a draft and no decision yet.
router.post('/run', async (_req: Request, res: Response) => {
  try {
    const stats = await runDecisionEngine();
    res.json({ success: true, stats });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.error('[DECISION ROUTE] /run failed', { error: message });
    res.status(500).json({ error: message });
  }
});

// POST /api/decision/run/:event_id
// Run the decision engine for a single EmailEvent.
router.post('/run/:event_id', async (req: Request, res: Response) => {
  const { event_id } = req.params;
  try {
    const result = await runDecisionForEvent(event_id);
    const httpStatus = result.status === 'error' ? 500 : 200;
    res.status(httpStatus).json({ success: result.status !== 'error', result });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown error';
    logger.error('[DECISION ROUTE] single run failed', { eventId: event_id, error: message });
    res.status(500).json({ error: message });
  }
});

export default router;
