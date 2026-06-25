// Dashboard API Routes — Phase 8
// All endpoints are read-only GET requests.
//
// Mounted at: /api/dashboard
//
// Endpoints:
//   GET /overview         — aggregate metrics (supports from, to, campaign_id)
//   GET /campaigns        — per-campaign breakdown (supports from, to, campaign_id)
//   GET /funnel           — lead counts by status stage (supports campaign_id)
//   GET /review           — current review queue sizes (no filters)
//   GET /activity         — recent activity feed (supports limit, from, to, campaign_id)

import { Router, Request, Response } from 'express';
import { asyncHandler } from '../middleware/error';
import {
  TimeFilter,
  getOverview,
  getCampaignMetrics,
  getFunnel,
  getReviewQueue,
  getActivityFeed,
} from '../services/dashboard.service';
import { logger } from '../logger';

const router = Router();

// ─────────────────────────────────────────────────────────────────────────────
// Shared helpers
// ─────────────────────────────────────────────────────────────────────────────

function parseFilter(req: Request): TimeFilter {
  const filter: TimeFilter = {};
  const { from, to, campaign_id } = req.query;

  if (typeof from === 'string' && from) {
    const d = new Date(from);
    if (!isNaN(d.getTime())) filter.from = d;
    else logger.warn('[DASHBOARD] Invalid "from" date ignored', { from });
  }
  if (typeof to === 'string' && to) {
    const d = new Date(to);
    if (!isNaN(d.getTime())) filter.to = d;
    else logger.warn('[DASHBOARD] Invalid "to" date ignored', { to });
  }
  if (typeof campaign_id === 'string' && campaign_id) {
    filter.campaign_id = campaign_id;
  }

  return filter;
}

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/overview
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  '/overview',
  asyncHandler(async (req: Request, res: Response) => {
    const filter = parseFilter(req);
    const metrics = await getOverview(filter);
    res.json(metrics);
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/campaigns
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  '/campaigns',
  asyncHandler(async (req: Request, res: Response) => {
    const filter = parseFilter(req);
    const metrics = await getCampaignMetrics(filter);
    res.json(metrics);
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/funnel
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  '/funnel',
  asyncHandler(async (req: Request, res: Response) => {
    const filter = parseFilter(req);
    const stages = await getFunnel(filter);
    res.json(stages);
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/review
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  '/review',
  asyncHandler(async (_req: Request, res: Response) => {
    const queue = await getReviewQueue();
    res.json(queue);
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/activity?limit=50
// ─────────────────────────────────────────────────────────────────────────────

router.get(
  '/activity',
  asyncHandler(async (req: Request, res: Response) => {
    const filter = parseFilter(req);

    const rawLimit = parseInt((req.query.limit as string) || '50', 10);
    const limit = isNaN(rawLimit) || rawLimit < 1 ? 50 : Math.min(rawLimit, 200);

    const items = await getActivityFeed(limit, filter);
    res.json(items);
  })
);

export default router;
