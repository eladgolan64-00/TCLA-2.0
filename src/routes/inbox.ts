import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { config } from '../config';
import { runInboxSync } from '../scheduler/inbox.scheduler';
import { asyncHandler } from '../middleware/error';

const router = Router();

// POST /api/inbox/sync — manually trigger inbox sync (useful for testing)
router.post(
  '/sync',
  asyncHandler(async (_req, res) => {
    const stats = await runInboxSync();
    res.json(stats);
  })
);

// GET /api/inbox/checkpoint — last successful sync timestamp
router.get(
  '/checkpoint',
  asyncHandler(async (_req, res) => {
    const account = config.outlookUserEmail;
    if (!account) {
      res.json({ configured: false });
      return;
    }
    const checkpoint = await prisma.inboxCheckpoint.findUnique({ where: { account } });
    res.json({
      configured: true,
      account,
      last_fetched_at: checkpoint?.last_fetched_at ?? null,
    });
  })
);

const EventsQuerySchema = z.object({
  lead_id: z.string().optional(),
  event_type: z.enum(['reply', 'bounce', 'out_of_office', 'sent']).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

// GET /api/inbox/events — list stored inbox events (replies, bounces, OOO)
// When lead_id is provided without event_type, returns ALL event types for thread view.
router.get(
  '/events',
  asyncHandler(async (req, res) => {
    const { lead_id, event_type, limit } = EventsQuerySchema.parse(req.query);

    const eventTypeFilter = lead_id && !event_type
      ? {}
      : { event_type: event_type ?? { in: ['reply', 'bounce', 'out_of_office'] } };

    const events = await prisma.emailEvent.findMany({
      where: {
        ...eventTypeFilter,
        ...(lead_id ? { lead_id } : {}),
      },
      orderBy: { created_at: lead_id && !event_type ? 'asc' : 'desc' },
      take: limit,
      include: {
        lead: {
          select: { id: true, first_name: true, last_name: true, email: true },
        },
      },
    });

    res.json(events);
  })
);

// DELETE /api/inbox/reset — delete all inbox events and reset checkpoint to now
router.delete(
  '/reset',
  asyncHandler(async (_req, res) => {
    await prisma.$transaction(async (tx) => {
      const toDelete = await tx.emailEvent.findMany({
        where: { event_type: { in: ['reply', 'bounce', 'out_of_office'] } },
        select: { id: true },
      });
      const ids = toDelete.map((e) => e.id);
      if (ids.length > 0) {
        await tx.decisionLog.deleteMany({ where: { event_id: { in: ids } } });
        await tx.draft.updateMany({ where: { source_event_id: { in: ids } }, data: { source_event_id: null } });
        await tx.replyPlaybookReviewItem.deleteMany({ where: { event_id: { in: ids } } });
        await tx.emailEvent.deleteMany({ where: { id: { in: ids } } });
      }
    });

    const account = config.outlookUserEmail;
    if (account) {
      await prisma.inboxCheckpoint.upsert({
        where: { account },
        create: { account, last_fetched_at: new Date() },
        update: { last_fetched_at: new Date() },
      });
    }

    res.json({ ok: true, reset_at: new Date().toISOString() });
  })
);

export default router;
