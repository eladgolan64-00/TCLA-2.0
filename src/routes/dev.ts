// Dev-only endpoints — guarded: returns 403 in production.
//
// POST   /api/dev/followups/evaluate-now    — run evaluateFollowups() immediately
// POST   /api/dev/followups/seed-scenarios  — create 9 test LeadConversation scenarios
// DELETE /api/dev/followups/seed-scenarios  — clean up test data

import { Router } from 'express';
import { config } from '../config';
import { evaluateFollowups } from '../services/conversation.service';
import { seedFollowupScenarios, cleanupFollowupScenarios } from '../dev/seed-followup-tests';

const router = Router();

// ─────────────────────────────────────────────────────────────────────────────
// Production guard
// ─────────────────────────────────────────────────────────────────────────────

router.use((_req, res, next) => {
  if (!config.isDev && !config.testMode) {
    res.status(403).json({ error: 'Dev endpoints are not available in production' });
    return;
  }
  next();
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/dev/followups/evaluate-now
// Triggers evaluateFollowups() immediately — same logic the scheduler runs
// every 10 minutes, but on demand.
// ─────────────────────────────────────────────────────────────────────────────

router.post('/followups/evaluate-now', async (_req, res, next) => {
  try {
    const stats = await evaluateFollowups();
    res.json({ message: 'Evaluation complete', stats });
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/dev/followups/seed-scenarios
// Creates 9 test LeadConversation scenarios with next_action_at in the past.
// ─────────────────────────────────────────────────────────────────────────────

router.post('/followups/seed-scenarios', async (_req, res, next) => {
  try {
    const result = await seedFollowupScenarios();
    res.json(result);
  } catch (err) {
    next(err);
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/dev/followups/seed-scenarios
// Removes all test leads, conversations, drafts, and the test campaign.
// ─────────────────────────────────────────────────────────────────────────────

router.delete('/followups/seed-scenarios', async (_req, res, next) => {
  try {
    const result = await cleanupFollowupScenarios();
    res.json({ message: 'Test data deleted', ...result });
  } catch (err) {
    next(err);
  }
});

export default router;
