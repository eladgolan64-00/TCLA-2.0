import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, AppError } from '../middleware/error';
import {
  classifyPendingEvents,
  approveClassification,
  rejectClassification,
  isClassificationConfigured,
} from '../services/classify.service';
import {
  generateReplyDrafts,
  generateReplyForEvent,
  isReplyGenerationConfigured,
} from '../services/reply.service';
import { processInboundEvent, processPendingEvents } from '../services/pipeline.service';
import { logger } from '../logger';

const router = Router();

// POST /api/replies/classify-pending
// Classify all inbound reply events that have not been classified yet.
// Auto-classified events (classified > 0) immediately trigger the full pipeline
// (score → decision → draft generation) so drafts appear without a manual step.
router.post(
  '/classify-pending',
  asyncHandler(async (_req, res) => {
    if (!isClassificationConfigured()) {
      throw new AppError(503, 'OPENAI_API_KEY is not configured — classification unavailable');
    }
    const stats = await classifyPendingEvents();
    res.json(stats);

    if (stats.classified > 0) {
      setImmediate(() => {
        processPendingEvents().catch((err) => {
          logger.error('[REPLIES] Pipeline trigger after classify-pending failed (non-fatal)', {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      });
    }
  })
);

const PendingReviewQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  lead_id: z.string().optional(),
});

// GET /api/replies/pending-review
// List EmailEvents that are waiting for human review.
router.get(
  '/pending-review',
  asyncHandler(async (req, res) => {
    const { limit, lead_id } = PendingReviewQuerySchema.parse(req.query);

    const events = await prisma.emailEvent.findMany({
      where: {
        classification_status: 'needs_review',
        ...(lead_id ? { lead_id } : {}),
      },
      orderBy: { classified_at: 'asc' },
      take: limit,
      include: {
        lead: {
          select: { id: true, first_name: true, last_name: true, email: true, status: true },
        },
        reply_draft: true,
      },
    });

    res.json(events);
  })
);

// PATCH /api/replies/:event_id/classification — override ai_classification before approval
const ReclassifySchema = z.object({ classification: z.string().min(1) });

router.patch(
  '/:event_id/classification',
  asyncHandler(async (req, res) => {
    const { event_id } = req.params;
    const event = await prisma.emailEvent.findUnique({ where: { id: event_id } });
    if (!event) throw new AppError(404, 'Event not found');
    const { classification } = ReclassifySchema.parse(req.body);
    const updated = await prisma.emailEvent.update({
      where: { id: event_id },
      data: { ai_classification: classification },
    });
    res.json(updated);
  })
);

// POST /api/replies/:event_id/approve-classification
// Human approves the AI classification — lead status changes are applied.
// The pipeline is re-triggered asynchronously so a reply draft is generated.
router.post(
  '/:event_id/approve-classification',
  asyncHandler(async (req, res) => {
    const { event_id } = req.params;
    await approveClassification(event_id);
    const updated = await prisma.emailEvent.findUnique({
      where: { id: event_id },
      include: {
        lead: { select: { id: true, status: true, email_suppressed: true } },
      },
    });
    res.json(updated);

    // Fire pipeline in background — generates a reply draft if decision warrants it.
    setImmediate(() => {
      processInboundEvent(event_id).catch((err) => {
        logger.error('[REPLIES] Pipeline re-trigger after approval failed (non-fatal)', {
          eventId: event_id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    });
  })
);

// POST /api/replies/:event_id/reject-classification
// Human rejects the AI classification — lead status is NOT changed.
router.post(
  '/:event_id/reject-classification',
  asyncHandler(async (req, res) => {
    const { event_id } = req.params;
    await rejectClassification(event_id);
    const updated = await prisma.emailEvent.findUnique({ where: { id: event_id } });
    res.json(updated);
  })
);

// POST /api/replies/generate-drafts
// Generate reply drafts for all classified inbound events that don't have one yet.
// Skips: needs_review events, terminal leads, suppressed leads, OOO/bounce/unsubscribe/unknown.
router.post(
  '/generate-drafts',
  asyncHandler(async (_req, res) => {
    if (!isReplyGenerationConfigured()) {
      throw new AppError(503, 'OPENAI_API_KEY is not configured — reply generation unavailable');
    }
    const stats = await generateReplyDrafts();
    res.json(stats);
  })
);

// POST /api/replies/:event_id/generate-draft
// Generate a reply draft for a single classified inbound event.
router.post(
  '/:event_id/generate-draft',
  asyncHandler(async (req, res) => {
    if (!isReplyGenerationConfigured()) {
      throw new AppError(503, 'OPENAI_API_KEY is not configured — reply generation unavailable');
    }
    const { event_id } = req.params;
    const result = await generateReplyForEvent(event_id);
    if (result.status === 'error') {
      throw new AppError(500, result.reason ?? 'Reply generation failed');
    }
    res.json(result);
  })
);

export default router;
