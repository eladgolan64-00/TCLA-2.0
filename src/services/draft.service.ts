// Draft creation — renders the template and writes a Draft row.
// Returns { draft, created: false } when a duplicate already exists (idempotent).

import { prisma } from '../db';
import { logger } from '../logger';
import { renderTemplate, buildLeadVariables } from './template.service';

export async function createDraftForLeadStep(
  leadId: string,
  campaignId: string,
  stepId: string,
  scheduledAt?: Date,
  initialStatus: 'pending' | 'approved' = 'pending'
): Promise<{ draft: Awaited<ReturnType<typeof prisma.draft.findUniqueOrThrow>>; created: boolean }> {
  // Idempotency: return existing draft rather than erroring on duplicate
  const existing = await prisma.draft.findUnique({
    where: {
      lead_id_campaign_id_campaign_step_id: {
        lead_id: leadId,
        campaign_id: campaignId,
        campaign_step_id: stepId,
      },
    },
  });

  if (existing) {
    logger.info('[DRAFT] Duplicate prevented — returning existing draft', {
      draftId: existing.id,
      leadId,
      campaignId,
      stepId,
    });
    return { draft: existing, created: false };
  }

  const [lead, step] = await Promise.all([
    prisma.lead.findUniqueOrThrow({ where: { id: leadId } }),
    prisma.campaignStep.findUniqueOrThrow({
      where: { id: stepId },
      include: { template: true },
    }),
  ]);

  const variables = buildLeadVariables(lead);
  // This throws TemplateRenderError if any placeholder is missing
  const rendered = renderTemplate(step.template.subject, step.template.body, variables);

  const draft = await prisma.draft.create({
    data: {
      lead_id: leadId,
      campaign_id: campaignId,
      campaign_step_id: stepId,
      subject: rendered.subject,
      body: rendered.body,
      status: initialStatus,
      scheduled_at: scheduledAt ?? null,
    },
  });

  logger.info('[DRAFT] Draft created', {
    draftId: draft.id,
    leadId,
    campaignId,
    stepNumber: step.step_number,
    scheduledAt: scheduledAt ?? 'immediate',
  });

  return { draft, created: true };
}

// Attach leads to a campaign: creates CampaignLead + step-1 draft for each lead.
// Skips leads that are already in the campaign.
export async function attachLeadsToCampaign(
  campaignId: string,
  leadIds: string[]
): Promise<{ attached: number; skipped: number; errors: { leadId: string; reason: string }[] }> {
  const step1 = await prisma.campaignStep.findUnique({
    where: { campaign_id_step_number: { campaign_id: campaignId, step_number: 1 } },
  });

  if (!step1) {
    throw new Error(`Campaign ${campaignId} has no step 1 — add a step before attaching leads`);
  }

  let attached = 0;
  let skipped = 0;
  const errors: { leadId: string; reason: string }[] = [];

  for (const leadId of leadIds) {
    try {
      // Upsert CampaignLead (skip if already attached)
      const existing = await prisma.campaignLead.findUnique({
        where: { campaign_id_lead_id: { campaign_id: campaignId, lead_id: leadId } },
      });

      if (existing) {
        skipped++;
        continue;
      }

      await prisma.campaignLead.create({
        data: { campaign_id: campaignId, lead_id: leadId, status: 'active', current_step: 1 },
      });

      await createDraftForLeadStep(leadId, campaignId, step1.id);
      attached++;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      logger.warn('[DRAFT] Failed to attach lead to campaign', { leadId, campaignId, reason });
      errors.push({ leadId, reason });
    }
  }

  logger.info('[DRAFT] Leads attached to campaign', {
    campaignId,
    attached,
    skipped,
    errorCount: errors.length,
  });

  return { attached, skipped, errors };
}
