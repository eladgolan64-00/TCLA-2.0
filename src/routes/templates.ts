import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { asyncHandler, AppError } from '../middleware/error';
import { checkUnresolved } from '../services/template.service';

const router = Router();

const CreateTemplateSchema = z.object({
  name: z.string().min(1),
  subject: z.string().min(1),
  body: z.string().min(1),
  variables: z.array(z.string()).optional(),
});

const UpdateTemplateSchema = CreateTemplateSchema.partial();

// POST /api/templates
router.post(
  '/',
  asyncHandler(async (req, res) => {
    const data = CreateTemplateSchema.parse(req.body);

    // Auto-detect variables from subject + body if not provided
    const detectedVariables =
      data.variables ?? checkUnresolved(data.subject, data.body);

    const template = await prisma.template.create({
      data: {
        name: data.name,
        subject: data.subject,
        body: data.body,
        variables: JSON.stringify(detectedVariables),
      },
    });

    res.status(201).json({ ...template, variables: detectedVariables });
  })
);

// GET /api/templates
router.get(
  '/',
  asyncHandler(async (_req, res) => {
    const templates = await prisma.template.findMany({ orderBy: { created_at: 'desc' } });
    res.json(
      templates.map((t) => ({
        ...t,
        variables: t.variables ? JSON.parse(t.variables) : [],
      }))
    );
  })
);

// GET /api/templates/:id
router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const t = await prisma.template.findUnique({ where: { id: req.params.id } });
    if (!t) throw new AppError(404, 'Template not found');
    res.json({ ...t, variables: t.variables ? JSON.parse(t.variables) : [] });
  })
);

// PATCH /api/templates/:id
router.patch(
  '/:id',
  asyncHandler(async (req, res) => {
    const data = UpdateTemplateSchema.parse(req.body);
    const existing = await prisma.template.findUnique({ where: { id: req.params.id } });
    if (!existing) throw new AppError(404, 'Template not found');

    const newSubject = data.subject ?? existing.subject;
    const newBody = data.body ?? existing.body;
    const detectedVariables = data.variables ?? checkUnresolved(newSubject, newBody);

    const t = await prisma.template.update({
      where: { id: req.params.id },
      data: {
        ...(data.name ? { name: data.name } : {}),
        subject: newSubject,
        body: newBody,
        variables: JSON.stringify(detectedVariables),
      },
    });

    res.json({ ...t, variables: detectedVariables });
  })
);

export default router;
