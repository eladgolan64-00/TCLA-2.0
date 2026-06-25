import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, AppError } from '../middleware/error';
import * as playbookService from '../services/playbook.service';
import { parseRules } from '../services/playbook.service';
import type { ConvertReviewItemInput } from '../services/playbook.service';
import type { ReplyPlaybookCase } from '@prisma/client';

const router = Router();

// Transform a raw DB case (must_include/must_avoid are JSON strings) into
// the API shape where those fields are proper string arrays.
function serializeCaseForApi(c: ReplyPlaybookCase) {
  return { ...c, must_include: parseRules(c.must_include), must_avoid: parseRules(c.must_avoid) };
}

const RulesField = z.array(z.string()).optional();

const CaseSchema = z.object({
  title: z.string().min(1),
  classification: z.string().min(1),
  scenario_summary: z.string().min(1),
  inbound_example: z.string().optional(),
  guidance: z.string().min(1),
  reply_example: z.string().optional(),
  tone: z.string().optional(),
  intent: z.string().optional(),
  must_include: RulesField,
  must_avoid: RulesField,
});

// GET /api/playbook/cases
router.get(
  '/cases',
  asyncHandler(async (req, res) => {
    const { status, classification } = req.query;
    const cases = await playbookService.listCases({
      status: status ? String(status) : undefined,
      classification: classification ? String(classification) : undefined,
    });
    res.json(cases.map(serializeCaseForApi));
  })
);

// GET /api/playbook/cases/:id
router.get(
  '/cases/:id',
  asyncHandler(async (req, res) => {
    const c = await playbookService.getCase(req.params.id);
    if (!c) throw new AppError(404, 'Playbook case not found');
    res.json(serializeCaseForApi(c));
  })
);

// POST /api/playbook/cases
router.post(
  '/cases',
  asyncHandler(async (req, res) => {
    const data = CaseSchema.parse(req.body);
    const c = await playbookService.createCase(data);
    res.status(201).json(serializeCaseForApi(c));
  })
);

// PATCH /api/playbook/cases/:id
router.patch(
  '/cases/:id',
  asyncHandler(async (req, res) => {
    const data = CaseSchema.partial().parse(req.body);
    const existing = await playbookService.getCase(req.params.id);
    if (!existing) throw new AppError(404, 'Playbook case not found');
    const c = await playbookService.updateCase(req.params.id, data);
    res.json(serializeCaseForApi(c));
  })
);

// DELETE /api/playbook/cases/:id
router.delete(
  '/cases/:id',
  asyncHandler(async (req, res) => {
    const existing = await playbookService.getCase(req.params.id);
    if (!existing) throw new AppError(404, 'Playbook case not found');
    await playbookService.deleteCase(req.params.id);
    res.json({ deleted: true });
  })
);

// POST /api/playbook/cases/:id/approve
router.post(
  '/cases/:id/approve',
  asyncHandler(async (req, res) => {
    const existing = await playbookService.getCase(req.params.id);
    if (!existing) throw new AppError(404, 'Playbook case not found');
    const c = await playbookService.approveCase(req.params.id);
    res.json(serializeCaseForApi(c));
  })
);

// POST /api/playbook/cases/:id/archive
router.post(
  '/cases/:id/archive',
  asyncHandler(async (req, res) => {
    const existing = await playbookService.getCase(req.params.id);
    if (!existing) throw new AppError(404, 'Playbook case not found');
    const c = await playbookService.archiveCase(req.params.id);
    res.json(serializeCaseForApi(c));
  })
);

// POST /api/playbook/test-match
// Dry-run the playbook matching logic without affecting any DB state.
const TestMatchSchema = z.object({
  classification: z.string().nullable().optional(),
  interestLevel:  z.string().nullable().optional(),
  bodyText:       z.string().nullable().optional(),
});

router.post(
  '/test-match',
  asyncHandler(async (req, res) => {
    const { classification, interestLevel, bodyText } = TestMatchSchema.parse(req.body);
    const result = await playbookService.findMatchingCase({
      classification: classification ?? null,
      interestLevel:  interestLevel  ?? null,
      bodyText:       bodyText       ?? null,
    });
    res.json({
      matched:    !!result.case,
      case:       result.case,
      score:      result.score,
      reason:     result.reason,
    });
  })
);

// ─────────────────────────────────────────────────────────────────────────────
// Review Items
// ─────────────────────────────────────────────────────────────────────────────

// GET /api/playbook/review-items
router.get(
  '/review-items',
  asyncHandler(async (req, res) => {
    const { status, classification } = req.query;
    const items = await playbookService.listReviewItems({
      status:         status         ? String(status)         : undefined,
      classification: classification ? String(classification) : undefined,
    });
    res.json(items);
  })
);

// GET /api/playbook/review-items/:id
router.get(
  '/review-items/:id',
  asyncHandler(async (req, res) => {
    const item = await playbookService.getReviewItem(req.params.id);
    if (!item) throw new AppError(404, 'Review item not found');
    res.json(item);
  })
);

// POST /api/playbook/review-items/:id/in-review
router.post(
  '/review-items/:id/in-review',
  asyncHandler(async (req, res) => {
    const item = await playbookService.getReviewItem(req.params.id);
    if (!item) throw new AppError(404, 'Review item not found');
    res.json(await playbookService.markReviewItemInReview(req.params.id));
  })
);

// POST /api/playbook/review-items/:id/ignore
router.post(
  '/review-items/:id/ignore',
  asyncHandler(async (req, res) => {
    const item = await playbookService.getReviewItem(req.params.id);
    if (!item) throw new AppError(404, 'Review item not found');
    res.json(await playbookService.ignoreReviewItem(req.params.id));
  })
);

const ConvertSchema = z.object({
  title:            z.string().min(1),
  scenario_summary: z.string().min(1),
  guidance:         z.string().min(1),
  inbound_example:  z.string().optional(),
  reply_example:    z.string().optional(),
  tone:             z.string().optional(),
  intent:           z.string().optional(),
  must_include:     RulesField,
  must_avoid:       RulesField,
  status:           z.enum(['draft', 'approved']).optional(),
});

// POST /api/playbook/review-items/:id/convert
router.post(
  '/review-items/:id/convert',
  asyncHandler(async (req, res) => {
    const data = ConvertSchema.parse(req.body) as ConvertReviewItemInput;
    const item = await playbookService.getReviewItem(req.params.id);
    if (!item) throw new AppError(404, 'Review item not found');
    if (item.status === 'converted') throw new AppError(409, 'Review item already converted');
    const newCase = await playbookService.convertReviewItemToCase(req.params.id, data);
    res.status(201).json(serializeCaseForApi(newCase));
  })
);

export default router;
