import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, AppError } from '../middleware/error';
import { recalculateLeadScore } from '../services/scoring.service';

const router = Router();

const CreateLeadSchema = z.object({
  first_name: z.string().min(1),
  last_name: z.string().optional(),
  email: z.string().email(),
  company: z.string().min(1),
  role: z.string().optional(),
});

const STATUS_TEMPERATURE_MAP: Record<string, string> = {
  'New': 'cold',
  'In Sequence': 'cold',
  'Replied': 'cold',
  'Not Interested': 'cold',
  'Interested': 'hot',
  'Clarifying': 'warm',
  'Soft Opportunity': 'warm',
  'Meeting Scheduling': 'hot',
  'Meeting Scheduled': 'hot',
  'RFP Requested': 'hot',
};

const UpdateLeadSchema = z.object({
  first_name: z.string().min(1).optional(),
  last_name: z.string().nullable().optional(),
  company: z.string().min(1).optional(),
  role: z.string().nullable().optional(),
  status: z.string().optional(),
  email_suppressed: z.boolean().optional(),
  email_suppressed_reason: z.string().nullable().optional(),
  lead_temperature: z.enum(['cold', 'warm', 'hot']).optional(),
});

// POST /api/leads — create single lead
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = CreateLeadSchema.parse(req.body);
    const lead = await prisma.lead.create({ data });
    res.status(201).json(lead);
  })
);

// POST /api/leads/bulk — create multiple leads
// Returns { created, skipped (duplicate emails), errors }
router.post(
  '/bulk',
  asyncHandler(async (req, res) => {
    const items = z.array(CreateLeadSchema).min(1).parse(req.body);

    let created = 0;
    let skipped = 0;
    const errors: { email: string; reason: string }[] = [];

    for (const item of items) {
      try {
        const existing = await prisma.lead.findUnique({ where: { email: item.email } });
        if (existing) {
          skipped++;
          continue;
        }
        await prisma.lead.create({ data: item });
        created++;
      } catch (err) {
        errors.push({ email: item.email, reason: err instanceof Error ? err.message : String(err) });
      }
    }

    res.status(207).json({ created, skipped, errors });
  })
);

// GET /api/leads — list all leads (with optional status filter)
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { status } = req.query;
    const leads = await prisma.lead.findMany({
      where: status ? { status: String(status) } : undefined,
      orderBy: { created_at: 'desc' },
    });
    res.json(leads);
  })
);

// GET /api/leads/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const lead = await prisma.lead.findUnique({ where: { id: req.params.id } });
    if (!lead) throw new AppError(404, 'Lead not found');
    res.json(lead);
  })
);

// PATCH /api/leads/:id
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const data = UpdateLeadSchema.parse(req.body);
    const existing = await prisma.lead.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError(404, 'Lead not found');

    const autoTemperature = data.status && !data.lead_temperature ? STATUS_TEMPERATURE_MAP[data.status] : undefined;
    const updateData = autoTemperature
      ? { ...data, lead_temperature: autoTemperature }
      : data;

    const lead = await prisma.lead.update({ where: { id: req.params.id }, data: updateData });
    if (data.status && data.status !== existing.status) {
      await prisma.leadScoreEvent.create({
        data: {
          lead_id: req.params.id,
          delta: 0,
          reason: `Manual status change: ${existing.status} → ${data.status}`,
        },
      });
    }
    res.json(lead);
  })
);

// DELETE /api/leads/:id — permanently delete a lead and all related records
router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const { id } = req.params;
    const lead = await prisma.lead.findUnique({ where: { id } });
    if (!lead) throw new AppError(404, 'Lead not found');

    const draftIds = (
      await prisma.draft.findMany({ where: { lead_id: id }, select: { id: true } })
    ).map((d) => d.id);

    await prisma.$transaction([
      prisma.decisionLog.updateMany({ where: { draft_id: { in: draftIds } }, data: { draft_id: null } }),
      prisma.emailEvent.updateMany({ where: { draft_id: { in: draftIds } }, data: { draft_id: null } }),
      prisma.leadScoreEvent.deleteMany({ where: { lead_id: id } }),
      prisma.decisionLog.deleteMany({ where: { lead_id: id } }),
      prisma.campaignLead.deleteMany({ where: { lead_id: id } }),
      prisma.draft.deleteMany({ where: { lead_id: id } }),
      prisma.emailEvent.updateMany({ where: { lead_id: id }, data: { lead_id: null } }),
      prisma.lead.delete({ where: { id } }),
    ]);

    res.json({ deleted: true });
  })
);

// GET /api/leads/:id/score — return current score, temperature, and breakdown
router.get(
  '/:id/score',
  asyncHandler(async (req, res) => {
    const lead = await prisma.lead.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        first_name: true,
        last_name: true,
        email: true,
        lead_score: true,
        lead_temperature: true,
      },
    });
    if (!lead) throw new AppError(404, 'Lead not found');

    const scoreEvents = await prisma.leadScoreEvent.findMany({
      where: { lead_id: req.params.id },
      orderBy: { created_at: 'asc' },
    });

    res.json({ ...lead, score_breakdown: scoreEvents });
  })
);

// POST /api/leads/:id/recalculate-score — recompute score from history
router.post(
  '/:id/recalculate-score',
  asyncHandler(async (req, res) => {
    const lead = await prisma.lead.findUnique({ where: { id: req.params.id } });
    if (!lead) throw new AppError(404, 'Lead not found');
    const result = await recalculateLeadScore(req.params.id);
    res.json(result);
  })
);

export default router;
