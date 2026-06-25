import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, AppError } from '../middleware/error';
import { sendDraft } from '../services/send.service';
import { checkUnresolved } from '../services/template.service';
import { generateReplyForEvent } from '../services/reply.service';
import { logger } from '../logger';

const router = Router();

// GET /api/drafts — list drafts with optional filters
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { campaign_id, lead_id, status } = req.query;

    const drafts = await prisma.draft.findMany({
      where: {
        ...(campaign_id ? { campaign_id: String(campaign_id) } : {}),
        ...(lead_id ? { lead_id: String(lead_id) } : {}),
        ...(status ? { status: String(status) } : {}),
      },
      include: {
        lead: { select: { id: true, first_name: true, last_name: true, email: true } },
        campaign: { select: { id: true, name: true } },
        campaign_step: { select: { id: true, step_number: true } },
      },
      orderBy: { created_at: 'desc' },
    });

    // Fetch playbook cases for drafts that have a matched case
    const caseIds = [...new Set(drafts.flatMap(d => d.playbook_case_id ? [d.playbook_case_id] : []))];
    const cases = caseIds.length > 0
      ? await prisma.replyPlaybookCase.findMany({
          where: { id: { in: caseIds } },
          select: { id: true, title: true },
        })
      : [];
    const caseMap = new Map(cases.map(c => [c.id, c]));

    const result = drafts.map(d => ({
      ...d,
      playbook_case: d.playbook_case_id ? (caseMap.get(d.playbook_case_id) ?? null) : null,
    }));

    res.json(result);
  })
);

// GET /api/drafts/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const draft = await prisma.draft.findUnique({
      where: { id: req.params.id },
      include: {
        lead: true,
        campaign: true,
        campaign_step: { include: { template: true } },
        email_events: { orderBy: { created_at: 'desc' } },
      },
    });
    if (!draft) throw new AppError(404, 'Draft not found');

    const playbookCase = draft.playbook_case_id
      ? await prisma.replyPlaybookCase.findUnique({
          where: { id: draft.playbook_case_id },
          select: { id: true, title: true },
        })
      : null;

    res.json({ ...draft, playbook_case: playbookCase });
  })
);

// PATCH /api/drafts/:id — edit subject/body/playbook_case_id of a pending draft
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const draft = await prisma.draft.findUnique({ where: { id: req.params.id } });
    if (!draft) throw new AppError(404, 'Draft not found');
    if (draft.status !== 'pending') {
      throw new AppError(400, `Only pending drafts can be edited (current status: "${draft.status}")`);
    }
    const schema = z.object({
      subject: z.string().min(1).optional(),
      body: z.string().min(1).optional(),
      playbook_case_id: z.string().nullable().optional(),
    });
    const data = schema.parse(req.body);
    const updated = await prisma.draft.update({ where: { id: req.params.id }, data });

    const playbookCase = updated.playbook_case_id
      ? await prisma.replyPlaybookCase.findUnique({
          where: { id: updated.playbook_case_id },
          select: { id: true, title: true },
        })
      : null;

    res.json({ ...updated, playbook_case: playbookCase });
  })
);

// POST /api/drafts/:id/approve — approve a pending draft
router.post(
  '/:id/approve',
  asyncHandler(async (req, res) => {
    const draft = await prisma.draft.findUnique({ where: { id: req.params.id } });
    if (!draft) throw new AppError(404, 'Draft not found');

    if (draft.status !== 'pending') {
      throw new AppError(
        400,
        `Cannot approve draft with status "${draft.status}" — only pending drafts can be approved`
      );
    }

    // Block approval if the rendered content still has unresolved variables
    const unresolved = checkUnresolved(draft.subject, draft.body);
    if (unresolved.length > 0) {
      throw new AppError(
        400,
        `Draft contains unresolved variables: ${unresolved.map((v) => `{${v}}`).join(', ')}`
      );
    }

    await prisma.draft.update({
      where: { id: req.params.id },
      data: { status: 'approved' },
    });

    logger.info('[DRAFT] Draft approved — sending immediately', {
      draftId: draft.id,
      leadId: draft.lead_id,
      campaignId: draft.campaign_id,
    });

    // Send immediately — user explicitly approved, no scheduler wait needed.
    // bypassSendWindow=true since this is a deliberate human action.
    await sendDraft(draft.id, false, true);

    const updated = await prisma.draft.findUniqueOrThrow({ where: { id: req.params.id } });
    res.json(updated);
  })
);

