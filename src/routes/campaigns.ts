import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, AppError } from '../middleware/error';
import { attachLeadsToCampaign } from '../services/draft.service';

const router = Router();

// "HH:MM" 24-hour time validator
const TimeString = z
  .string()
  .regex(/^\d{2}:\d{2}$/, 'Must be HH:MM format (e.g. "09:00")');

const CreateCampaignSchema = z.object({
  name: z.string().min(1),
  daily_limit: z.number().int().positive(),
  send_window_start: TimeString,
  send_window_end: TimeString,
  timezone: z.string().default('UTC'),
});

const UpdateCampaignSchema = z.object({
  name: z.string().min(1).optional(),
  status: z.enum(['draft', 'active', 'paused', 'archived']).optional(),
  daily_limit: z.number().int().positive().optional(),
  send_window_start: TimeString.optional(),
  send_window_end: TimeString.optional(),
  timezone: z.string().optional(),
  notes: z.string().nullable().optional(),
});

const CreateStepSchema = z.object({
  step_number: z.number().int().positive(),
  template_id: z.string().min(1),
  delay_days: z.number().int().min(0).default(0),
});

// ─── Campaigns CRUD ─────────────────────────────────────────────────────────

// POST /api/campaigns
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = CreateCampaignSchema.parse(req.body);
    const campaign = await prisma.campaign.create({ data });
    res.status(201).json(campaign);
  })
);

// GET /api/campaigns
router.get(
  '/',
  asyncHandler(async (req, res) => {
    const { status } = req.query;
    const campaigns = await prisma.campaign.findMany({
      where: status ? { status: String(status) } : undefined,
      include: { steps: { orderBy: { step_number: 'asc' } } },
      orderBy: { created_at: 'desc' },
    });
    res.json(campaigns);
  })
);

// GET /api/campaigns/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findUnique({
      where: { id: req.params.id },
      include: { steps: { orderBy: { step_number: 'asc' }, include: { template: true } } },
    });
    if (!campaign) throw new AppError(404, 'Campaign not found');
    res.json(campaign);
  })
);

// PATCH /api/campaigns/:id
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const data = UpdateCampaignSchema.parse(req.body);
    const campaign = await prisma.campaign.update({
      where: { id: req.params.id },
      data,
    });
    res.json(campaign);
  })
);

// ─── Campaign Steps ──────────────────────────────────────────────────────────

// POST /api/campaigns/:id/steps
router.post(
  '/:id/steps',
  asyncHandler(async (req, res) => {
    const data = CreateStepSchema.parse(req.body);

    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign) throw new AppError(404, 'Campaign not found');

    const template = await prisma.template.findUnique({ where: { id: data.template_id } });
    if (!template) throw new AppError(404, 'Template not found');

    const step = await prisma.campaignStep.create({
      data: { campaign_id: req.params.id, ...data },
      include: { template: true },
    });
    res.status(201).json(step);
  })
);

// GET /api/campaigns/:id/steps
router.get(
  '/:id/steps',
  asyncHandler(async (req, res) => {
    const steps = await prisma.campaignStep.findMany({
      where: { campaign_id: req.params.id },
      include: { template: true },
      orderBy: { step_number: 'asc' },
    });
    res.json(steps);
  })
);

// ─── Campaign Leads ──────────────────────────────────────────────────────────

// POST /api/campaigns/:id/leads — attach one or more leads, creates step-1 drafts
router.post(
  '/:id/leads',
  asyncHandler(async (req, res) => {
    const { lead_ids } = z
      .object({ lead_ids: z.array(z.string()).min(1) })
      .parse(req.body);

    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign) throw new AppError(404, 'Campaign not found');

    const result = await attachLeadsToCampaign(req.params.id, lead_ids);
    res.status(207).json(result);
  })
);

// GET /api/campaigns/:id/leads
router.get(
  '/:id/leads',
  asyncHandler(async (req, res) => {
    const { status } = req.query;
    const campaignLeads = await prisma.campaignLead.findMany({
      where: {
        campaign_id: req.params.id,
        ...(status ? { status: String(status) } : {}),
      },
      include: {
        lead: true,
        campaign: { select: { id: true, name: true, status: true } },
      },
      orderBy: { created_at: 'asc' },
    });
    res.json(campaignLeads);
  })
);

// PATCH /api/campaigns/:id/leads/:leadId — pause/stop a specific lead
router.patch(
  '/:id/leads/:leadId',
  asyncHandler(async (req, res) => {
    const { status } = z
      .object({ status: z.enum(['active', 'paused', 'stopped']) })
      .parse(req.body);

    const cl = await prisma.campaignLead.update({
      where: { campaign_id_lead_id: { campaign_id: req.params.id, lead_id: req.params.leadId } },
      data: { status },
    });
    res.json(cl);
  })
);

// GET /api/campaigns/:id/sequence-queue
// Returns step-2+ approved drafts that are queued for automatic sending (not yet sent).
// These are sequence emails waiting for the scheduler — no human action required.
router.get(
  '/:id/sequence-queue',
  asyncHandler(async (req, res) => {
    const campaign = await prisma.campaign.findUnique({ where: { id: req.params.id } });
    if (!campaign) throw new AppError(404, 'Campaign not found');

    const queueDrafts = await prisma.draft.findMany({
      where: {
        campaign_id: req.params.id,
        draft_type: 'campaign',
        status: 'approved',
        campaign_step: { step_number: { gt: 1 } },
      },
      include: {
        lead: { select: { id: true, first_name: true, last_name: true, email: true, company: true } },
        campaign_step: { select: { step_number: true } },
      },
      orderBy: [{ scheduled_at: 'asc' }, { created_at: 'asc' }],
    });

    res.json(
      queueDrafts.map((d) => ({
        id: d.id,
        lead_id: d.lead_id,
        subject: d.subject,
        status: d.status,
        scheduled_at: d.scheduled_at,
        created_at: d.created_at,
        step_number: d.campaign_step!.step_number,
        lead: d.lead,
      }))
    );
  })
);

export default router;