// POST /api/drafts/:id/send — manually send an approved draft immediately.
// Bypasses send window (user explicitly chose to send now).
// Still enforces daily limit and lead safety rules.
router.post(
  '/:id/send',
  asyncHandler(async (req, res) => {
    const draft = await prisma.draft.findUnique({ where: { id: req.params.id } });
    if (!draft) throw new AppError(404, 'Draft not found');

    // requireActiveCampaign=false, bypassSendWindow=true — user explicitly chose to send now
    await sendDraft(draft.id, false, true);

    const updated = await prisma.draft.findUniqueOrThrow({ where: { id: req.params.id } });
    res.json(updated);
  })
);

// POST /api/drafts/send-all — send approved drafts that are due now (bypass send window)
router.post(
  '/send-all',
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const approved = await prisma.draft.findMany({
      where: {
        status: 'approved',
        OR: [{ scheduled_at: null }, { scheduled_at: { lte: now } }],
      },
      select: { id: true },
    });

    const results = { sent: 0, failed: 0, total: approved.length };

    for (const draft of approved) {
      try {
        await sendDraft(draft.id, false, true);
        results.sent++;
      } catch (err) {
        results.failed++;
        logger.warn('[DRAFT] send-all: failed to send draft', {
          draftId: draft.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    res.json(results);
  })
);

// POST /api/drafts/:id/regenerate — cancel existing reply draft and generate a new one
router.post(
  '/:id/regenerate',
  asyncHandler(async (req, res) => {
    const draft = await prisma.draft.findUnique({ where: { id: req.params.id } });
    if (!draft) throw new AppError(404, 'Draft not found');
    if (draft.draft_type !== 'reply') throw new AppError(400, 'Only reply drafts can be regenerated');
    if (!draft.source_event_id) throw new AppError(400, 'Draft has no source event');

    const sourceEventId = draft.source_event_id;
    // Capture manual playbook override before cancelling the old draft
    const overridePlaybookCaseId = draft.playbook_case_id ?? undefined;

    // Unlink old draft from the event and cancel it so idempotency check passes
    await prisma.draft.update({
      where: { id: draft.id },
      data: { status: 'cancelled', source_event_id: null },
    });

    const result = await generateReplyForEvent(sourceEventId, overridePlaybookCaseId);
    if (result.status === 'error') throw new AppError(500, result.reason ?? 'Generation failed');
    if (result.status === 'skipped') throw new AppError(400, result.reason ?? 'Draft generation skipped');

    const newDraft = await prisma.draft.findUniqueOrThrow({ where: { id: result.draftId! } });
    logger.info('[DRAFT] Regenerated reply draft', {
      oldDraftId: draft.id,
      newDraftId: newDraft.id,
      eventId: sourceEventId,
    });
    res.json(newDraft);
  })
);

// POST /api/drafts/:id/cancel — cancel a pending or approved draft
router.post(
  '/:id/cancel',
  asyncHandler(async (req, res) => {
    const draft = await prisma.draft.findUnique({ where: { id: req.params.id } });
    if (!draft) throw new AppError(404, 'Draft not found');

    if (!['pending', 'approved'].includes(draft.status)) {
      throw new AppError(
        400,
        `Cannot cancel draft with status "${draft.status}"`
      );
    }

    const updated = await prisma.draft.update({
      where: { id: req.params.id },
      data: { status: 'cancelled' },
    });

    logger.info('[DRAFT] Draft cancelled', { draftId: draft.id });
    res.json(updated);
  })
);

export default router;
